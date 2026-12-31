begin;

create function public.meal_planner_valid_ingredients(ingredients jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select case when jsonb_typeof(ingredients) = 'array' then
    jsonb_array_length(ingredients) between 1 and 100 and not exists (
      select 1 from jsonb_array_elements(ingredients) as entry(value)
      where jsonb_typeof(value) is distinct from 'object'
        or jsonb_typeof(value->'name') is distinct from 'string'
        or (value->>'name') !~ '[^[:space:]]'
        or char_length(value->>'name') > 100
        or jsonb_typeof(value->'quantity') is distinct from 'string'
        or char_length(value->>'quantity') > 24
        or jsonb_typeof(value->'variant') is distinct from 'string'
        or char_length(value->>'variant') > 80
    )
  else false end
$$;

create function public.meal_planner_valid_steps(steps text[]) returns boolean
language sql immutable set search_path = ''
as $$
  select array_ndims(steps) = 1 and cardinality(steps) between 1 and 100 and not exists (
    select 1 from unnest(steps) as entry(value)
    where value is null or value !~ '[^[:space:]]' or char_length(value) > 4000
  )
$$;

create table public.meal_planner_recipes (
  id uuid primary key default gen_random_uuid(),
  title text not null check (title ~ '[^[:space:]]' and char_length(title) <= 120),
  servings smallint not null check (servings between 1 and 999),
  ingredients jsonb not null check (public.meal_planner_valid_ingredients(ingredients)),
  steps text[] not null check (public.meal_planner_valid_steps(steps) is true)
);

alter table public.meal_planner_recipes enable row level security;
revoke all on public.meal_planner_recipes from public, anon, authenticated;
grant select, insert, update, delete on public.meal_planner_recipes to authenticated;

create policy meal_planner_household on public.meal_planner_recipes
  to authenticated using ((select public.household_is_member()))
  with check ((select public.household_is_member()));

commit;
