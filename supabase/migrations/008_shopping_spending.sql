-- Shopping List Pal: stores, trip spending and dated purchase prices.
-- Adds tables and RPCs only; existing trips, items and RPCs are unchanged.
begin;

create table public.shopping_stores (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now()
);
create unique index shopping_stores_name on public.shopping_stores (lower(btrim(name)));
insert into public.shopping_stores (name, created_at)
  values ('Sainsbury''s', '2000-01-01'), ('M&S', '2000-01-02');

-- Logged shops are completed trips created outside the checklist.
alter table public.shopping_trips add column logged boolean not null default false;
-- Bumped on every spending change so the existing Realtime trip feed refreshes both phones.
alter table public.shopping_trips add column spend_revision bigint not null default 0;

-- Exact product identity: name and variant, ignoring case and repeated spaces.
create function public.shopping_key(p_text text) returns text
language sql immutable set search_path = ''
as $$ select regexp_replace(lower(btrim(p_text)), '\s+', ' ', 'g') $$;

create table public.shopping_products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  variant text not null default '' check (char_length(variant) <= 80),
  category text not null check (category in ('produce', 'chilled', 'other')),
  created_at timestamptz not null default now()
);
create unique index shopping_products_identity
  on public.shopping_products (public.shopping_key(name), public.shopping_key(variant));

