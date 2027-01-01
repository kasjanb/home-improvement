-- Multiple households, T2b: Shopping List Pal spending.
-- Stores, products, trip spending, purchases, receipt names and receipt imports move into "Our home" and
-- become private to each household. Store and product names are unique per household, composite foreign keys
-- stop a row pointing at another household's trip, store, product or item, and the spending, receipt and
-- report RPCs look up client-supplied trip and import IDs within the caller's household only.
-- Scan reservations also check the whole-app daily caps in platform_settings and the household's scan switch.
-- New households start with no stores; "Our home" keeps its own.
begin;

alter table public.shopping_stores add column household_id uuid references public.households(id);
alter table public.shopping_products add column household_id uuid references public.households(id);
alter table public.shopping_spend add column household_id uuid references public.households(id);
alter table public.shopping_purchases add column household_id uuid references public.households(id);
alter table public.shopping_receipt_aliases add column household_id uuid references public.households(id);
alter table public.shopping_receipt_imports add column household_id uuid references public.households(id);

do $$
declare
  tables constant text[] := array['shopping_stores', 'shopping_products', 'shopping_spend', 'shopping_purchases',
    'shopping_receipt_aliases', 'shopping_receipt_imports'];
  t text;
  before_count bigint;
  after_count bigint;
  missing bigint;
begin
  foreach t in array tables loop
    execute format('select count(*) from public.%I', t) into before_count;
    execute format('update public.%I set household_id = %L where household_id is null', t,
      '00000000-0000-4000-8000-000000000001');
    execute format('select count(*), count(*) filter (where household_id is null) from public.%I', t)
      into after_count, missing;
    if before_count <> after_count or missing <> 0 then
      raise exception 'Backfilling % into "Our home" failed', t;
    end if;
  end loop;
end
$$;

alter table public.shopping_stores
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add unique (household_id, id);
drop index public.shopping_stores_name;
create unique index shopping_stores_name on public.shopping_stores (household_id, lower(btrim(name)));

alter table public.shopping_products
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add unique (household_id, id);
drop index public.shopping_products_identity;
create unique index shopping_products_identity
  on public.shopping_products (household_id, public.shopping_key(name), public.shopping_key(variant));

alter table public.shopping_purchases
  drop constraint shopping_purchases_trip_id_fkey,
  drop constraint shopping_purchases_item_id_fkey,
  drop constraint shopping_purchases_product_id_fkey;
alter table public.shopping_receipt_aliases
  drop constraint shopping_receipt_aliases_store_id_fkey,
  drop constraint shopping_receipt_aliases_product_id_fkey;

alter table public.shopping_spend
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add unique (household_id, trip_id),
  drop constraint shopping_spend_trip_id_fkey,
  drop constraint shopping_spend_store_id_fkey,
  add foreign key (household_id, trip_id) references public.shopping_trips(household_id, id),
  add foreign key (household_id, store_id) references public.shopping_stores(household_id, id);
create index shopping_spend_household on public.shopping_spend (household_id, purchased_on);

alter table public.shopping_purchases
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add foreign key (household_id, trip_id) references public.shopping_spend(household_id, trip_id) on delete cascade,
  -- item_id is null for extras and for removed items whose price stays on the trip.
  add foreign key (household_id, item_id) references public.shopping_items(household_id, id),
  add foreign key (household_id, product_id) references public.shopping_products(household_id, id);
create index shopping_purchases_household on public.shopping_purchases (household_id, product_id);

alter table public.shopping_receipt_aliases
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add foreign key (household_id, store_id) references public.shopping_stores(household_id, id),
  add foreign key (household_id, product_id) references public.shopping_products(household_id, id);

-- The trip may not exist yet when a logged shop's import row is written, so it has no trip foreign key;
-- shopping_save_receipt checks the household instead.
alter table public.shopping_receipt_imports
  alter column household_id set not null,
  alter column household_id set default public.current_household_id();
create index shopping_receipt_imports_household on public.shopping_receipt_imports (household_id);

alter policy shopping_household_stores on public.shopping_stores
  using (household_id = (select public.current_household_id()));
alter policy shopping_household_products on public.shopping_products
  using (household_id = (select public.current_household_id()));
alter policy shopping_household_spend on public.shopping_spend
  using (household_id = (select public.current_household_id()));
