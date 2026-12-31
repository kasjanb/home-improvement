begin;

alter table public.shopping_items add column removed_at timestamptz;
alter table public.shopping_trips add column items_revision bigint not null default 0;

alter policy shopping_household_items on public.shopping_items
  using (removed_at is null and (select public.shopping_is_member()));

create function public.shopping_remove_item(p_trip uuid, p_item uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.shopping_lock_trip(p_trip);
  update public.shopping_items set removed_at = clock_timestamp()
    where id = p_item and trip_id = p_trip and removed_at is null;
  if found then
    -- Signal removal through the visible trip because the removed row no longer passes RLS.
    update public.shopping_trips set items_revision = items_revision + 1 where id = p_trip;
  elsif not exists (
    select 1 from public.shopping_items where id = p_item and trip_id = p_trip
  ) then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;
end
$$;

revoke execute on function public.shopping_remove_item(uuid, uuid) from public, anon, authenticated;
grant execute on function public.shopping_remove_item(uuid, uuid) to authenticated;

create or replace function public.shopping_save_item(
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
    where id = p_item and trip_id = p_trip and removed_at is null;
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
begin
  perform public.shopping_lock_trip(p_trip);
  update public.shopping_items set checked = p_checked
    where id = p_item and trip_id = p_trip and removed_at is null;
  if not found then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;
end
$$;

create or replace function public.shopping_finish(p_trip uuid, p_confirm_unchecked boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.shopping_lock_trip(p_trip);
  if not exists (
    select 1 from public.shopping_items where trip_id = p_trip and removed_at is null
  ) then
    raise exception 'An empty list cannot be finished' using errcode = 'SL004';
  end if;
  if p_confirm_unchecked is not true and exists (
    select 1 from public.shopping_items where trip_id = p_trip and removed_at is null and not checked
  ) then
    raise exception 'Some items are still unchecked' using errcode = 'SL002';
  end if;
  update public.shopping_trips set completed_at = clock_timestamp() where id = p_trip;
  insert into public.shopping_trips default values;
end
$$;

commit;
