begin;

alter table public.todo_tasks
  add column repeat_days smallint check (repeat_days is null or (repeat_days in (1, 7, 14) and due_date is not null)),
  add column repeat_spawned boolean not null default false;

-- Keep the creation receipt even if the task was moved, archived or deleted before a retry.
create table public.todo_create_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid not null,
  primary key (user_id, task_id)
);
alter table public.todo_create_receipts enable row level security;
revoke all on public.todo_create_receipts from public, anon, authenticated;

create function public.todo_create_task(
  p_id uuid, p_personal boolean, p_title text, p_due_date date, p_due_time time,
  p_notes text, p_repeat_days smallint, p_created_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  task public.todo_tasks;
begin
  perform public.todo_require_member();
  insert into public.todo_create_receipts (user_id, task_id)
    values (auth.uid(), p_id) on conflict do nothing;
  if found then
    insert into public.todo_tasks (id, owner_id, title, due_date, due_time, notes, repeat_days, created_by, created_at)
    values (p_id, case when p_personal then auth.uid() else null end, btrim(p_title), p_due_date,
      p_due_time, p_notes, p_repeat_days, auth.uid(), least(coalesce(p_created_at, now()), now()))
    returning * into task;
  else
    select * into task from public.todo_tasks
      where id = p_id and archived_at is null and (owner_id is null or owner_id = auth.uid());
    if not found then return null; end if;
  end if;
  return to_jsonb(task);
end
$$;

create function public.todo_edit_task(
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
    where id = p_task;
  if task.owner_id is null and new_owner is not null then
    perform public.todo_bump_household();
  end if;
  return p_task;
end
$$;

create function public.todo_spawn_repeat() returns trigger
language plpgsql set search_path = ''
as $$
begin
  insert into public.todo_tasks (owner_id, title, due_date, due_time, notes, repeat_days, created_by)
    values (new.owner_id, new.title, new.due_date + new.repeat_days, new.due_time, new.notes,
      new.repeat_days, new.created_by);
  new.repeat_spawned := true;
  return new;
end
$$;

-- The transition and the new occurrence commit together, even for older cached clients.
create trigger todo_spawn_repeat before update of done_at on public.todo_tasks
  for each row when (old.done_at is null and new.done_at is not null
    and new.repeat_days is not null and not old.repeat_spawned)
  execute function public.todo_spawn_repeat();

revoke execute on function public.todo_create_task(uuid, boolean, text, date, time, text, smallint, timestamptz),
  public.todo_edit_task(uuid, boolean, text, date, time, text, smallint), public.todo_spawn_repeat()
  from public, anon, authenticated;
grant execute on function public.todo_create_task(uuid, boolean, text, date, time, text, smallint, timestamptz),
  public.todo_edit_task(uuid, boolean, text, date, time, text, smallint) to authenticated;

commit;