alter policy shopping_household_purchases on public.shopping_purchases
  using (household_id = (select public.current_household_id()));
alter policy shopping_household_receipt_aliases on public.shopping_receipt_aliases
  using (household_id = (select public.current_household_id()));
-- Clients still have no privileges on imports; the policy only documents the scope for the catalogue guard.
create policy shopping_household_receipt_imports on public.shopping_receipt_imports
  for select to authenticated using (household_id = (select public.current_household_id()));

create or replace function public.shopping_lock_spend(p_trip uuid, p_revision integer) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
  v_current integer;
begin
  if v_household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  -- Another household's trip looks exactly like a missing one.
  perform 1 from public.shopping_trips
    where household_id = v_household and id = p_trip and completed_at is not null for update;
  if not found then
    raise exception 'Spending can only be recorded for a finished trip' using errcode = 'SL006';
  end if;
  select revision into v_current from public.shopping_spend where household_id = v_household and trip_id = p_trip;
  if coalesce(v_current, 0) <> p_revision then
    raise exception 'This spending was changed on another device' using errcode = 'SL005';
  end if;
  return v_current;
end
$$;

create or replace function public.shopping_save_spend(
  p_trip uuid, p_revision integer, p_log boolean, p_store text, p_purchased_on date,
  p_paid_pence integer, p_adjust_pence integer, p_complete boolean, p_lines jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
  v_current integer;
  v_store uuid;
  v_line jsonb;
  v_item public.shopping_items;
  v_label text;
  v_variant text;
  v_category text;
  v_product uuid;
  v_position integer := 0;
begin
  if v_household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  if p_log then
    -- The client supplies the new trip ID so a retried log can't create a second shop. An ID already used by
    -- another household is left alone, and shopping_lock_spend then rejects it as not found.
    insert into public.shopping_trips (household_id, id, opened_at, completed_at, logged)
      values (v_household, p_trip, clock_timestamp(), clock_timestamp(), true)
      on conflict (id) do nothing;
  end if;
  v_current := public.shopping_lock_spend(p_trip, p_revision);
  if p_store is null or char_length(btrim(p_store)) not between 1 and 60 then
    raise exception 'Choose a store' using errcode = 'SL007';
  end if;
  if p_purchased_on is null or p_purchased_on not between date '2000-01-01'
    and (now() at time zone 'Europe/London')::date + 1 then
    raise exception 'Enter the receipt date' using errcode = 'SL007';
  end if;
  if jsonb_typeof(coalesce(p_lines, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) > 300 then
    raise exception 'Too many item prices' using errcode = 'SL007';
  end if;
  if p_paid_pence is null and jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
    raise exception 'Enter the total paid or at least one price' using errcode = 'SL007';
  end if;

  insert into public.shopping_stores (household_id, name) values (v_household, btrim(p_store))
    on conflict (household_id, (lower(btrim(name)))) do nothing;
  select id into v_store from public.shopping_stores
    where household_id = v_household and lower(btrim(name)) = lower(btrim(p_store));

  if v_current is null then
    insert into public.shopping_spend (household_id, trip_id, store_id, purchased_on, paid_pence, adjust_pence,
      itemised_complete, updated_by)
    values (v_household, p_trip, v_store, p_purchased_on, p_paid_pence, coalesce(p_adjust_pence, 0),
      coalesce(p_complete, false), auth.uid());
  else
    update public.shopping_spend set store_id = v_store, purchased_on = p_purchased_on,
      paid_pence = p_paid_pence, adjust_pence = coalesce(p_adjust_pence, 0),
      itemised_complete = coalesce(p_complete, false), revision = revision + 1,
      updated_at = clock_timestamp(), updated_by = auth.uid()
    where household_id = v_household and trip_id = p_trip;
  end if;

  delete from public.shopping_purchases where household_id = v_household and trip_id = p_trip;
  for v_line in select value from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    v_position := v_position + 1;
    if nullif(v_line->>'item_id', '') is not null then
      select * into v_item from public.shopping_items
        where household_id = v_household and id = (v_line->>'item_id')::uuid and trip_id = p_trip
          and removed_at is null;
      if not found then
        raise exception 'This item is no longer available' using errcode = 'SL003';
      end if;
      v_label := v_item.name;
      v_variant := v_item.variant;
      v_category := v_item.category;
    else
      v_label := btrim(coalesce(v_line->>'label', ''));
      v_variant := btrim(coalesce(v_line->>'variant', ''));
      v_category := coalesce(v_line->>'category', 'other');
    end if;
    insert into public.shopping_products (household_id, name, variant, category)
      values (v_household, btrim(v_label), btrim(v_variant), v_category)
      on conflict (household_id, (public.shopping_key(name)), (public.shopping_key(variant))) do nothing;
    select id into v_product from public.shopping_products
      where household_id = v_household
        and public.shopping_key(name) = public.shopping_key(v_label)
        and public.shopping_key(variant) = public.shopping_key(v_variant);
    insert into public.shopping_purchases (household_id, trip_id, item_id, product_id, position, label, variant,
      category, amount_pence, quantity, unit, saving_pence)
    values (v_household, p_trip, nullif(v_line->>'item_id', '')::uuid, v_product, v_position, btrim(v_label),
      btrim(v_variant), v_category, (v_line->>'amount_pence')::integer,
      coalesce((v_line->>'quantity')::numeric, 1), coalesce(v_line->>'unit', 'each'),
      coalesce((v_line->>'saving_pence')::integer, 0));
  end loop;

  update public.shopping_trips set spend_revision = spend_revision + 1
    where household_id = v_household and id = p_trip;
  return coalesce(v_current, 0) + 1;
end
$$;

create or replace function public.shopping_delete_spend(p_trip uuid, p_revision integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
begin
  perform public.shopping_lock_spend(p_trip, p_revision);
  delete from public.shopping_purchases where household_id = v_household and trip_id = p_trip;
  delete from public.shopping_spend where household_id = v_household and trip_id = p_trip;
  update public.shopping_trips set spend_revision = spend_revision + 1
    where household_id = v_household and id = p_trip;
  -- A logged shop exists only for its spending, so remove the empty trip too.
  delete from public.shopping_trips where household_id = v_household and id = p_trip and logged
    and not exists (select 1 from public.shopping_items where household_id = v_household and trip_id = p_trip);
end
$$;

create or replace function public.shopping_spending(p_today date default null) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with household as (
    select public.current_household_id() as id
  ), today as (
    select coalesce(p_today, (now() at time zone 'Europe/London')::date) as d
  ), lines as (
    select p.trip_id, sum(p.amount_pence)::bigint as lines_pence, count(*) as line_count
    from public.shopping_purchases p where p.household_id = (select id from household) group by p.trip_id
  ), trips as (
    select t.id, t.logged, t.completed_at, s.purchased_on, st.name as store, s.paid_pence,
      s.adjust_pence, s.itemised_complete, s.revision, s.updated_at,
      coalesce(l.lines_pence, 0) as lines_pence, coalesce(l.line_count, 0) as line_count,
      coalesce(s.purchased_on, (t.completed_at at time zone 'Europe/London')::date) as day,
      case when s.paid_pence is not null then s.paid_pence::bigint
        when s.itemised_complete then coalesce(l.lines_pence, 0) + s.adjust_pence end as counted_pence
    from public.shopping_trips t
    left join public.shopping_spend s on (s.household_id, s.trip_id) = (t.household_id, t.id)
    left join public.shopping_stores st on (st.household_id, st.id) = (s.household_id, s.store_id)
    left join lines l on l.trip_id = t.id
    where t.household_id = (select id from household) and t.completed_at is not null
  ), periods as (
    select 'week' as name, date_trunc('week', d)::date as first_day,
      (date_trunc('week', d) + interval '6 days')::date as last_day from today
    union all
    select 'month', date_trunc('month', d)::date,
      (date_trunc('month', d) + interval '1 month - 1 day')::date from today
  ), totals as (
    select p.name, jsonb_build_object(
      'from', p.first_day, 'to', p.last_day,
      'spent_pence', coalesce(sum(t.counted_pence), 0),
      'counted', count(t.id) filter (where t.counted_pence is not null),
      'partial', count(t.id) filter (where t.counted_pence is null and t.line_count > 0),
      'partial_pence', coalesce(sum(t.lines_pence) filter (where t.counted_pence is null and t.line_count > 0), 0),
      'unrecorded', count(t.id) filter (where t.counted_pence is null and t.line_count = 0)
    ) as summary
    from periods p left join trips t on t.day between p.first_day and p.last_day
    group by p.name, p.first_day, p.last_day
  )
  select jsonb_build_object(
    'today', (select d from today),
    'week', (select summary from totals where name = 'week'),
    'month', (select summary from totals where name = 'month'),
    'trips', coalesce((
      select jsonb_agg(jsonb_build_object(
        'trip_id', id, 'logged', logged, 'store', store, 'purchased_on', purchased_on,
        'paid_pence', paid_pence, 'adjust_pence', adjust_pence, 'complete', itemised_complete,
        'revision', revision, 'lines_pence', lines_pence, 'line_count', line_count,
        'counted_pence', counted_pence) order by day desc, completed_at desc)
      from trips where revision is not null
    ), '[]'::jsonb),
    'stores', coalesce((
      select jsonb_agg(name order by used desc nulls last, created_at, name)
      from (
        select st.name, st.created_at, max(s.updated_at) as used
        from public.shopping_stores st
        left join public.shopping_spend s on (s.household_id, s.store_id) = (st.household_id, st.id)
        where st.household_id = (select id from household)
        group by st.id
      ) ranked
    ), '[]'::jsonb),
    'last_store', (select store from trips where revision is not null order by updated_at desc limit 1)
  )
$$;

create or replace function public.shopping_price_observations() returns table (
  trip_id uuid, product_id uuid, store text, unit text, purchased_on date, completed_at timestamptz,
  amount_pence bigint, quantity numeric, saving_pence bigint, unit_pence numeric,
  previous_unit_pence numeric, previous_on date
)
language sql stable security invoker set search_path = ''
as $$
  with observed as (
    select p.trip_id, p.product_id, st.name as store, p.unit, s.purchased_on, t.completed_at,
      sum(p.amount_pence)::bigint as amount_pence, sum(p.quantity) as quantity,
      sum(p.saving_pence)::bigint as saving_pence,
      round(sum(p.amount_pence) / sum(p.quantity), 2) as unit_pence
    from public.shopping_purchases p
    join public.shopping_spend s on (s.household_id, s.trip_id) = (p.household_id, p.trip_id)
    join public.shopping_stores st on (st.household_id, st.id) = (s.household_id, s.store_id)
    join public.shopping_trips t on (t.household_id, t.id) = (p.household_id, p.trip_id)
    where p.household_id = (select public.current_household_id())
    group by p.trip_id, p.product_id, st.name, p.unit, s.purchased_on, t.completed_at
  )
  -- Comparable means the same exact product, at the same store, sold by the same unit.
  select o.*, lag(o.unit_pence) over w, lag(o.purchased_on) over w
  from observed o
  window w as (partition by o.product_id, o.store, o.unit order by o.purchased_on, o.completed_at, o.trip_id)
$$;

create or replace function public.shopping_trip_totals() returns table (
  trip_id uuid, store text, day date, counted_pence bigint, lines_pence bigint, line_count bigint
)
language sql stable security invoker set search_path = ''
as $$
  select t.id, st.name,
    coalesce(s.purchased_on, (t.completed_at at time zone 'Europe/London')::date),
    case when s.paid_pence is not null then s.paid_pence::bigint
      when s.itemised_complete then coalesce(l.lines_pence, 0) + s.adjust_pence end,
    coalesce(l.lines_pence, 0), coalesce(l.line_count, 0)
  from public.shopping_trips t
  left join public.shopping_spend s on (s.household_id, s.trip_id) = (t.household_id, t.id)
  left join public.shopping_stores st on (st.household_id, st.id) = (s.household_id, s.store_id)
  left join (
    select p.household_id, p.trip_id, sum(p.amount_pence)::bigint as lines_pence, count(*) as line_count
    from public.shopping_purchases p group by p.household_id, p.trip_id
  ) l on (l.household_id, l.trip_id) = (t.household_id, t.id)
  where t.household_id = (select public.current_household_id()) and t.completed_at is not null
$$;

create or replace function public.shopping_trip_spend(p_trip uuid) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'item_id', p.item_id, 'product_id', p.product_id, 'label', p.label, 'variant', p.variant,
        'category', p.category, 'amount_pence', p.amount_pence, 'quantity', p.quantity,
        'unit', p.unit, 'saving_pence', p.saving_pence, 'unit_pence', o.unit_pence,
        'previous_unit_pence', o.previous_unit_pence, 'previous_on', o.previous_on) order by p.position)
      from public.shopping_purchases p
      left join public.shopping_price_observations() o
        on o.trip_id = p.trip_id and o.product_id = p.product_id and o.unit = p.unit
      where p.household_id = (select public.current_household_id()) and p.trip_id = p_trip
    ), '[]'::jsonb)
  )
