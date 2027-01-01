-- Multiple households: Meal Planner (plan 2.3.6).
-- Recipes are shared by every household. household_id records the household that added a recipe, which alone
-- may edit or delete it; it isn't a visibility filter. Deleting is soft: the recipe is hidden from the app and
-- kept until the platform admin restores it, or purges recipes deleted more than 90 days ago. Nothing is
-- purged automatically. Existing recipes belong to "Our home", so nothing changes for it.
begin;

lock table public.meal_planner_recipes in share row exclusive mode;

create temporary table meal_planner_recipes_before on commit drop as
  select count(*) as recipes from public.meal_planner_recipes;

alter table public.meal_planner_recipes
  add column household_id uuid references public.households(id),
  add column created_by uuid references auth.users(id) on delete set null,
  add column updated_at timestamptz not null default now(),
  add column deleted_at timestamptz,
  add column deleted_by uuid references auth.users(id) on delete set null;

update public.meal_planner_recipes set household_id = '00000000-0000-4000-8000-000000000001' where household_id is null;

alter table public.meal_planner_recipes
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  alter column created_by set default auth.uid(),
  add constraint meal_planner_recipes_deleted check (deleted_at is not null or deleted_by is null);

create index meal_planner_recipes_household on public.meal_planner_recipes (household_id);
create index meal_planner_recipes_deleted on public.meal_planner_recipes (deleted_at) where deleted_at is not null;

do $$
begin
  if exists (select 1 from public.meal_planner_recipes where household_id is null)
    or (select count(*) from public.meal_planner_recipes)
      <> (select recipes from pg_temp.meal_planner_recipes_before) then
    raise exception 'Backfilling recipes into "Our home" failed';
  end if;
end
$$;

-- Direct client writes can't choose who added a recipe, move it to another household, or soft-delete or
-- restore it (that goes through the RPCs below). Every change refreshes updated_at.
create function public.meal_planner_recipes_stamp() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('authenticated', 'anon') then
      new.created_by := auth.uid();
      new.deleted_at := null;
      new.deleted_by := null;
    end if;
  else
    new.id := old.id;
    new.household_id := old.household_id;
    new.created_by := old.created_by;
    if current_user in ('authenticated', 'anon') then
      new.deleted_at := old.deleted_at;
      new.deleted_by := old.deleted_by;
    end if;
  end if;
  new.updated_at := now();
  return new;
end
$$;

revoke execute on function public.meal_planner_recipes_stamp() from public, anon, authenticated;

create trigger meal_planner_recipes_stamp before insert or update on public.meal_planner_recipes
  for each row execute function public.meal_planner_recipes_stamp();

-- Clients read only the recipe itself; who added it is shown through meal_planner_recipe_credits().
-- Deleting goes through meal_planner_delete_recipe().
revoke select, delete on public.meal_planner_recipes from authenticated;
grant select (id, title, servings, ingredients, steps) on public.meal_planner_recipes to authenticated;

drop policy meal_planner_household on public.meal_planner_recipes;

create policy meal_planner_read on public.meal_planner_recipes for select
  to authenticated using ((select public.household_is_member()) and deleted_at is null);

create policy meal_planner_add on public.meal_planner_recipes for insert
  to authenticated with check (household_id = (select public.current_household_id()) and deleted_at is null);

create policy meal_planner_edit on public.meal_planner_recipes for update
  to authenticated using (household_id = (select public.current_household_id()) and deleted_at is null)
  with check (household_id = (select public.current_household_id()) and deleted_at is null);

