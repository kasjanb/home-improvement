export type ListKind = 'household' | 'personal';
export type RepeatDays = 1 | 7 | 14;
export const repeats: Record<RepeatDays, string> = { 1: 'Daily', 7: 'Weekly', 14: 'Every 2 weeks' };

export interface Task {
  id: string;
  owner_id: string | null;
  title: string;
  due_date: string | null;
  due_time: string | null;
  /** Optional for older snapshots. */
  notes?: string | null;
  repeat_days?: RepeatDays | null;
  created_by: string | null;
  created_at: string;
  done_at: string | null;
  done_by: string | null;
  archived_at: string | null;
  archived_by: string | null;
}

export interface TaskDetails {
  title: string;
  personal: boolean;
  dueDate: string | null;
  dueTime: string | null;
  notes: string | null;
  repeatDays: RepeatDays | null;
}

export interface Person {
  id: string;
  name: string;
}

export interface Snapshot {
  member: boolean;
  me: string | null;
  household_id?: string;
  tasks: Task[];
  history: Task[];
  people: Person[];
}

export type DueStatus = 'later' | 'soon' | 'today' | 'overdue';

export const listOf = (task: Task): ListKind => task.owner_id ? 'personal' : 'household';

function localDate(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function dueMoment(task: Task) {
  const date = localDate(task.due_date!);
  if (task.due_time) {
    const [hours, minutes] = task.due_time.split(':').map(Number);
    date.setHours(hours, minutes);
  } else {
    date.setDate(date.getDate() + 1);
  }
  return date;
}

function daysUntil(value: string, now: Date) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((localDate(value).getTime() - today.getTime()) / 86_400_000);
}

export function dueStatus(task: Task, now = new Date()): DueStatus | null {
  if (!task.due_date) return null;
  if (now >= dueMoment(task)) return 'overdue';
  const days = daysUntil(task.due_date, now);
  if (days <= 0) return 'today';
  return days <= 3 ? 'soon' : 'later';
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayMonth = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
export const longDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function dueLabel(task: Task, now = new Date()) {
  if (!task.due_date) return '';
  const time = task.due_time ? ` ${clock.format(dueMoment(task))}` : '';
  const days = daysUntil(task.due_date, now);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : weekday.format(localDate(task.due_date));
  return `${dueStatus(task, now) === 'overdue' ? 'Overdue · ' : 'Due '}${day}${time}`;
}

export function moment(iso: string, now = new Date()) {
  const date = new Date(iso);
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay ? clock.format(date) : `${dayMonth.format(date)} ${clock.format(date)}`;
}

export function personName(snapshot: Snapshot, id: string | null) {
  if (!id) return 'someone';
  if (id === snapshot.me) return 'you';
  const name = snapshot.people.find(person => person.id === id)?.name ?? 'someone';
  return name.split(/\s+/)[0];
}

function dueSortKey(task: Task) {
  return task.due_date ? dueMoment(task).getTime() : Number.POSITIVE_INFINITY;
}

export function sortTasks(tasks: Task[]) {
  const open = tasks.filter(task => !task.done_at)
    .sort((a, b) => dueSortKey(a) - dueSortKey(b) || a.created_at.localeCompare(b.created_at));
  const done = tasks.filter(task => task.done_at)
    .sort((a, b) => b.done_at!.localeCompare(a.done_at!));
  return { open, done };
}
