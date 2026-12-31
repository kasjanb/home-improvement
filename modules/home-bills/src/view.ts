import { categories, money, months, reminder, summarize, type Bill, type Snapshot } from './model';

export const newPayerValue = 'new-payer';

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
            <label>Category<select name="category">${categories.map(name => `<option>${name}</option>`).join('')}</select></label>
          </div>
          <label>Payer<select name="payer" required></select></label>
          <label data-bills="new-payer" hidden>New payer name<input name="payerName" maxlength="50" disabled></label>
          <label>Frequency<select name="frequency"><option value="monthly">Monthly</option><option value="annual">Annual</option></select></label>
          <div class="bills-pair">
            <label>Payment day<input name="day" type="number" inputmode="numeric" min="1" max="31" step="1" required></label>
            <label data-bills="payment-month" hidden>Payment month<select name="month">
              ${months.map((name, i) => `<option value="${i + 1}">${name}</option>`).join('')}
            </select></label>
          </div>
          <div class="bills-pair">
            <label>Reminder<select name="kind"><option value="">None</option><option>Review</option><option>Renewal</option></select></label>
            <label data-bills="reminder-date" hidden>Reminder date<input name="date" type="date" min="0001-01-01" max="9999-12-31"></label>
          </div>
        </fieldset>
        <p class="notice" role="alert" data-bills="edit-error" hidden></p>
        <div class="dialog-actions">
          <button type="button" class="secondary" data-bills="edit-cancel">Cancel</button>
          <button type="submit" class="primary" data-bills="save">Save bill</button>
        </div>
      </form>
    </dialog>
    <dialog aria-labelledby="bills-remove-title" data-bills="confirm">
      <h2 id="bills-remove-title">Remove bill?</h2>
      <p data-bills="confirm-text"></p>
      <p class="notice" role="alert" data-bills="remove-error" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="secondary" data-bills="remove-cancel" autofocus>Cancel</button>
        <button type="button" class="danger" data-bills="remove">Remove bill</button>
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
  const { monthly, annual, totals, byCategory } = summarize(
    payer ? data.bills.filter(bill => bill.payer_id === payer) : data.bills,
  );
  const names = new Map(data.payers.map(person => [person.id, person.name]));
  const overview = element('div', undefined, 'bills-overview');
  for (const [label, amount] of [['Monthly total', totals.monthly], ['Annual total', totals.annual]] as const) {
    const card = element('section', undefined, 'bills-card bills-total');
    card.append(element('h2', label), element('strong', money(amount)));
    overview.append(card);
  }

  const breakdown = element('table', undefined, 'bills-card bills-breakdown');
  breakdown.append(element('caption', 'Category totals'));
  const header = breakdown.createTHead().insertRow();
  for (const label of ['Category', 'Monthly', 'Annual']) {
    const column = element('th', label);
    column.scope = 'col';
    header.append(column);
  }
  const body = breakdown.createTBody();
  for (const category of byCategory) {
    const row = body.insertRow();
    const name = element('th', category.name);
    name.scope = 'row';
    row.append(name, element('td', money(category.monthly)), element('td', money(category.annual)));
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
      item.append(title, element('p', `${bill.category} · ${names.get(bill.payer_id) ?? 'Payer unavailable'}`), element('p', schedule));
      if (bill.reminder_kind && bill.reminder_date) {
        const cue = reminder(bill.reminder_date, now);
        const text = element('p', `${bill.reminder_kind}: ${cue.date}`, 'bills-reminder');
        if (cue.status) text.append(' ', element('strong', cue.status, 'bills-cue'));
        item.append(text);
      }
      const actions = element('div', undefined, 'bills-actions');
      for (const action of ['Edit', 'Remove']) {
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

  root.replaceChildren(overview, breakdown, section('Monthly bills', monthly), section('Annual bills', annual));
}
