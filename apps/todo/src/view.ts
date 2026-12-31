import { displaySettings } from '@home-improvement/shared/display';
import { icon, svgIcon } from '@home-improvement/shared/icons';
import { dueLabel, dueStatus, listOf, longDay, moment, personName, sortTasks, type ListKind, type Snapshot, type Task } from './model';

const paths = {
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 3h6v3H9zM9 11l1.5 1.5L13 10M9 16l1.5 1.5L13 15"/>',
  home: '<path d="m4 11 8-7 8 7v9H4zM10 20v-6h4v6"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  archive: '<path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4"/>',
  calendar: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M8 3v4m8-4v4"/>',
} as const;

export function todoIcon(name: keyof typeof paths, size = 20) {
  return svgIcon(paths[name], size);
}

const escaped: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: string) => value.replace(/[&<>"']/g, char => escaped[char]);

export const lists: Record<ListKind, { tab: string; eyebrow: string; heading: string; empty: string; label: string }> = {
  household: { tab: 'Household', eyebrow: 'SHARED WITH THE HOUSEHOLD', heading: 'Household tasks', empty: 'Add a chore everyone can see and tick off.', label: 'Household' },
  personal: { tab: 'Mine', eyebrow: 'ONLY YOU CAN SEE THIS', heading: 'My tasks', empty: 'Add something just for you. Nobody else can see this list.', label: 'Only me' },
};

const dueFields = (prefix: string) => `
  <label>Due date<input id="${prefix}-date" type="date"></label>
  <label>Time <span class="optional">(optional)</span><input id="${prefix}-time" type="time" disabled></label>`;

export function renderShell(root: HTMLElement) {
  root.innerHTML = `
    <header class="masthead">
      <div class="mast-inner">
        <div class="brand">${todoIcon('clipboard', 23)}</div>
        <div class="mast-title"><span>HOUSEHOLD CHORES</span><h1>To Do</h1></div>
        <button id="signout" class="signout" type="button" aria-label="Sign out" title="Sign out" hidden>${icon('logout')}</button>
      </div>
    </header>
    <main>
      ${displaySettings()}
      <section id="gate" class="gate">
        <p class="eyebrow">GET THINGS DONE</p>
        <h2>Shared chores, private lists.</h2>
        <p id="gate-message">Opening your lists…</p>
        <button id="signin" class="primary" type="button" hidden>Continue with Google</button>
        <button id="gate-retry" class="secondary" type="button" hidden>Retry connection</button>
        <p id="gate-error" class="error" role="alert" hidden></p>
      </section>
      <div id="todo" hidden>
        <nav class="tabs" aria-label="To-do views">
          <button type="button" id="household-tab" data-tab="household" aria-pressed="true">${todoIcon('home', 18)} Household</button>
          <button type="button" id="personal-tab" data-tab="personal" aria-pressed="false">${todoIcon('person', 18)} Mine</button>
          <button type="button" id="history-tab" data-tab="history" aria-pressed="false">${icon('history', 18)} History</button>
        </nav>
        <div class="statusline"><span id="sync-state" role="status"></span> <button id="retry" type="button" hidden>Retry</button></div>
        <p id="notice" class="notice" role="status" hidden></p>
        <section id="list-page" aria-labelledby="list-heading">
          <section class="summary">
            <p class="eyebrow" id="list-eyebrow"></p>
            <h2 id="list-heading"></h2>
            <p id="count"></p>
          </section>
          <form id="add-form">
            <label for="task-title">Add a task</label>
            <div class="quick-add">
              <input id="task-title" name="title" required maxlength="200" placeholder="e.g. Take out the bins" autocomplete="off" enterkeyhint="done">
              <button type="submit" class="primary" id="add-task" aria-label="Add task">${icon('plus', 17)} <span>Add</span></button>
            </div>
            <button type="button" id="more" class="quiet" aria-expanded="false" aria-controls="add-due">${todoIcon('calendar', 16)} Add a due date</button>
            <div id="add-due" class="due-grid" hidden>${dueFields('add')}</div>
          </form>
          <div id="tasks"></div>
          <button type="button" id="archive-all" class="secondary wide">${todoIcon('archive', 18)} <span>Archive all done</span></button>
        </section>
        <section id="history-page" aria-labelledby="history-heading" hidden>
          <section class="summary">
            <p class="eyebrow">WHAT GOT DONE</p>
            <h2 id="history-heading">History</h2>
            <p>Archived tasks from the household list and your own, with when they were done and by whom.</p>
          </section>
          <div id="history"></div>
        </section>
      </div>
      <dialog id="edit-dialog" aria-labelledby="edit-heading">
        <form id="edit-form">
          <h2 id="edit-heading">Edit task</h2>
          <div class="edit-fields">
            <label>Task<input id="edit-title" required maxlength="200" autocomplete="off"></label>
            <div class="due-grid">${dueFields('edit')}</div>
            <button type="button" id="edit-clear-due" class="quiet">Remove due date</button>
            <label>List<select id="edit-list">
              <option value="household">Household</option>
              <option value="personal">Only me</option>
            </select></label>
          </div>
          <div class="dialog-actions">
            <button type="button" id="edit-cancel" class="secondary">Cancel</button>
            <button type="submit" id="edit-save" class="primary">Save task</button>
          </div>
          <div class="edit-more">
            <button type="button" id="edit-archive" class="secondary">${todoIcon('archive', 17)} Archive</button>
            <button type="button" id="edit-delete" class="quiet delete">${icon('trash', 17)} Delete task</button>
          </div>
        </form>
      </dialog>
      <dialog id="delete-dialog" aria-labelledby="delete-heading" aria-describedby="delete-description">
        <form method="dialog">
          <h2 id="delete-heading">Delete task?</h2>
          <p id="delete-description"></p>
          <div class="dialog-actions">
            <button type="submit" value="cancel" class="secondary" autofocus>Keep task</button>
            <button type="submit" value="delete" class="danger">Delete task</button>
          </div>
        </form>
      </dialog>
    </main>`;
}

function doneMeta(snapshot: Snapshot, task: Task, now: Date) {
  return `Done ${moment(task.done_at!, now)} · ${esc(personName(snapshot, task.done_by))}`;
}

function taskRow(snapshot: Snapshot, task: Task, editable: boolean, now: Date, fresh: boolean) {
  const status = task.done_at ? null : dueStatus(task, now);
  const meta = task.done_at ? `<span class="task-meta">${doneMeta(snapshot, task, now)}</span>`
    : status ? `<span class="due due-${status}">${esc(dueLabel(task, now))}</span>` : '';
  const id = esc(task.id);
  return `<li class="task${status ? ` ${status}` : ''}">
    <button type="button" class="task-toggle${fresh ? ' just-done' : ''}" data-toggle="${id}" data-focus="toggle-${id}" aria-pressed="${!!task.done_at}">
      <span class="checkbox">${task.done_at ? icon('check', 15) : ''}</span>
      <span class="task-info"><span class="task-title">${esc(task.title)}</span>${meta}</span>
    </button>
    ${task.done_at ? `<button type="button" class="row-action" data-archive="${id}" data-focus="archive-${id}" aria-label="Archive ${esc(task.title)}" ${editable ? '' : 'disabled'}>${todoIcon('archive', 16)} Archive</button>` : ''}
    <button type="button" class="row-action" data-edit="${id}" data-focus="edit-${id}" aria-label="Edit ${esc(task.title)}" ${editable ? '' : 'disabled'}>${icon('edit', 16)} Edit</button>
  </li>`;
}

function restoreFocus(el: HTMLElement, focused: string | null | undefined) {
  if (focused) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export function renderTasks(
  el: HTMLElement, snapshot: Snapshot, tasks: Task[], list: ListKind, editable: boolean, previous: Map<string, boolean>, now: Date,
) {
  const focused = document.activeElement?.getAttribute('data-focus');
  const { open, done } = sortTasks(tasks);
  const group = (title: string, subset: Task[], hint = '') => subset.length ? `<section class="task-group">
    <header><h3>${title}</h3><span class="group-count">${subset.length}</span></header>
    ${hint ? `<p class="group-hint">${hint}</p>` : ''}
    <ul>${subset.map(task => taskRow(snapshot, task, editable, now, !!task.done_at && previous.get(task.id) === false)).join('')}</ul>
  </section>` : '';
  el.innerHTML = open.length || done.length
    ? group('To do', open) + group('Done', done, 'Crossed-off tasks stay here until you archive them.')
    : `<div class="empty"><span>${todoIcon(list === 'household' ? 'home' : 'person', 25)}</span><h3>Nothing to do</h3><p>${lists[list].empty}</p></div>`;
  restoreFocus(el, focused);
}

function dayHeading(iso: string, now: Date) {
  const day = new Date(iso);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day.toDateString() === now.toDateString()) return 'Today';
  if (day.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return longDay.format(day);
}

export function renderHistory(el: HTMLElement, snapshot: Snapshot, editable: boolean, now: Date) {
  const focused = document.activeElement?.getAttribute('data-focus');
  const days = new Map<string, Task[]>();
  for (const task of snapshot.history) {
    const heading = dayHeading(task.archived_at!, now);
    days.set(heading, [...days.get(heading) ?? [], task]);
  }
  el.innerHTML = [...days].map(([heading, tasks]) => `<section class="task-group history-day">
    <header><h3>Archived ${heading === 'Today' || heading === 'Yesterday' ? heading.toLowerCase() : `on ${heading}`}</h3><span class="group-count">${tasks.length}</span></header>
    <ul>${tasks.map(task => `<li class="history-item">
      <span class="result">${icon('check', 16)}</span>
      <span class="task-info"><span class="task-title">${esc(task.title)}</span>
        <span class="task-meta">Done ${esc(moment(task.done_at!, new Date(0)))} · ${esc(personName(snapshot, task.done_by))} · ${lists[listOf(task)].label}</span></span>
      <button type="button" class="row-action delete" data-delete="${esc(task.id)}" data-focus="delete-${esc(task.id)}"
        aria-label="Delete ${esc(task.title)} from history" ${editable ? '' : 'disabled'}>${icon('trash', 16)}</button>
    </li>`).join('')}</ul>
  </section>`).join('')
    || `<div class="empty"><span>${icon('history', 25)}</span><h3>No history yet</h3><p>Archive crossed-off tasks to keep a record of what was done and when.</p></div>`;
  restoreFocus(el, focused);
}
