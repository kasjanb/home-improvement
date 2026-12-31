import { backend, client, ShopError } from './backend';
import { setupDisplay } from './display';
import { categories, splitDictation, suggestCategory, type Category, type Item } from './model';
import { cachedAccount, ShopSync } from './sync';
import { renderHistory, renderItems, renderShell } from './view';
import './style.css';

const root = document.querySelector<HTMLElement>('#app')!;
renderShell(root);
setupDisplay();
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const input = (id: string) => el<HTMLInputElement>(id);
const category = el<HTMLSelectElement>('category');
const form = el<HTMLFormElement>('add-form');
const dialog = el<HTMLDialogElement>('finish-dialog');
const removeDialog = el<HTMLDialogElement>('remove-dialog');
let shop: ShopSync | null = null;
let sessionUser: string | null = null;
let tab: 'list' | 'history' = 'list';
let busy = false;
let editing: Item | null = null;
let finishTarget: string | null = null;
let removeTarget: Item | null = null;
let opened: string | null = null;
let historyItems: Item[] | null = null;
let historyStatus = '';
let historyVersion = 0;
let previous = new Map<string, boolean>();
let notice = '';
let authError = '';

function showNotice(message: string) {
  notice = message;
  const alert = el('notice');
  alert.textContent = message;
  alert.hidden = !message;
}

function gate(message: string, options: { signIn?: boolean; signOut?: boolean; retry?: boolean } = {}) {
  el('gate').hidden = false;
  el('shop').hidden = true;
  el('gate-message').textContent = message;
  button('signin').hidden = !options.signIn;
  button('signout').hidden = !options.signOut;
  button('gate-retry').hidden = !options.retry;
  el('gate-error').textContent = authError;
  el('gate-error').hidden = !authError;
}

function render() {
  const snapshot = shop?.snapshot;
  if (!shop) return;
  if (!snapshot) {
    gate(shop.problem || 'Connecting to the household list…', { signOut: true, retry: !!shop.problem });
    return;
  }
  if (!snapshot.member) {
    gate('This Google account hasn’t been approved for the household list. Ask the owner to add it, then retry.', { signOut: true, retry: true });
    return;
  }
  el('gate').hidden = true;
  el('shop').hidden = false;
  button('signout').hidden = false;
  const items = shop.items;
  const canEdit = shop.ready && !!snapshot.tripId && !busy;
  const state = el('sync-state');
  state.toggleAttribute('data-offline', !shop.ready || !shop.live);
  state.textContent = shop.problem
    ? `${shop.problem}${shop.pending ? ` · ${shop.pending} pending` : ''}`
    : shop.pending ? `${shop.pending} ${shop.pending === 1 ? 'change' : 'changes'} pending`
      : shop.live ? 'Shared household list' : 'Connected · checking for updates';
  button('retry').hidden = !shop.problem && (shop.live || !shop.ready);
  showNotice(notice);
  button('list-tab').setAttribute('aria-pressed', String(tab === 'list'));
  button('history-tab').setAttribute('aria-pressed', String(tab === 'history'));
  el('list-page').hidden = tab !== 'list';
  el('history-page').hidden = tab !== 'history';
  for (const control of [input('item-name'), input('quantity'), input('variant'), category, button('submit-item'), button('voice'), button('remove-item')]) {
    control.disabled = !canEdit;
  }
  if (editing && !items.some(item => item.id === editing?.id)) resetForm();
  if (tab === 'list') {
    const checked = items.filter(item => item.checked).length;
    el('count').textContent = `${checked} of ${items.length} picked up`;
    const progress = el<HTMLProgressElement>('progress');
    progress.max = items.length || 1;
    progress.value = checked;
    renderItems(el('groups'), items, canEdit, previous);
    previous = new Map(items.map(item => [item.id, item.checked]));
    button('finish').disabled = !canEdit || !items.length || !!shop.pending;
    button('finish').title = shop.pending ? 'Wait for checkmarks to sync before finishing' : '';
  } else {
    renderHistory(el('history'), snapshot, opened, historyItems, historyStatus);
  }
}