$$;

create or replace function public.shopping_product_prices(p_product uuid) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'product', (select jsonb_build_object('id', id, 'name', name, 'variant', variant, 'category', category)
      from public.shopping_products
      where household_id = (select public.current_household_id()) and id = p_product),
    'prices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'trip_id', trip_id, 'store', store, 'unit', unit, 'purchased_on', purchased_on,
        'amount_pence', amount_pence, 'quantity', quantity, 'saving_pence', saving_pence,
        'unit_pence', unit_pence, 'previous_unit_pence', previous_unit_pence, 'previous_on', previous_on)
        order by purchased_on desc, completed_at desc)
      from public.shopping_price_observations() where product_id = p_product
    ), '[]'::jsonb)
  )
$$;

create or replace function public.shopping_report(p_from date, p_to date) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with trips as (
    select * from public.shopping_trip_totals() where day between p_from and p_to
  ), counted as (
    select * from trips where counted_pence is not null
  ), categories as (
    select p.category, sum(p.amount_pence)::bigint as spent_pence
    from public.shopping_purchases p join counted c on c.trip_id = p.trip_id
    where p.household_id = (select public.current_household_id())
    group by p.category
  ), months as (
    select generate_series(date_trunc('month', p_to) - interval '5 months', date_trunc('month', p_to), interval '1 month')::date as first_day
  ), products as (
    select o.product_id, count(distinct o.trip_id) as trips
    from public.shopping_price_observations() o
    where o.purchased_on between p_from and p_to
    group by o.product_id
    order by trips desc, max(o.purchased_on) desc
    limit 12
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'total', (select jsonb_build_object(
      'spent_pence', coalesce(sum(counted_pence), 0),
      'counted', count(*) filter (where counted_pence is not null),
      'partial', count(*) filter (where counted_pence is null and line_count > 0),
      'partial_pence', coalesce(sum(lines_pence) filter (where counted_pence is null and line_count > 0), 0),
      'unrecorded', count(*) filter (where counted_pence is null and line_count = 0),
      'itemised_pence', coalesce(sum(lines_pence) filter (where counted_pence is not null), 0)
    ) from trips),
    'stores', coalesce((
      select jsonb_agg(jsonb_build_object('store', store, 'spent_pence', spent_pence, 'trips', trips)
        order by spent_pence desc, store)
      from (select store, sum(counted_pence)::bigint as spent_pence, count(*) as trips from counted group by store) s
    ), '[]'::jsonb),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('category', category, 'spent_pence', spent_pence)
        order by spent_pence desc, category)
      from categories
    ), '[]'::jsonb),
    'months', (
      select jsonb_agg(jsonb_build_object('month', m.first_day,
        'spent_pence', coalesce((select sum(t.counted_pence) from public.shopping_trip_totals() t
          where t.day >= m.first_day and t.day < (m.first_day + interval '1 month')::date), 0),
        'trips', (select count(*) from public.shopping_trip_totals() t
          where t.counted_pence is not null and t.day >= m.first_day and t.day < (m.first_day + interval '1 month')::date))
        order by m.first_day)
      from months m
    ),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', p.product_id, 'name', pr.name, 'variant', pr.variant, 'category', pr.category,
        'trips', p.trips, 'latest', (
          select jsonb_build_object('store', o.store, 'unit', o.unit, 'purchased_on', o.purchased_on,
            'unit_pence', o.unit_pence, 'previous_unit_pence', o.previous_unit_pence, 'previous_on', o.previous_on)
          from public.shopping_price_observations() o where o.product_id = p.product_id
          order by o.purchased_on desc, o.completed_at desc limit 1)
      ) order by p.trips desc, pr.name)
      from products p join public.shopping_products pr
        on pr.household_id = (select public.current_household_id()) and pr.id = p.product_id
    ), '[]'::jsonb)
  )
