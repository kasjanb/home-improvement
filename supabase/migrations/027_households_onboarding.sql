-- Multiple households, onboarding and settings: the RPCs behind the join screen, Settings and the Admin menu.
-- Nothing changes for "Our home" until the screens ship. Invites stay behind the safety switch: while
-- platform_settings.multi_household_enabled is off, no member invite can be made or used and no owner invite
-- can be used (the platform admin can still prepare owner invites).
--
-- Error codes (HH001-HH003 are in 021):
--   HH010 sign in again (no live session)         HH011 only household owners can do this
--   HH012 only the platform admin can do this      HH014 too many invite attempts today
--   HH015 you're already in a household            HH016 a household must keep an owner
--   HH017 you're not in a household                HH018 too many open invites
--   HH019 not found                                HH020 invalid name or note
--   HH021 use Leave to leave your own household
-- An invite that doesn't work (unknown, used, expired, revoked or for a disabled household) gives no error:
-- invite_preview and the redeem RPCs return null, the same for every failure, and the attempt still counts.
begin;

-- The caller while their Supabase session is live (under eight hours, as in 020). Not granted to clients.
create function public.live_user_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select s.user_id
  from auth.sessions s
  where s.id = (auth.jwt()->>'session_id')::uuid and s.user_id = auth.uid()
    and s.created_at + interval '8 hours' > statement_timestamp()
$$;

revoke execute on function public.live_user_id() from public, anon, authenticated;

create function public.household_require_user() returns uuid
language plpgsql stable set search_path = ''
as $$
declare
  v_user uuid := public.live_user_id();
begin
  if v_user is null then
    raise exception 'Sign in again' using errcode = 'HH010';
  end if;
  return v_user;
end
$$;

revoke execute on function public.household_require_user() from public, anon, authenticated;

-- Returns the caller's household when they own it.
create function public.household_require_owner() returns uuid
language plpgsql stable set search_path = ''
as $$
declare
  v_household uuid;
begin
  perform public.household_require_user();
  v_household := public.current_household_id();
  if v_household is null or not public.household_is_owner() then
    raise exception 'Only household owners can do this' using errcode = 'HH011';
  end if;
  return v_household;
end
$$;

revoke execute on function public.household_require_owner() from public, anon, authenticated;

create function public.platform_require_admin() returns uuid
language plpgsql stable set search_path = ''
as $$
begin
  if not public.platform_is_admin() then
    raise exception 'Only the platform admin can do this' using errcode = 'HH012';
  end if;
  return auth.uid();
end
$$;

revoke execute on function public.platform_require_admin() from public, anon, authenticated;

create function public.households_enabled() returns boolean
language sql stable set search_path = ''
as $$
  select coalesce((select s.multi_household_enabled from public.platform_settings s where s.singleton), false)
$$;

revoke execute on function public.households_enabled() from public, anon, authenticated;

create function public.households_require_enabled() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not public.households_enabled() then
    raise exception 'Multiple households are not enabled yet' using errcode = 'HH001';
  end if;
end
$$;

revoke execute on function public.households_require_enabled() from public, anon, authenticated;

-- Trims a name; null or blank gives null. Raises HH020 when it's too long or has control characters.
create function public.household_clean_name(p_name text, p_max integer) returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v_name text := nullif(btrim(p_name), '');
begin
  if v_name is not null and (char_length(v_name) > p_max or v_name ~ '[[:cntrl:]]') then
    raise exception 'Use up to % characters, on one line', p_max using errcode = 'HH020';
  end if;
  return v_name;
end
$$;

revoke execute on function public.household_clean_name(text, integer) from public, anon, authenticated;

create function public.profile_write_name(p_user uuid, p_name text) returns void
language sql volatile set search_path = ''
as $$
  insert into public.user_profiles (user_id, preferred_name, updated_at) values (p_user, p_name, now())
  on conflict (user_id) do update set preferred_name = excluded.preferred_name, updated_at = excluded.updated_at
