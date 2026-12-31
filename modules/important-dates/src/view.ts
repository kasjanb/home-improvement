import { kinds, milestone, months, nextOccurrence, type ImportantDate } from './model';

export function renderShell(root: HTMLElement) {
  root.innerHTML = `
    <div class="dates-card dates-gate" data-dates="gate">
      <p role="status" data-dates="gate-message"></p>
      <button type="button" class="secondary" data-dates="retry" hidden>Retry</button>
    </div>
    <div data-dates="content" hidden>
      <header class="dates-toolbar">
        <p>Shared with your household</p>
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
          <label>Type<select name="kind">${kinds.map(kind => `<option>${kind}</option>`).join('')}</select></label>
          <div class="dates-pair">
            <label>Day<input name="day" type="number" inputmode="numeric" min="1" max="31" required></label>
            <label>Month<select name="month">${months.map((month, i) => `<option value="${i + 1}">${month}</option>`).join('')}</select></label>
          </div>
          <label>Original year (optional)<input name="year" type="number" inputmode="numeric" min="1" max="9999"
            aria-describedby="dates-year-hint"></label>
          <p id="dates-year-hint">Add a year to show ages or anniversary milestones.</p>
        </fieldset>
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

export function renderDates(root: HTMLElement, dates: ImportantDate[], now: Date,
  expandedMonths: readonly (boolean | undefined)[], rememberMonth: (monthIndex: number, expanded: boolean) => void) {
  const entries = [...dates].sort((a, b) => a.month - b.month || a.day - b.day || a.label.localeCompare(b.label))
    .map(entry => ({ entry, ...nextOccurrence(entry, now) }));
  const upcoming = entries.filter(entry => entry.days <= 30).sort((a, b) => a.days - b.days);

  function section(title: string, id: string) {
    const region = node('section', undefined, 'dates-section');
    const heading = node('h2', title);
    heading.id = id;
    region.setAttribute('aria-labelledby', id);
    region.append(heading);
    return region;
  }

  function list(items: typeof entries, isUpcoming: boolean) {
    const rows = node('ul', undefined, 'dates-list');
    for (const { entry, days, observedDay, year } of items) {
      const row = node('li', undefined, 'dates-row');
      const details = node('div', undefined, 'dates-details');
      const date = isUpcoming ? `${observedDay} ${months[entry.month - 1]}` : `${entry.day} ${months[entry.month - 1]}`;
      const suffix = milestone(entry, year);
      const description = entry.kind === 'Anniversary' && suffix ? [date, suffix] : [date, entry.kind, suffix];
      details.append(node('h3', entry.label), node('p', description.filter(Boolean).join(' · ')));
      row.append(details);
      if (isUpcoming) {
        row.append(node('span', days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`, 'dates-cue'));
      } else {
        const edit = node('button', 'Edit', 'secondary dates-edit');
        edit.type = 'button';
        edit.dataset.dateId = entry.id;
        edit.setAttribute('aria-label', `Edit ${entry.label}, ${date}`);
        row.append(edit);
      }
      rows.append(row);
    }
    return rows;
  }

  const coming = section('Coming up', 'dates-upcoming');
  coming.classList.add('dates-card', 'dates-upcoming');
  coming.append(node('p', 'Next 30 days', 'dates-muted'));
  coming.append(upcoming.length ? list(upcoming, true) : node('p', 'Nothing coming up in the next 30 days.', 'dates-empty'));
  const sections = [coming];
  if (!entries.length) {
    const empty = section('Your dates', 'dates-empty');
    empty.append(node('p', 'No dates yet. Add a birthday, anniversary or another date to remember.', 'dates-empty'));
    sections.push(empty);
  }
  for (const [index, month] of months.entries()) {
    const items = entries.filter(({ entry }) => entry.month === index + 1);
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