create table public.shopping_spend (
  trip_id uuid primary key references public.shopping_trips(id),
  store_id uuid not null references public.shopping_stores(id),
  purchased_on date not null,
  -- Cash/card amount on the receipt after loyalty; null when no receipt total was entered.
  paid_pence integer check (paid_pence between 0 and 10000000),
  -- Basket-level discounts (negative) and fees (positive) not printed against a product line.
  adjust_pence integer not null default 0 check (adjust_pence between -10000000 and 10000000),
  itemised_complete boolean not null default false,
  revision integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create index shopping_spend_by_date on public.shopping_spend (purchased_on);

create table public.shopping_purchases (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.shopping_spend(trip_id) on delete cascade,
  item_id uuid references public.shopping_items(id),
  product_id uuid not null references public.shopping_products(id),
  position integer not null,
  label text not null check (char_length(btrim(label)) between 1 and 100),
  variant text not null default '' check (char_length(variant) <= 80),
  category text not null check (category in ('produce', 'chilled', 'other')),
  -- Amount actually paid for the line, after any Nectar or Sparks price already printed on it.
  amount_pence integer not null check (amount_pence between 0 and 10000000),
  quantity numeric(10, 3) not null default 1 check (quantity > 0 and quantity <= 9999),
  unit text not null default 'each' check (unit in ('each', 'kg', 'l')),
  -- Display-only saving already included in amount_pence; never deducted again.
  saving_pence integer not null default 0 check (saving_pence between 0 and 10000000)
);
create index shopping_purchases_by_trip on public.shopping_purchases (trip_id, position);
create index shopping_purchases_by_product on public.shopping_purchases (product_id);

alter table public.shopping_stores enable row level security;
alter table public.shopping_products enable row level security;
alter table public.shopping_spend enable row level security;
alter table public.shopping_purchases enable row level security;

revoke all on public.shopping_stores, public.shopping_products, public.shopping_spend,
  public.shopping_purchases from public, anon, authenticated;
grant select on public.shopping_stores, public.shopping_products, public.shopping_spend,
  public.shopping_purchases to authenticated;

create policy shopping_household_stores on public.shopping_stores
  for select to authenticated using ((select public.household_is_member()));
create policy shopping_household_products on public.shopping_products
  for select to authenticated using ((select public.household_is_member()));
create policy shopping_household_spend on public.shopping_spend
  for select to authenticated using ((select public.household_is_member()));
create policy shopping_household_purchases on public.shopping_purchases
  for select to authenticated using ((select public.household_is_member()));

create function public.shopping_lock_spend(p_trip uuid, p_revision integer) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  v_current integer;
begin
  if not public.household_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  perform 1 from public.shopping_trips where id = p_trip and completed_at is not null for update;
  if not found then
    raise exception 'Spending can only be recorded for a finished trip' using errcode = 'SL006';
  end if;
  select revision into v_current from public.shopping_spend where trip_id = p_trip;
  if coalesce(v_current, 0) <> p_revision then
    raise exception 'This spending was changed on another device' using errcode = 'SL005';
  end if;
  return v_current;
end
$$;

create function public.shopping_save_spend(
  p_trip uuid, p_revision integer, p_log boolean, p_store text, p_purchased_on date,
  p_paid_pence integer, p_adjust_pence integer, p_complete boolean, p_lines jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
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
  if not public.household_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  if p_log then
    -- The client supplies the new trip ID so a retried log can't create a second shop.
    insert into public.shopping_trips (id, opened_at, completed_at, logged)
      values (p_trip, clock_timestamp(), clock_timestamp(), true)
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

  insert into public.shopping_stores (name) values (btrim(p_store))
    on conflict ((lower(btrim(name)))) do nothing;
  select id into v_store from public.shopping_stores where lower(btrim(name)) = lower(btrim(p_store));

  if v_current is null then
    insert into public.shopping_spend (trip_id, store_id, purchased_on, paid_pence, adjust_pence,
      itemised_complete, updated_by)
    values (p_trip, v_store, p_purchased_on, p_paid_pence, coalesce(p_adjust_pence, 0),
      coalesce(p_complete, false), auth.uid());
  else
    update public.shopping_spend set store_id = v_store, purchased_on = p_purchased_on,
      paid_pence = p_paid_pence, adjust_pence = coalesce(p_adjust_pence, 0),
      itemised_complete = coalesce(p_complete, false), revision = revision + 1,
      updated_at = clock_timestamp(), updated_by = auth.uid()
    where trip_id = p_trip;
  end if;

  delete from public.shopping_purchases where trip_id = p_trip;
  for v_line in select value from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    v_position := v_position + 1;
    if nullif(v_line->>'item_id', '') is not null then
      select * into v_item from public.shopping_items
        where id = (v_line->>'item_id')::uuid and trip_id = p_trip and removed_at is null;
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
    insert into public.shopping_products (name, variant, category)
      values (btrim(v_label), btrim(v_variant), v_category)
      on conflict ((public.shopping_key(name)), (public.shopping_key(variant))) do nothing;
    select id into v_product from public.shopping_products
      where public.shopping_key(name) = public.shopping_key(v_label)
        and public.shopping_key(variant) = public.shopping_key(v_variant);
    insert into public.shopping_purchases (trip_id, item_id, product_id, position, label, variant,
      category, amount_pence, quantity, unit, saving_pence)
    values (p_trip, nullif(v_line->>'item_id', '')::uuid, v_product, v_position, btrim(v_label),
      btrim(v_variant), v_category, (v_line->>'amount_pence')::integer,
      coalesce((v_line->>'quantity')::numeric, 1), coalesce(v_line->>'unit', 'each'),
      coalesce((v_line->>'saving_pence')::integer, 0));
  end loop;

  update public.shopping_trips set spend_revision = spend_revision + 1 where id = p_trip;
  return coalesce(v_current, 0) + 1;
end
$$;

create function public.shopping_delete_spend(p_trip uuid, p_revision integer) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.shopping_lock_spend(p_trip, p_revision);
  delete from public.shopping_purchases where trip_id = p_trip;
  delete from public.shopping_spend where trip_id = p_trip;
  update public.shopping_trips set spend_revision = spend_revision + 1 where id = p_trip;
  -- A logged shop exists only for its spending, so remove the empty trip too.
  delete from public.shopping_trips where id = p_trip and logged
    and not exists (select 1 from public.shopping_items where trip_id = p_trip);
end
$$;

-- Per-trip spending plus Monday-start week and calendar month totals in Europe/London.
create function public.shopping_spending(p_today date default null) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with today as (
    select coalesce(p_today, (now() at time zone 'Europe/London')::date) as d
  ), lines as (
    select trip_id, sum(amount_pence)::bigint as lines_pence, count(*) as line_count
    from public.shopping_purchases group by trip_id
  ), trips as (
    select t.id, t.logged, t.completed_at, s.purchased_on, st.name as store, s.paid_pence,
      s.adjust_pence, s.itemised_complete, s.revision, s.updated_at,
      coalesce(l.lines_pence, 0) as lines_pence, coalesce(l.line_count, 0) as line_count,
      coalesce(s.purchased_on, (t.completed_at at time zone 'Europe/London')::date) as day,
      case when s.paid_pence is not null then s.paid_pence::bigint
        when s.itemised_complete then coalesce(l.lines_pence, 0) + s.adjust_pence end as counted_pence
    from public.shopping_trips t
    left join public.shopping_spend s on s.trip_id = t.id
    left join public.shopping_stores st on st.id = s.store_id
    left join lines l on l.trip_id = t.id
    where t.completed_at is not null and (select public.household_is_member())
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
        from public.shopping_stores st left join public.shopping_spend s on s.store_id = st.id
        group by st.id
      ) ranked
    ), '[]'::jsonb),
    'last_store', (select store from trips where revision is not null order by updated_at desc limit 1)
  )
$$;

create function public.shopping_trip_spend(p_trip uuid) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'item_id', p.item_id, 'product_id', p.product_id, 'label', p.label, 'variant', p.variant,
        'category', p.category, 'amount_pence', p.amount_pence, 'quantity', p.quantity,
        'unit', p.unit, 'saving_pence', p.saving_pence) order by p.position)
      from public.shopping_purchases p where p.trip_id = p_trip
    ), '[]'::jsonb)
  )
$$;

revoke execute on function public.shopping_lock_spend(uuid, integer),
  public.shopping_save_spend(uuid, integer, boolean, text, date, integer, integer, boolean, jsonb),
  public.shopping_delete_spend(uuid, integer), public.shopping_spending(date),
  public.shopping_trip_spend(uuid)
  from public, anon, authenticated;
grant execute on function
  public.shopping_save_spend(uuid, integer, boolean, text, date, integer, integer, boolean, jsonb),
  public.shopping_delete_spend(uuid, integer), public.shopping_spending(date),
  public.shopping_trip_spend(uuid)
  to authenticated;

commit;
