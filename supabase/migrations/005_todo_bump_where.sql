create or replace function public.todo_bump_household() returns void
language sql security definer set search_path = ''
as $$
  update public.todo_household set revision = revision + 1 where singleton
$$;
revoke execute on function public.todo_bump_household() from public, anon, authenticated;
