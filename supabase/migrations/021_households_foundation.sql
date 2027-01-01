-- Multiple households, step 1: the foundation.
-- Everyone already approved joins the founding household "Our home" as an owner. Module data stays where it
-- is; later migrations add household_id to each module's tables. multi_household_enabled stays off, so no
-- other household can exist until the go-live migration turns it on.
begin;

lock table public.household_members in share row exclusive mode;

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  disabled_at timestamptz,
  scans_enabled boolean not null default true
);

alter table public.households enable row level security;
revoke all on public.households from public, anon, authenticated;

create table public.platform_settings (
  singleton boolean primary key default true check (singleton),
  multi_household_enabled boolean not null default false,
  daily_receipt_scan_cap integer not null default 200 check (daily_receipt_scan_cap >= 0),
  daily_card_scan_cap integer not null default 300 check (daily_card_scan_cap >= 0),
  -- Below 3, a household could see names only one other household used.
  dictionary_min_households integer not null default 3 check (dictionary_min_households >= 3),
  updated_at timestamptz not null default now()
);

alter table public.platform_settings enable row level security;
revoke all on public.platform_settings from public, anon, authenticated;
insert into public.platform_settings (singleton) values (true);

-- The safety switch: while it is off, only the founding household can exist.
create function public.households_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.id <> '00000000-0000-4000-8000-000000000001'::uuid and not coalesce(
    (select s.multi_household_enabled from public.platform_settings s where s.singleton), false
  ) then
    raise exception 'Multiple households are not enabled yet' using errcode = 'HH001';
  end if;
  return new;
end
$$;

revoke execute on function public.households_guard() from public, anon, authenticated;

create trigger households_guard before insert on public.households
  for each row execute function public.households_guard();

insert into public.households (id, name) values ('00000000-0000-4000-8000-000000000001', 'Our home');

-- Each person belongs to at most one household, so user_id stays the primary key. The defaults keep the
-- legacy SQL Editor approval (insert a user_id only) working: it adds a member to "Our home".
alter table public.household_members
  add column household_id uuid not null default '00000000-0000-4000-8000-000000000001'
    references public.households(id),
  add column role text not null default 'member' check (role in ('owner', 'member')),
  add column joined_at timestamptz not null default now(),
  add column added_by uuid references auth.users(id) on delete set null;

update public.household_members set role = 'owner'
  where household_id = '00000000-0000-4000-8000-000000000001';

create index household_members_household on public.household_members (household_id);

do $$
begin
  if exists (select 1 from public.household_members
             where household_id <> '00000000-0000-4000-8000-000000000001' or role <> 'owner') then
    raise exception 'Backfilling existing members into "Our home" as owners failed';
  end if;
end
$$;

create table public.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  preferred_name text check (preferred_name = btrim(preferred_name) and char_length(preferred_name) between 1 and 40),
  updated_at timestamptz not null default now()
);

alter table public.user_profiles enable row level security;
revoke all on public.user_profiles from public, anon, authenticated;

create table public.household_invites (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('owner', 'member')),
  household_id uuid references public.households(id) on delete cascade,
  code_hash bytea not null unique check (octet_length(code_hash) = 32),
  note text check (note = btrim(note) and char_length(note) between 1 and 100),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz,
  used_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  check ((kind = 'owner') = (household_id is null)),
  check (kind = 'owner' or note is null),
  check (expires_at > created_at)
);

create index household_invites_household on public.household_invites (household_id);
alter table public.household_invites enable row level security;
revoke all on public.household_invites from public, anon, authenticated;

create table public.household_invite_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  attempts integer not null default 0 check (attempts >= 0),
  primary key (user_id, day)
);

alter table public.household_invite_attempts enable row level security;
revoke all on public.household_invite_attempts from public, anon, authenticated;

-- Add the platform admin by hand in the SQL Editor, so no email or account ID is committed.
create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from public, anon, authenticated;

-- No foreign keys, so entries outlive the accounts and households they mention.
create table public.platform_audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  action text not null check (action ~ '^[a-z][a-z0-9_]{0,59}$'),
  household_id uuid,
  target_user uuid,
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object')
);

create index platform_audit_log_at on public.platform_audit_log (at desc, id desc);
alter table public.platform_audit_log enable row level security;
revoke all on public.platform_audit_log from public, anon, authenticated;

create function public.platform_audit_log_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'The audit log is append-only' using errcode = 'HH002';
end
$$;

