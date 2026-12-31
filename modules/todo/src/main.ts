import { approvalGate } from '@home-improvement/shared/auth';
import type { ModuleSession, MountedModule } from '@home-improvement/shared/module';
import { TodoError } from './backend';
import { dueStatus, listOf, sortTasks, type ListKind, type Task, type TaskDetails } from './model';
import { forgetOffline, pendingOffline, TodoSync } from './sync';
import { lists, renderHistory, renderShell, renderTasks } from './view';
import './style.css';

type Tab = ListKind | 'history';

export { forgetOffline, pendingOffline };

export function mount(root: HTMLElement, session: ModuleSession): MountedModule {
  root.classList.add('mod-todo');
  renderShell(root);
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => el<HTMLButtonElement>(id);
  const input = (id: string) => el<HTMLInputElement>(id);
  const select = (id: string) => el<HTMLSelectElement>(id);
  const addForm = el<HTMLFormElement>('add-form');
  const editDialog = el<HTMLDialogElement>('edit-dialog');
  const deleteDialog = el<HTMLDialogElement>('delete-dialog');
  let sync: TodoSync | null = null;
  let tab: Tab = 'household';
  let busy = false;
  let editing: Task | null = null;
  let deleteTarget: Task | null = null;
  let previous = new Map<string, boolean>();
  let notice = '';
  const expanded = new Set<string>();
  const textarea = (id: string) => el<HTMLTextAreaElement>(id);
  const notesValue = (id: string) => textarea(id).value.replace(/\r\n/g, '\n').trim() || null;

  function showNotice(message: string) {
    notice = message;
    const alert = el('notice');
    alert.textContent = message;
    alert.hidden = !message;
  }

  function gate(message: string, options: { retry?: boolean } = {}) {
    el('gate').hidden = false;
    el('todo').hidden = true;
    el('gate-message').textContent = message;
    button('gate-retry').hidden = !options.retry;
  }

  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

  function render() {
    const snapshot = sync?.snapshot;
    if (!sync) return;
    if (!snapshot) {
      gate(sync.problem || 'Connecting to your lists…', { retry: !!sync.problem });
      return;
    }
    const denied = approvalGate(snapshot.member, 'the household to-do lists');
    if (denied) {
      gate(denied.message, denied);
      return;
    }
    el('gate').hidden = true;
    el('todo').hidden = false;
    const canEdit = sync.ready && !busy;
    const state = el('sync-state');
    state.toggleAttribute('data-offline', !sync.ready || !sync.live);
    state.textContent = sync.problem
      ? `${sync.problem}${sync.pending ? ` · ${sync.pending} pending` : ''}`
      : sync.pending ? `${plural(sync.pending, 'change')} pending`
        : sync.live ? 'Up to date' : 'Connected · checking for updates';
    button('retry').hidden = !sync.problem && (sync.live || !sync.ready);
    showNotice(notice);
    for (const target of el('todo').querySelectorAll<HTMLButtonElement>('.tabs button')) {
      target.setAttribute('aria-pressed', String(target.dataset.tab === tab));
    }
    el('list-page').hidden = tab === 'history';
    el('history-page').hidden = tab !== 'history';
    button('add-task').disabled = busy;
    input('add-time').disabled = !input('add-date').value;
    const now = new Date();
    if (editing) {
      const current = sync.tasks.find(task => task.id === editing?.id);
      if (!current) {
        editDialog.close();
        showNotice('That task was archived or deleted on another device.');
      } else {
        button('edit-archive').hidden = !current.done_at;
        button('edit-archive').disabled = !canEdit || !!sync.pending;
      }
    }
    if (tab === 'history') {
      renderHistory(el('history'), snapshot, canEdit, !busy, now, expanded);
      return;
    }
    const tasks = sync.tasks.filter(task => listOf(task) === tab);
    const { open, done } = sortTasks(tasks);
    const overdue = open.filter(task => dueStatus(task, now) === 'overdue').length;
    el('list-eyebrow').textContent = lists[tab].eyebrow;
    el('list-heading').textContent = lists[tab].heading;
    el('count').textContent = [`${open.length} to do`, `${done.length} done`, overdue ? `${overdue} overdue` : ''].filter(Boolean).join(' · ');
    input('task-title').placeholder = tab === 'household' ? 'e.g. Take out the bins' : 'e.g. Book a dentist appointment';
    renderTasks(el('tasks'), snapshot, tasks, tab, canEdit, previous, now, expanded, canEdit && !sync.pending,
      id => sync?.queuedAddition(id) ?? false);
    previous = new Map(tasks.map(task => [task.id, !!task.done_at]));
    const archiveAll = button('archive-all');
    archiveAll.hidden = !done.length;
    archiveAll.disabled = !canEdit || !!sync.pending;
    archiveAll.title = sync.pending ? 'Wait for changes to sync before archiving' : '';
    archiveAll.querySelector('span')!.textContent = `Archive all done (${done.length})`;
  }

  function mutationMessage(error: unknown, fallback: string) {
    if (error instanceof TodoError) {
      if (error.code === 'TD001') return 'That task was deleted on another device.';
      if (error.code === 'TD002') return 'That task was already archived.';
      if (error.code === 'TD004') return error.message;
      if (error.code === 'PGRST202') return 'Editing needs the latest To Do database update.';
      if (error.retryable) return 'Couldn’t reach your lists. Reconnect and check the list before trying again.';
    }
    return fallback;
  }

  async function mutate(action: (current: TodoSync) => Promise<unknown>, failure: string, success = '') {
    const current = sync;
    if (!current?.ready || busy) {
      showNotice('Reconnect before changing tasks.');
      return false;
    }
    busy = true;
    showNotice('');
    render();
    let ok = false;
    try {
      await action(current);
      // Leaving the module mid-request must not touch whatever is on screen now.
      ok = sync === current;
      if (ok && success) showNotice(success);
    } catch (error) {
      if (sync === current) showNotice(mutationMessage(error, failure));
      console.error(failure, error);
    } finally {
      if (sync === current) {
        await current.refresh();
        busy = false;
        render();
      }
    }
    return ok;
  }

  function linkDueFields(prefix: string) {
    const date = input(`${prefix}-date`);
    const time = input(`${prefix}-time`);
    date.addEventListener('input', () => {
      time.disabled = !date.value;
      if (!date.value) time.value = '';
    });
    const repeat = select(`${prefix}-repeat`);
    repeat.addEventListener('change', () => { date.required = !!repeat.value; });
  }
  linkDueFields('add');
  linkDueFields('edit');

  function dueValues(prefix: string) {
    const date = input(`${prefix}-date`).value || null;
    const days = Number(select(`${prefix}-repeat`).value);
    return { dueDate: date, dueTime: date ? input(`${prefix}-time`).value || null : null,
      repeatDays: days === 1 || days === 7 || days === 14 ? days : null } as const;
  }

  function showAddDue(show: boolean) {
    button('more').setAttribute('aria-expanded', String(show));
    el('add-due').hidden = !show;
  }

  function showAddNotes(show: boolean) {
    button('more-notes').setAttribute('aria-expanded', String(show));
    el('add-notes').hidden = !show;
  }

  function resetAddForm() {
    addForm.reset();
    input('add-date').required = false;
    input('add-time').disabled = true;
    showAddDue(false);
    showAddNotes(false);
  }

  button('more-notes').onclick = () => {
    const show = el('add-notes').hidden;
    showAddNotes(show);
    if (show) textarea('add-notes-text').focus();
  };

  button('more').onclick = () => {
    const show = el('add-due').hidden;
    showAddDue(show);
    if (!show && !input('add-date').value) {
      select('add-repeat').value = '';
      input('add-date').required = false;
    }
    if (show) input('add-date').focus();
  };

  addForm.onsubmit = event => {
    event.preventDefault();
    if (tab === 'history' || busy) return;
    const title = input('task-title').value.trim();
    if (!title) {
      showNotice('Type a task first.');
      input('task-title').focus();
      return;
    }
    const details: TaskDetails = { title, personal: tab === 'personal', ...dueValues('add'), notes: notesValue('add-notes-text') };
    showNotice('');
    if (sync?.add(details)) {
      resetAddForm();
      input('task-title').focus();
    }
  };

  el('todo').querySelector('.tabs')!.addEventListener('click', event => {
    const target = (event.target as Element).closest<HTMLButtonElement>('button[data-tab]');
    if (!target) return;
    tab = target.dataset.tab as Tab;
    previous.clear();
    resetAddForm();
    render();
  });
  button('retry').onclick = button('gate-retry').onclick = () => sync?.refresh();

  function openEdit(task: Task) {
    editing = task;
    input('edit-title').value = task.title;
    input('edit-date').value = task.due_date ?? '';
    input('edit-time').value = task.due_time?.slice(0, 5) ?? '';
    input('edit-time').disabled = !task.due_date;
    select('edit-repeat').value = String(task.repeat_days ?? '');
    input('edit-date').required = !!task.repeat_days;
    textarea('edit-notes').value = task.notes ?? '';
    el<HTMLSelectElement>('edit-list').value = listOf(task);
    button('edit-archive').hidden = !task.done_at;
    button('edit-archive').disabled = !!sync?.pending;
    editDialog.showModal();
  }

  function toggleNotes(event: Event) {
    const id = (event.target as Element).closest<HTMLButtonElement>('button[data-notes]')?.dataset.notes;
    if (!id) return false;
    if (!expanded.delete(id)) expanded.add(id);
    render();
    return true;
  }

  el('tasks').onclick = event => {
    if (!(event.target instanceof Element) || !sync || toggleNotes(event)) return;
    const target = event.target.closest<HTMLButtonElement>('button[data-toggle], button[data-edit], button[data-archive]');
    const id = target?.dataset.toggle ?? target?.dataset.edit ?? target?.dataset.archive;
    const task = sync.tasks.find(candidate => candidate.id === id);
    if (!target || !task) return;
    if (target.dataset.toggle) sync.toggle(task);
    else if (target.dataset.edit && sync.ready && !busy && !sync.queuedAddition(task.id)) openEdit(task);
    else if (target.dataset.archive) void archive(task);
  };

  async function archive(task: Task) {
    if (!sync?.tasks.find(current => current.id === task.id)?.done_at) {
      showNotice('Cross off a task before archiving it.');
      return;
    }
    if (sync?.pending) {
      showNotice('Wait for changes to sync before archiving.');
      return;
    }
    await mutate(current => current.api.archive(task.id), 'Couldn’t archive the task. Please try again.',
      `Archived “${task.title}”. You’ll find it in History.`);
  }

  button('archive-all').onclick = async () => {
    if (tab === 'history' || sync?.pending) return;
    const personal = tab === 'personal';
    let count = 0;
    const done = await mutate(async current => { count = await current.api.archiveDone(personal); },
      'Couldn’t archive the done tasks. Please try again.');
    if (done && count) showNotice(`Archived ${plural(count, 'task')}. You’ll find ${count === 1 ? 'it' : 'them'} in History.`);
  };

  button('edit-cancel').onclick = () => editDialog.close();
  editDialog.onclose = () => { editing = null; };
  button('edit-clear-due').onclick = () => {
    input('edit-date').value = '';
    input('edit-time').value = '';
    input('edit-time').disabled = true;
    select('edit-repeat').value = '';
    input('edit-date').required = false;
  };

  el<HTMLFormElement>('edit-form').onsubmit = async event => {
    event.preventDefault();
    const task = editing;
    if (!task) return;
    const title = input('edit-title').value.trim();
    if (!title) {
      input('edit-title').focus();
      return;
    }
    const destination = el<HTMLSelectElement>('edit-list').value as ListKind;
    const details: TaskDetails = { title, personal: destination === 'personal', ...dueValues('edit'), notes: notesValue('edit-notes') };
    editDialog.close();
    await mutate(current => current.api.save(task.id, details), 'Couldn’t save the task. Please try again.',
      destination !== listOf(task) ? `Moved “${title}” to ${lists[destination].heading}.` : '');
  };

  button('edit-archive').onclick = () => {
    const task = editing;
    editDialog.close();
    if (task) void archive(task);
  };

  function confirmDelete(task: Task) {
    deleteTarget = task;
    const shared = !task.owner_id ? ' It will be removed for everyone in the household.' : '';
    el('delete-description').textContent = task.archived_at
      ? `Delete “${task.title}” from history permanently?${shared}`
      : `Delete “${task.title}” permanently? It won’t appear in history.${shared}`;
    deleteDialog.returnValue = 'cancel';
    deleteDialog.showModal();
  }

  button('edit-delete').onclick = () => {
    const task = editing;
    editDialog.close();
    if (task) confirmDelete(task);
  };

  el('history').onclick = event => {
    if (!(event.target instanceof Element) || !sync?.snapshot || toggleNotes(event)) return;
    const action = event.target.closest<HTMLButtonElement>('button[data-repeat], button[data-delete]');
    const id = action?.dataset.repeat ?? action?.dataset.delete;
    const task = sync.snapshot.history.find(candidate => candidate.id === id);
    if (!task || busy) return;
    if (action?.dataset.repeat) {
      const destination = listOf(task);
      if (sync.add({ title: task.title, notes: task.notes ?? null, personal: destination === 'personal',
        dueDate: null, dueTime: null, repeatDays: null })) {
        showNotice(`Added a new copy of “${task.title}” to ${lists[destination].heading}.`);
      }
    } else if (sync.ready) confirmDelete(task);
  };

  deleteDialog.onclose = () => {
    const task = deleteTarget;
    deleteTarget = null;
    if (task && deleteDialog.returnValue === 'delete') {
      void mutate(current => current.api.remove(task.id), 'Couldn’t delete the task. Please try again.', `Deleted “${task.title}”.`);
    }
  };

  resetAddForm();
  // Due colours change with the clock, not just with data.
  const clock = window.setInterval(render, 60_000);
  sync = new TodoSync(session.client, session.user, session.authenticated, render, showNotice);
  sync.start();
  render();

  return {
    authenticate: () => sync?.authenticate(),
    pending: () => sync?.pending ?? 0,
    unmount() {
      window.clearInterval(clock);
      sync?.dispose(false);
      sync = null;
      for (const dialog of [editDialog, deleteDialog]) if (dialog.open) dialog.close();
      root.replaceChildren();
      root.classList.remove('mod-todo');
    },
  };
}