$$;

create or replace function public.shopping_save_receipt(
  p_import uuid, p_trip uuid, p_revision integer, p_log boolean, p_store text, p_purchased_on date,
  p_paid_pence integer, p_adjust_pence integer, p_complete boolean, p_lines jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
  v_existing public.shopping_receipt_imports;
  v_revision integer;
  v_store uuid;
  v_line jsonb;
  v_position bigint;
  v_key text;
  v_product uuid;
begin
  if v_household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  if p_import is null then
    raise exception 'Missing receipt import ID' using errcode = 'SL007';
  end if;
  -- A concurrent retry waits here until the first save commits, then returns its result.
  insert into public.shopping_receipt_imports (id, household_id, trip_id, created_by)
    values (p_import, v_household, p_trip, auth.uid())
    on conflict (id) do nothing;
  if not found then
    select * into v_existing from public.shopping_receipt_imports where id = p_import;
    -- Another household's import gets the same answer as a different trip, and never its revision.
    if v_existing.household_id is distinct from v_household or v_existing.trip_id <> p_trip then
      raise exception 'This receipt was saved to a different trip' using errcode = 'SL007';
    end if;
    return v_existing.revision;
  end if;

  v_revision := public.shopping_save_spend(p_trip, p_revision, p_log, p_store, p_purchased_on,
    p_paid_pence, p_adjust_pence, p_complete, p_lines);
  update public.shopping_receipt_imports set revision = v_revision
    where household_id = v_household and id = p_import;

  select id into v_store from public.shopping_stores
    where household_id = v_household and lower(btrim(name)) = lower(btrim(p_store));
  for v_line, v_position in
    select value, ordinality from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality
  loop
    v_key := left(public.shopping_receipt_key(coalesce(v_line->>'receipt_label', '')), 100);
    continue when v_key = '';
    select product_id into v_product from public.shopping_purchases
      where household_id = v_household and trip_id = p_trip and position = v_position;
    continue when v_product is null;
    insert into public.shopping_receipt_aliases as alias (household_id, store_id, receipt_key, product_id)
      values (v_household, v_store, v_key, v_product)
      on conflict (store_id, receipt_key) do update set
        confirmed = case when alias.product_id = excluded.product_id then alias.confirmed + 1 else 1 end,
        product_id = excluded.product_id, updated_at = clock_timestamp()
      where alias.household_id = v_household and alias.store_id = excluded.store_id
        and alias.receipt_key = excluded.receipt_key;
  end loop;
  return v_revision;
end
$$;

create or replace function public.shopping_receipt_context(p_store text) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with household as (select public.current_household_id() as id)
  select jsonb_build_object(
    'aliases', coalesce((
      select jsonb_agg(jsonb_build_object('receipt_key', a.receipt_key, 'product_id', a.product_id,
        'name', p.name, 'variant', p.variant, 'category', p.category, 'confirmed', a.confirmed))
      from public.shopping_receipt_aliases a
      join public.shopping_stores s on (s.household_id, s.id) = (a.household_id, a.store_id)
      join public.shopping_products p on (p.household_id, p.id) = (a.household_id, a.product_id)
      where a.household_id = household.id and lower(btrim(s.name)) = lower(btrim(coalesce(p_store, '')))
    ), '[]'::jsonb),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'variant', variant, 'category', category)
        order by last_bought desc nulls last, name)
      from (
        select p.id, p.name, p.variant, p.category, max(s.purchased_on) as last_bought
        from public.shopping_products p
        left join public.shopping_purchases pu on (pu.household_id, pu.product_id) = (p.household_id, p.id)
        left join public.shopping_spend s on (s.household_id, s.trip_id) = (pu.household_id, pu.trip_id)
        where p.household_id = household.id
        group by p.id
        order by last_bought desc nulls last, p.name
        limit 500
      ) recent
    ), '[]'::jsonb)
  )
  from household
  where household.id is not null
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
  -- Same lock order as saving spending: spend row, then trip.
  perform 1 from public.shopping_spend s where s.household_id = v_household and s.trip_id = p_trip and exists (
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
    select 1 from public.shopping_purchases
    where household_id = v_household and trip_id = p_trip and item_id = p_item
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

  -- Keep a priced item's line and product (its price history) in step with its new name.
  if exists (
    select 1 from public.shopping_purchases
    where household_id = v_household and trip_id = p_trip and item_id = p_item
  ) then
    insert into public.shopping_products (household_id, name, variant, category)
      values (v_household, btrim(p_name), btrim(coalesce(p_variant, '')), p_category)
      on conflict (household_id, (public.shopping_key(name)), (public.shopping_key(variant))) do nothing;
    select id into v_product from public.shopping_products
      where household_id = v_household
        and public.shopping_key(name) = public.shopping_key(btrim(p_name))
        and public.shopping_key(variant) = public.shopping_key(btrim(coalesce(p_variant, '')));
    update public.shopping_purchases set label = btrim(p_name), variant = btrim(coalesce(p_variant, '')),
      category = p_category, product_id = v_product
    where household_id = v_household and trip_id = p_trip and item_id = p_item;
    update public.shopping_spend set revision = revision + 1, updated_at = clock_timestamp(), updated_by = auth.uid()
      where household_id = v_household and trip_id = p_trip;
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
  if exists (
    select 1 from public.shopping_purchases
    where household_id = v_household and trip_id = p_trip and item_id = p_item
  ) then
    update public.shopping_purchases set item_id = null
      where household_id = v_household and trip_id = p_trip and item_id = p_item;
    update public.shopping_spend set revision = revision + 1, updated_at = clock_timestamp(), updated_by = auth.uid()
      where household_id = v_household and trip_id = p_trip;
    update public.shopping_trips set spend_revision = spend_revision + 1
      where household_id = v_household and id = p_trip;
  end if;
end
$$;

-- Each person still has 20 receipt and 50 card scans a day. On top of that, the household's scan switch
-- (households.scans_enabled) and the whole-app daily caps (platform_settings) protect the Gemini bill.
-- Failed reads are still refunded by shopping_scan_refund, which also frees room under the whole-app cap.
create or replace function public.shopping_scan_reserve(p_kind text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household_id();
  v_day date := (now() at time zone 'Europe/London')::date;
  v_limit integer := case p_kind when 'receipt' then 20 when 'recipe_card' then 50 end;
  v_cap integer;
  v_used integer;
begin
  if auth.uid() is null or v_household is null then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  if v_limit is null then
    raise exception 'Unknown scan kind' using errcode = '22023';
  end if;
  if not exists (select 1 from public.households h where h.id = v_household and h.scans_enabled) then
    raise exception 'Scanning is turned off for your household.' using errcode = 'SL011';
  end if;
  -- One reservation of each kind at a time, so concurrent scans can't overshoot the whole-app cap.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('shopping_scan_reserve:' || p_kind));
  insert into public.shopping_scan_usage as usage (user_id, day, kind, scans)
    values (auth.uid(), v_day, p_kind, 1)
    on conflict (user_id, day, kind) do update set scans = usage.scans + 1
    where usage.scans < v_limit
    returning usage.scans into v_used;
  if v_used is null then
    if p_kind = 'recipe_card' then
      raise exception 'Today''s 50 card scans are used up. Type the recipe instead, or scan again tomorrow.'
        using errcode = 'SL008';
    end if;
    raise exception 'Today''s 20 receipt scans are used up. Type the prices instead, or scan again tomorrow.'
      using errcode = 'SL008';
  end if;
  select case p_kind when 'receipt' then s.daily_receipt_scan_cap else s.daily_card_scan_cap end
    into v_cap from public.platform_settings s where s.singleton;
  -- This scan is already counted, so more than the cap means the cap was already reached; the error undoes it.
  if (select sum(u.scans) from public.shopping_scan_usage u where u.day = v_day and u.kind = p_kind)
    > coalesce(v_cap, 0) then
    if p_kind = 'recipe_card' then
      raise exception 'Home Hub has reached today''s card scan limit. Type the recipe instead, or scan again tomorrow.'
        using errcode = 'SL010';
    end if;
    raise exception 'Home Hub has reached today''s receipt scan limit. Type the prices instead, or scan again tomorrow.'
      using errcode = 'SL010';
  end if;
  delete from public.shopping_scan_usage where user_id = auth.uid() and day < v_day - 7;
  return jsonb_build_object('left', v_limit - v_used, 'user', auth.uid(), 'day', v_day);
end
$$;

commit;
