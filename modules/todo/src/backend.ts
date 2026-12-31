import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { Snapshot, Task, TaskDetails } from './model';

export class TodoError extends Error {
  constructor(message: string, public readonly code: string, public readonly retryable: boolean) {
    super(message);
  }
}

function assertSuccess(error: { message: string; code: string } | null, status: number) {
  if (error) throw new TodoError(error.message, error.code, status === 0 || status >= 500 || status === 429);
}

export function backend(db: SupabaseClient) {
  const call = async <T = null>(name: string, args?: object): Promise<T> => {
    const { data, error, status } = await db.rpc(name, args);
    assertSuccess(error, status);
    return data as T;
  };
  const taskArgs = (details: TaskDetails) => ({
    p_personal: details.personal, p_title: details.title, p_due_date: details.dueDate,
    p_due_time: details.dueTime, p_notes: details.notes, p_repeat_days: details.repeatDays,
  });
  return {
    snapshot: () => call<Snapshot>('todo_snapshot'),
    create: (id: string, at: string, details: TaskDetails) =>
      call<Task | null>('todo_create_task', { ...taskArgs(details), p_id: id, p_created_at: at }),
    save: (task: string, details: TaskDetails) => call<string>('todo_edit_task', { ...taskArgs(details), p_task: task }),
    setDone: (task: string, done: boolean, at: string) => call('todo_set_done', { p_task: task, p_done: done, p_at: at }),
    archive: (task: string) => call('todo_archive', { p_task: task }),
    archiveDone: (personal: boolean) => call<number>('todo_archive_done', { p_personal: personal }),
    remove: (task: string) => call('todo_delete', { p_task: task }),
  };
}
