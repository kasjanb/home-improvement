-- Meal Planner recipe tags (issue #1). One fixed, grouped tag list for every household, managed only by the
-- platform admin from the Admin menu; households can't create tags. Tags sit on the shared recipe itself, so they
-- follow the recipe edit rule (the adding household, or the platform admin through platform_update_recipe) and
-- hold no household data. A recipe can't be Vegetarian together with a meat or fish tag. oven_temperature is the
-- card's pre-heat temperature in °C, shown with the Oven tag.
begin;

create table public.meal_planner_tags (
  slug text primary key check (slug ~ '^[a-z][a-z0-9-]{0,39}$'),
  name text not null check (name = btrim(name) and length(name) between 1 and 40),
  tag_group text not null check (tag_group in ('dish', 'protein', 'seafood', 'method')),
  -- Drives the consistency rule: vegetarian can't be combined with meat or fish.
  diet text check (diet in ('meat', 'fish', 'vegetarian')),
  position smallint not null default 0,
  retired_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index meal_planner_tags_name on public.meal_planner_tags (lower(name));

alter table public.meal_planner_tags enable row level security;
revoke all on public.meal_planner_tags from public, anon, authenticated;
grant select on public.meal_planner_tags to authenticated;

create policy meal_planner_tags_read on public.meal_planner_tags for select
  to authenticated using ((select public.household_is_member()));

insert into public.meal_planner_tags (slug, name, tag_group, diet, position) values
  ('meat', 'Meat', 'dish', 'meat', 1),
  ('vegetarian', 'Vegetarian', 'dish', 'vegetarian', 2),
  ('fish', 'Fish', 'dish', 'fish', 3),
  ('pasta', 'Pasta', 'dish', null, 4),
  ('burger', 'Burger', 'dish', null, 5),
  ('soup', 'Soup', 'dish', null, 6),
  ('chicken', 'Chicken', 'protein', 'meat', 1),
  ('beef', 'Beef', 'protein', 'meat', 2),
  ('pork', 'Pork', 'protein', 'meat', 3),
  ('salmon', 'Salmon', 'protein', 'fish', 4),
  ('cod', 'Cod', 'protein', 'fish', 5),
  ('prawns', 'Prawns', 'seafood', 'fish', 1),
  ('mussels', 'Mussels', 'seafood', 'fish', 2),
  ('oven', 'Oven', 'method', null, 1);

alter table public.meal_planner_recipes
  add column tags text[] not null default '{}' check (cardinality(tags) <= 20),
  add column oven_temperature smallint check (oven_temperature between 50 and 300);

grant select (tags, oven_temperature) on public.meal_planner_recipes to authenticated;

-- Keeps tags unique and sorted, and accepts only listed tags. A tag the admin has retired stays on recipes that
-- already have it, but can't be added again.
create function public.meal_planner_recipes_tags() returns trigger
language plpgsql set search_path = ''
as $$
declare
  unknown text;
begin
  new.tags := array(select distinct t from unnest(new.tags) as u(t) where t is not null order by t);
  select t into unknown from unnest(new.tags) as u(t)
  where not exists (
    select 1 from public.meal_planner_tags g
    where g.slug = t and (g.retired_at is null or (tg_op = 'UPDATE' and t = any(old.tags))))
  limit 1;
  if unknown is not null then
    raise exception 'Unknown recipe tag: %', unknown using errcode = 'MP003';
  end if;
  if exists (select 1 from public.meal_planner_tags g where g.slug = any(new.tags) and g.diet = 'vegetarian')
    and exists (select 1 from public.meal_planner_tags g where g.slug = any(new.tags) and g.diet in ('meat', 'fish')) then
    raise exception 'A vegetarian recipe can''t have a meat or fish tag' using errcode = 'MP002';
  end if;
  return new;
end
$$;

revoke execute on function public.meal_planner_recipes_tags() from public, anon, authenticated;

create trigger meal_planner_recipes_tags before insert or update of tags on public.meal_planner_recipes
  for each row execute function public.meal_planner_recipes_tags();

-- What the card reader needs for the caller's household: how many people the amounts are for (its member count,
-- kept between 2 and 4) and the tags it may suggest. Nothing identifying is returned.
create function public.meal_planner_card_context() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  household uuid := public.current_household_id();
begin
  if household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'portions', least(4, greatest(2, (select count(*) from public.household_members m where m.household_id = household)))::int,
    'tags', coalesce((select jsonb_agg(jsonb_build_object('slug', g.slug, 'name', g.name, 'diet', g.diet) order by g.tag_group, g.position, g.slug)
      from public.meal_planner_tags g where g.retired_at is null), '[]'::jsonb));
end
$$;

revoke execute on function public.meal_planner_card_context() from public, anon, authenticated;
grant execute on function public.meal_planner_card_context() to authenticated;

-- Admin menu: the whole tag list, including retired tags, and how many live recipes use each.
create function public.platform_recipe_tags()
returns table (slug text, name text, tag_group text, diet text, "position" smallint, retired_at timestamptz, recipes integer)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  return query
    select g.slug, g.name, g.tag_group, g.diet, g.position, g.retired_at,
      (select count(*)::int from public.meal_planner_recipes r where r.deleted_at is null and g.slug = any(r.tags))
    from public.meal_planner_tags g
    order by g.tag_group, g.position, g.slug;
end
$$;

revoke execute on function public.platform_recipe_tags() from public, anon, authenticated;
grant execute on function public.platform_recipe_tags() to authenticated;