$$;

revoke execute on function public.profile_write_name(uuid, text) from public, anon, authenticated;

-- A new invite code: 244 random bits from two v4 UUIDs, base64url, 43 characters. Only its SHA-256 is stored.
create function public.household_new_code() returns text
language sql volatile set search_path = ''
as $$
  select rtrim(translate(encode(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), 'base64'), '+/', '-_'), '=')
$$;

revoke execute on function public.household_new_code() from public, anon, authenticated;

create function public.household_code_hash(p_code text) returns bytea
language sql immutable set search_path = ''
as $$
  select sha256(convert_to(coalesce(btrim(p_code), ''), 'UTF8'))
$$;

revoke execute on function public.household_code_hash(text) from public, anon, authenticated;

-- Counts an invite attempt (20 a day per person). Raises HH014 over the limit; the count is kept otherwise,
-- so callers must not raise after a failed code check.
create function public.household_count_attempt(p_user uuid) returns void
language plpgsql volatile set search_path = ''
as $$
declare
  v_day date := (statement_timestamp() at time zone 'UTC')::date;
  v_attempts integer;
begin
  delete from public.household_invite_attempts where user_id = p_user and day < v_day;
  select a.attempts into v_attempts from public.household_invite_attempts a where a.user_id = p_user and a.day = v_day;
  if coalesce(v_attempts, 0) >= 20 then
    raise exception 'Too many invite attempts today. Try again tomorrow' using errcode = 'HH014';
  end if;
  insert into public.household_invite_attempts as a (user_id, day, attempts) values (p_user, v_day, 1)
  on conflict (user_id, day) do update set attempts = a.attempts + 1;
end
$$;

revoke execute on function public.household_count_attempt(uuid) from public, anon, authenticated;

-- A usable invite of the given kind, locked. Null when it doesn't exist, is used, revoked or expired, or its
-- household is disabled.
create function public.household_lock_invite(p_code text, p_kind text) returns public.household_invites
language sql volatile set search_path = ''
as $$
  select i.*
  from public.household_invites i
  left join public.households h on h.id = i.household_id
  where i.code_hash = public.household_code_hash(p_code) and i.kind = p_kind
    and i.used_at is null and i.revoked_at is null and i.expires_at > statement_timestamp()
    and (i.kind = 'owner' or (h.id is not null and h.disabled_at is null))
  for update of i
$$;

revoke execute on function public.household_lock_invite(text, text) from public, anon, authenticated;

-- Removes a person from their household. The household must keep an owner while anyone is left in it; when
-- the last person goes, it's switched off and its open invites are revoked, so nobody can join its old data.
create function public.household_drop_member(p_user uuid, p_household uuid, p_action text) returns void
language plpgsql volatile set search_path = ''
as $$
declare
  v_role text;
  v_others integer;
  v_other_owners integer;
begin
  perform 1 from public.household_members m where m.household_id = p_household order by m.user_id for update;
  select m.role into v_role from public.household_members m where m.user_id = p_user and m.household_id = p_household;
  if v_role is null then
    raise exception 'That person isn''t in this household' using errcode = 'HH019';
  end if;
  select count(*), count(*) filter (where m.role = 'owner') into v_others, v_other_owners
  from public.household_members m where m.household_id = p_household and m.user_id <> p_user;
  if v_role = 'owner' and v_other_owners = 0 and v_others > 0 then
    raise exception 'Make someone else an owner first' using errcode = 'HH016';
  end if;
  delete from public.household_members where user_id = p_user and household_id = p_household;
  if v_others = 0 then
    update public.households set disabled_at = coalesce(disabled_at, now()) where id = p_household;
    update public.household_invites set revoked_at = now()
      where household_id = p_household and used_at is null and revoked_at is null;
  end if;
  perform public.platform_audit(p_action, p_household, p_user,
    jsonb_build_object('role', v_role, 'household_emptied', v_others = 0));
