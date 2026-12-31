begin;

lock table public.shopping_members in share row exclusive mode;

create table public.household_members (
  user_id uuid primary key references auth.users(id) on delete cascade
);

alter table public.household_members enable row level security;
revoke all on public.household_members from public, anon, authenticated;

insert into public.household_members (user_id)
  select user_id from public.shopping_members;

create function public.household_is_member() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.household_members where user_id = auth.uid())
$$;

revoke execute on function public.household_is_member() from public, anon, authenticated;
grant execute on function public.household_is_member() to authenticated;

-- Keep the existing RPC and policy contract so deployed Shopping List Pal builds keep working.
create or replace function public.shopping_is_member() returns boolean
language sql stable security invoker set search_path = ''
as $$
  select public.household_is_member()
$$;

comment on table public.shopping_members is
  'Legacy membership rows retained on migration. Manage approvals in public.household_members.';

commit;
