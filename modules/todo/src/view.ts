import { icon, svgIcon } from '@home-improvement/shared/icons';
import { esc, notesBlock } from './notes';
import { dueLabel, dueStatus, listOf, longDay, moment, personName, repeats, sortTasks, type ListKind, type Snapshot, type Task } from './model';

const paths = {
  home: '<path d="m4 11 8-7 8 7v9H4zM10 20v-6h4v6"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  archive: '<path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4"/>',
  note: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5"/>',
  calendar: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M8 3v4m8-4v4"/>',
} as const;

export function todoIcon(name: keyof typeof paths, size = 20) {
  return svgIcon(paths[name], size);
}

export { esc };

export const lists: Record<ListKind, { tab: string; eyebrow: string; heading: string; empty: string; label: string }> = {
  household: { tab: 'Household', eyebrow: 'SHARED WITH THE HOUSEHOLD', heading: 'Household tasks', empty: 'Add a chore everyone can see and tick off.', label: 'Household' },
  personal: { tab: 'Mine', eyebrow: 'ONLY YOU CAN SEE THIS', heading: 'My tasks', empty: 'Add something just for you. Nobody else can see this list.', label: 'Only me' },
};

const dueFields = (prefix: string) => `
  <div class="due-grid">
    <label>Due date<input id="${prefix}-date" type="date"></label>
    <label>Time <span class="optional">(optional)</span><input id="${prefix}-time" type="time" disabled></label>
  </div>
  <label>Repeat<select id="${prefix}-repeat" aria-describedby="${prefix}-repeat-hint">
    <option value="">Does not repeat</option>
    ${Object.entries(repeats).map(([days, label]) => `<option value="${days}">${label}</option>`).join('')}
  </select></label>
  <small id="${prefix}-repeat-hint">Repeating tasks need a due date. Crossing one off adds the next.</small>`;

const notesInput = (id: string) =>
  `<textarea id="${id}" rows="3" maxlength="2000" placeholder="Phone number, address or other details"></textarea>`;

export function renderShell(root: HTMLElement) {
  root.innerHTML = `
      <section id="gate" class="gate">
        <p class="eyebrow">GET THINGS DONE</p>
        <h2>Shared chores, private lists.</h2>
        <p id="gate-message">Opening your lists…</p>
        <button id="gate-retry" class="secondary" type="button" hidden>Retry connection</button>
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
            <div class="add-options">
              <button type="button" id="more" class="quiet" aria-expanded="false" aria-controls="add-due">${todoIcon('calendar', 16)} Add a due date</button>
              <button type="button" id="more-notes" class="quiet" aria-expanded="false" aria-controls="add-notes">${todoIcon('note', 16)} Add notes</button>
            </div>
            <div id="add-due" class="schedule-fields" hidden>${dueFields('add')}</div>
            <label id="add-notes" class="notes-field" hidden>Notes <span class="optional">(optional)</span>${notesInput('add-notes-text')}</label>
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
            <label class="notes-field">Notes <span class="optional">(optional)</span>${notesInput('edit-notes')}</label>
            <div class="schedule-fields">${dueFields('edit')}</div>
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
`;
}

function doneMeta(snapshot: Snapshot, task: Task, now: Date) {
  return `Done ${moment(task.done_at!, now)} · ${esc(personName(snapshot, task.done_by))}`;
}

function taskRow(snapshot: Snapshot, task: Task, editable: boolean, archivable: boolean, now: Date, fresh: boolean, expanded: Set<string>) {
  const status = task.done_at ? null : dueStatus(task, now);
  const meta = task.done_at ? `<span class="task-meta">${doneMeta(snapshot, task, now)}</span>`
    : status ? `<span class="due due-${status}">${esc(dueLabel(task, now))}</span>` : '';
  const id = esc(task.id);
  return `<li class="task${status ? ` ${status}` : ''}${task.notes ? ' has-notes' : ''}">
    <button type="button" class="task-toggle${fresh ? ' just-done' : ''}" data-toggle="${id}" data-focus="toggle-${id}" aria-pressed="${!!task.done_at}">
      <span class="checkbox">${task.done_at ? icon('check', 15) : ''}</span>
      <span class="task-info"><span class="task-title">${esc(task.title)}</span>${meta}${task.repeat_days ? `<span class="task-meta">Repeats ${repeats[task.repeat_days].toLowerCase()}</span>` : ''}</span>
    </button>
    ${task.done_at ? `<button type="button" class="row-action" data-archive="${id}" data-focus="archive-${id}" aria-label="Archive ${esc(task.title)}" ${archivable ? '' : 'disabled'}>${todoIcon('archive', 16)} Archive</button>` : ''}
    <button type="button" class="row-action" data-edit="${id}" data-focus="edit-${id}" aria-label="Edit ${esc(task.title)}" ${editable ? '' : 'disabled'}>${icon('edit', 16)} Edit</button>
    ${notesBlock(task.id, task.notes, expanded)}
  </li>`;
}

function restoreFocus(el: HTMLElement, focused: string | null | undefined) {
  if (focused) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export function renderTasks(
  el: HTMLElement, snapshot: Snapshot, tasks: Task[], list: ListKind, editable: boolean, previous: Map<string, boolean>, now: Date,
  expanded: Set<string>, archivable: boolean, queuedAddition: (id: string) => boolean,
) {
  const focused = document.activeElement?.getAttribute('data-focus');
  const { open, done } = sortTasks(tasks);
  const group = (title: string, subset: Task[], hint = '') => subset.length ? `<section class="task-group">
    <header><h3>${title}</h3><span class="group-count">${subset.length}</span></header>
    ${hint ? `<p class="group-hint">${hint}</p>` : ''}
    <ul>${subset.map(task => taskRow(snapshot, task, editable && !queuedAddition(task.id), archivable, now, !!task.done_at && previous.get(task.id) === false, expanded)).join('')}</ul>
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

export function renderHistory(el: HTMLElement, snapshot: Snapshot, editable: boolean, canRepeat: boolean, now: Date, expanded: Set<string>) {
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
      <div class="task-info"><span class="task-title">${esc(task.title)}</span>
        <span class="task-meta">Done ${esc(moment(task.done_at!, new Date(0)))} · ${esc(personName(snapshot, task.done_by))} · ${lists[listOf(task)].label}</span>
        ${notesBlock(task.id, task.notes, expanded)}</div>
      <button type="button" class="row-action" data-repeat="${esc(task.id)}" aria-label="Repeat ${esc(task.title)}" ${canRepeat ? '' : 'disabled'}>Repeat</button>
      <button type="button" class="row-action delete" data-delete="${esc(task.id)}" data-focus="delete-${esc(task.id)}"
        aria-label="Delete ${esc(task.title)} from history" ${editable ? '' : 'disabled'}>${icon('trash', 16)}</button>
    </li>`).join('')}</ul>
  </section>`).join('')
    || `<div class="empty"><span>${icon('history', 25)}</span><h3>No history yet</h3><p>Archive crossed-off tasks to keep a record of what was done and when.</p></div>`;
  restoreFocus(el, focused);
}
