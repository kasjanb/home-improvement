import type { ModuleSession, MountedModule } from '@home-improvement/shared/module';
import { addPayer, archiveBill, BillsError, changeCategory, loadBills, removeBill, saveBill } from './backend';
import { daysInMonth, localDate, parsePence, planEnd, reminder, type Bill, type Snapshot } from './model';
import { newPayerValue, renderResults, renderShell } from './view';
import './style.css';

export const pendingOffline = (_user: string) => 0;
export const forgetOffline = (_user: string) => {};

export function mount(root: HTMLElement, session: ModuleSession): MountedModule {
  root.classList.add('mod-home-bills');
  renderShell(root);
  const el = <T extends HTMLElement = HTMLElement>(key: string) => root.querySelector<T>(`[data-bills="${key}"]`)!;
  const button = (key: string) => el<HTMLButtonElement>(key);
  const form = el<HTMLFormElement>('form');
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const select = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
  const editor = el<HTMLDialogElement>('editor');
  const confirmation = el<HTMLDialogElement>('confirm');
  const categoryDialog = el<HTMLDialogElement>('category-dialog');
  const categoryChoice = el<HTMLSelectElement>('category-choice');
  const categoryName = el<HTMLInputElement>('category-name');
  const skipInputs = [...form.querySelectorAll<HTMLInputElement>('input[name="skip"]')];
  const filter = el<HTMLSelectElement>('filter');
  const payer = select('payer');
  const { client } = session;
  let authenticated = session.authenticated;
  let mounted = true;
  let revision = 0;
  let busy = false;
  let snapshot: Snapshot | null = null;
  let editing: Bill | null = null;
  let confirming: { bill: Bill; action: 'Archive' | 'Restore' | 'Delete' } | null = null;
  let newCategoryId: string | null = null;
  let refreshedWhileBusy = false;
  const online = () => authenticated && navigator.onLine;

  function message(key: string, text: string) {
    const target = el(key);
    target.textContent = text;
    target.hidden = !text;
  }

  function gate(text: string, retry = false) {
    snapshot = null;
    categoryDialog.close();
    editor.close();
    confirmation.close();
    el('results').replaceChildren();
    filter.replaceChildren();
    el('content').hidden = true;
    el('gate').hidden = false;
    el('gate-message').textContent = text;
    button('retry').hidden = !retry;
  }

  function render() {
    if (!snapshot) return;
    const selection = filter.value;
    filter.replaceChildren(new Option('Everyone', ''), ...snapshot.payers.map(person => new Option(person.name, person.id)));
    filter.value = snapshot.payers.some(person => person.id === selection) ? selection : '';
    if (editor.open) {
      populateCategories(newCategoryId ?? select('category').value);
      newCategoryId = null;
    }
    renderResults(el('results'), snapshot, filter.value, new Date());
    el('gate').hidden = true;
    el('content').hidden = false;
  }

  async function refresh() {
    if (!mounted) return;
    if (!online()) {
      revision++;
      gate('Connect to the internet to view Home Bills.');
      return;
    }
    if (busy) {
      refreshedWhileBusy = true;
      return;
    }
    const request = ++revision;
    if (!snapshot) gate('Loading Home Bills…');
    try {
      const data = await loadBills(client);
      if (request !== revision || !mounted) return;
      snapshot = data;
      render();
    } catch (error) {
      if (request !== revision || !mounted) return;
      console.error('Loading Home Bills failed', error);
      const code = error instanceof BillsError ? error.code : undefined;
      if (code === 'unapproved') gate('An approved Home Hub account is required to view Home Bills.');
      else if (code === 'PGRST205' || code === 'PGRST202' || code === '42P01' || code === '42703') gate('Home Bills isn’t set up yet. Try again once the database update is deployed.', true);
      else gate('Couldn’t load Home Bills. Check your connection and try again.', true);
    }
  }

  function populateCategories(selected: string) {
    const category = select('category');
    category.replaceChildren(new Option('Uncategorized', ''),
      ...(snapshot?.categories.map(item => new Option(item.name, item.id)) ?? []));
    category.value = snapshot?.categories.some(item => item.id === selected) ? selected : '';
  }

  function updateFields() {
    const addingPayer = payer.value === newPayerValue;
    el('new-payer').hidden = !addingPayer;
    input('payerName').required = addingPayer;
    input('payerName').disabled = !addingPayer;
    const annual = select('frequency').value === 'annual';
    el('payment-month').hidden = !annual;
    select('month').disabled = !annual;
    input('day').max = String(daysInMonth(annual ? Number(select('month').value) : null));
    el('skips').hidden = annual;
    const skipCount = skipInputs.filter(field => field.checked).length;
    message('skip-count', skipCount ? `(${skipCount})` : '');
    const plan = select('plan').value;
    const monthsPlan = plan === 'months';
    const controls: [string, HTMLInputElement | HTMLSelectElement, boolean, boolean?][] = [
      ['plan-start', input('start'), !!plan, monthsPlan],
      ['plan-end', input('end'), plan === 'date'],
      ['plan-count', input('count'), monthsPlan],
      ['renewal-mode', select('renewalMode'), select('kind').value === 'Renewal'],
    ];
    const monthReminder = select('kind').value === 'Renewal' && select('renewalMode').value === 'month';
    controls.push(['renewal-month', select('renewalMonth'), monthReminder],
      ['reminder-date', input('date'), !!select('kind').value && !monthReminder]);
    for (const [key, field, visible, required = visible] of controls) {
      el(key).hidden = !visible;
      field.disabled = !visible;
      field.required = required;
    }
    const end = monthsPlan ? planEnd(input('start').value, input('count').valueAsNumber) : null;
    message('plan-preview', end ? `Ends ${reminder(end, new Date()).date}. The start month counts as month 1, including skipped months.` : '');
  }

  function openEditor(bill: Bill | null) {
    if (!snapshot || !online() || busy) return;
    editing = bill;
    form.reset();
    newCategoryId = null;
    populateCategories(bill?.category_id ?? snapshot.categories.find(item => item.name === 'Household')?.id ?? '');
    if (bill && !bill.category_id) select('category').value = '';
    el<HTMLDetailsElement>('skips').open = !!bill?.skipped_months.length;
    payer.replaceChildren(...snapshot.payers.map(person => new Option(person.name, person.id)),
      new Option('Add a payer…', newPayerValue));
    payer.value = bill?.payer_id || filter.value || snapshot.payers.find(person => person.name === 'Joint')?.id ||
      snapshot.payers[0]?.id || newPayerValue;
    if (bill) {
      input('billName').value = bill.name;
      input('amount').value = (bill.amount_pence / 100).toFixed(2);
      input('day').value = String(bill.payment_day);
      select('frequency').value = bill.payment_month === null ? 'monthly' : 'annual';
      select('month').value = String(bill.payment_month ?? 1);
      select('kind').value = bill.reminder_kind ?? '';
      input('date').value = bill.reminder_date ?? '';
      select('renewalMode').value = bill.renewal_month === null ? 'date' : 'month';
      select('renewalMonth').value = String(bill.renewal_month ?? 1);
      select('plan').value = bill.plan_end ? 'date' : '';
      input('start').value = bill.plan_start ?? '';
      input('end').value = bill.plan_end ?? '';
      for (const field of skipInputs) field.checked = bill.skipped_months.includes(Number(field.value));
    }
    updateFields();
    message('editor-title', bill ? 'Edit bill' : 'Add bill');
    message('edit-error', '');
    editor.showModal();
  }

  function setBusy(value: boolean) {
    busy = value;
    el<HTMLFieldSetElement>('fields').disabled = value;
    el<HTMLFieldSetElement>('category-fields').disabled = value;
    for (const key of ['save', 'edit-cancel', 'remove', 'remove-cancel', 'add', 'categories', 'category-cancel', 'category-save']) button(key).disabled = value;
  }

  async function mutate(dialog: HTMLDialogElement, key: string, action: () => Promise<void>, success: string) {
    if (busy || !online()) return;
    revision++;
    message(key, '');
    message('notice', '');
    setBusy(true);
    let changed = false;
    try {
      await action();
      changed = true;
      if (!mounted) return;
      dialog.close();
      message('notice', success);
    } catch (error) {
      if (!mounted) return;
      console.error('Updating Home Bills failed', error);
      const code = error instanceof BillsError ? error.code : undefined;
      if (code === 'missing') {
        dialog.close();
        message('notice', 'That item is no longer available. The list has been refreshed.');
        changed = true;
      } else {
        message(key, code === '23505' ? (dialog === categoryDialog ? 'That category name is already in use.' :
          'That payer name is already in use. Choose it from the list or use a different name.') :
          code === '23503' && dialog === editor ? 'That category or payer is no longer available. Choose another and save again.' :
            'Couldn’t finish saving your change. Check your connection and try again.');
        if (dialog === editor && (code === '23505' || code === '23503')) {
          const currentName = input('payerName').value.trim().toLowerCase();
          try {
            const latest = await loadBills(client);
            if (mounted && online()) {
              snapshot = latest;
              const existing = latest.payers.find(person => person.name.toLowerCase() === currentName);
              if (existing && !Array.from(payer.options).some(option => option.value === existing.id)) {
                payer.add(new Option(existing.name, existing.id), payer.options.length - 1);
              }
              render();
            }
          } catch (reloadError) {
            console.error('Refreshing Home Bills payer labels failed', reloadError);
            message(key, 'Couldn’t refresh payer names. Reopen the form after reconnecting.');
          }
        }
      }
    } finally {
      if (mounted) {
        setBusy(false);
        if (changed || refreshedWhileBusy) {
          refreshedWhileBusy = false;
          await refresh();
        }
      }
    }
  }

  select('plan').addEventListener('change', () => {
    if (select('plan').value === 'months' && !input('start').value) input('start').value = `${localDate(new Date()).slice(0, 7)}-01`;
  });
  form.addEventListener('input', updateFields);
  form.addEventListener('change', updateFields);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = input('billName').value.trim();
    const amount = parsePence(input('amount').value);
    const payerName = input('payerName').value.trim();
    const payerId = payer.value;
    const categoryId = select('category').value || null;
    const day = input('day').valueAsNumber;
    const month = select('frequency').value === 'annual' ? Number(select('month').value) : null;
    const kind = select('kind').value;
    const reminderKind = kind === 'Review' || kind === 'Renewal' ? kind : null;
    const renewalMonth = reminderKind === 'Renewal' && select('renewalMode').value === 'month' ? Number(select('renewalMonth').value) : null;
    const reminderDate = reminderKind && renewalMonth === null ? input('date').value : null;
    const skippedMonths = month === null ? skipInputs.filter(field => field.checked).map(field => Number(field.value)) : [];
    const plan = select('plan').value;
    const start = plan ? input('start').value || null : null;
    const end = plan === 'months' && start ? planEnd(start, input('count').valueAsNumber) : plan === 'date' ? input('end').value : null;
    if (!name) return message('edit-error', 'Enter a bill name.');
    if (amount === null) return message('edit-error', 'Enter an amount from £0.01 to £999,999.99, using up to two decimal places.');
    if (!payerId || (payerId === newPayerValue && !payerName)) return message('edit-error', 'Choose a payer or enter a new payer name.');
    if (!Number.isInteger(day) || day < 1 || day > daysInMonth(month)) return message('edit-error', 'Choose a valid payment day.');
    if (reminderKind && !reminderDate && !renewalMonth) return message('edit-error', 'Choose a reminder date or renewal month.');
    if (plan && (!end || (start && start > end))) return message('edit-error', 'Choose a valid plan end date that is not before the start.');
    const id = editing?.id ?? null;
    void mutate(editor, 'edit-error', async () => {
      const person = payerId === newPayerValue ? await addPayer(client, payerName) : null;
      if (person && mounted && editor.open) {
        payer.add(new Option(person.name, person.id), payer.options.length - 1);
        payer.value = person.id;
        updateFields();
      }
      await saveBill(client, id, {
        name, amount_pence: amount, category_id: categoryId, payer_id: person?.id ?? payerId, payment_day: day,
        payment_month: month, reminder_kind: reminderKind, reminder_date: reminderDate, renewal_month: renewalMonth,
        skipped_months: skippedMonths, plan_start: start, plan_end: end,
      });
    }, id ? 'Bill updated.' : 'Bill added.');
  });

  button('retry').onclick = () => void refresh();
  button('add').onclick = () => openEditor(null);
  button('edit-cancel').onclick = () => editor.close();
  button('remove-cancel').onclick = () => confirmation.close();
  for (const dialog of [editor, confirmation, categoryDialog]) {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  }
  function updateCategoryFields() {
    const category = snapshot?.categories.find(item => item.id === categoryChoice.value);
    categoryName.value = category?.name ?? '';
    button('category-delete').hidden = !category;
    el('category-help').hidden = !category;
    message('category-error', '');
  }
  function openCategories() {
    if (!snapshot || !online() || busy) return;
    categoryChoice.replaceChildren(new Option('Add a category', ''),
      ...snapshot.categories.map(item => new Option(item.name, item.id)));
    if (editor.open) categoryChoice.value = select('category').value;
    updateCategoryFields();
    categoryDialog.showModal();
  }
  button('categories').onclick = openCategories;
  button('edit-categories').onclick = openCategories;
  categoryChoice.onchange = updateCategoryFields;
  button('category-cancel').onclick = () => categoryDialog.close();
  el<HTMLFormElement>('category-form').onsubmit = event => {
    event.preventDefault();
    const name = categoryName.value.trim();
    const id = categoryChoice.value || null;
    if (!name) return message('category-error', 'Enter a category name.');
    void mutate(categoryDialog, 'category-error', async () => {
      const savedId = await changeCategory(client, id, name);
      if (id === null && editor.open) newCategoryId = savedId;
    }, id ? 'Category renamed.' : 'Category added.');
  };
  button('category-delete').onclick = () => {
    const id = categoryChoice.value;
    if (id) void mutate(categoryDialog, 'category-error', async () => { await changeCategory(client, id, null); }, 'Category deleted.');
  };
  button('remove').onclick = () => {
    if (!confirming) return;
    const { bill, action } = confirming;
    void mutate(confirmation, 'remove-error',
      () => action === 'Delete' ? removeBill(client, bill.id) : archiveBill(client, bill.id, action === 'Archive'),
      action === 'Delete' ? 'Bill deleted.' : action === 'Archive' ? 'Bill archived.' : 'Bill restored.');
  };
  filter.onchange = () => render();
  el('results').onclick = event => {
    if (busy || !online() || !(event.target instanceof HTMLElement)) return;
    const target = event.target.closest<HTMLButtonElement>('button[data-bill]');
    const bill = snapshot?.bills.find(item => item.id === target?.dataset.bill);
    if (!bill) return;
    const action = target?.dataset.action;
    if (action === 'Edit') openEditor(bill);
    else if (action === 'Archive' || action === 'Restore' || action === 'Delete') {
      confirming = { bill, action };
      message('confirm-title', `${action} bill?`);
      message('confirm-text', action === 'Delete' ? `Permanently delete ${bill.name}?` :
        action === 'Archive' ? `Archive ${bill.name} and exclude it from totals?` : `Restore ${bill.name} to Home Bills?`);
      message('remove-error', '');
      button('remove').textContent = `${action} bill`;
      button('remove').className = action === 'Delete' ? 'danger' : 'primary';
      confirmation.showModal();
    }
  };

  const reconnect = () => void refresh();
  const returnToPage = () => { if (!document.hidden) reconnect(); };
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', reconnect);
  document.addEventListener('visibilitychange', returnToPage);
  void refresh();
  return {
    authenticate() {
      authenticated = true;
      void refresh();
    },
    pending: () => 0,
    unmount() {
      mounted = false;
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', reconnect);
      document.removeEventListener('visibilitychange', returnToPage);
      root.classList.remove('mod-home-bills');
      root.replaceChildren();
    },
  };
}
