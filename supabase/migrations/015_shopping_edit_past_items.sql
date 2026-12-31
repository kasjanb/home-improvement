-- Shopping List Pal: fix items on finished trips.
-- Shoppers can rename an item, change its quantity, variant or category, mark it bought or not bought,
-- or remove it (for example a duplicate, or something ticked off but already at home).
-- Prices stay consistent: a renamed item's price follows the new name, and removing a priced item keeps
-- its price on the trip as an extra, so spending totals don't change.

begin;

-- Locks a finished list trip for editing, in the same order as saving spending (spend row, then trip).
create function public.shopping_lock_past_trip(p_trip uuid) returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  if not public.household_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  perform 1 from public.shopping_spend where trip_id = p_trip for update;
  perform 1 from public.shopping_trips where id = p_trip and completed_at is not null and not logged for update;
  if not found then
    raise exception 'Only items on finished trips can be changed here' using errcode = 'SL009';
  end if;
end
$$;

create function public.shopping_edit_past_item(
  p_trip uuid, p_item uuid, p_name text, p_quantity text, p_variant text, p_category text, p_checked boolean
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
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
  where id = p_item and trip_id = p_trip and removed_at is null;
  if not found then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;

  -- Keep a priced item's line and product (its price history) in step with its new name.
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
    update public.shopping_trips set spend_revision = spend_revision + 1 where id = p_trip;
  end if;
end
$$;

create function public.shopping_remove_past_item(p_trip uuid, p_item uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.shopping_lock_past_trip(p_trip);
  update public.shopping_items set removed_at = clock_timestamp()
    where id = p_item and trip_id = p_trip and removed_at is null;
  if not found then
    raise exception 'This item is no longer available' using errcode = 'SL003';
  end if;
  -- A price already recorded stays on the trip as an extra, so totals don't change.
  if exists (select 1 from public.shopping_purchases where trip_id = p_trip and item_id = p_item) then
    update public.shopping_purchases set item_id = null where trip_id = p_trip and item_id = p_item;
    update public.shopping_spend set revision = revision + 1, updated_at = clock_timestamp(), updated_by = auth.uid()
      where trip_id = p_trip;
    update public.shopping_trips set spend_revision = spend_revision + 1 where id = p_trip;
  end if;
end
$$;

revoke execute on function public.shopping_lock_past_trip(uuid),
  public.shopping_edit_past_item(uuid, uuid, text, text, text, text, boolean),
  public.shopping_remove_past_item(uuid, uuid)
  from public, anon, authenticated;
grant execute on function
  public.shopping_edit_past_item(uuid, uuid, text, text, text, text, boolean),
  public.shopping_remove_past_item(uuid, uuid)
  to authenticated;

commit;
