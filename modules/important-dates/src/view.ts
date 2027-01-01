import type { BankHoliday } from './bank-holidays';
import { kindLabels, kinds, milestone, months, nextOccurrence, type DateNote, type ImportantDate } from './model';

export function renderShell(root: HTMLElement) {
  root.innerHTML = `
    <div class="dates-card dates-gate" data-dates="gate">
      <p role="status" data-dates="gate-message"></p>
      <button type="button" class="secondary" data-dates="retry" hidden>Retry</button>
    </div>
    <div data-dates="content" hidden>
      <header class="dates-toolbar">
        <p>Dates are shared with your household. Notes stay private unless you share them.</p>
        <button type="button" class="primary" data-dates="add">Add date</button>
      </header>
      <p class="notice" role="status" data-dates="notice" hidden></p>
      <div data-dates="results"></div>
    </div>
    <dialog aria-labelledby="dates-editor-title" data-dates="editor">
      <h2 id="dates-editor-title" data-dates="editor-title"></h2>
      <form data-dates="form">
        <fieldset data-dates="fields">
          <label>Person or label<input name="label" maxlength="100" placeholder="e.g. Alex" required></label>
          <label>Type<select name="kind">${kinds.map(kind => `<option value="${kind}">${kindLabels[kind]}</option>`).join('')}</select></label>
          <div class="dates-pair">
            <label>Day<input name="day" type="number" inputmode="numeric" min="1" max="31" required></label>
            <label>Month<select name="month">${months.map((month, i) => `<option value="${i + 1}">${month}</option>`).join('')}</select></label>
          </div>
          <label>Original year (optional)<input name="year" type="number" inputmode="numeric" min="1" max="9999"
            aria-describedby="dates-year-hint"></label>
          <p id="dates-year-hint">Add a year to show ages or anniversary milestones.</p>
          <fieldset class="dates-note" aria-describedby="dates-note-hint">
            <legend>Your notes and gift ideas</legend>
            <p id="dates-note-hint" data-dates="note-hint"></p>
            <label>Notes<textarea name="notes" maxlength="1000" rows="3"></textarea></label>
            <label>Gift ideas<textarea name="gift_ideas" maxlength="1000" rows="2"></textarea></label>
            <label class="dates-check"><input type="checkbox" name="shared"> Share with my household</label>
          </fieldset>
        </fieldset>
        <section class="dates-shared-notes" aria-labelledby="dates-shared-title" data-dates="shared-notes" hidden>
          <h3 id="dates-shared-title">Shared by your household</h3>
          <ul data-dates="shared-list"></ul>
        </section>
        <p class="notice" role="alert" data-dates="edit-error" hidden></p>
        <div class="dialog-actions">
          <button type="button" class="danger" data-dates="ask-remove" hidden>Remove</button>
          <button type="button" class="secondary" data-dates="edit-cancel">Cancel</button>
          <button type="submit" class="primary" data-dates="save">Save date</button>
        </div>
      </form>
    </dialog>
    <dialog aria-labelledby="dates-remove-title" data-dates="confirm">
      <h2 id="dates-remove-title">Remove date?</h2>
      <p data-dates="confirm-text"></p>
      <p class="notice" role="alert" data-dates="remove-error" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-dates="remove-cancel" autofocus>Cancel</button>
        <button type="button" class="danger" data-dates="remove">Remove date</button>
      </div>
    </dialog>`;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export interface NotesIndex {
  mine: Map<string, DateNote>;
  shared: Map<string, DateNote[]>;
}

export function indexNotes(notes: DateNote[], me: string): NotesIndex {
  const index: NotesIndex = { mine: new Map(), shared: new Map() };
  for (const note of notes) {
    if (note.author_id === me) index.mine.set(note.date_id, note);
    else if (note.shared) index.shared.set(note.date_id, [...index.shared.get(note.date_id) ?? [], note]);
  }
  return index;
}

export function noteSummary(entryId: string, notes: NotesIndex): string {
  const mine = notes.mine.get(entryId);
  const others = notes.shared.get(entryId)?.length ?? 0;
  return [mine ? (mine.shared ? 'Your note (shared)' : 'Your private note') : '',
    others ? `${others} shared ${others === 1 ? 'note' : 'notes'}` : ''].filter(Boolean).join(' · ');
}

interface Row {
  key: string;
  label: string;
  month: number;
  day: number;
  observedDay: number;
  days: number;
  description: string[];
  entry?: ImportantDate;
  /** Set for gov.uk bank holidays, which aren't editable. */
  automatic?: string;
  dateText?: string;
}

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });

