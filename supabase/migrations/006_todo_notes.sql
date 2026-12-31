begin;

-- Optional notes under a task, for example a phone number or an address.
-- They follow the task's existing visibility: todo_snapshot and Realtime already return every column.
alter table public.todo_tasks
  add column notes text check (notes is null or char_length(notes) <= 2000);

-- Adds p_notes. The five-argument version from 004 stays so app copies cached before this
-- update keep working; it never touches notes.
create function public.todo_save_task(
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
    insert into public.todo_tasks (owner_id, title, due_date, due_time, notes, created_by)
    values (new_owner, btrim(p_title), p_due_date, p_due_time, clean_notes, auth.uid())
    returning * into task;
    return task.id;
  end if;
  task := public.todo_lock_task(p_task);
  if task.archived_at is not null then
    raise exception 'Archived tasks can’t be changed' using errcode = 'TD002';
  end if;
  update public.todo_tasks
    set owner_id = new_owner, title = btrim(p_title), due_date = p_due_date, due_time = p_due_time, notes = clean_notes
    where id = p_task;
  if task.owner_id is null and new_owner is not null then
    perform public.todo_bump_household();
  end if;
  return p_task;
end
$$;

revoke execute on function public.todo_save_task(uuid, boolean, text, date, time, text) from public, anon, authenticated;
grant execute on function public.todo_save_task(uuid, boolean, text, date, time, text) to authenticated;

commit;