function showDetails(show: boolean) {
  button('more').setAttribute('aria-expanded', String(show));
  el('details').hidden = !show;
}

function refreshSuggestion() {
  const suggested = suggestCategory(input('item-name').value);
  category.options[0].text = `Automatic: ${categories[suggested].label}`;
}

function resetForm() {
  editing = null;
  form.reset();
  el('item-label').textContent = 'Add something to the list';
  button('submit-item').setAttribute('aria-label', 'Add item');
  el('submit-item').querySelector('span')!.textContent = 'Add';
  button('cancel-edit').hidden = true;
  button('remove-item').hidden = true;
  refreshSuggestion();
  showDetails(false);
}

function edit(item: Item) {
  editing = item;
  input('item-name').value = item.name;
  input('quantity').value = item.quantity;
  input('variant').value = item.variant;
  refreshSuggestion();
  category.value = item.category;
  el('item-label').textContent = 'Edit item';
  button('submit-item').setAttribute('aria-label', 'Save item');
  el('submit-item').querySelector('span')!.textContent = 'Save';
  button('cancel-edit').hidden = false;
  button('remove-item').hidden = false;
  showDetails(true);
  input('item-name').focus();
}

button('more').onclick = () => showDetails(el('details').hidden);
button('cancel-edit').onclick = () => { resetForm(); input('item-name').focus(); };
button('remove-item').onclick = () => {
  if (!editing || !shop?.ready || busy) return;
  removeTarget = editing;
  el('remove-description').textContent = `Remove ${editing.name} from the shared list? It won’t appear in trip history.`;
  removeDialog.returnValue = 'cancel';
  removeDialog.showModal();
};
removeDialog.onclose = () => {
  const item = removeTarget;
  removeTarget = null;
  if (item && removeDialog.returnValue === 'remove') void removeItem(item);
};
input('item-name').oninput = refreshSuggestion;
button('list-tab').onclick = () => { tab = 'list'; render(); };
button('history-tab').onclick = () => { tab = 'history'; render(); };
button('retry').onclick = button('gate-retry').onclick = () => shop?.refresh();

el('groups').onclick = event => {
  if (!(event.target instanceof Element) || !shop) return;
  const row = event.target.closest<HTMLButtonElement>('button[data-toggle], button[data-edit]');
  const item = shop.items.find(candidate => candidate.id === (row?.dataset.toggle ?? row?.dataset.edit));
  if (!row || !item) return;
  if (row.dataset.edit && shop.ready && !busy) edit(item);
  else if (row.dataset.toggle) shop.toggle(item);
};

function mutationMessage(error: unknown, fallback: string) {
  if (error instanceof ShopError && error.code === 'SL001') return 'This trip was already finished on another device.';
  if (error instanceof ShopError && (error.code === 'SL003' || error.code === 'SL004')) return error.message;
  if (error instanceof ShopError && error.retryable) return 'Couldn’t reach the list. Reconnect and check the list before trying again.';
  return fallback;
}

async function removeItem(item: Item) {
  const current = shop;
  if (!current?.ready || busy) {
    showNotice('Reconnect before removing an item.');
    return;
  }
  if (current.snapshot?.tripId !== item.trip_id) {
    showNotice('This trip was already finished on another device.');
    return;
  }
  busy = true;
  showNotice('');
  render();
  try {
    await current.api.remove(item.trip_id, item.id);
    if (shop === current) {
      resetForm();
      showNotice(`${item.name} was removed from the list.`);
    }
  } catch (error) {
    if (shop === current) {
      showNotice(error instanceof ShopError && error.code === 'PGRST202'
        ? 'Removal isn’t enabled yet. The list owner needs to apply the item removal database update.'
        : mutationMessage(error, 'Couldn’t remove the item. Please try again.'));
    }
    console.error('Removing shopping item failed', error);
  } finally {
    if (shop === current) {
      await current.refresh();
      busy = false;
      render();
    }
  }
}

