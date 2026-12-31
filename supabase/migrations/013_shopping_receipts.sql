-- Shopping List Pal: receipt scanning support.
-- A per-member daily scan allowance checked by the scan-receipt Edge Function, retry-safe
-- receipt imports, and store-specific receipt names learned from confirmed reviews.
-- Adds tables and RPCs only; existing spending data and RPCs are unchanged.
begin;

-- Receipt wording as printed, ignoring case and repeated spaces, e.g. 'JS ORG SEMI SKMD 2PT'.
create function public.shopping_receipt_key(p_text text) returns text
language sql immutable set search_path = ''
as $$ select regexp_replace(upper(btrim(p_text)), '\s+', ' ', 'g') $$;

-- Scans per member per UK calendar day. Read and written only by shopping_scan_allowance().
create table public.shopping_scan_usage (
  user_id uuid not null,
  day date not null,
  scans integer not null default 0,
  primary key (user_id, day)
);

-- One row per confirmed receipt review, so a retried save can't record the receipt twice.
create table public.shopping_receipt_imports (
  id uuid primary key,
  trip_id uuid not null,
  revision integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid
);

-- What a store's receipt calls a product, learned only when a shopper confirms a review.
create table public.shopping_receipt_aliases (
  store_id uuid not null references public.shopping_stores(id),
  receipt_key text not null check (char_length(receipt_key) between 1 and 100),
  product_id uuid not null references public.shopping_products(id),
  -- How many confirmed reviews agreed; reset to 1 when a shopper reassigns the label.
  confirmed integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (store_id, receipt_key)
);

alter table public.shopping_scan_usage enable row level security;
alter table public.shopping_receipt_imports enable row level security;
alter table public.shopping_receipt_aliases enable row level security;
revoke all on public.shopping_scan_usage, public.shopping_receipt_imports,
  public.shopping_receipt_aliases from public, anon, authenticated;
grant select on public.shopping_receipt_aliases to authenticated;
create policy shopping_household_receipt_aliases on public.shopping_receipt_aliases
  for select to authenticated using ((select public.household_is_member()));

-- Called by the Edge Function with the shopper's own session before any photo is sent on.
-- Confirms the caller is an approved member and uses one of today's scans.
create function public.shopping_scan_allowance() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'Europe/London')::date;
  v_limit constant integer := 20;
  v_used integer;
begin
  if auth.uid() is null or not public.household_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  insert into public.shopping_scan_usage as usage (user_id, day, scans)
    values (auth.uid(), v_day, 1)
    on conflict (user_id, day) do update set scans = usage.scans + 1
    where usage.scans < v_limit
    returning usage.scans into v_used;
  if v_used is null then
    raise exception 'Today''s receipt scans are used up. Type the prices instead, or scan again tomorrow.'
      using errcode = 'SL008';
  end if;
  delete from public.shopping_scan_usage where user_id = auth.uid() and day < v_day - 7;
  return v_limit - v_used;
end
$$;

-- Saves a reviewed receipt exactly like shopping_save_spend, once per import ID, and learns
-- each confirmed line's printed name for that store. Lines may carry 'receipt_label'.
create function public.shopping_save_receipt(
  p_import uuid, p_trip uuid, p_revision integer, p_log boolean, p_store text, p_purchased_on date,
  p_paid_pence integer, p_adjust_pence integer, p_complete boolean, p_lines jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_existing public.shopping_receipt_imports;
  v_revision integer;
  v_store uuid;
  v_line jsonb;
  v_position bigint;
  v_key text;
  v_product uuid;
begin
  if not public.household_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  if p_import is null then
    raise exception 'Missing receipt import ID' using errcode = 'SL007';
  end if;
  -- A concurrent retry waits here until the first save commits, then returns its result.
  insert into public.shopping_receipt_imports (id, trip_id, created_by)
    values (p_import, p_trip, auth.uid())
    on conflict (id) do nothing;
  if not found then
    select * into v_existing from public.shopping_receipt_imports where id = p_import;
    if v_existing.trip_id <> p_trip then
      raise exception 'This receipt was saved to a different trip' using errcode = 'SL007';
    end if;
    return v_existing.revision;
  end if;

  v_revision := public.shopping_save_spend(p_trip, p_revision, p_log, p_store, p_purchased_on,
    p_paid_pence, p_adjust_pence, p_complete, p_lines);
  update public.shopping_receipt_imports set revision = v_revision where id = p_import;

  select id into v_store from public.shopping_stores where lower(btrim(name)) = lower(btrim(p_store));
  for v_line, v_position in
    select value, ordinality from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality
  loop
    v_key := left(public.shopping_receipt_key(coalesce(v_line->>'receipt_label', '')), 100);
    continue when v_key = '';
    select product_id into v_product from public.shopping_purchases
      where trip_id = p_trip and position = v_position;
    continue when v_product is null;
    insert into public.shopping_receipt_aliases as alias (store_id, receipt_key, product_id)
      values (v_store, v_key, v_product)
      on conflict (store_id, receipt_key) do update set
        confirmed = case when alias.product_id = excluded.product_id then alias.confirmed + 1 else 1 end,
        product_id = excluded.product_id, updated_at = clock_timestamp()
      where alias.store_id = excluded.store_id and alias.receipt_key = excluded.receipt_key;
  end loop;
  return v_revision;
end
$$;

-- What the review screen matches against: this store's learned receipt names and the
-- household's products, most recently bought first.
create function public.shopping_receipt_context(p_store text) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'aliases', coalesce((
      select jsonb_agg(jsonb_build_object('receipt_key', a.receipt_key, 'product_id', a.product_id,
        'name', p.name, 'variant', p.variant, 'category', p.category, 'confirmed', a.confirmed))
      from public.shopping_receipt_aliases a
      join public.shopping_stores s on s.id = a.store_id
      join public.shopping_products p on p.id = a.product_id
      where lower(btrim(s.name)) = lower(btrim(coalesce(p_store, '')))
    ), '[]'::jsonb),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'variant', variant, 'category', category)
        order by last_bought desc nulls last, name)
      from (
        select p.id, p.name, p.variant, p.category, max(s.purchased_on) as last_bought
        from public.shopping_products p
        left join public.shopping_purchases pu on pu.product_id = p.id
        left join public.shopping_spend s on s.trip_id = pu.trip_id
        group by p.id
        order by last_bought desc nulls last, p.name
        limit 500
      ) recent
    ), '[]'::jsonb)
  )
  where (select public.household_is_member())
$$;

revoke execute on function public.shopping_scan_allowance(),
  public.shopping_save_receipt(uuid, uuid, integer, boolean, text, date, integer, integer, boolean, jsonb),
  public.shopping_receipt_context(text)
  from public, anon, authenticated;
grant execute on function public.shopping_scan_allowance(),
  public.shopping_save_receipt(uuid, uuid, integer, boolean, text, date, integer, integer, boolean, jsonb),
  public.shopping_receipt_context(text)
  to authenticated;

commit;
