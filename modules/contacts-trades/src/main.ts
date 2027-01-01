import type { ModuleSession, MountedModule } from '@home-improvement/shared/module';
import { ContactsError, loadContacts, removeContact, saveContact } from './backend';
import { forgetOffline, readOffline, saveOffline } from './cache';
import { callLink, isCategory, matchingContacts, websiteLink, type Contact, type Details } from './model';
import { renderResults, renderShell } from './view';
import './style.css';

export { forgetOffline };
export const pendingOffline = (_user: string) => 0;

export function mount(root: HTMLElement, session: ModuleSession): MountedModule {
  root.classList.add('mod-contacts-trades');
  renderShell(root);
  const el = <T extends HTMLElement = HTMLElement>(key: string) => root.querySelector<T>(`[data-contacts="${key}"]`)!;
  const button = (key: string) => el<HTMLButtonElement>(key);
  const form = el<HTMLFormElement>('form');
  const editor = el<HTMLDialogElement>('editor');
  const confirm = el<HTMLDialogElement>('confirm');
  const search = el<HTMLInputElement>('search');
  const filter = el<HTMLSelectElement>('filter');
  const { client, user } = session;
  let authenticated = session.authenticated;
  let mounted = true;
  let revision = 0;
  let busy = false;
  let refreshAfterMutation = false;
  let writable = false;
  let snapshot: Contact[] | null = null;
  let editing: Contact | null = null;
  let removing: Contact | null = null;
  const online = () => authenticated && navigator.onLine;
  const editable = () => online() && writable;

  function message(key: string, text: string) {
    const target = el(key);
    target.textContent = text;
    target.hidden = !text;
  }

  function status(text: string, retry = false) {
    el('status').hidden = !text;
    el('status-text').textContent = text;
    button('retry').hidden = !retry;
  }

  function render() {
    el('directory').hidden = snapshot === null;
    button('add').hidden = !editable();
    button('add').disabled = busy;
    if (!snapshot) {
      el('results').replaceChildren();
      return;
    }
    const matches = matchingContacts(snapshot, search.value, filter.value);
    el('summary').textContent = matches.length ? `${matches.length} ${matches.length === 1 ? 'contact' : 'contacts'}` :
      !snapshot.length ? 'No contacts yet.' : 'No contacts match your search or category.';
    renderResults(el('results'), matches, editable());
  }

  function readOnly(text: string, retry = false) {
    writable = false;
    editor.close();
    confirm.close();
    status(text, retry);
    render();
  }

  function deny(text: string, retry = false) {
    snapshot = null;
    forgetOffline(user);
    readOnly(text, retry);
  }

  function handleStorageError(error: unknown) {
    console.error('Accessing the saved Contacts & Trades directory failed', error);
    message('notice', 'Couldn’t access this device’s offline copy.');
  }

  try {
    snapshot = readOffline(user);
  } catch (error) {
    handleStorageError(error);
  }

  async function refresh() {
    if (!mounted) return;
    if (!online()) {
      revision++;
      readOnly(snapshot ? 'Offline · Showing saved contacts. Reconnect to make changes.' :
        'No contacts are saved on this device. Connect to the internet to load them.');
      return;
    }
    if (busy) {
      refreshAfterMutation = true;
      return;
    }
    const request = ++revision;
    if (!writable) {
      status(snapshot ? 'Checking for updates · Showing saved contacts.' : 'Loading Contacts & Trades…');
      render();
    }
    try {
      const { household, contacts } = await loadContacts(client);
      if (!mounted || request !== revision) return;
      if (!online()) return void refresh();
      snapshot = contacts;
      writable = true;
      status('');
      render();
      try {
        saveOffline(user, household, contacts);
      } catch (error) {
        handleStorageError(error);
      }
    } catch (error) {
      if (!mounted || request !== revision) return;
      console.error('Loading Contacts & Trades failed', error);
      const code = error instanceof ContactsError ? error.code : undefined;
      if (code === 'unapproved' || code === '42501' || code === 'PGRST301' || code === 'PGRST303') {
        deny('An approved Home Hub account is required to view Contacts & Trades.', true);
      } else if (code === 'PGRST205' || code === '42P01' || code === 'PGRST202') {
        deny('Contacts & Trades isn’t set up yet. Ask the owner to apply the Contacts & Trades migration.', true);
      } else {
        readOnly(snapshot ? 'Couldn’t refresh · Showing saved contacts. Retry to make changes.' :
          'Couldn’t load contacts. Check your connection and try again.', true);
      }
    }
  }

  function openEditor(contact: Contact | null) {
    if (!editable() || busy) return;
    editing = contact;
    form.reset();
    if (contact) {
      for (const key of ['name', 'category', 'role', 'phone', 'email', 'address', 'website', 'notes'] as const) {
        const control = form.elements.namedItem(key);
        if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement ||
            control instanceof HTMLTextAreaElement) control.value = contact[key];
      }
    }
    el('editor-title').textContent = contact ? 'Edit contact' : 'Add contact';
    message('edit-error', '');
    editor.showModal();
  }

  function setBusy(value: boolean) {
    busy = value;
    el<HTMLFieldSetElement>('fields').disabled = value;
    for (const key of ['add', 'save', 'edit-cancel', 'remove', 'remove-cancel']) button(key).disabled = value;
  }

  async function mutate(dialog: HTMLDialogElement, key: string, action: () => Promise<void>, success: string) {
    if (!editable() || busy) return;
    revision++;
    setBusy(true);
    message(key, '');
    message('notice', '');
    let refreshNeeded = false;
    try {
      await action();
      if (!mounted) return;
      refreshNeeded = true;
      dialog.close();
      message('notice', success);
    } catch (error) {
      if (!mounted) return;
      console.error('Updating Contacts & Trades failed', error);
      const code = error instanceof ContactsError ? error.code : undefined;
      if (code === 'missing') {
        dialog.close();
        message('notice', 'That contact is no longer available. Refreshing the directory.');
        refreshNeeded = true;
      } else if (code === '42501' || code === 'PGRST301' || code === 'PGRST303') {
        deny('An approved Home Hub account is required to change contacts.', true);
      } else if (code === '23514') {
        message(key, 'One of the contact details is invalid. Check the form and try again.');
      } else {
        readOnly('Couldn’t confirm the change. Retry to refresh the directory before making another change.', true);
      }
    } finally {
      if (mounted) {
        setBusy(false);
        if (refreshNeeded || refreshAfterMutation) {
          refreshAfterMutation = false;
          writable = false;
          await refresh();
        }
      }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editable() || busy) return;
    const data = new FormData(form);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    const name = value('name');
    const category = value('category');
    const phone = value('phone');
    const website = value('website');
    if (!name || !isCategory(category)) return message('edit-error', 'Enter a name and choose a category.');
    if (phone && !callLink(phone)) return message('edit-error', 'Enter a phone number. Put any extension in Notes.');
    const url = websiteLink(website);
    if (website && !url) return message('edit-error', 'Enter a website address beginning with HTTP or HTTPS, or a domain name.');
    const details: Details = {
      name, category, phone, website, role: value('role'), email: value('email'), address: value('address'), notes: value('notes'),
    };
    const id = editing?.id ?? null;
    void mutate(editor, 'edit-error', () => saveContact(client, id, details), id ? 'Contact updated.' : 'Contact added.');
  });

  search.oninput = filter.onchange = render;
  button('retry').onclick = () => void refresh();
  button('add').onclick = () => openEditor(null);
  button('edit-cancel').onclick = () => editor.close();
  button('remove-cancel').onclick = () => confirm.close();
  button('remove').onclick = () => {
    const id = removing?.id;
    if (id) void mutate(confirm, 'remove-error', () => removeContact(client, id), 'Contact removed.');
  };
  for (const dialog of [editor, confirm]) {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  }
  el('results').onclick = event => {
    if (!editable() || busy || !(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLButtonElement>('button[data-id]');
    const contact = snapshot?.find(item => item.id === target?.dataset.id);
    if (!contact) return;
    if (target?.dataset.action === 'Edit') {
      openEditor(contact);
    } else {
      removing = contact;
      el('confirm-text').textContent = `Remove ${contact.name} from the household directory?`;
      message('remove-error', '');
      confirm.showModal();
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
      reconnect();
    },
    pending: () => 0,
    unmount() {
      mounted = false;
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', reconnect);
      document.removeEventListener('visibilitychange', returnToPage);
      root.classList.remove('mod-contacts-trades');
      root.replaceChildren();
    },
  };
}
