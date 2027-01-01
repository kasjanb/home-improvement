begin;

alter table public.shopping_trips add column household_id uuid references public.households(id);
alter table public.shopping_items add column household_id uuid references public.households(id);

do $$
declare
  trip_count bigint := (select count(*) from public.shopping_trips);
  item_count bigint := (select count(*) from public.shopping_items);
begin
  update public.shopping_trips set household_id = '00000000-0000-4000-8000-000000000001'
    where household_id is null;
  update public.shopping_items set household_id = '00000000-0000-4000-8000-000000000001'
    where household_id is null;
  if trip_count <> (select count(*) from public.shopping_trips)
    or item_count <> (select count(*) from public.shopping_items)
    or exists (select 1 from public.shopping_trips where household_id is null)
    or exists (select 1 from public.shopping_items where household_id is null)
  then
    raise exception 'Backfilling the shopping list into "Our home" failed';
  end if;
end
$$;

-- The trip default keeps the legacy spending RPC's logged-shop insert working until T2b.
alter table public.shopping_trips
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add unique (household_id, id);
alter table public.shopping_items
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add unique (household_id, id),
  drop constraint shopping_items_trip_id_fkey,
  add foreign key (household_id, trip_id) references public.shopping_trips(household_id, id);

drop index public.shopping_one_active_trip;
create unique index shopping_one_active_trip
  on public.shopping_trips (household_id) where completed_at is null;

alter policy shopping_household_trips on public.shopping_trips
  using (household_id = (select public.current_household_id()));
alter policy shopping_household_items on public.shopping_items
  using (household_id = (select public.current_household_id()) and removed_at is null);

create function public.household_seed_shopping_list(p_household uuid) returns void
language sql set search_path = ''
as $$
  insert into public.shopping_trips (household_id) values (p_household)
    on conflict (household_id) where completed_at is null do nothing;
$$;
revoke execute on function public.household_seed_shopping_list(uuid) from public, anon, authenticated;
select public.household_seed_shopping_list('00000000-0000-4000-8000-000000000001');

create or replace function public.shopping_lock_trip(p_trip uuid) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
begin
  if v_household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  -- Writes and finish serialize on the same active-trip row.
  perform 1 from public.shopping_trips
    where household_id = v_household and id = p_trip and completed_at is null for update;
  if not found then
    raise exception 'This trip has already been closed' using errcode = 'SL001';
  end if;
end
$$;