revoke execute on function public.platform_audit_log_append_only() from public, anon, authenticated;

create trigger platform_audit_log_append_only before update or delete on public.platform_audit_log
  for each row execute function public.platform_audit_log_append_only();
create trigger platform_audit_log_no_truncate before truncate on public.platform_audit_log
  for each statement execute function public.platform_audit_log_append_only();

-- For admin and owner RPCs (security definer), which call it after each change. Not granted to clients.
create function public.platform_audit(
  p_action text, p_household uuid default null, p_target uuid default null, p_details jsonb default '{}'
) returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.platform_audit_log (actor, action, household_id, target_user, details)
  values (auth.uid(), p_action, p_household, p_target, coalesce(p_details, '{}'))
$$;

revoke execute on function public.platform_audit(text, uuid, uuid, jsonb) from public, anon, authenticated;

insert into public.platform_audit_log (action, household_id, details)
  select 'household_founded', '00000000-0000-4000-8000-000000000001',
    jsonb_build_object('name', 'Our home', 'owners', count(*))
  from public.household_members;

-- The single source of truth for household access. It keeps 020's rule: a live Supabase session no older
-- than 8 hours. A disabled household counts as no household.
create function public.current_household_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.household_id
  from auth.sessions s
  join public.household_members m on m.user_id = s.user_id
  join public.households h on h.id = m.household_id and h.disabled_at is null
  where s.id = (auth.jwt()->>'session_id')::uuid and s.user_id = auth.uid()
    and s.created_at + interval '8 hours' > statement_timestamp()
$$;

revoke execute on function public.current_household_id() from public, anon, authenticated;
grant execute on function public.current_household_id() to authenticated;

-- Same name, signature and grants as 003 and 020.
create or replace function public.household_is_member() returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.current_household_id() is not null
$$;

-- Same contract as 020: member reports approval (now in an enabled household) regardless of the session's
-- age; remaining_ms reports the 8-hour window.
create or replace function public.household_session()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object(
      'remaining_ms', greatest(0, floor(extract(epoch from
        (s.created_at + interval '8 hours' - statement_timestamp())) * 1000)),
      'member', exists (
        select 1
        from public.household_members m
        join public.households h on h.id = m.household_id and h.disabled_at is null
        where m.user_id = s.user_id
      )
    )
    from auth.sessions s
    where s.id = (auth.jwt()->>'session_id')::uuid and s.user_id = auth.uid()
  ), '{"remaining_ms":null,"member":false}'::jsonb)
$$;

create function public.household_is_owner() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.household_members m
    where m.user_id = auth.uid() and m.role = 'owner'
      and m.household_id = public.current_household_id()
  )
$$;

revoke execute on function public.household_is_owner() from public, anon, authenticated;
grant execute on function public.household_is_owner() to authenticated;

-- Admin rights only; it never grants access to any household's module data.
create function public.platform_is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from auth.sessions s
    join public.platform_admins a on a.user_id = s.user_id
    where s.id = (auth.jwt()->>'session_id')::uuid and s.user_id = auth.uid()
      and s.created_at + interval '8 hours' > statement_timestamp()
  )
$$;

revoke execute on function public.platform_is_admin() from public, anon, authenticated;
grant execute on function public.platform_is_admin() to authenticated;

-- For use inside RPCs that already limit whom they describe. Not granted to clients.
create function public.display_name(p_user uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select p.preferred_name from public.user_profiles p where p.user_id = p_user),
    (select coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''), nullif(btrim(u.raw_user_meta_data->>'name'), ''))
     from auth.users u where u.id = p_user),
    'Someone'
  )
$$;

revoke execute on function public.display_name(uuid) from public, anon, authenticated;

-- Sets up a new household's defaults. Each module adds its own public.household_seed_<module>(uuid), which
-- must be safe to run more than once; this calls every one that exists, in name order. Not granted to clients.
create function public.household_seed(p_household uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  seed name;
begin
  if not exists (select 1 from public.households where id = p_household) then
    raise exception 'Household not found' using errcode = 'HH003';
  end if;
  for seed in
    select p.proname
    from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname ~ '^household_seed_[a-z0-9_]+$'
      and p.pronargs = 1 and p.proargtypes[0] = 'uuid'::regtype
    order by p.proname
  loop
    execute format('select public.%I($1)', seed) using p_household;
  end loop;
end
$$;

revoke execute on function public.household_seed(uuid) from public, anon, authenticated;

commit;