end
$$;

revoke execute on function public.household_drop_member(uuid, uuid, text) from public, anon, authenticated;

create function public.household_invite_status(i public.household_invites) returns text
language sql stable set search_path = ''
as $$
  select case
    when i.used_at is not null then 'used'
    when i.revoked_at is not null then 'revoked'
    when i.expires_at <= statement_timestamp() then 'expired'
    else 'open'
  end
$$;

revoke execute on function public.household_invite_status(public.household_invites) from public, anon, authenticated;

-- Signed-in user ---------------------------------------------------------------------------------------------

-- Everything the hub needs to show Settings and decide what to offer. Members only for the caller's own
-- household. status: 'member' (household is set), 'none' (no household) or 'disabled' (household switched off).
create function public.household_context() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := public.household_require_user();
  v_household uuid := public.current_household_id();
  v_member public.household_members;
begin
  select m.* into v_member from public.household_members m where m.user_id = v_user;
  return jsonb_build_object(
    'status', case when v_household is not null then 'member' when v_member.user_id is not null then 'disabled' else 'none' end,
    'household', (select jsonb_build_object('id', h.id, 'name', h.name) from public.households h where h.id = v_household),
    'role', case when v_household is not null then v_member.role end,
    'me', jsonb_build_object(
      'id', v_user,
      'preferred_name', (select p.preferred_name from public.user_profiles p where p.user_id = v_user),
      'display_name', public.display_name(v_user)),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', m.user_id, 'display_name', public.display_name(m.user_id), 'role', m.role,
          'joined_at', m.joined_at, 'me', m.user_id = v_user)
        order by m.role = 'owner' desc, lower(public.display_name(m.user_id)), m.user_id)
      from public.household_members m where m.household_id = v_household), '[]'::jsonb),
    'platformAdmin', public.platform_is_admin(),
    'invitesEnabled', public.households_enabled());
end
$$;

-- Null or blank clears it, so the Google name shows again. Returns the name the app will show.
create function public.profile_set_preferred_name(p_name text) returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := public.household_require_user();
  v_name text := public.household_clean_name(p_name, 40);
begin
  perform public.profile_write_name(v_user, v_name);
  perform public.platform_audit('profile_name_set', public.current_household_id(), v_user,
    jsonb_build_object('cleared', v_name is null));
  return public.display_name(v_user);
end
$$;

