import type { ModuleSession, MountedModule } from '@home-improvement/shared/module';
import { DatesError, loadDates, removeDate, saveDate } from './backend';
import { kinds, validDate, type ImportantDate } from './model';
import { renderDates, renderShell } from './view';
import './style.css';

export const pendingOffline = (_user: string) => 0;
export const forgetOffline = (_user: string) => {};

const monthPreferenceKey = 'home-hub:important-dates:expanded-months';

function loadMonthPreferences(): (boolean | undefined)[] {
  try {
    const raw = localStorage.getItem(monthPreferenceKey);
    const saved: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(saved) ? saved.map(value => typeof value === 'boolean' ? value : undefined) : [];
  } catch (error) {
    console.error('Reading Important Dates month preferences failed', error);
    return [];
  }
}

export function mount(root: HTMLElement, session: ModuleSession): MountedModule {
  root.classList.add('mod-important-dates');
  renderShell(root);
  const expandedMonths = loadMonthPreferences();
  const el = <T extends HTMLElement = HTMLElement>(key: string) => root.querySelector<T>(`[data-dates="${key}"]`)!;
  const button = (key: string) => el<HTMLButtonElement>(key);
  const form = el<HTMLFormElement>('form');
  const input = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const select = (name: string) => form.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
  const editor = el<HTMLDialogElement>('editor');
  const confirmation = el<HTMLDialogElement>('confirm');
  let authenticated = session.authenticated;
  let mounted = true;
  let revision = 0;
  let entries: ImportantDate[] | null = null;
  let editing: ImportantDate | null = null;
  let busy = false;
  const online = () => authenticated && navigator.onLine;

  function rememberMonth(monthIndex: number, expanded: boolean) {
    expandedMonths[monthIndex] = expanded;
    try {
      localStorage.setItem(monthPreferenceKey, JSON.stringify(expandedMonths));
    } catch (error) {
      console.error('Saving Important Dates month preferences failed', error);
    }
  }

  function message(key: string, text: string) {
    const target = el(key);
    target.textContent = text;
    target.hidden = !text;
  }

  function gate(text: string, retry = false) {
    entries = null;
    editor.close();
    confirmation.close();
    message('notice', '');
    el('results').replaceChildren();
    el('content').hidden = true;
    el('gate').hidden = false;
    message('gate-message', text);
    button('retry').hidden = !retry;
  }

  async function refresh() {
    if (!mounted) return;
    if (!online()) {
      revision++;
      gate('Connect to the internet to view Important Dates.');
      return;
    }
    if (busy) return;
    const request = ++revision;
    if (!entries) gate('Loading Important Dates…');
    try {
      const data = await loadDates(session.client);
      if (!mounted || request !== revision) return;
      entries = data;
      renderDates(el('results'), data, new Date(), expandedMonths, rememberMonth);
      el('gate').hidden = true;
      el('content').hidden = false;
    } catch (error) {
      if (!mounted || request !== revision) return;
      console.error('Loading Important Dates failed', error);
      const code = error instanceof DatesError ? error.code : undefined;
      if (code === 'unapproved') gate('An approved Home Hub account is required to view Important Dates.');
      else if (code === 'PGRST205' || code === '42P01') {
        gate('Important Dates isn’t set up yet. Ask the owner to apply the Important Dates migration.', true);
      } else gate('Couldn’t load Important Dates. Check your connection and try again.', true);
    }
  }

  function openEditor(entry: ImportantDate | null) {
    if (!entries || !online() || busy) return;
    editing = entry;
    form.reset();
    if (entry) {
      input('label').value = entry.label;
      select('kind').value = entry.kind;
      input('day').value = String(entry.day);
      select('month').value = String(entry.month);
      input('year').value = String(entry.original_year ?? '');
    }
    button('ask-remove').hidden = entry === null;
    message('editor-title', entry ? 'Edit date' : 'Add date');
    message('edit-error', '');
    editor.showModal();
  }

  function setBusy(value: boolean) {
    busy = value;
    el<HTMLFieldSetElement>('fields').disabled = value;
    for (const key of ['add', 'save', 'ask-remove', 'edit-cancel', 'remove', 'remove-cancel']) button(key).disabled = value;
  }

  async function mutate(dialog: HTMLDialogElement, errorKey: string, action: () => Promise<void>, success: string) {
    if (busy || !online()) return;
    revision++;
    setBusy(true);
    message(errorKey, '');
    message('notice', '');
    try {
      await action();
      if (mounted && online()) {
        dialog.close();
        message('notice', success);
      }
    } catch (error) {
      if (!mounted) return;
      console.error('Updating Important Dates failed', error);
      if (error instanceof DatesError && error.code === 'missing') {
        dialog.close();
        message('notice', 'That date is no longer available.');
      } else message(errorKey, 'Couldn’t save your change. Check your connection and try again.');
    } finally {
      if (mounted) {
        setBusy(false);
        await refresh();
      }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const label = input('label').value.trim();
    const kind = kinds.find(kind => kind === select('kind').value);
    const day = input('day').valueAsNumber;
    const month = Number(select('month').value);
    const year = input('year').value ? input('year').valueAsNumber : null;
    if (!label) return message('edit-error', 'Enter a person or label.');
    if (!kind || !validDate(month, day, year)) return message('edit-error', 'Enter a valid day for that month and year.');
    const id = editing?.id ?? null;
    void mutate(editor, 'edit-error', () => saveDate(session.client, id, { label, kind, day, month, original_year: year }),
      id ? 'Date updated.' : 'Date added.');
  });

  button('retry').onclick = () => void refresh();
  button('add').onclick = () => openEditor(null);
  button('edit-cancel').onclick = () => editor.close();
  button('ask-remove').onclick = () => {
    if (!editing) return;
    editor.close();
    message('confirm-text', `Remove ${editing.label} from everyone's Important Dates?`);
    message('remove-error', '');
    confirmation.showModal();
  };
  button('remove-cancel').onclick = () => confirmation.close();
  button('remove').onclick = () => {
    const id = editing?.id;
    if (id) void mutate(confirmation, 'remove-error', () => removeDate(session.client, id), 'Date removed.');
  };
  for (const dialog of [editor, confirmation]) {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  }
  el('results').onclick = event => {
    if (!(event.target instanceof HTMLElement)) return;
    const id = event.target.closest<HTMLButtonElement>('button[data-date-id]')?.dataset.dateId;
    const entry = entries?.find(item => item.id === id);
    if (entry) openEditor(entry);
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
      root.classList.remove('mod-important-dates');
      root.replaceChildren();
    },
  };
}
