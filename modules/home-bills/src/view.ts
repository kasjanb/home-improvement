import { localDate, money, months, reminder, renewalReminder, summarize, type Bill, type Snapshot } from './model';

export const newPayerValue = 'new-payer';
const monthOptions = months.map((name, i) => `<option value="${i + 1}">${name}</option>`).join('');

export function renderShell(root: HTMLElement) {
  root.innerHTML = `
    <section class="bills-card bills-gate" data-bills="gate">
      <p role="status" data-bills="gate-message"></p>
      <button type="button" class="secondary" data-bills="retry" hidden>Retry</button>
    </section>
    <section data-bills="content" hidden>
      <header class="bills-toolbar">
        <label for="bills-filter">Who pays?<select id="bills-filter" data-bills="filter"></select></label>
        <button type="button" class="primary" data-bills="add">Add bill</button>
      </header>
      <button type="button" class="secondary bills-category-button" data-bills="categories">Manage categories</button>
      <p class="notice" role="status" data-bills="notice" hidden></p>
      <div data-bills="results"></div>
    </section>
    <dialog aria-labelledby="bills-editor-title" data-bills="editor">
      <h2 id="bills-editor-title" data-bills="editor-title"></h2>
      <form data-bills="form">
        <fieldset data-bills="fields">
          <label>Bill name<input name="billName" maxlength="100" required placeholder="e.g. Broadband"></label>
          <div class="bills-pair">
            <label>Amount (£)<input name="amount" inputmode="decimal" maxlength="9" placeholder="0.00" required></label>
            <label>Category<select name="category"></select></label>
          </div>
          <button type="button" class="secondary bills-category-button" data-bills="edit-categories">Manage categories</button>
          <label>Payer<select name="payer" required></select></label>
          <label data-bills="new-payer" hidden>New payer name<input name="payerName" maxlength="50" disabled></label>
          <label>Frequency<select name="frequency"><option value="monthly">Monthly</option><option value="annual">Annual</option></select></label>
          <div class="bills-pair">
            <label>Payment day<input name="day" type="number" inputmode="numeric" min="1" max="31" step="1" required></label>
            <label data-bills="payment-month" hidden>Payment month<select name="month">
              ${monthOptions}
            </select></label>
          </div>
          <details data-bills="skips">
            <summary>Skip months <span data-bills="skip-count"></span></summary>
            <div class="bills-months" role="group" aria-label="Months without a payment">
              ${months.map((name, i) => `<label><input type="checkbox" name="skip" value="${i + 1}" aria-label="Skip ${name}">${name.slice(0, 3)}</label>`).join('')}
            </div>
          </details>
          <label>Payment plan ends<select name="plan"><option value="">No end</option><option value="date">On a date</option><option value="months">After a number of months</option></select></label>
          <div class="bills-pair">
            <label data-bills="plan-start" hidden>Plan start date<input name="start" type="date" min="0001-01-01" max="9999-12-31"></label>
            <label data-bills="plan-end" hidden>End date<input name="end" type="date" min="0001-01-01" max="9999-12-31"></label>
            <label data-bills="plan-count" hidden>Number of months<input name="count" type="number" min="1" max="1200" step="1" inputmode="numeric"></label>
          </div>
          <p class="bills-help" data-bills="plan-preview" hidden></p>
          <div class="bills-pair">
            <label>Reminder<select name="kind"><option value="">None</option><option>Review</option><option>Renewal</option></select></label>
            <label data-bills="renewal-mode" hidden>Renewal timing<select name="renewalMode"><option value="date">Exact date</option><option value="month">Month each year</option></select></label>
          </div>
          <div class="bills-pair">
            <label data-bills="reminder-date" hidden>Reminder date<input name="date" type="date" min="0001-01-01" max="9999-12-31"></label>
            <label data-bills="renewal-month" hidden>Renewal month<select name="renewalMonth">${monthOptions}</select></label>
          </div>
        </fieldset>
        <p class="notice" role="alert" data-bills="edit-error" hidden></p>
        <div class="dialog-actions">
          <button type="button" class="secondary" data-bills="edit-cancel">Cancel</button>
          <button type="submit" class="primary" data-bills="save">Save bill</button>
        </div>
      </form>
    </dialog>
    <dialog aria-labelledby="bills-categories-title" data-bills="category-dialog">
      <h2 id="bills-categories-title">Manage categories</h2>
      <form data-bills="category-form">
        <fieldset data-bills="category-fields">
          <label>Category to manage<select data-bills="category-choice"></select></label>
          <label>Category name<input data-bills="category-name" maxlength="50" required></label>
          <p class="bills-help" data-bills="category-help" hidden>Deleting a category leaves its bills uncategorized.</p>
          <button type="button" class="danger" data-bills="category-delete" hidden>Delete category</button>
        </fieldset>
        <p class="notice" role="alert" data-bills="category-error" hidden></p>
        <div class="dialog-actions">
          <button type="button" class="secondary" data-bills="category-cancel">Cancel</button>
          <button type="submit" class="primary" data-bills="category-save">Save category</button>
        </div>
      </form>
    </dialog>
    <dialog aria-labelledby="bills-remove-title" data-bills="confirm">
      <h2 id="bills-remove-title" data-bills="confirm-title"></h2>
      <p data-bills="confirm-text"></p>
      <p class="notice" role="alert" data-bills="remove-error" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-bills="remove-cancel" autofocus>Cancel</button>
        <button type="button" class="danger" data-bills="remove"></button>
      </div>
    </dialog>`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function renderResults(root: HTMLElement, data: Snapshot, payer: string, now: Date) {
  const { monthly, annual, archived, totals, byCategory } = summarize(
    payer ? data.bills.filter(bill => bill.payer_id === payer) : data.bills, data.categories, now,
  );
  const names = new Map(data.payers.map(person => [person.id, person.name]));
  const categories = new Map(data.categories.map(category => [category.id, category.name]));
  const overview = element('div', undefined, 'bills-overview');
  for (const [label, amount, help] of [
    ['Monthly total', totals.monthly, 'Monthly bills due this month'],
    ['Annual total', totals.annual, 'Annual bills due this year'],
    [`${now.getFullYear()} total`, totals.year, 'All scheduled payments this year'],
  ] as const) {
    const card = element('section', undefined, 'bills-card bills-total');
    card.append(element('h2', label), element('strong', money(amount)), element('p', help, 'bills-help'));
    overview.append(card);
  }

  const breakdown = element('table', undefined, 'bills-card bills-breakdown');
  breakdown.append(element('caption', 'Category totals'));
  const header = breakdown.createTHead().insertRow();
  for (const label of ['Category', 'Monthly', 'Annual', 'This year']) {
    const column = element('th', label);
    column.scope = 'col';
    header.append(column);
  }
  const body = breakdown.createTBody();
  for (const category of byCategory) {
    const row = body.insertRow();
    const name = element('th', category.name);
    name.scope = 'row';
    row.append(name, element('td', money(category.monthly)), element('td', money(category.annual)), element('td', money(category.year)));
  }

  function section(title: string, bills: Bill[]) {
    const section = element('section', undefined, 'bills-section');
    section.append(element('h2', title));
    if (!bills.length) {
      section.append(element('p', payer ? 'No bills for this payer.' : 'No bills yet.', 'bills-empty'));
      return section;
    }
    const list = element('ul', undefined, 'bills-list');
    for (const bill of bills) {
      const item = element('li', undefined, 'bills-card bills-item');
      const title = element('div', undefined, 'bills-item-title');
      title.append(element('h3', bill.name), element('strong', money(bill.amount_pence)));
      const schedule = bill.payment_month === null ? `Day ${bill.payment_day} each month` :
        `${bill.payment_day} ${months[bill.payment_month - 1]} each year`;
      item.append(title, element('p', `${categories.get(bill.category_id ?? '') ?? 'Uncategorized'} · ${names.get(bill.payer_id) ?? 'Payer unavailable'}`), element('p', schedule));
      if (bill.skipped_months.length) {
        item.append(element('p', `Skips ${months.filter((_, i) => bill.skipped_months.includes(i + 1)).join(', ')}`));
      }
      const ended = !!bill.plan_end && bill.plan_end < localDate(now);
      if (bill.plan_end) {
        const end = reminder(bill.plan_end, now).date;
        const start = bill.plan_start ? ` from ${reminder(bill.plan_start, now).date}` : '';
        item.append(element('p', ended ? `Plan ended ${end}` : `Plan${start} through ${end}`));
      }
      const cue = bill.reminder_date ? reminder(bill.reminder_date, now) :
        bill.renewal_month ? renewalReminder(bill.renewal_month, now) : null;
      if (bill.reminder_kind && cue) {
        const text = element('p', `${bill.reminder_kind}: ${cue.date}`, 'bills-reminder');
        if (cue.status && !bill.archived_at && !ended) text.append(' ', element('strong', cue.status, 'bills-cue'));
        item.append(text);
      }
      const actions = element('div', undefined, 'bills-actions');
      for (const action of bill.archived_at ? ['Restore', 'Delete'] : ['Edit', 'Archive', 'Delete']) {
        const button = element('button', action, 'secondary');
        button.type = 'button';
        button.setAttribute('aria-label', `${action} ${bill.name}`);
        button.dataset.action = action;
        button.dataset.bill = bill.id;
        actions.append(button);
      }
      item.append(actions);
      list.append(item);
    }
    section.append(list);
    return section;
  }

  const archive = element('details', undefined, 'bills-section bills-archive');
  archive.open = root.querySelector<HTMLDetailsElement>('.bills-archive')?.open ?? false;
  archive.append(element('summary', `Archived bills (${archived.length})`), section('Archive', archived));
  root.replaceChildren(overview, breakdown, section('Monthly bills', monthly), section('Annual bills', annual), archive);
}