-- Shows "Join <household>" or "Create your household" on the join screen. Null for every kind of failure.
create function public.invite_preview(p_code text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := public.household_require_user();
  v_invite public.household_invites;
begin
  perform public.households_require_enabled();
  perform public.household_count_attempt(v_user);
  select i.* into v_invite
  from public.household_invites i
  left join public.households h on h.id = i.household_id
  where i.code_hash = public.household_code_hash(p_code)
    and i.used_at is null and i.revoked_at is null and i.expires_at > statement_timestamp()
    and (i.kind = 'owner' or (h.id is not null and h.disabled_at is null));
  if v_invite.id is null then
    return null;
  end if;
  return jsonb_build_object('kind', v_invite.kind,
    'household_name', (select h.name from public.households h where h.id = v_invite.household_id));
end
$$;

-- Joins the invite's household as a member. Returns {id, name}, or null when the link doesn't work.
create function public.household_redeem_member_invite(p_code text, p_preferred_name text default null) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := public.household_require_user();
  v_name text := public.household_clean_name(p_preferred_name, 40);
  v_invite public.household_invites;
begin
  if exists (select 1 from public.household_members m where m.user_id = v_user) then
    raise exception 'You''re already in a household' using errcode = 'HH015';
  end if;
  perform public.households_require_enabled();
  perform public.household_count_attempt(v_user);
  v_invite := public.household_lock_invite(p_code, 'member');
  if v_invite.id is null then
    return null;
  end if;
  insert into public.household_members (user_id, household_id, role, added_by)
    values (v_user, v_invite.household_id, 'member', v_invite.created_by);
  update public.household_invites set used_at = now(), used_by = v_user where id = v_invite.id;
  if v_name is not null then
    perform public.profile_write_name(v_user, v_name);
  end if;
  perform public.platform_audit('member_joined', v_invite.household_id, v_user, jsonb_build_object('invite', v_invite.id));
  return (select jsonb_build_object('id', h.id, 'name', h.name) from public.households h where h.id = v_invite.household_id);
end
$$;

-- Creates a household from a platform owner invite and makes the caller its owner. Returns {id, name}, or
-- null when the link doesn't work.
create function public.household_create_from_owner_invite(p_code text, p_household_name text, p_preferred_name text default null)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := public.household_require_user();
  v_household_name text := public.household_clean_name(p_household_name, 60);
  v_name text := public.household_clean_name(p_preferred_name, 40);
  v_invite public.household_invites;
  v_household uuid;
begin
  if v_household_name is null then
    raise exception 'Name your household' using errcode = 'HH020';
  end if;
  if exists (select 1 from public.household_members m where m.user_id = v_user) then
    raise exception 'You''re already in a household' using errcode = 'HH015';
  end if;
  perform public.households_require_enabled();
  perform public.household_count_attempt(v_user);
  v_invite := public.household_lock_invite(p_code, 'owner');
  if v_invite.id is null then
    return null;
  end if;
  insert into public.households (name, created_by) values (v_household_name, v_user) returning id into v_household;
  insert into public.household_members (user_id, household_id, role, added_by)
    values (v_user, v_household, 'owner', v_invite.created_by);
  update public.household_invites set used_at = now(), used_by = v_user where id = v_invite.id;
  if v_name is not null then
    perform public.profile_write_name(v_user, v_name);
  end if;
  perform public.household_seed(v_household);
  perform public.platform_audit('household_created', v_household, v_user,
    jsonb_build_object('invite', v_invite.id, 'name', v_household_name));
  return jsonb_build_object('id', v_household, 'name', v_household_name);
end
$$;

-- Household owner --------------------------------------------------------------------------------------------

create function public.household_rename(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_household uuid := public.household_require_owner();
  v_name text := public.household_clean_name(p_name, 60);
  v_old text;
begin
  if v_name is null then
    raise exception 'Name your household' using errcode = 'HH020';
  end if;
  select h.name into v_old from public.households h where h.id = v_household for update;
  update public.households set name = v_name where id = v_household;
  perform public.platform_audit('household_renamed', v_household, null, jsonb_build_object('from', v_old, 'to', v_name));
  return jsonb_build_object('id', v_household, 'name', v_name);
end
$$;

-- Returns {id, code, expires_at}. The code is shown only now; at most 10 open invites per household.
create function public.household_create_member_invite() returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_household uuid := public.household_require_owner();
  v_code text := public.household_new_code();
  v_invite public.household_invites;
begin
  perform public.households_require_enabled();
  perform 1 from public.households h where h.id = v_household for update;
  if (select count(*) from public.household_invites i
      where i.household_id = v_household and i.used_at is null and i.revoked_at is null
        and i.expires_at > statement_timestamp()) >= 10 then
    raise exception 'Cancel an open invite link first (10 at most)' using errcode = 'HH018';
  end if;
  insert into public.household_invites (kind, household_id, code_hash, created_by)
    values ('member', v_household, public.household_code_hash(v_code), auth.uid())
    returning * into v_invite;
  perform public.platform_audit('member_invite_created', v_household, null, jsonb_build_object('invite', v_invite.id));
  return jsonb_build_object('id', v_invite.id, 'code', v_code, 'expires_at', v_invite.expires_at);
end
$$;

-- The household's invites from the last 30 days, newest first. Dates and names only, never codes.
create function public.household_list_invites() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_household uuid := public.household_require_owner();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', i.id, 'status', public.household_invite_status(i),
        'created_at', i.created_at, 'expires_at', i.expires_at, 'used_at', i.used_at, 'revoked_at', i.revoked_at,
        'created_by_name', case when i.created_by is not null then public.display_name(i.created_by) end,
        'used_by_name', case when i.used_by is not null then public.display_name(i.used_by) end)
      order by i.created_at desc, i.id)
    from public.household_invites i
    where i.household_id = v_household and i.kind = 'member'
      and greatest(i.created_at, i.used_at, i.revoked_at) > statement_timestamp() - interval '30 days'), '[]'::jsonb);
