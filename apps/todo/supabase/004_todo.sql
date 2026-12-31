-- DRAFT for the To Do app. Don't run it yet.
-- At integration it moves to supabase/migrations/004_todo.sql, after 003_shared_household_members.sql.
-- Then run it once in the Supabase SQL Editor.

begin;

-- owner_id null = the shared household list; otherwise that person's private list.
create table public.todo_tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  due_date date,
  due_time time,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  done_at timestamptz,
  done_by uuid references auth.users(id) on delete set null,
  archived_at timestamptz,
  archived_by uuid references auth.users(id) on delete set null,
  check (due_time is null or due_date is not null),
  check (archived_at is null or done_at is not null)
);

create index todo_tasks_active on public.todo_tasks (owner_id, created_at) where archived_at is null;
create index todo_tasks_history on public.todo_tasks (archived_at desc) where archived_at is not null;

-- Bumped when a household task disappears from other members' view (moved to a private list or deleted),
-- because those rows no longer pass RLS and so can't notify them through Realtime.
create table public.todo_household (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0
);
insert into public.todo_household default values;

alter table public.todo_tasks enable row level security;
alter table public.todo_household enable row level security;

revoke all on public.todo_tasks, public.todo_household from public, anon, authenticated;
grant select on public.todo_tasks, public.todo_household to authenticated;

create policy todo_visible_tasks on public.todo_tasks
  for select to authenticated
  using ((select public.household_is_member()) and (owner_id is null or owner_id = (select auth.uid())));
create policy todo_household_revision on public.todo_household
  for select to authenticated using ((select public.household_is_member()));

create function public.todo_require_member() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.household_is_member() then
    raise exception 'Household access is required' using errcode = '42501';
  end if;
end
$$;

create function public.todo_lock_task(p_task uuid) returns public.todo_tasks
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
begin
  perform public.todo_require_member();
  select * into task from public.todo_tasks
    where id = p_task and (owner_id is null or owner_id = auth.uid())
    for update;
  if not found then
    raise exception 'This task is no longer available' using errcode = 'TD001';
  end if;
  return task;
end
$$;

create function public.todo_bump_household() returns void
language sql security definer set search_path = ''
as $$
  update public.todo_household set revision = revision + 1
$$;

create function public.todo_snapshot() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if not public.household_is_member() then
    return jsonb_build_object('member', false, 'me', me, 'tasks', '[]'::jsonb, 'history', '[]'::jsonb, 'people', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'member', true,
    'me', me,
    'tasks', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.created_at, t.id)
      from public.todo_tasks t
      where t.archived_at is null and (t.owner_id is null or t.owner_id = me)
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.archived_at desc, h.id)
      from (
        select * from public.todo_tasks t
        where t.archived_at is not null and (t.owner_id is null or t.owner_id = me)
        order by t.archived_at desc, t.id
        limit 300
      ) h
    ), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('id', u.id, 'name', coalesce(
        nullif(btrim(u.raw_user_meta_data->>'full_name'), ''),
        nullif(btrim(u.raw_user_meta_data->>'name'), ''),
        'Someone'
      )))
      from public.household_members m join auth.users u on u.id = m.user_id
    ), '[]'::jsonb)
  );
end
$$;

create function public.todo_save_task(
  p_task uuid, p_personal boolean, p_title text, p_due_date date, p_due_time time
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
  new_owner uuid := case when p_personal then auth.uid() else null end;
begin
  perform public.todo_require_member();
  if p_due_time is not null and p_due_date is null then
    raise exception 'Choose a due date before adding a time' using errcode = 'TD003';
  end if;
  if p_task is null then
    insert into public.todo_tasks (owner_id, title, due_date, due_time, created_by)
    values (new_owner, btrim(p_title), p_due_date, p_due_time, auth.uid())
    returning * into task;
    return task.id;
  end if;
  task := public.todo_lock_task(p_task);
  if task.archived_at is not null then
    raise exception 'Archived tasks can’t be changed' using errcode = 'TD002';
  end if;
  update public.todo_tasks
    set owner_id = new_owner, title = btrim(p_title), due_date = p_due_date, due_time = p_due_time
    where id = p_task;
  if task.owner_id is null and new_owner is not null then
    perform public.todo_bump_household();
  end if;
  return p_task;
end
$$;

create function public.todo_set_done(p_task uuid, p_done boolean, p_at timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
begin
  task := public.todo_lock_task(p_task);
  if task.archived_at is not null then
    raise exception 'Archived tasks can’t be changed' using errcode = 'TD002';
  end if;
  if p_done and task.done_at is null then
    -- Offline taps keep their own time, but never before the task existed or in the future.
    update public.todo_tasks
      set done_at = least(greatest(coalesce(p_at, clock_timestamp()), task.created_at), clock_timestamp()),
        done_by = auth.uid()
      where id = p_task;
  elsif not p_done then
    update public.todo_tasks set done_at = null, done_by = null where id = p_task;
  end if;
end
$$;

create function public.todo_archive(p_task uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
begin
  task := public.todo_lock_task(p_task);
  if task.archived_at is not null then return; end if;
  if task.done_at is null then
    raise exception 'Cross off a task before archiving it' using errcode = 'TD004';
  end if;
  update public.todo_tasks set archived_at = clock_timestamp(), archived_by = auth.uid() where id = p_task;
end
$$;

create function public.todo_archive_done(p_personal boolean) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  archived integer;
begin
  perform public.todo_require_member();
  update public.todo_tasks set archived_at = clock_timestamp(), archived_by = auth.uid()
    where archived_at is null and done_at is not null
      and owner_id is not distinct from (case when p_personal then auth.uid() else null end);
  get diagnostics archived = row_count;
  return archived;
end
$$;

create function public.todo_delete(p_task uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
begin
  task := public.todo_lock_task(p_task);
  delete from public.todo_tasks where id = p_task;
  if task.owner_id is null then
    perform public.todo_bump_household();
  end if;
end
$$;

revoke execute on function public.todo_require_member(), public.todo_lock_task(uuid), public.todo_bump_household(),
  public.todo_snapshot(), public.todo_save_task(uuid, boolean, text, date, time),
  public.todo_set_done(uuid, boolean, timestamptz), public.todo_archive(uuid),
  public.todo_archive_done(boolean), public.todo_delete(uuid)
  from public, anon, authenticated;
grant execute on function public.todo_snapshot(), public.todo_save_task(uuid, boolean, text, date, time),
  public.todo_set_done(uuid, boolean, timestamptz), public.todo_archive(uuid),
  public.todo_archive_done(boolean), public.todo_delete(uuid)
  to authenticated;

alter publication supabase_realtime add table public.todo_tasks, public.todo_household;

commit;