-- Soft delete by the household that added the recipe. Other households' recipes look the same as missing ones.
create function public.meal_planner_delete_recipe(p_recipe uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  household uuid := public.current_household_id();
begin
  if household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  update public.meal_planner_recipes
  set deleted_at = now(), deleted_by = auth.uid()
  where id = p_recipe and household_id = household and deleted_at is null;
  if not found then
    raise exception 'This recipe is no longer available' using errcode = 'MP001';
  end if;
end
$$;

revoke execute on function public.meal_planner_delete_recipe(uuid) from public, anon, authenticated;
grant execute on function public.meal_planner_delete_recipe(uuid) to authenticated;

-- Who added each live recipe: the household name only, never a person (plan U6), and whether it's the
-- caller's own household, which decides whether Edit and Delete show.
create function public.meal_planner_recipe_credits()
returns table (id uuid, household_name text, mine boolean)
language sql stable security definer set search_path = ''
as $$
  select r.id, h.name, r.household_id = c.household
  from (select public.current_household_id() as household) c
  join public.meal_planner_recipes r on r.deleted_at is null
  join public.households h on h.id = r.household_id
  where c.household is not null
  order by r.id
$$;

revoke execute on function public.meal_planner_recipe_credits() from public, anon, authenticated;
grant execute on function public.meal_planner_recipe_credits() to authenticated;

-- Admin menu (platform admin only). Recipes are shared by design, so these open no household's private data.
create function public.platform_recipes(p_include_deleted boolean default false)
returns table (
  id uuid, title text, servings smallint, ingredients jsonb, steps text[], household_id uuid, household_name text,
  updated_at timestamptz, deleted_at timestamptz, purgeable boolean
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  return query
    select r.id, r.title, r.servings, r.ingredients, r.steps, r.household_id, h.name, r.updated_at, r.deleted_at,
      coalesce(r.deleted_at <= now() - interval '90 days', false)
    from public.meal_planner_recipes r
    join public.households h on h.id = r.household_id
    where r.deleted_at is null or coalesce(p_include_deleted, false)
    order by r.deleted_at desc nulls last, r.title, r.id;
end
$$;

revoke execute on function public.platform_recipes(boolean) from public, anon, authenticated;
grant execute on function public.platform_recipes(boolean) to authenticated;

-- p_details may hold any of title, servings, ingredients and steps; missing keys keep their current value.
create function public.platform_update_recipe(p_recipe uuid, p_details jsonb)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  owner uuid;
  recipe_title text;
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_details) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_details) as k(key) where key not in ('title', 'servings', 'ingredients', 'steps'))
    or (p_details ? 'title' and jsonb_typeof(p_details->'title') is distinct from 'string')
    or (p_details ? 'servings' and jsonb_typeof(p_details->'servings') is distinct from 'number')
    or (p_details ? 'steps' and (jsonb_typeof(p_details->'steps') is distinct from 'array'
      or exists (select 1 from jsonb_array_elements(p_details->'steps') as s(value) where jsonb_typeof(value) <> 'string'))) then
    raise exception 'Recipe details must be title, servings, ingredients and steps' using errcode = '22023';
  end if;
  update public.meal_planner_recipes
  set title = coalesce(p_details->>'title', title),
    servings = coalesce((p_details->>'servings')::smallint, servings),
    ingredients = coalesce(p_details->'ingredients', ingredients),
    steps = case when p_details ? 'steps'
      then array(select value from jsonb_array_elements_text(p_details->'steps') with ordinality as s(value, n) order by n)
      else steps end
  where id = p_recipe and deleted_at is null
  returning household_id, title into owner, recipe_title;
  if not found then
    raise exception 'This recipe is no longer available' using errcode = 'MP001';
  end if;
  perform public.platform_audit('recipe_updated', owner, null,
    jsonb_build_object('recipe', p_recipe, 'title', recipe_title, 'fields', (select jsonb_agg(key order by key) from jsonb_object_keys(p_details) as k(key))));
end
$$;

revoke execute on function public.platform_update_recipe(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.platform_update_recipe(uuid, jsonb) to authenticated;

create function public.platform_delete_recipe(p_recipe uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  owner uuid;
  recipe_title text;
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  update public.meal_planner_recipes
  set deleted_at = now(), deleted_by = auth.uid()
  where id = p_recipe and deleted_at is null
  returning household_id, title into owner, recipe_title;
  if not found then
    raise exception 'This recipe is no longer available' using errcode = 'MP001';
  end if;
  perform public.platform_audit('recipe_deleted', owner, null, jsonb_build_object('recipe', p_recipe, 'title', recipe_title));
end
$$;

revoke execute on function public.platform_delete_recipe(uuid) from public, anon, authenticated;
grant execute on function public.platform_delete_recipe(uuid) to authenticated;

create function public.platform_restore_recipe(p_recipe uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  owner uuid;
  recipe_title text;
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  update public.meal_planner_recipes
  set deleted_at = null, deleted_by = null
  where id = p_recipe and deleted_at is not null
  returning household_id, title into owner, recipe_title;
  if not found then
    raise exception 'This recipe isn''t in the deleted recipes' using errcode = 'MP001';
  end if;
  perform public.platform_audit('recipe_restored', owner, null, jsonb_build_object('recipe', p_recipe, 'title', recipe_title));
end
$$;

revoke execute on function public.platform_restore_recipe(uuid) from public, anon, authenticated;
grant execute on function public.platform_restore_recipe(uuid) to authenticated;

-- Permanently removes only recipes deleted more than 90 days ago, and returns how many.
create function public.platform_purge_recipes() returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  purged jsonb;
  total integer;
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  with removed as (
    delete from public.meal_planner_recipes
    where deleted_at is not null and deleted_at <= now() - interval '90 days'
    returning id, title, household_id
  )
  select count(*), coalesce(jsonb_agg(jsonb_build_object('recipe', id, 'title', title, 'household', household_id) order by title), '[]')
  into total, purged
  from removed;
  if total > 0 then
    perform public.platform_audit('recipes_purged', null, null, jsonb_build_object('count', total, 'recipes', purged));
  end if;
  return total;
end
$$;

revoke execute on function public.platform_purge_recipes() from public, anon, authenticated;
grant execute on function public.platform_purge_recipes() to authenticated;

commit;
