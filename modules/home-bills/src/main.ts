import type { ModuleSession, MountedModule } from '@home-improvement/shared/module';
import { addPayer, BillsError, loadBills, removeBill, saveBill } from './backend';
import { categories, daysInMonth, parsePence, type Bill, type Snapshot } from './model';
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
  const filter = el<HTMLSelectElement>('filter');
  const payer = select('payer');
  const { client } = session;
  let authenticated = session.authenticated;
  let mounted = true;
  let revision = 0;
  let busy = false;
  let snapshot: Snapshot | null = null;
  let editing: Bill | null = null;
  let removing: Bill | null = null;
  let refreshedWhileBusy = false;
  const online = () => authenticated && navigator.onLine;

  function message(key: string, text: string) {
    const target = el(key);
    target.textContent = text;
    target.hidden = !text;
  }

  function gate(text: string, retry = false) {
    snapshot = null;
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
      else if (code === 'PGRST205' || code === '42P01') gate('Home Bills isn’t set up yet. Ask the owner to apply the Home Bills migration.', true);
      else gate('Couldn’t load Home Bills. Check your connection and try again.', true);
    }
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
    const hasReminder = !!select('kind').value;
    el('reminder-date').hidden = !hasReminder;
    input('date').disabled = !hasReminder;
    input('date').required = hasReminder;
  }

  function openEditor(bill: Bill | null) {
    if (!snapshot || !online() || busy) return;
    editing = bill;
    form.reset();
    payer.replaceChildren(...snapshot.payers.map(person => new Option(person.name, person.id)),
      new Option('Add a payer…', newPayerValue));
    payer.value = bill?.payer_id || filter.value || snapshot.payers.find(person => person.name === 'Joint')?.id ||
      snapshot.payers[0]?.id || newPayerValue;
    if (bill) {
      input('billName').value = bill.name;
      input('amount').value = (bill.amount_pence / 100).toFixed(2);
      select('category').value = bill.category;
      input('day').value = String(bill.payment_day);
      select('frequency').value = bill.payment_month === null ? 'monthly' : 'annual';
      select('month').value = String(bill.payment_month ?? 1);
      select('kind').value = bill.reminder_kind ?? '';
      input('date').value = bill.reminder_date ?? '';
    }
    updateFields();
    message('editor-title', bill ? 'Edit bill' : 'Add bill');
    message('edit-error', '');
    editor.showModal();
  }

  function setBusy(value: boolean) {
    busy = value;
    el<HTMLFieldSetElement>('fields').disabled = value;
    for (const key of ['save', 'edit-cancel', 'remove', 'remove-cancel', 'add']) button(key).disabled = value;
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
        message('notice', 'That bill is no longer available. The list has been refreshed.');
        changed = true;
      } else {
        message(key, code === '23505' ? 'That payer name is already in use. Choose it from the list or use a different name.' :
          'Couldn’t finish saving your change. Check your connection and try again.');
        if (code === '23505') {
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

  form.addEventListener('change', updateFields);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = input('billName').value.trim();
    const amount = parsePence(input('amount').value);
    const payerName = input('payerName').value.trim();
    const payerId = payer.value;
    const category = categories.find(value => value === select('category').value);
    const day = input('day').valueAsNumber;
    const month = select('frequency').value === 'annual' ? Number(select('month').value) : null;
    const kind = select('kind').value;
    const reminderKind = kind === 'Review' || kind === 'Renewal' ? kind : null;
    const reminderDate = reminderKind ? input('date').value : null;
    if (!name) return message('edit-error', 'Enter a bill name.');
    if (amount === null) return message('edit-error', 'Enter an amount from £0.01 to £999,999.99, using up to two decimal places.');
    if (!payerId || (payerId === newPayerValue && !payerName)) return message('edit-error', 'Choose a payer or enter a new payer name.');
    if (!category || !Number.isInteger(day) || day < 1 || day > daysInMonth(month)) return message('edit-error', 'Choose a category and a valid payment day.');
    if (reminderKind && !reminderDate) return message('edit-error', 'Choose a reminder date.');
    const id = editing?.id ?? null;
    void mutate(editor, 'edit-error', async () => {
      const person = payerId === newPayerValue ? await addPayer(client, payerName) : null;
      if (person && mounted && editor.open) {
        payer.add(new Option(person.name, person.id), payer.options.length - 1);
        payer.value = person.id;
        updateFields();
      }
      await saveBill(client, id, {
        name, amount_pence: amount, category, payer_id: person?.id ?? payerId, payment_day: day,
        payment_month: month, reminder_kind: reminderKind, reminder_date: reminderDate,
      });
    }, id ? 'Bill updated.' : 'Bill added.');
  });

  button('retry').onclick = () => void refresh();
  button('add').onclick = () => openEditor(null);
  button('edit-cancel').onclick = () => editor.close();
  button('remove-cancel').onclick = () => confirmation.close();
  for (const dialog of [editor, confirmation]) {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  }
  button('remove').onclick = () => {
    const id = removing?.id;
    if (id) void mutate(confirmation, 'remove-error', () => removeBill(client, id), 'Bill removed.');
  };
  filter.onchange = () => render();
  el('results').onclick = event => {
    if (busy || !online() || !(event.target instanceof HTMLElement)) return;
    const target = event.target.closest<HTMLButtonElement>('button[data-bill]');
    const bill = snapshot?.bills.find(item => item.id === target?.dataset.bill);
    if (!bill) return;
    if (target?.dataset.action === 'Edit') openEditor(bill);
    else {
      removing = bill;
      message('confirm-text', `Remove ${bill.name} from Home Bills?`);
      message('remove-error', '');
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
