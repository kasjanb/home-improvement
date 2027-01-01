begin;

alter table public.todo_tasks add column household_id uuid references public.households(id);
alter table public.todo_household add column household_id uuid references public.households(id);

do $$
declare
  our_home constant uuid := '00000000-0000-4000-8000-000000000001';
  task_count bigint;
  revision_count bigint;
begin
  select count(*) into task_count from public.todo_tasks;
  select count(*) into revision_count from public.todo_household;

  update public.todo_tasks set household_id = our_home where household_id is null;
  update public.todo_household set household_id = our_home where singleton and household_id is null;

  if task_count <> (select count(*) from public.todo_tasks where household_id = our_home)
      or revision_count <> (select count(*) from public.todo_household where household_id = our_home) then
    raise exception 'To Do household backfill lost rows';
  end if;
end
$$;

alter table public.todo_tasks
  alter column household_id set not null,
  alter column household_id set default public.current_household_id();

drop index public.todo_tasks_active, public.todo_tasks_history;
create index todo_tasks_active on public.todo_tasks (household_id, owner_id, created_at) where archived_at is null;
create index todo_tasks_history on public.todo_tasks (household_id, archived_at desc) where archived_at is not null;

alter table public.todo_household drop column singleton, add primary key (household_id);

alter policy todo_visible_tasks on public.todo_tasks
  using (household_id = (select public.current_household_id()) and (owner_id is null or owner_id = (select auth.uid())));
alter policy todo_household_revision on public.todo_household
  using (household_id = (select public.current_household_id()));

create function public.household_seed_todo(p_household uuid) returns void
language sql set search_path = ''
as $$
  insert into public.todo_household (household_id) values (p_household)
  on conflict (household_id) do nothing
$$;

revoke execute on function public.household_seed_todo(uuid) from public, anon, authenticated;
select public.household_seed_todo(id) from public.households;

create or replace function public.todo_lock_task(p_task uuid) returns public.todo_tasks
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
begin
  perform public.todo_require_member();
  select * into task from public.todo_tasks
    where id = p_task and household_id = public.current_household_id()
      and (owner_id is null or owner_id = auth.uid())
    for update;
  if not found then
    raise exception 'This task is no longer available' using errcode = 'TD001';
  end if;
  return task;
end
$$;

create or replace function public.todo_bump_household() returns void
language sql security definer set search_path = ''
as $$
  update public.todo_household set revision = revision + 1
    where household_id = public.current_household_id()
$$;

create or replace function public.todo_snapshot() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  household uuid := public.current_household_id();
begin
  if household is null then
    return jsonb_build_object('member', false, 'me', me, 'tasks', '[]'::jsonb, 'history', '[]'::jsonb, 'people', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'member', true,
    'me', me,
    'household_id', household,
    'tasks', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.created_at, t.id)
      from public.todo_tasks t
      where t.household_id = household and t.archived_at is null and (t.owner_id is null or t.owner_id = me)
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.archived_at desc, h.id)
      from (
        select * from public.todo_tasks t
        where t.household_id = household and t.archived_at is not null and (t.owner_id is null or t.owner_id = me)
        order by t.archived_at desc, t.id
        limit 300
      ) h
    ), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', public.display_name(m.user_id)))
      from public.household_members m
      where m.household_id = household
    ), '[]'::jsonb)
  );
end
$$;