-- Adds a tag at the end of its group and returns its slug, which never changes afterwards.
create function public.platform_add_recipe_tag(p_name text, p_group text, p_diet text default null) returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  new_slug text := btrim(regexp_replace(lower(clean), '[^a-z0-9]+', '-', 'g'), '-');
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  if new_slug !~ '^[a-z]' or length(clean) > 40 or p_group is null
    or p_group not in ('dish', 'protein', 'seafood', 'method') or (p_diet is not null and p_diet not in ('meat', 'fish', 'vegetarian')) then
    raise exception 'Give a tag name that starts with a letter, a group and an optional diet' using errcode = '22023';
  end if;
  if exists (select 1 from public.meal_planner_tags g where g.slug = left(new_slug, 40) or lower(g.name) = lower(clean)) then
    raise exception 'That tag already exists' using errcode = 'MP004';
  end if;
  insert into public.meal_planner_tags (slug, name, tag_group, diet, position)
  select left(new_slug, 40), clean, p_group, p_diet,
    coalesce((select max(g.position) from public.meal_planner_tags g where g.tag_group = p_group), 0) + 1;
  perform public.platform_audit('recipe_tag_added', null, null,
    jsonb_build_object('tag', left(new_slug, 40), 'name', clean, 'group', p_group, 'diet', p_diet));
  return left(new_slug, 40);
end
$$;

revoke execute on function public.platform_add_recipe_tag(text, text, text) from public, anon, authenticated;
grant execute on function public.platform_add_recipe_tag(text, text, text) to authenticated;

create function public.platform_rename_recipe_tag(p_slug text, p_name text) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  previous text;
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  if clean = '' or length(clean) > 40 then
    raise exception 'Give a tag name of up to 40 characters' using errcode = '22023';
  end if;
  if exists (select 1 from public.meal_planner_tags g where lower(g.name) = lower(clean) and g.slug <> p_slug) then
    raise exception 'That tag already exists' using errcode = 'MP004';
  end if;
  select g.name into previous from public.meal_planner_tags g where g.slug = p_slug for update;
  if not found then
    raise exception 'That tag no longer exists' using errcode = 'MP001';
  end if;
  update public.meal_planner_tags set name = clean where slug = p_slug;
  perform public.platform_audit('recipe_tag_renamed', null, null, jsonb_build_object('tag', p_slug, 'from', previous, 'to', clean));
end
$$;

revoke execute on function public.platform_rename_recipe_tag(text, text) from public, anon, authenticated;
grant execute on function public.platform_rename_recipe_tag(text, text) to authenticated;

-- Retiring hides a tag from pickers, filters and card suggestions; recipes keep it until they're next edited.
create function public.platform_set_recipe_tag_retired(p_slug text, p_retired boolean) returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.platform_is_admin() then
    raise exception 'Platform admin access is required' using errcode = '42501';
  end if;
  update public.meal_planner_tags
  set retired_at = case when coalesce(p_retired, false) then coalesce(retired_at, now()) end
  where slug = p_slug;
  if not found then
    raise exception 'That tag no longer exists' using errcode = 'MP001';
  end if;
  perform public.platform_audit(case when p_retired then 'recipe_tag_retired' else 'recipe_tag_restored' end, null, null,
    jsonb_build_object('tag', p_slug));
end
$$;

revoke execute on function public.platform_set_recipe_tag_retired(text, boolean) from public, anon, authenticated;
grant execute on function public.platform_set_recipe_tag_retired(text, boolean) to authenticated;

-- As in 026, plus tags (an array of tag slugs) and oven_temperature (a number or null).
create or replace function public.platform_update_recipe(p_recipe uuid, p_details jsonb)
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
    or exists (select 1 from jsonb_object_keys(p_details) as k(key)
      where key not in ('title', 'servings', 'ingredients', 'steps', 'tags', 'oven_temperature'))
    or (p_details ? 'title' and jsonb_typeof(p_details->'title') is distinct from 'string')
    or (p_details ? 'servings' and jsonb_typeof(p_details->'servings') is distinct from 'number')
    or (p_details ? 'steps' and (jsonb_typeof(p_details->'steps') is distinct from 'array'
      or exists (select 1 from jsonb_array_elements(p_details->'steps') as s(value) where jsonb_typeof(value) <> 'string')))
    or (p_details ? 'tags' and (jsonb_typeof(p_details->'tags') is distinct from 'array'
      or exists (select 1 from jsonb_array_elements(p_details->'tags') as s(value) where jsonb_typeof(value) <> 'string')))
    or (p_details ? 'oven_temperature' and jsonb_typeof(p_details->'oven_temperature') not in ('number', 'null')) then
    raise exception 'Recipe details must be title, servings, ingredients, steps, tags and oven_temperature' using errcode = '22023';
  end if;
  update public.meal_planner_recipes
  set title = coalesce(p_details->>'title', title),
    servings = coalesce((p_details->>'servings')::smallint, servings),
    ingredients = coalesce(p_details->'ingredients', ingredients),
    steps = case when p_details ? 'steps'
      then array(select value from jsonb_array_elements_text(p_details->'steps') with ordinality as s(value, n) order by n)
      else steps end,
    tags = case when p_details ? 'tags'
      then array(select value from jsonb_array_elements_text(p_details->'tags') as s(value))
      else tags end,
    oven_temperature = case when p_details ? 'oven_temperature'
      then (p_details->>'oven_temperature')::smallint
      else oven_temperature end
  where id = p_recipe and deleted_at is null
  returning household_id, title into owner, recipe_title;
  if not found then
    raise exception 'This recipe is no longer available' using errcode = 'MP001';
  end if;
  perform public.platform_audit('recipe_updated', owner, null,
    jsonb_build_object('recipe', p_recipe, 'title', recipe_title, 'fields', (select jsonb_agg(key order by key) from jsonb_object_keys(p_details) as k(key))));
end
$$;

commit;