end
$$;

create function public.household_revoke_invite(p_invite uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_household uuid := public.household_require_owner();
begin
  update public.household_invites set revoked_at = now()
    where id = p_invite and household_id = v_household and kind = 'member' and used_at is null and revoked_at is null;
  if not found then
    raise exception 'That invite link isn''t open' using errcode = 'HH019';
  end if;
  perform public.platform_audit('member_invite_revoked', v_household, null, jsonb_build_object('invite', p_invite));
end
$$;

-- Makes a member an owner or an owner a member. The household always keeps at least one owner.
create function public.household_set_role(p_user uuid, p_role text) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_household uuid := public.household_require_owner();
  v_role text;
begin
  if p_role is null or p_role not in ('owner', 'member') then
    raise exception 'Choose owner or member' using errcode = 'HH020';
  end if;
  perform 1 from public.household_members m where m.household_id = v_household order by m.user_id for update;
  select m.role into v_role from public.household_members m where m.user_id = p_user and m.household_id = v_household;
  if v_role is null then
    raise exception 'That person isn''t in this household' using errcode = 'HH019';
  end if;
  if v_role = p_role then
    return;
  end if;
  if p_role = 'member' and not exists (select 1 from public.household_members m
      where m.household_id = v_household and m.role = 'owner' and m.user_id <> p_user) then
    raise exception 'Make someone else an owner first' using errcode = 'HH016';
  end if;
  update public.household_members set role = p_role where user_id = p_user and household_id = v_household;
  perform public.platform_audit('member_role_set', v_household, p_user, jsonb_build_object('from', v_role, 'to', p_role));
end
$$;

create function public.household_remove_member(p_user uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_household uuid := public.household_require_owner();
begin
  if p_user = auth.uid() then
    raise exception 'Use Leave household to leave' using errcode = 'HH021';
  end if;
  perform public.household_drop_member(p_user, v_household, 'member_removed');
end
$$;

-- Household member -------------------------------------------------------------------------------------------

-- The last owner can leave only when nobody else is left.
create function public.household_leave() returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := public.household_require_user();
  v_household uuid := public.current_household_id();
begin
  if v_household is null then
    raise exception 'You''re not in a household' using errcode = 'HH017';
  end if;
  perform public.household_drop_member(v_user, v_household, 'member_left');
end
$$;

-- Platform admin ---------------------------------------------------------------------------------------------
-- Household names, members and invites only. Never any household's module data (plan 2.7).

-- Returns {id, code, expires_at}; the code is shown only now. Works while the switch is off, but the invite
-- can't be used until it's on.
create function public.platform_create_owner_invite(p_note text default null) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_admin uuid := public.platform_require_admin();
  v_note text := public.household_clean_name(p_note, 100);
  v_code text := public.household_new_code();
  v_invite public.household_invites;
begin
  insert into public.household_invites (kind, code_hash, note, created_by)
    values ('owner', public.household_code_hash(v_code), v_note, v_admin)
    returning * into v_invite;
  perform public.platform_audit('owner_invite_created', null, null, jsonb_build_object('invite', v_invite.id, 'note', v_note));
  return jsonb_build_object('id', v_invite.id, 'code', v_code, 'expires_at', v_invite.expires_at);
end
$$;

-- Owner invites, newest first, with who used them. Never codes.
create function public.platform_list_invites() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.platform_require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', i.id, 'status', public.household_invite_status(i), 'note', i.note,
        'created_at', i.created_at, 'expires_at', i.expires_at, 'used_at', i.used_at, 'revoked_at', i.revoked_at,
        'used_by', case when i.used_by is not null then jsonb_build_object(
          'id', i.used_by, 'display_name', public.display_name(i.used_by),
          'email', (select u.email from auth.users u where u.id = i.used_by)) end,
        'household', (select jsonb_build_object('id', h.id, 'name', h.name)
          from public.household_members m join public.households h on h.id = m.household_id
          where m.user_id = i.used_by))
      order by i.created_at desc, i.id)
    from public.household_invites i where i.kind = 'owner'), '[]'::jsonb);
