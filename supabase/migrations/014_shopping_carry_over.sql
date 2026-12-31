-- Shopping List Pal: finish a trip and carry its unchecked items over to the next list.
-- The finished trip keeps every item exactly as it was (unchecked ones stay unchecked in history);
-- the new trip gets fresh unchecked copies with the same name, quantity, variant and category.
-- The two-argument shopping_finish keeps working for app copies cached before this change.

begin;

create function public.shopping_finish(p_trip uuid, p_confirm_unchecked boolean, p_carry_over boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  next_trip uuid;
begin
  -- Checks membership and that p_trip is still the active trip (SL001), and locks it.
  perform public.shopping_lock_trip(p_trip);
  if not exists (
    select 1 from public.shopping_items where trip_id = p_trip and removed_at is null
  ) then
    raise exception 'An empty list cannot be finished' using errcode = 'SL004';
  end if;
  -- Choosing to carry the unchecked items over also confirms finishing with them unchecked.
  if p_confirm_unchecked is not true and p_carry_over is not true and exists (
    select 1 from public.shopping_items where trip_id = p_trip and removed_at is null and not checked
  ) then
    raise exception 'Some items are still unchecked' using errcode = 'SL002';
  end if;
  update public.shopping_trips set completed_at = clock_timestamp() where id = p_trip;
  insert into public.shopping_trips default values returning id into next_trip;
  if p_carry_over is true then
    -- Keep the old list order: the snapshot sorts by created_at, so space the copies a microsecond apart.
    insert into public.shopping_items (trip_id, name, quantity, variant, category, created_at)
    select next_trip, i.name, i.quantity, i.variant, i.category,
      now() + make_interval(secs => (row_number() over (order by i.created_at, i.id)) / 1000000.0)
    from public.shopping_items i
    where i.trip_id = p_trip and i.removed_at is null and not i.checked;
  end if;
end
$$;

create or replace function public.shopping_finish(p_trip uuid, p_confirm_unchecked boolean)
returns void
language sql security definer set search_path = ''
as $$
  select public.shopping_finish(p_trip, p_confirm_unchecked, false);
$$;

revoke execute on function public.shopping_finish(uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.shopping_finish(uuid, boolean, boolean) to authenticated;

commit;