create or replace function public.todo_save_task(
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
    insert into public.todo_tasks (household_id, owner_id, title, due_date, due_time, created_by)
    values (public.current_household_id(), new_owner, btrim(p_title), p_due_date, p_due_time, auth.uid())
    returning * into task;
    return task.id;
  end if;
  task := public.todo_lock_task(p_task);
  if task.archived_at is not null then
    raise exception 'Archived tasks can’t be changed' using errcode = 'TD002';
  end if;
  update public.todo_tasks
    set owner_id = new_owner, title = btrim(p_title), due_date = p_due_date, due_time = p_due_time
    where id = p_task and household_id = task.household_id;
  if task.owner_id is null and new_owner is not null then
    perform public.todo_bump_household();
  end if;
  return p_task;
end
$$;

create or replace function public.todo_save_task(
  p_task uuid, p_personal boolean, p_title text, p_due_date date, p_due_time time, p_notes text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
  new_owner uuid := case when p_personal then auth.uid() else null end;
  clean_notes text := nullif(btrim(replace(p_notes, E'\r\n', E'\n'), E' \t\r\n'), '');
begin
  perform public.todo_require_member();
  if p_due_time is not null and p_due_date is null then
    raise exception 'Choose a due date before adding a time' using errcode = 'TD003';
  end if;
  if char_length(clean_notes) > 2000 then
    raise exception 'Notes can be up to 2,000 characters' using errcode = 'TD005';
  end if;
  if p_task is null then
    insert into public.todo_tasks (household_id, owner_id, title, due_date, due_time, notes, created_by)
    values (public.current_household_id(), new_owner, btrim(p_title), p_due_date, p_due_time, clean_notes, auth.uid())
    returning * into task;
    return task.id;
  end if;
  task := public.todo_lock_task(p_task);
  if task.archived_at is not null then
    raise exception 'Archived tasks can’t be changed' using errcode = 'TD002';
  end if;
  update public.todo_tasks
    set owner_id = new_owner, title = btrim(p_title), due_date = p_due_date, due_time = p_due_time, notes = clean_notes
    where id = p_task and household_id = task.household_id;
  if task.owner_id is null and new_owner is not null then
    perform public.todo_bump_household();
  end if;
  return p_task;
end
$$;

create or replace function public.todo_create_task(
  p_id uuid, p_personal boolean, p_title text, p_due_date date, p_due_time time,
  p_notes text, p_repeat_days smallint, p_created_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
  household uuid := public.current_household_id();
begin
  perform public.todo_require_member();
  insert into public.todo_create_receipts (user_id, task_id)
    values (auth.uid(), p_id) on conflict do nothing;
  if found then
    insert into public.todo_tasks (id, household_id, owner_id, title, due_date, due_time, notes, repeat_days, created_by, created_at)
    values (p_id, household, case when p_personal then auth.uid() else null end, btrim(p_title), p_due_date,
      p_due_time, p_notes, p_repeat_days, auth.uid(), least(coalesce(p_created_at, now()), now()))
    returning * into task;
  else
    select * into task from public.todo_tasks
      where id = p_id and household_id = household and archived_at is null and (owner_id is null or owner_id = auth.uid());
    if not found then return null; end if;
  end if;
  return to_jsonb(task);
end
$$;

create or replace function public.todo_edit_task(
  p_task uuid, p_personal boolean, p_title text, p_due_date date, p_due_time time,
  p_notes text, p_repeat_days smallint
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
  new_owner uuid := case when p_personal then auth.uid() else null end;
  clean_notes text := nullif(btrim(replace(p_notes, E'\r\n', E'\n'), E' \t\r\n'), '');
begin
  task := public.todo_lock_task(p_task);
  if task.archived_at is not null then
    raise exception 'Archived tasks can’t be changed' using errcode = 'TD002';
  end if;
  update public.todo_tasks
    set owner_id = new_owner, title = btrim(p_title), due_date = p_due_date, due_time = p_due_time,
      notes = clean_notes, repeat_days = p_repeat_days
    where id = p_task and household_id = task.household_id;
  if task.owner_id is null and new_owner is not null then
    perform public.todo_bump_household();
  end if;
  return p_task;
end
$$;

create or replace function public.todo_set_done(p_task uuid, p_done boolean, p_at timestamptz)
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
      where id = p_task and household_id = task.household_id;
  elsif not p_done then
    update public.todo_tasks set done_at = null, done_by = null
      where id = p_task and household_id = task.household_id;
  end if;
end
$$;

create or replace function public.todo_archive(p_task uuid) returns void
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
  update public.todo_tasks set archived_at = clock_timestamp(), archived_by = auth.uid()
    where id = p_task and household_id = task.household_id;
end
$$;

create or replace function public.todo_archive_done(p_personal boolean) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  archived integer;
begin
  perform public.todo_require_member();
  update public.todo_tasks set archived_at = clock_timestamp(), archived_by = auth.uid()
    where household_id = public.current_household_id() and archived_at is null and done_at is not null
      and owner_id is not distinct from (case when p_personal then auth.uid() else null end);
  get diagnostics archived = row_count;
  return archived;
end
$$;

create or replace function public.todo_delete(p_task uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
begin
  task := public.todo_lock_task(p_task);
  delete from public.todo_tasks where id = p_task and household_id = task.household_id;
  if task.owner_id is null then
    perform public.todo_bump_household();
  end if;
end
$$;

create or replace function public.todo_spawn_repeat() returns trigger
language plpgsql set search_path = ''
as $$
begin
  insert into public.todo_tasks (household_id, owner_id, title, due_date, due_time, notes, repeat_days, created_by)
    values (new.household_id, new.owner_id, new.title, new.due_date + new.repeat_days, new.due_time, new.notes,
      new.repeat_days, new.created_by);
  new.repeat_spawned := true;
  return new;
end
$$;

commit;
