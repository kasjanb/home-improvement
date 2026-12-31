begin;

create table public.shopping_members (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table public.shopping_trips (
  id uuid primary key default gen_random_uuid(),
  opened_at timestamptz not null default now(),
  completed_at timestamptz
);

create unique index shopping_one_active_trip
  on public.shopping_trips ((true)) where completed_at is null;

create table public.shopping_items (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.shopping_trips(id),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  quantity text not null default '' check (char_length(quantity) <= 24),
  variant text not null default '' check (char_length(variant) <= 80),
  category text not null check (category in ('produce', 'chilled', 'other')),
  checked boolean not null default false,
  created_at timestamptz not null default now()
);

create index shopping_items_by_trip on public.shopping_items (trip_id, created_at, id);

alter table public.shopping_members enable row level security;
alter table public.shopping_trips enable row level security;
alter table public.shopping_items enable row level security;

revoke all on public.shopping_members, public.shopping_trips, public.shopping_items
  from public, anon, authenticated;
grant select on public.shopping_trips, public.shopping_items to authenticated;

create function public.shopping_is_member() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.shopping_members where user_id = auth.uid())
$$;

create policy shopping_household_trips on public.shopping_trips
  for select to authenticated using ((select public.shopping_is_member()));
create policy shopping_household_items on public.shopping_items
  for select to authenticated using ((select public.shopping_is_member()));

create function public.shopping_snapshot() returns jsonb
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
    ), '[]'::jsonb)
  )
$$;

create function public.shopping_lock_trip(p_trip uuid) returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  if not public.shopping_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  -- Writes and finish serialize on the same active-trip row.
  perform 1 from public.shopping_trips where id = p_trip and completed_at is null for update;
  if not found then
    raise exception 'This trip has already been closed' using errcode = 'SL001';
  end if;
end
$$;

create function public.shopping_save_item(
  p_trip uuid, p_item uuid, p_name text, p_quantity text, p_variant text, p_category text
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.shopping_lock_trip(p_trip);
  if p_item is null then
    insert into public.shopping_items (trip_id, name, quantity, variant, category)
    values (p_trip, btrim(p_name), btrim(p_quantity), btrim(p_variant), p_category);
  else
    update public.shopping_items set name = btrim(p_name), quantity = btrim(p_quantity),
      variant = btrim(p_variant), category = p_category
    where id = p_item and trip_id = p_trip;
    if not found then
      raise exception 'This item is no longer available' using errcode = 'SL003';
    end if;
  end if;
end
$$;

create function public.shopping_set_checked(p_trip uuid, p_item uuid, p_checked boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.shopping_lock_trip(p_trip);
  update public.shopping_items set checked = p_checked where id = p_item and trip_id = p_trip;
  if not found then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;
end
$$;

create function public.shopping_finish(p_trip uuid, p_confirm_unchecked boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.shopping_lock_trip(p_trip);
  if not exists (select 1 from public.shopping_items where trip_id = p_trip) then
    raise exception 'An empty list cannot be finished' using errcode = 'SL004';
  end if;
  if p_confirm_unchecked is not true and exists (
    select 1 from public.shopping_items where trip_id = p_trip and not checked
  ) then
    raise exception 'Some items are still unchecked' using errcode = 'SL002';
  end if;
  update public.shopping_trips set completed_at = clock_timestamp() where id = p_trip;
  insert into public.shopping_trips default values;
end
$$;

revoke execute on function public.shopping_is_member(), public.shopping_snapshot(),
  public.shopping_lock_trip(uuid), public.shopping_save_item(uuid, uuid, text, text, text, text),
  public.shopping_set_checked(uuid, uuid, boolean), public.shopping_finish(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.shopping_is_member(), public.shopping_snapshot(),
  public.shopping_save_item(uuid, uuid, text, text, text, text),
  public.shopping_set_checked(uuid, uuid, boolean), public.shopping_finish(uuid, boolean)
  to authenticated;

insert into public.shopping_trips default values;
alter publication supabase_realtime add table public.shopping_trips, public.shopping_items;

commit;
