-- Separate daily scan allowances: 20 receipt scans and 50 recipe card scans per member,
-- so loading Gousto cards in Meal Planner never uses up the receipt allowance.
-- Only successful reads count: when Gemini times out or fails, the Edge Function refunds the scan
-- with its server-only service key. Existing usage rows count as receipt scans.
begin;

alter table public.shopping_scan_usage
  add column kind text not null default 'receipt' check (kind in ('receipt', 'recipe_card')),
  add constraint shopping_scan_usage_not_negative check (scans >= 0);
alter table public.shopping_scan_usage
  drop constraint shopping_scan_usage_pkey,
  add primary key (user_id, day, kind);

drop function public.shopping_scan_allowance();

-- Called by the scan-receipt Edge Function with the member's own session before any photo is sent on.
-- Confirms the caller is an approved member and uses one of today's scans of that kind.
-- Returns the scans left plus the member and day, which the function needs to refund a failed read.
create function public.shopping_scan_reserve(p_kind text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'Europe/London')::date;
  v_limit integer := case p_kind when 'receipt' then 20 when 'recipe_card' then 50 end;
  v_used integer;
begin
  if auth.uid() is null or not public.household_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
  if v_limit is null then
    raise exception 'Unknown scan kind' using errcode = '22023';
  end if;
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
  delete from public.shopping_scan_usage where user_id = auth.uid() and day < v_day - 7;
  return jsonb_build_object('left', v_limit - v_used, 'user', auth.uid(), 'day', v_day);
end
$$;

-- Kept for Edge Function versions deployed before shopping_scan_reserve; a call without an argument is a receipt scan.
create function public.shopping_scan_allowance(p_kind text default 'receipt') returns integer
language sql security definer set search_path = ''
as $$ select (public.shopping_scan_reserve(p_kind) ->> 'left')::integer $$;

-- Gives back a scan after Gemini timed out or failed. Never goes below zero.
-- Only the service role can call it, so a member can't refund their own successful scans.
create function public.shopping_scan_refund(p_user uuid, p_day date, p_kind text) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update public.shopping_scan_usage set scans = scans - 1
    where user_id = p_user and day = p_day and kind = p_kind and scans > 0;
  return found;
end
$$;

revoke execute on function public.shopping_scan_reserve(text), public.shopping_scan_allowance(text),
  public.shopping_scan_refund(uuid, date, text) from public, anon, authenticated;
grant execute on function public.shopping_scan_reserve(text), public.shopping_scan_allowance(text) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.shopping_scan_refund(uuid, date, text) to service_role;
  end if;
end
$$;

commit;