create or replace function public.shopping_save_item(
  p_trip uuid, p_item uuid, p_name text, p_quantity text, p_variant text, p_category text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
begin
  perform public.shopping_lock_trip(p_trip);
  if p_item is null then
    insert into public.shopping_items (household_id, trip_id, name, quantity, variant, category)
    values (v_household, p_trip, btrim(p_name), btrim(p_quantity), btrim(p_variant), p_category);
  else
    update public.shopping_items set name = btrim(p_name), quantity = btrim(p_quantity),
      variant = btrim(p_variant), category = p_category
    where household_id = v_household and id = p_item and trip_id = p_trip and removed_at is null;
    if not found then
      raise exception 'This item is no longer available' using errcode = 'SL003';
    end if;
  end if;
end
$$;

create or replace function public.shopping_set_checked(p_trip uuid, p_item uuid, p_checked boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
begin
  perform public.shopping_lock_trip(p_trip);
  update public.shopping_items set checked = p_checked
    where household_id = v_household and id = p_item and trip_id = p_trip and removed_at is null;
  if not found then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;
end
$$;

create or replace function public.shopping_remove_item(p_trip uuid, p_item uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
begin
  perform public.shopping_lock_trip(p_trip);
  update public.shopping_items set removed_at = clock_timestamp()
    where household_id = v_household and id = p_item and trip_id = p_trip and removed_at is null;
  if found then
    -- Signal removal through the visible trip because the removed row no longer passes RLS.
    update public.shopping_trips set items_revision = items_revision + 1
      where household_id = v_household and id = p_trip;
  elsif not exists (
    select 1 from public.shopping_items where household_id = v_household and id = p_item and trip_id = p_trip
  ) then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;
end
$$;

-- The two-argument overload still delegates here with carry-over disabled.
create or replace function public.shopping_finish(p_trip uuid, p_confirm_unchecked boolean, p_carry_over boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
  next_trip uuid;
begin
  perform public.shopping_lock_trip(p_trip);
  if not exists (
    select 1 from public.shopping_items
    where household_id = v_household and trip_id = p_trip and removed_at is null
  ) then
    raise exception 'An empty list cannot be finished' using errcode = 'SL004';
  end if;
  if p_confirm_unchecked is not true and p_carry_over is not true and exists (
    select 1 from public.shopping_items
    where household_id = v_household and trip_id = p_trip and removed_at is null and not checked
  ) then
    raise exception 'Some items are still unchecked' using errcode = 'SL002';
  end if;
  update public.shopping_trips set completed_at = clock_timestamp()
    where household_id = v_household and id = p_trip;
  insert into public.shopping_trips (household_id) values (v_household) returning id into next_trip;
  if p_carry_over is true then
    insert into public.shopping_items (household_id, trip_id, name, quantity, variant, category, carry_count, created_at)
    select v_household, next_trip, i.name, i.quantity, i.variant, i.category, i.carry_count + 1,
      now() + make_interval(secs => (row_number() over (order by i.created_at, i.id)) / 1000000.0)
    from public.shopping_items i
    where i.household_id = v_household and i.trip_id = p_trip and i.removed_at is null and not i.checked;
  end if;
end
$$;

create or replace function public.shopping_lock_past_trip(p_trip uuid) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
begin
  if v_household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  perform 1 from public.shopping_spend s where s.trip_id = p_trip and exists (
    select 1 from public.shopping_trips t
    where t.household_id = v_household and t.id = s.trip_id and t.completed_at is not null and not t.logged
  ) for update;
  perform 1 from public.shopping_trips
    where household_id = v_household and id = p_trip and completed_at is not null and not logged for update;
  if not found then
    raise exception 'Only items on finished trips can be changed here' using errcode = 'SL009';
  end if;
end
$$;

create or replace function public.shopping_edit_past_item(
  p_trip uuid, p_item uuid, p_name text, p_quantity text, p_variant text, p_category text, p_checked boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
  v_product uuid;
begin
  perform public.shopping_lock_past_trip(p_trip);
  if p_name is null or char_length(btrim(p_name)) not between 1 and 100 then
    raise exception 'Enter a name of up to 100 characters' using errcode = 'SL007';
  end if;
  if p_checked is null then
    raise exception 'Choose bought or not bought' using errcode = 'SL007';
  end if;
  if not p_checked and exists (
    select 1 from public.shopping_purchases where trip_id = p_trip and item_id = p_item
  ) then
    raise exception 'This item has a price from the receipt, so it was bought. Remove its price in Edit spending first, or remove the item.'
      using errcode = 'SL009';
  end if;
  update public.shopping_items set name = btrim(p_name), quantity = btrim(coalesce(p_quantity, '')),
    variant = btrim(coalesce(p_variant, '')), category = p_category, checked = p_checked
  where household_id = v_household and id = p_item and trip_id = p_trip and removed_at is null;
  if not found then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;

  -- The locked trip scopes these legacy spending rows by trip ID until T2b.
  if exists (select 1 from public.shopping_purchases where trip_id = p_trip and item_id = p_item) then
    insert into public.shopping_products (name, variant, category)
      values (btrim(p_name), btrim(coalesce(p_variant, '')), p_category)
      on conflict ((public.shopping_key(name)), (public.shopping_key(variant))) do nothing;
    select id into v_product from public.shopping_products
      where public.shopping_key(name) = public.shopping_key(btrim(p_name))
        and public.shopping_key(variant) = public.shopping_key(btrim(coalesce(p_variant, '')));
    update public.shopping_purchases set label = btrim(p_name), variant = btrim(coalesce(p_variant, '')),
      category = p_category, product_id = v_product
    where trip_id = p_trip and item_id = p_item;
    update public.shopping_spend set revision = revision + 1, updated_at = clock_timestamp(), updated_by = auth.uid()
      where trip_id = p_trip;
    update public.shopping_trips set spend_revision = spend_revision + 1
      where household_id = v_household and id = p_trip;
  end if;
end
$$;

create or replace function public.shopping_remove_past_item(p_trip uuid, p_item uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
begin
  perform public.shopping_lock_past_trip(p_trip);
  update public.shopping_items set removed_at = clock_timestamp()
    where household_id = v_household and id = p_item and trip_id = p_trip and removed_at is null;
  if not found then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;
  -- A price already recorded stays on the trip as an extra, so totals don't change.
  if exists (select 1 from public.shopping_purchases where trip_id = p_trip and item_id = p_item) then
    update public.shopping_purchases set item_id = null where trip_id = p_trip and item_id = p_item;
    update public.shopping_spend set revision = revision + 1, updated_at = clock_timestamp(), updated_by = auth.uid()
      where trip_id = p_trip;
    update public.shopping_trips set spend_revision = spend_revision + 1
      where household_id = v_household and id = p_trip;
  end if;
end
$$;

create or replace function public.shopping_snapshot() returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with household as (select public.current_household_id() as id)
  select jsonb_build_object(
    'member', household.id is not null,
    'householdId', household.id,
    'tripId', (select t.id from public.shopping_trips t where t.household_id = household.id and t.completed_at is null),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) - 'household_id' order by i.created_at, i.id)
      from public.shopping_items i join public.shopping_trips t on (i.household_id, i.trip_id) = (t.household_id, t.id)
      where t.household_id = household.id and t.completed_at is null
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.completed_at desc, h.id)
      from (
        select t.id, t.completed_at, count(i.id) as total,
          count(i.id) filter (where i.checked) as bought
        from public.shopping_trips t left join public.shopping_items i
          on (i.household_id, i.trip_id) = (t.household_id, t.id)
        where t.household_id = household.id and t.completed_at is not null
        group by t.id
      ) h
    ), '[]'::jsonb),
    'suggestions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', s.name, 'variant', s.variant, 'quantity', s.quantity, 'category', s.category
      ) order by s.frequency desc, s.completed_at desc, s.id)
      from (
        select * from (
          select i.id, i.name, i.variant, i.quantity, i.category, t.completed_at,
            count(*) over product as frequency,
            row_number() over (product order by t.completed_at desc, i.created_at desc, i.id) as latest
          from public.shopping_items i join public.shopping_trips t on (i.household_id, i.trip_id) = (t.household_id, t.id)
          where t.household_id = household.id and t.completed_at is not null and i.removed_at is null and i.carry_count = 0
          window product as (partition by public.shopping_key(i.name), public.shopping_key(i.variant))
        ) ranked
        where latest = 1
        order by frequency desc, completed_at desc, id
        limit 150
      ) s
    ), '[]'::jsonb)
  )
  from household
$$;

commit;
