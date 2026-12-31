begin;

create function public.household_session()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object(
      'remaining_ms', greatest(0, floor(extract(epoch from
        (s.created_at + interval '8 hours' - statement_timestamp())) * 1000)),
      'member', exists (select 1 from public.household_members where user_id = s.user_id)
    )
    from auth.sessions s
    where s.id = (auth.jwt()->>'session_id')::uuid and s.user_id = auth.uid()
  ), '{"remaining_ms":null,"member":false}'::jsonb)
$$;

revoke execute on function public.household_session() from public, anon, authenticated;
grant execute on function public.household_session() to authenticated;

-- Also deny household APIs to expired sessions and signed-out JWTs, on every Supabase plan.
create or replace function public.household_is_member() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from auth.sessions s
    join public.household_members m on m.user_id = s.user_id
    where s.id = (auth.jwt()->>'session_id')::uuid and s.user_id = auth.uid()
      and s.created_at + interval '8 hours' > statement_timestamp()
  )
$$;

commit;