form.onsubmit = async event => {
  event.preventDefault();
  const current = shop;
  const trip = current?.snapshot?.tripId;
  if (!current?.ready || !trip || busy) return;
  const name = input('item-name').value.trim();
  if (!name) {
    showNotice('Enter an item name first.');
    input('item-name').focus();
    return;
  }
  busy = true;
  showNotice('');
  render();
  try {
    await current.api.save(trip, editing?.id ?? null, {
      name, quantity: input('quantity').value.trim(), variant: input('variant').value.trim(),
      category: (category.value as Category | '') || suggestCategory(name),
    });
    if (shop === current) resetForm();
  } catch (error) {
    if (shop === current) showNotice(mutationMessage(error, 'Couldn’t save the item. Please try again.'));
    console.error('Saving shopping item failed', error);
  } finally {
    if (shop === current) {
      await current.refresh();
      busy = false;
      render();
    }
  }
};

function confirmFinish(trip: string) {
  finishTarget = trip;
  dialog.returnValue = 'cancel';
  if (!dialog.open) dialog.showModal();
}

button('finish').onclick = () => {
  const trip = shop?.snapshot?.tripId;
  if (!shop?.ready || !trip || busy || shop.pending || !shop.items.length) return;
  if (shop.items.some(item => !item.checked)) confirmFinish(trip);
  else void finishTrip(trip, false);
};

dialog.onclose = () => {
  const trip = finishTarget;
  finishTarget = null;
  if (dialog.returnValue === 'finish' && trip) void finishTrip(trip, true);
};

async function finishTrip(trip: string, confirmed: boolean) {
  const current = shop;
  if (!current?.ready || current.pending || busy) {
    showNotice('Reconnect and wait for checkmarks to sync before finishing.');
    return;
  }
  if (current.snapshot?.tripId !== trip) {
    showNotice('This trip was already finished on another device.');
    return;
  }
  busy = true;
  showNotice('');
  render();
  try {
    await current.api.finish(trip, confirmed);
    if (shop === current) showNotice('Trip saved. Your next list is ready.');
  } catch (error) {
    if (shop === current) {
      if (error instanceof ShopError && error.code === 'SL002') confirmFinish(trip);
      else showNotice(mutationMessage(error, 'Couldn’t finish the trip. Please try again.'));
    }
    if (!(error instanceof ShopError && error.code === 'SL002')) console.error('Finishing shopping trip failed', error);
  } finally {
    if (shop === current) {
      await current.refresh();
      busy = false;
      render();
    }
  }
}

el('history').onclick = async event => {
  if (!(event.target instanceof Element) || !shop) return;
  const id = event.target.closest<HTMLElement>('[data-trip]')?.dataset.trip;
  if (!id) return;
  const current = shop;
  const version = ++historyVersion;
  opened = opened === id && historyItems ? null : id;
  historyItems = null;
  historyStatus = current.ready ? 'Loading trip…' : 'Reconnect, then tap this trip to load its items.';
  render();
  if (!opened || !current.ready) return;
  try {
    const items = await current.api.tripItems(id);
    if (version === historyVersion) historyItems = items;
  } catch (error) {
    if (version === historyVersion) historyStatus = 'Couldn’t load the trip. Tap it to retry.';
    console.error('Loading shopping trip failed', error);
  }
  if (version === historyVersion) render();
};

