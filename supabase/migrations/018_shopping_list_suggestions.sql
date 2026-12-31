begin;

alter table public.shopping_items
  add column carry_count integer not null default 0 check (carry_count >= 0),
  drop constraint shopping_items_category_check,
  add constraint shopping_items_category_check
    check (category in ('produce', 'chilled', 'other', 'snacks', 'home_use', 'misc'));

alter table public.shopping_products
  drop constraint shopping_products_category_check,
  add constraint shopping_products_category_check
    check (category in ('produce', 'chilled', 'other', 'snacks', 'home_use', 'misc'));

alter table public.shopping_purchases
  drop constraint shopping_purchases_category_check,
  add constraint shopping_purchases_category_check
    check (category in ('produce', 'chilled', 'other', 'snacks', 'home_use', 'misc'));

create or replace function public.shopping_finish(p_trip uuid, p_confirm_unchecked boolean, p_carry_over boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  next_trip uuid;
begin
  perform public.shopping_lock_trip(p_trip);
  if not exists (
    select 1 from public.shopping_items where trip_id = p_trip and removed_at is null
  ) then
    raise exception 'An empty list cannot be finished' using errcode = 'SL004';
  end if;
  if p_confirm_unchecked is not true and p_carry_over is not true and exists (
    select 1 from public.shopping_items where trip_id = p_trip and removed_at is null and not checked
  ) then
    raise exception 'Some items are still unchecked' using errcode = 'SL002';
  end if;
  update public.shopping_trips set completed_at = clock_timestamp() where id = p_trip;
  insert into public.shopping_trips default values returning id into next_trip;
  if p_carry_over is true then
    insert into public.shopping_items (trip_id, name, quantity, variant, category, carry_count, created_at)
    select next_trip, i.name, i.quantity, i.variant, i.category, i.carry_count + 1,
      now() + make_interval(secs => (row_number() over (order by i.created_at, i.id)) / 1000000.0)
    from public.shopping_items i
    where i.trip_id = p_trip and i.removed_at is null and not i.checked;
  end if;
end
$$;

create or replace function public.shopping_snapshot() returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'member', public.shopping_is_member(),
    'tripId', (select id from public.shopping_trips where completed_at is null),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.created_at, i.id)
      from public.shopping_items i join public.shopping_trips t on i.trip_id = t.id
      where t.completed_at is null
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.completed_at desc, h.id)
      from (
        select t.id, t.completed_at, count(i.id) as total,
          count(i.id) filter (where i.checked) as bought
        from public.shopping_trips t left join public.shopping_items i on i.trip_id = t.id
        where t.completed_at is not null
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
          from public.shopping_items i join public.shopping_trips t on i.trip_id = t.id
          where t.completed_at is not null and i.removed_at is null and i.carry_count = 0
          window product as (partition by public.shopping_key(i.name), public.shopping_key(i.variant))
        ) ranked
        where latest = 1
        order by frequency desc, completed_at desc, id
        limit 150
      ) s
    ), '[]'::jsonb)
  )
$$;

commit;