end
$$;

-- Revokes any open invite: an owner invite, or a household's member invite.
create function public.platform_revoke_invite(p_invite uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_household uuid;
begin
  perform public.platform_require_admin();
  update public.household_invites set revoked_at = now()
    where id = p_invite and used_at is null and revoked_at is null
    returning household_id into v_household;
  if not found then
    raise exception 'That invite link isn''t open' using errcode = 'HH019';
  end if;
  perform public.platform_audit('invite_revoked', v_household, null, jsonb_build_object('invite', p_invite));
end
$$;

-- Every household with its members (display names, Google emails, roles) and open invite count.
create function public.platform_households() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.platform_require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', h.id, 'name', h.name, 'created_at', h.created_at, 'disabled_at', h.disabled_at,
        'scans_enabled', h.scans_enabled,
        'open_invites', (select count(*) from public.household_invites i
          where i.household_id = h.id and i.used_at is null and i.revoked_at is null and i.expires_at > statement_timestamp()),
        'members', coalesce((
          select jsonb_agg(jsonb_build_object(
              'id', m.user_id, 'display_name', public.display_name(m.user_id), 'role', m.role, 'joined_at', m.joined_at,
              'email', (select u.email from auth.users u where u.id = m.user_id))
            order by m.role = 'owner' desc, m.joined_at, m.user_id)
          from public.household_members m where m.household_id = h.id), '[]'::jsonb))
      order by h.created_at, h.id)
    from public.households h), '[]'::jsonb);
end
$$;

-- Switching a household off hides all its data from its members straight away; switching it on restores it.
create function public.platform_set_household_disabled(p_household uuid, p_disabled boolean) returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform public.platform_require_admin();
  if p_disabled is null then
    raise exception 'Choose on or off' using errcode = 'HH020';
  end if;
  update public.households
    set disabled_at = case when p_disabled then coalesce(disabled_at, now()) end
    where id = p_household;
  if not found then
    raise exception 'Household not found' using errcode = 'HH019';
  end if;
  perform public.platform_audit(case when p_disabled then 'household_disabled' else 'household_enabled' end, p_household);
end
$$;

create function public.platform_set_household_scans(p_household uuid, p_enabled boolean) returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform public.platform_require_admin();
  if p_enabled is null then
    raise exception 'Choose on or off' using errcode = 'HH020';
  end if;
  update public.households set scans_enabled = p_enabled where id = p_household;
  if not found then
    raise exception 'Household not found' using errcode = 'HH019';
  end if;
  perform public.platform_audit('household_scans_set', p_household, null, jsonb_build_object('enabled', p_enabled));
end
$$;

-- Same owner rule as household_remove_member.
create function public.platform_remove_member(p_user uuid) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_household uuid;
begin
  perform public.platform_require_admin();
  select m.household_id into v_household from public.household_members m where m.user_id = p_user;
  if v_household is null then
    raise exception 'That person isn''t in a household' using errcode = 'HH019';
  end if;
  perform public.household_drop_member(p_user, v_household, 'platform_member_removed');
end
$$;

