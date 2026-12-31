-- Shopping List Pal: price history, up/down versus the last comparable purchase, and reports.
-- Read-only RPCs over the 008 spending tables; no data changes.
begin;

-- One observation per trip, product, store and unit: total paid divided by total quantity,
-- so two lines for the same product on one receipt are combined, never compared.
create function public.shopping_price_observations() returns table (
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
    join public.shopping_spend s on s.trip_id = p.trip_id
    join public.shopping_stores st on st.id = s.store_id
    join public.shopping_trips t on t.id = p.trip_id
    where (select public.household_is_member())
    group by p.trip_id, p.product_id, st.name, p.unit, s.purchased_on, t.completed_at
  )
  -- Comparable means the same exact product, at the same store, sold by the same unit.
  select o.*, lag(o.unit_pence) over w, lag(o.purchased_on) over w
  from observed o
  window w as (partition by o.product_id, o.store, o.unit order by o.purchased_on, o.completed_at, o.trip_id)
$$;

-- Trip spending and the amount that counts toward totals, as in shopping_spending().
create function public.shopping_trip_totals() returns table (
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
  left join public.shopping_spend s on s.trip_id = t.id
  left join public.shopping_stores st on st.id = s.store_id
  left join (
    select trip_id, sum(amount_pence)::bigint as lines_pence, count(*) as line_count
    from public.shopping_purchases group by trip_id
  ) l on l.trip_id = t.id
  where t.completed_at is not null and (select public.household_is_member())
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
      where p.trip_id = p_trip
    ), '[]'::jsonb)
  )
$$;

create function public.shopping_product_prices(p_product uuid) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'product', (select jsonb_build_object('id', id, 'name', name, 'variant', variant, 'category', category)
      from public.shopping_products where id = p_product),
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

-- Spending by store, category and month, plus the most often bought products.
-- Category figures use itemised lines on counted trips only; the rest is reported as not itemised.
create function public.shopping_report(p_from date, p_to date) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with trips as (
    select * from public.shopping_trip_totals() where day between p_from and p_to
  ), counted as (
    select * from trips where counted_pence is not null
  ), categories as (
    select p.category, sum(p.amount_pence)::bigint as spent_pence
    from public.shopping_purchases p join counted c on c.trip_id = p.trip_id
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
      from products p join public.shopping_products pr on pr.id = p.product_id
    ), '[]'::jsonb)
  )
$$;

revoke execute on function public.shopping_price_observations(), public.shopping_trip_totals(),
  public.shopping_product_prices(uuid), public.shopping_report(date, date)
  from public, anon, authenticated;
grant execute on function public.shopping_price_observations(), public.shopping_trip_totals(),
  public.shopping_product_prices(uuid), public.shopping_report(date, date)
  to authenticated;

commit;
