import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { Snapshot, TaskDetails } from './model';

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
  return {
    snapshot: () => call<Snapshot>('todo_snapshot'),
    save: (task: string | null, details: TaskDetails) => call<string>('todo_save_task', {
      p_task: task, p_personal: details.personal, p_title: details.title,
      p_due_date: details.dueDate, p_due_time: details.dueTime,
    }),
    setDone: (task: string, done: boolean, at: string) => call('todo_set_done', { p_task: task, p_done: done, p_at: at }),
    archive: (task: string) => call('todo_archive', { p_task: task }),
    archiveDone: (personal: boolean) => call<number>('todo_archive_done', { p_personal: personal }),
    remove: (task: string) => call('todo_delete', { p_task: task }),
  };
}