create function public.platform_get_settings() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.platform_require_admin();
  return (select jsonb_build_object(
      'multi_household_enabled', s.multi_household_enabled,
      'daily_receipt_scan_cap', s.daily_receipt_scan_cap,
      'daily_card_scan_cap', s.daily_card_scan_cap,
      'dictionary_min_households', s.dictionary_min_households,
      'updated_at', s.updated_at)
    from public.platform_settings s where s.singleton);
end
$$;

-- Null leaves a setting as it is. Returns the settings after the change.
create function public.platform_update_settings(
  p_multi_household_enabled boolean default null,
  p_daily_receipt_scan_cap integer default null,
  p_daily_card_scan_cap integer default null,
  p_dictionary_min_households integer default null
) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
begin
  perform public.platform_require_admin();
  if p_daily_receipt_scan_cap < 0 or p_daily_card_scan_cap < 0 then
    raise exception 'Scan caps can''t be negative' using errcode = 'HH020';
  end if;
  if p_dictionary_min_households < 3 then
    raise exception 'The dictionary needs at least 3 households' using errcode = 'HH020';
  end if;
  v_before := public.platform_get_settings();
  update public.platform_settings set
    multi_household_enabled = coalesce(p_multi_household_enabled, multi_household_enabled),
    daily_receipt_scan_cap = coalesce(p_daily_receipt_scan_cap, daily_receipt_scan_cap),
    daily_card_scan_cap = coalesce(p_daily_card_scan_cap, daily_card_scan_cap),
    dictionary_min_households = coalesce(p_dictionary_min_households, dictionary_min_households),
    updated_at = now()
    where singleton;
  v_after := public.platform_get_settings();
  perform public.platform_audit('platform_settings_updated', null, null,
    jsonb_build_object('before', v_before - 'updated_at', 'after', v_after - 'updated_at'));
  return v_after;
end
$$;

-- Newest first. p_before is the id of the last entry already shown; p_limit is 1 to 200 (default 50).
create function public.platform_audit_log(p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.platform_require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', l.id, 'at', l.at, 'action', l.action, 'details', l.details,
        'actor', case when l.actor is not null then jsonb_build_object('id', l.actor,
          'display_name', public.display_name(l.actor), 'email', (select u.email from auth.users u where u.id = l.actor)) end,
        'household', case when l.household_id is not null then jsonb_build_object('id', l.household_id,
          'name', (select h.name from public.households h where h.id = l.household_id)) end,
        'target', case when l.target_user is not null then jsonb_build_object('id', l.target_user,
          'display_name', public.display_name(l.target_user), 'email', (select u.email from auth.users u where u.id = l.target_user)) end)
      order by l.id desc)
    from (select * from public.platform_audit_log a
          where p_before is null or a.id < p_before
          order by a.id desc
          limit least(greatest(coalesce(p_limit, 50), 1), 200)) l), '[]'::jsonb);
end
$$;

do $$
declare
  fn regprocedure;
begin
  for fn in select unnest(array[
    'public.household_context()', 'public.profile_set_preferred_name(text)', 'public.invite_preview(text)',
    'public.household_redeem_member_invite(text,text)', 'public.household_create_from_owner_invite(text,text,text)',
    'public.household_rename(text)', 'public.household_create_member_invite()', 'public.household_list_invites()',
    'public.household_revoke_invite(uuid)', 'public.household_set_role(uuid,text)', 'public.household_remove_member(uuid)',
    'public.household_leave()', 'public.platform_create_owner_invite(text)', 'public.platform_list_invites()',
    'public.platform_revoke_invite(uuid)', 'public.platform_households()',
    'public.platform_set_household_disabled(uuid,boolean)', 'public.platform_set_household_scans(uuid,boolean)',
    'public.platform_remove_member(uuid)', 'public.platform_get_settings()',
    'public.platform_update_settings(boolean,integer,integer,integer)', 'public.platform_audit_log(bigint,integer)'
  ]::regprocedure[])
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to authenticated', fn);
  end loop;
end
$$;

commit;