export function renderDates(root: HTMLElement, dates: ImportantDate[], notes: NotesIndex, holidays: BankHoliday[], now: Date,
  expandedMonths: readonly (boolean | undefined)[], rememberMonth: (monthIndex: number, expanded: boolean) => void) {
  const rows: Row[] = dates.map(entry => {
    const { days, observedDay, year } = nextOccurrence(entry, now);
    const suffix = milestone(entry, year);
    return { key: entry.id, label: entry.label, month: entry.month, day: entry.day, observedDay, days, entry,
      description: entry.kind === 'anniversary' && suffix ? [suffix] : [kindLabels[entry.kind], suffix] };
  });
  for (const holiday of holidays) {
    const day = weekday.format(Date.UTC(holiday.year, holiday.month - 1, holiday.day));
    rows.push({ key: `bank-${holiday.year}-${holiday.month}-${holiday.day}-${holiday.title}`, label: holiday.title,
      month: holiday.month, day: holiday.day, observedDay: holiday.day, days: holiday.days,
      dateText: `${day} ${holiday.day} ${months[holiday.month - 1]} ${holiday.year}`,
      description: [kindLabels.bank_holiday], automatic: 'Automatic' });
  }
  const entries = rows.sort((a, b) => a.month - b.month || a.day - b.day || a.days - b.days || a.label.localeCompare(b.label));
  const upcoming = entries.filter(entry => entry.days <= 30).sort((a, b) => a.days - b.days);

  function section(title: string, id: string) {
    const region = node('section', undefined, 'dates-section');
    const heading = node('h2', title);
    heading.id = id;
    region.setAttribute('aria-labelledby', id);
    region.append(heading);
    return region;
  }

  function list(items: Row[], isUpcoming: boolean) {
    const list = node('ul', undefined, 'dates-list');
    for (const item of items) {
      const row = node('li', undefined, 'dates-row');
      const details = node('div', undefined, 'dates-details');
      const date = item.dateText ?? `${isUpcoming ? item.observedDay : item.day} ${months[item.month - 1]}`;
      details.append(node('h3', item.label), node('p', [date, ...item.description].filter(Boolean).join(' · ')));
      const summary = item.entry ? noteSummary(item.entry.id, notes) : '';
      if (summary) details.append(node('p', summary, 'dates-note-tag'));
      row.append(details);
      if (isUpcoming) {
        if (item.automatic) details.append(node('p', item.automatic, 'dates-auto'));
        row.append(node('span', item.days === 0 ? 'Today' : item.days === 1 ? 'Tomorrow' : `In ${item.days} days`, 'dates-cue'));
      } else if (item.entry) {
        const edit = node('button', 'Edit', 'secondary dates-edit');
        edit.type = 'button';
        edit.dataset.dateId = item.entry.id;
        edit.setAttribute('aria-label', `Edit ${item.label}, ${date}`);
        row.append(edit);
      } else if (item.automatic) row.append(node('span', item.automatic, 'dates-auto'));
      list.append(row);
    }
    return list;
  }

  const coming = section('Coming up', 'dates-upcoming');
  coming.classList.add('dates-card', 'dates-upcoming');
  coming.append(node('p', 'Next 30 days', 'dates-muted'));
  coming.append(upcoming.length ? list(upcoming, true) : node('p', 'Nothing coming up in the next 30 days.', 'dates-empty'));
  const sections = [coming];
  if (!dates.length) {
    const empty = section('Your dates', 'dates-empty');
    empty.append(node('p', 'No dates yet. Add a birthday, anniversary or another date to remember.', 'dates-empty'));
    sections.push(empty);
  }
  for (const [index, month] of months.entries()) {
    const items = entries.filter(item => item.month === index + 1);
    if (!items.length) continue;
    const id = `dates-month-${index + 1}`;
    const monthSection = node('section', undefined, 'dates-section');
    const heading = node('h2', undefined, 'dates-month-heading');
    const toggle = node('button', undefined, 'dates-month-toggle');
    const title = node('span', month);
    const count = node('span', `${items.length} ${items.length === 1 ? 'date' : 'dates'}`, 'dates-month-count');
    const chevron = node('span', undefined, 'dates-month-chevron');
    const rows = list(items, false);

    title.id = id;
    monthSection.setAttribute('aria-labelledby', id);
    toggle.type = 'button';
    rows.id = `${id}-list`;
    toggle.setAttribute('aria-controls', rows.id);
    chevron.setAttribute('aria-hidden', 'true');
    toggle.append(title, count, chevron);
    heading.append(toggle);
    monthSection.append(heading, rows);

    function setExpanded(expanded: boolean) {
      toggle.setAttribute('aria-expanded', String(expanded));
      rows.hidden = !expanded;
      count.hidden = expanded;
    }
    setExpanded(expandedMonths[index] ?? (index === now.getMonth()));
    toggle.onclick = () => {
      const expanded = rows.hidden;
      setExpanded(expanded);
      rememberMonth(index, expanded);
    };
    sections.push(monthSection);
  }
  root.replaceChildren(...sections);
}