interface Recognition extends EventTarget {
  lang: string;
  start(): void;
  stop(): void;
}
const speechWindow = window as Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
const Speech = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
if (Speech) {
  const voice = button('voice');
  voice.hidden = false;
  let listening: Recognition | null = null;
  voice.onclick = () => {
    if (listening) { listening.stop(); return; }
    const current = shop;
    const recognition = new Speech();
    recognition.lang = navigator.language;
    const stop = () => { listening = null; voice.setAttribute('aria-pressed', 'false'); };
    recognition.addEventListener('result', event => {
      const { results } = event as Event & { results: ArrayLike<ArrayLike<{ transcript: string }>> };
      if (shop !== current || !results[0]?.[0]) return;
      const draft = splitDictation(results[0][0].transcript);
      input('item-name').value = draft.name.slice(0, 100);
      if (draft.quantity) {
        input('quantity').value = draft.quantity;
        showDetails(true);
      }
      refreshSuggestion();
      input('item-name').focus();
      showNotice('Dictation added to the draft. Review it, then tap Add or Save.');
    });
    recognition.addEventListener('error', () => {
      if (shop === current) showNotice('Dictation couldn’t start or hear you. Try typing or the microphone on your keyboard.');
      stop();
    });
    recognition.addEventListener('end', stop);
    try {
      listening = recognition;
      voice.setAttribute('aria-pressed', 'true');
      recognition.start();
    } catch (error) {
      stop();
      showNotice('Dictation is unavailable. Try typing or the microphone on your keyboard.');
      console.error('Starting shopping dictation failed', error);
    }
  };
}

function selectAccount(user: string | null, confirmed: boolean) {
  if (!client) return;
  if (user && shop?.user === user) {
    if (confirmed) shop.authenticate();
    return;
  }
  shop?.dispose(true);
  shop = null;
  busy = false;
  notice = '';
  tab = 'list';
  opened = null;
  historyItems = null;
  historyVersion++;
  previous.clear();
  if (dialog.open) dialog.close();
  removeTarget = null;
  if (removeDialog.open) removeDialog.close();
  resetForm();
  if (user) {
    shop = new ShopSync(client, user, confirmed, render, showNotice);
    shop.start();
    render();
  } else {
    gate('Sign in with an approved Google account to open your shared list.', { signIn: true });
  }
}

resetForm();
if (client) {
  const db = client;
  const query = new URL(location.href);
  if (query.searchParams.has('error') || new URLSearchParams(query.hash.slice(1)).has('error')) {
    authError = 'Google sign-in wasn’t completed. Check your account and try again.';
    history.replaceState(null, '', query.pathname);
  }
  db.auth.onAuthStateChange((event, session) => {
    const id = session?.user.id ?? null;
    sessionUser = id;
    setTimeout(() => {
      if (id !== sessionUser) return;
      if (id) {
        authError = '';
        selectAccount(id, true);
      } else {
        selectAccount(event === 'INITIAL_SESSION' && !navigator.onLine ? cachedAccount() : null, false);
      }
    }, 0);
  });
  window.addEventListener('online', async () => {
    if (shop && !sessionUser) {
      const { data: { session }, error } = await db.auth.getSession();
      if (error) console.error('Restoring shopping session failed', error);
      if (session) {
        sessionUser = session.user.id;
        selectAccount(sessionUser, true);
      } else if (error?.name !== 'AuthRetryableFetchError') {
        selectAccount(null, false);
      }
    }
  });
  button('signin').onclick = async () => {
    if (!navigator.onLine) {
      authError = 'Reconnect to sign in.';
      gate('Sign in with an approved Google account.', { signIn: true });
      return;
    }
    const signin = button('signin');
    signin.disabled = true;
    const { error } = await db.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${location.origin}${location.pathname}`, queryParams: { prompt: 'select_account' } },
    });
    if (error) {
      console.error('Starting shopping sign-in failed', error);
      authError = 'Couldn’t start Google sign-in. Please try again.';
      gate('Sign in with an approved Google account.', { signIn: true });
    }
    signin.disabled = false;
  };
  button('signout').onclick = async () => {
    if (shop?.pending && !window.confirm('Sign out and discard checkmarks that haven’t synced?')) return;
    const { error } = await db.auth.signOut({ scope: 'local' });
    if (error) {
      console.error('Shopping sign-out returned an error', error);
      authError = sessionUser ? 'Couldn’t sign out. Please try again.' : 'Signed out on this device. The server couldn’t be reached.';
      if (sessionUser) showNotice(authError);
      else selectAccount(null, false);
    }
  };
} else {
  gate('This deployment still needs its Supabase project URL and publishable client key.');
}
