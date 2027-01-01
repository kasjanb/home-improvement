import { approvalGate } from '@home-improvement/shared/auth';
import type { ModuleSession, MountedModule } from '@home-improvement/shared/module';
import { ShopError } from './backend';
import { categories, learnedCategory, matchingSuggestions, productNameKey, suggestCategory, type Category, type DictionaryEntry, type Item, type ItemDetails } from './model';
import { londonDate, parsePence, penceInput } from './money';
import { rangeDates, renderReport, type RangeKey, type ReportState } from './report-view';
import { spendingApi, spendingMissing, type ProductPrices, type SpendLine } from './spending';
import { extraRow, readSpendEditor, reconcileText, renderBudget, renderSpendEditor, type SpendingState } from './spend-view';
import { createScanner } from './scan';
import { forgetOffline, pendingOffline, ShopSync } from './sync';
import { date } from './text';
import { renderHistory, renderItems, renderPastEditor, renderShell, renderSuggestions } from './view';
import './style.css';

export { forgetOffline, pendingOffline };

export function mount(root: HTMLElement, session: ModuleSession): MountedModule {
  root.classList.add('mod-shopping');
  renderShell(root);
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => el<HTMLButtonElement>(id);
  const input = (id: string) => el<HTMLInputElement>(id);
  const category = el<HTMLSelectElement>('category');
  const form = el<HTMLFormElement>('add-form');
  const dialog = el<HTMLDialogElement>('finish-dialog');
  const removeDialog = el<HTMLDialogElement>('remove-dialog');
  const spendDialog = el<HTMLDialogElement>('spend-dialog');
  const spendForm = el<HTMLFormElement>('spend-form');
  const spendApi = spendingApi(session.client);
  let spending: SpendingState = { status: 'loading', data: null };
  let spendSeen = -1;
  let spendRequest = 0;
  let historyLines: SpendLine[] | null = null;
  let promptTrip: string | null = null;
  let editor: { trip: string; log: boolean; revision: number; items: Item[]; lines: number } | null = null;
  let spendBusy = false;
  let report: ReportState = { status: 'loading', data: null };
  let reportRange: RangeKey = 'month';
  let reportSeen = '';
  let reportRequest = 0;
  let openedProduct: string | null = null;
  let productPrices: ProductPrices | null = null;
  let productStatus = '';
  let shop: ShopSync | null = null;
  let tab: 'list' | 'history' | 'spending' = 'list';
  let busy = false;
  let editing: Item | null = null;
  let chosenSuggestion: ItemDetails | null = null;
  let suggestions: ItemDetails[] = [];
  let dictionary: { prefix: string; household: string | null | undefined; entries: DictionaryEntry[] } | null = null;
  let dictionaryTimer: ReturnType<typeof setTimeout> | undefined;
  let finishTarget: string | null = null;
  let removeTarget: Item | null = null;
  let opened: string | null = null;
  let historyItems: Item[] | null = null;
  let historyStatus = '';
  let historyVersion = 0;
  let previous = new Map<string, boolean>();
  let notice = '';

  function showNotice(message: string) {
    notice = message;
    const alert = el('notice');
    alert.textContent = message;
    alert.hidden = !message;
  }

  function gate(message: string, options: { retry?: boolean } = {}) {
    el('gate').hidden = false;
    el('shop').hidden = true;
    el('gate-message').textContent = message;
    button('gate-retry').hidden = !options.retry;
  }

  function render() {
    const snapshot = shop?.snapshot;
    if (!shop) return;
    if (!snapshot) {
      clearDictionary();
      gate(shop.problem || 'Connecting to the household list…', { retry: !!shop.problem });
      return;
    }
    const denied = approvalGate(snapshot.member, 'the household list');
    if (denied) {
      clearDictionary();
      gate(denied.message, denied);
      return;
    }
    el('gate').hidden = true;
    el('shop').hidden = false;
    if (shop.ready && shop.version !== spendSeen) void loadSpending();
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
    button('finish-prompt').hidden = !promptTrip || spending.status !== 'ready' || !shop.ready;
    button('list-tab').setAttribute('aria-pressed', String(tab === 'list'));
    button('history-tab').setAttribute('aria-pressed', String(tab === 'history'));
    button('spending-tab').setAttribute('aria-pressed', String(tab === 'spending'));
    el('list-page').hidden = tab !== 'list';
    el('history-page').hidden = tab !== 'history';
    el('spending-page').hidden = tab !== 'spending';
    for (const control of [input('item-name'), input('quantity'), input('variant'), category, button('submit-item'), button('remove-item')]) {
      control.disabled = !canEdit;
    }
    if (editing && !items.some(item => item.id === editing?.id)) resetForm();
    refreshSuggestions();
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
    } else if (tab === 'spending') {
      const key = `${shop.version}:${reportRange}`;
      if (shop.ready && reportSeen !== key) void loadReport(key);
      renderReport(el('report'), spending.status === 'missing' ? { status: 'missing', data: null } : report,
        reportRange, openedProduct, productPrices, productStatus);
    } else {
      renderBudget(el('budget'), spending, shop.ready);
      renderHistory(el('history'), snapshot, opened, historyItems, historyStatus, {
        enabled: spending.status === 'ready', online: shop.ready,
        byTrip: new Map((spending.data?.trips ?? []).map(trip => [trip.trip_id, trip])),
        lines: historyLines,
      });
    }
  }

  function showDetails(show: boolean) {
    button('more').setAttribute('aria-expanded', String(show));
    el('details').hidden = !show;
  }

  const historySuggestions = () => shop?.snapshot?.suggestions ?? [];
  const dictionaryEntries = () => dictionary && dictionary.household === shop?.snapshot?.householdId
    ? dictionary.entries : [];

  function refreshCategory() {
    const suggested = suggestCategory(input('item-name').value, historySuggestions(), dictionaryEntries());
    category.options[0].text = `Automatic: ${categories[suggested].label}`;
  }

  function clearDictionary() {
    clearTimeout(dictionaryTimer);
    dictionary = null;
  }

  function refreshDictionary() {
    const current = shop;
    const prefix = productNameKey(input('item-name').value);
    const household = current?.snapshot?.householdId;
    if (!current?.ready || !navigator.onLine || tab !== 'list' || editing || chosenSuggestion || prefix.length < 2 || prefix.length > 60) {
      clearDictionary();
      return;
    }
    if (dictionary?.prefix === prefix && dictionary.household === household) return;
    clearDictionary();
    const request = { prefix, household, entries: [] as DictionaryEntry[] };
    dictionary = request;
    dictionaryTimer = setTimeout(async () => {
      try {
        const entries = await current.api.dictionarySuggestions(prefix);
        if (dictionary !== request || shop !== current || current.snapshot?.householdId !== household) return;
        request.entries = entries;
        refreshSuggestions();
      } catch (error) {
        if (dictionary === request) console.warn('Loading product suggestions failed', error);
      }
    }, 180);
  }

  function refreshSuggestions() {
    refreshDictionary();
    refreshCategory();
    const next = shop?.ready && !busy && tab === 'list' && !editing && !chosenSuggestion
      ? matchingSuggestions(input('item-name').value, historySuggestions(), shop.items, dictionaryEntries())
      : [];
    if (next.length === suggestions.length && next.every(({ name, variant, quantity, category }, index) => {
      const current = suggestions[index];
      return name === current.name && variant === current.variant && quantity === current.quantity && category === current.category;
    })) return;
    suggestions = next;
    renderSuggestions(el('item-suggestions'), suggestions);
  }

  function resetForm() {
    editing = null;
    chosenSuggestion = null;
    form.reset();
    el('item-label').textContent = 'Add something to the list';
    button('submit-item').setAttribute('aria-label', 'Add item');
    el('submit-item').querySelector('span')!.textContent = 'Add';
    button('cancel-edit').hidden = true;
    button('remove-item').hidden = true;
    refreshSuggestions();
    showDetails(false);
  }

  function edit(item: Item) {
    editing = item;
    chosenSuggestion = null;
    input('item-name').value = item.name;
    input('quantity').value = item.quantity;
    input('variant').value = item.variant;
    refreshSuggestions();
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
  input('item-name').oninput = () => {
    if (chosenSuggestion) {
      if (input('quantity').value === chosenSuggestion.quantity) input('quantity').value = '';
      if (input('variant').value === chosenSuggestion.variant) input('variant').value = '';
      if (category.value === chosenSuggestion.category) category.value = '';
      chosenSuggestion = null;
    }
    refreshSuggestions();
  };
  el('item-suggestions').onclick = event => {
    const choice = (event.target as HTMLElement).closest<HTMLElement>('[data-suggestion]');
    if (!choice || !shop?.ready || editing || busy) return;
    const item = suggestions[Number(choice.dataset.suggestion)];
    if (!item) return;
    chosenSuggestion = item;
    input('item-name').value = item.name;
    input('quantity').value = item.quantity;
    input('variant').value = item.variant;
    category.value = item.category;
    refreshSuggestions();
    showDetails(true);
    input('item-name').focus();
  };
  button('list-tab').onclick = () => { tab = 'list'; render(); };
  button('history-tab').onclick = () => { tab = 'history'; render(); };
  button('spending-tab').onclick = () => { tab = 'spending'; render(); };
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
    promptTrip = null;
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
    promptTrip = null;
    showNotice('');
    render();
    try {
      const item = editing?.id ?? null;
      const history = historySuggestions();
      const entries = dictionaryEntries();
      const details = {
        name, quantity: input('quantity').value.trim(), variant: input('variant').value.trim(),
      };
      let chosen = (category.value as Category | '') || learnedCategory(name, history, entries);
      if (!chosen && navigator.onLine && name.length >= 2 && name.length <= 60) {
        try {
          chosen = await current.api.dictionaryCategory(name) ?? undefined;
        } catch (error) {
          console.warn('Loading product category failed', error);
        }
      }
      if (shop !== current) return;
      await current.api.save(trip, item, { ...details, category: chosen ?? suggestCategory(name) });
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
    const unchecked = shop?.items.filter(item => !item.checked).length ?? 0;
    const items = unchecked === 1 ? 'item' : 'items';
    el('finish-summary').textContent = `${unchecked} ${items} ${unchecked === 1 ? 'is' : 'are'} still unchecked.`;
    button('finish-carry').textContent = `Finish and carry over ${unchecked} ${items}`;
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
    if (trip && dialog.returnValue === 'carry') void finishTrip(trip, true, true);
    else if (trip && dialog.returnValue === 'finish') void finishTrip(trip, true);
  };

  async function finishTrip(trip: string, confirmed: boolean, carryOver = false) {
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
    let carried = false;
    showNotice('');
    render();
    try {
      await current.api.finish(trip, confirmed, carryOver);
      carried = carryOver;
      if (shop === current) {
        promptTrip = trip;
        showNotice('Trip saved. Your next list is ready.');
      }
    } catch (error) {
      if (shop === current) {
        if (error instanceof ShopError && error.code === 'SL002') confirmFinish(trip);
        else if (carryOver && error instanceof ShopError && error.code === 'PGRST202') {
          showNotice('Carrying items over isn’t ready yet. Try again in a minute, or finish with a blank list.');
        } else showNotice(mutationMessage(error, 'Couldn’t finish the trip. Please try again.'));
      }
      if (!(error instanceof ShopError && error.code === 'SL002')) console.error('Finishing shopping trip failed', error);
    } finally {
      if (shop === current) {
        await current.refresh();
        // The refreshed list holds exactly what the server carried over (another phone may have checked items meanwhile).
        const count = current.snapshot?.tripId !== trip ? current.items.length : 0;
        if (carried && count) showNotice(`Trip saved. ${count} unbought ${count === 1 ? 'item is' : 'items are'} on your next list.`);
        busy = false;
        render();
      }
    }
  }

  const pastDialog = el<HTMLDialogElement>('past-dialog');
  const pastForm = el<HTMLFormElement>('past-form');
  let past: { trip: string; item: Item; priced: boolean } | null = null;
  let pastBusy = false;

  function openPast(itemId: string) {
    const item = historyItems?.find(entry => entry.id === itemId);
    if (!item || !opened) return;
    if (!shop?.ready) {
      showNotice('Reconnect to change a past trip.');
      return;
    }
    past = { trip: opened, item, priced: !!historyLines?.some(line => line.item_id === item.id) };
    renderPastEditor(pastForm, item, past.priced, false);
    if (!pastDialog.open) pastDialog.showModal();
    pastForm.querySelector<HTMLInputElement>('#past-name')?.focus();
  }

  function pastError(message: string) {
    const box = pastForm.querySelector<HTMLElement>('#past-error');
    if (!box) return;
    box.textContent = message;
    box.hidden = !message;
  }

  function pastMessage(error: unknown) {
    if (error instanceof ShopError && error.code === 'PGRST202') return 'Changing past trips needs the latest database update (migration 015). Try again in a few minutes.';
    if (error instanceof ShopError && ['SL003', 'SL007', 'SL009'].includes(error.code)) return error.message;
    if (error instanceof ShopError && error.retryable) return 'Couldn’t reach the list. Reconnect and try again.';
    return 'Couldn’t change the trip. Please try again.';
  }

  async function changePast(change: (api: NonNullable<typeof shop>['api'], target: NonNullable<typeof past>) => Promise<void>, done: string) {
    const current = shop;
    const target = past;
    if (!target || pastBusy) return;
    if (!current?.ready) return pastError('You’re offline. Reconnect and try again.');
    pastBusy = true;
    pastError('');
    pastForm.querySelectorAll('button').forEach(control => { control.disabled = true; });
    try {
      await change(current.api, target);
      if (past === target) {
        past = null;
        pastDialog.close();
      }
      showNotice(done);
      if (shop !== current) return;
      if (opened === target.trip) {
        const items = await current.api.tripItems(target.trip).catch(() => null);
        if (items && opened === target.trip) historyItems = items;
      }
      await current.refresh();
      await loadSpending();
    } catch (error) {
      if (past === target) pastError(pastMessage(error));
      console.error('Changing a past trip failed', error);
    } finally {
      pastBusy = false;
      pastForm.querySelectorAll('button').forEach(control => { control.disabled = false; });
    }
  }

  pastForm.onsubmit = event => {
    event.preventDefault();
    const target = past;
    if (!target) return;
    const value = (id: string) => pastForm.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value.trim() ?? '';
    const name = value('past-name');
    if (!name) {
      pastError('Enter a name.');
      pastForm.querySelector<HTMLInputElement>('#past-name')?.focus();
      return;
    }
    const bought = pastForm.querySelector<HTMLInputElement>('input[name="past-bought"]:checked')?.value !== 'no';
    const details = { name, quantity: value('past-quantity'), variant: value('past-variant'), category: value('past-category') as Category };
    void changePast((api, { trip, item }) => api.editPast(trip, item.id, details, bought), `${name} updated on that trip.`);
  };

  pastForm.onclick = event => {
    const action = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-past]')?.dataset.past : undefined;
    if (!action || !past || pastBusy) return;
    if (action === 'cancel') pastDialog.close();
    else if (action === 'confirm-remove' || action === 'back') {
      renderPastEditor(pastForm, past.item, past.priced, action === 'confirm-remove');
      pastForm.querySelector<HTMLElement>('[autofocus]')?.focus();
    } else if (action === 'remove') {
      void changePast((api, { trip, item }) => api.removePast(trip, item.id), `${past.item.name} removed from that trip.`);
    }
  };
  pastDialog.onclose = () => { if (!pastBusy) past = null; };

  el('history').onclick = async event => {
    if (!(event.target instanceof Element) || !shop) return;
    const pastItem = event.target.closest<HTMLElement>('[data-past-edit]')?.dataset.pastEdit;
    if (pastItem) { openPast(pastItem); return; }
    const spendTrip = event.target.closest<HTMLElement>('[data-spend]')?.dataset.spend;
    if (spendTrip) { void openEditor(spendTrip); return; }
    const id = event.target.closest<HTMLElement>('[data-trip]')?.dataset.trip;
    if (!id) return;
    const current = shop;
    const version = ++historyVersion;
    opened = opened === id && historyItems ? null : id;
    historyItems = null;
    historyLines = null;
    historyStatus = current.ready ? 'Loading trip…' : 'Reconnect, then tap this trip to load its items.';
    render();
    if (!opened || !current.ready) return;
    try {
      const [items, lines] = await Promise.all([
        current.api.tripItems(id),
        spending.status === 'ready' ? spendApi.tripLines(id).catch(error => {
          console.error('Loading trip prices failed', error);
          return null;
        }) : null,
      ]);
      if (version === historyVersion) {
        historyItems = items;
        historyLines = lines;
      }
    } catch (error) {
      if (version === historyVersion) historyStatus = 'Couldn’t load the trip. Tap it to retry.';
      console.error('Loading shopping trip failed', error);
    }
    if (version === historyVersion) render();
  };

  async function loadSpending() {
    const current = shop;
    if (!current) return;
    spendSeen = current.version;
    const request = ++spendRequest;
    const trip = opened;
    try {
      const [data, lines] = await Promise.all([
        spendApi.spending(),
        trip && historyItems ? spendApi.tripLines(trip) : null,
      ]);
      if (request !== spendRequest || shop !== current) return;
      spending = { status: 'ready', data };
      if (trip && trip === opened && lines) historyLines = lines;
    } catch (error) {
      if (request !== spendRequest || shop !== current) return;
      if (spendingMissing(error)) spending = { status: 'missing', data: null };
      else {
        spending = { status: 'error', data: spending.data };
        console.error('Loading shopping spending failed', error);
      }
    }
    render();
  }

  async function loadReport(key: string) {
    const current = shop;
    if (!current) return;
    reportSeen = key;
    const request = ++reportRequest;
    const [from, to] = rangeDates(reportRange, londonDate());
    const product = openedProduct;
    try {
      const [data, prices] = await Promise.all([
        spendApi.report(from, to),
        product && productPrices ? spendApi.productPrices(product) : null,
      ]);
      if (request !== reportRequest || shop !== current) return;
      report = { status: 'ready', data };
      if (prices && product === openedProduct) productPrices = prices;
    } catch (error) {
      if (request !== reportRequest || shop !== current) return;
      if (spendingMissing(error)) report = { status: 'missing', data: null };
      else {
        report = { status: 'error', data: report.data };
        console.error('Loading shopping report failed', error);
      }
    }
    render();
  }

  el('report').onclick = async event => {
    if (!(event.target instanceof Element) || !shop) return;
    const range = event.target.closest<HTMLElement>('[data-range]')?.dataset.range as RangeKey | undefined;
    if (range) {
      if (range !== reportRange) {
        reportRange = range;
        report = { status: 'loading', data: null };
      }
      render();
      return;
    }
    const product = event.target.closest<HTMLElement>('[data-product]')?.dataset.product;
    if (!product) return;
    const current = shop;
    openedProduct = openedProduct === product ? null : product;
    productPrices = null;
    productStatus = current.ready ? 'Loading prices…' : 'Reconnect, then tap the product again.';
    render();
    if (!openedProduct || !current.ready) return;
    try {
      const prices = await spendApi.productPrices(product);
      if (openedProduct === product && shop === current) productPrices = prices;
    } catch (error) {
      if (openedProduct === product) productStatus = 'Couldn’t load prices. Tap the product to retry.';
      console.error('Loading product prices failed', error);
    }
    if (shop === current) render();
  };

  function spendError(message: string) {
    const alert = spendForm.querySelector<HTMLElement>('#spend-error');
    if (!alert) return;
    alert.textContent = message;
    alert.hidden = !message;
  }

  function updateReconcile() {
    if (!editor) return;
    const result = readSpendEditor(spendForm, editor.items, true);
    const text = spendForm.querySelector<HTMLElement>('#spend-reconcile')!;
    text.textContent = result.ok ? reconcileText(result.paid, result.itemised, result.adjust, result.complete, result.lines.length) : '';
  }

  async function openEditor(tripId: string | null) {
    const current = shop;
    const data = spending.data;
    if (!current?.ready || spending.status !== 'ready' || !data || spendBusy) {
      showNotice('Reconnect before recording spending.');
      render();
      return;
    }
    const spend = tripId ? data.trips.find(trip => trip.trip_id === tripId) : undefined;
    const trip = tripId ? current.snapshot?.history.find(entry => entry.id === tripId) : undefined;
    let items: Item[] = [];
    let lines: SpendLine[] = [];
    if (tripId) {
      if (!trip) return;
      spendBusy = true;
      try {
        [items, lines] = await Promise.all([current.api.tripItems(tripId), spend ? spendApi.tripLines(tripId) : []]);
      } catch (error) {
        if (shop === current) showNotice('Couldn’t open the trip. Reconnect and try again.');
        console.error('Opening trip spending failed', error);
        return;
      } finally {
        spendBusy = false;
      }
    }
    if (shop !== current) return;
    const today = londonDate();
    const logged = !tripId || !!spend?.logged;
    editor = { trip: tripId ?? crypto.randomUUID(), log: !tripId, revision: spend?.revision ?? 0, items, lines: lines.length };
    if (promptTrip === tripId) promptTrip = null;
    renderSpendEditor(spendForm, {
      title: !tripId ? 'Log a shop' : spend ? 'Edit spending' : 'Add spending',
      subtitle: !trip ? 'For extra shopping that wasn’t on the list, or a trip to another store.'
        : logged ? 'Logged shop' : `Trip finished ${date.format(new Date(trip.completed_at))} · ${items.length} ${items.length === 1 ? 'item' : 'items'}`,
      stores: data.stores, store: spend?.store ?? data.last_store ?? data.stores[0] ?? '',
      date: spend?.purchased_on ?? (trip ? londonDate(trip.completed_at) : today), maxDate: today,
      paid: spend?.paid_pence ?? null, adjust: spend?.adjust_pence ?? 0, complete: spend?.complete ?? false,
      items, lines, canDelete: !!spend, log: logged,
    });
    updateReconcile();
    render();
    if (!spendDialog.open) spendDialog.showModal();
    spendForm.querySelector<HTMLInputElement>('#spend-paid')?.focus();
  }

  function spendMessage(error: unknown) {
    if (spendingMissing(error)) return 'Spending isn’t switched on yet. The list owner needs to run the spending database update.';
    if (error instanceof ShopError && error.code === 'SL005') return 'This spending was changed on the other phone. Cancel and reopen it to see their version.';
    if (error instanceof ShopError && error.code === 'SL003') return 'An item on this trip is no longer available. Cancel and reopen the trip.';
    if (error instanceof ShopError && ['SL006', 'SL007'].includes(error.code)) return error.message;
    if (error instanceof ShopError && error.retryable) return 'Couldn’t reach the server. Your entries are kept — reconnect and tap Save again.';
    return 'Couldn’t save the spending. Your entries are kept — please try again.';
  }

  async function saveSpend() {
    const current = shop;
    const target = editor;
    if (!target || spendBusy) return;
    if (!current?.ready) {
      spendError('You’re offline. Your entries are kept — reconnect and tap Save again.');
      return;
    }
    const result = readSpendEditor(spendForm, target.items);
    if (!result.ok) {
      spendError(result.message);
      result.focus?.focus();
      return;
    }
    spendBusy = true;
    spendError('');
    const save = spendForm.querySelector<HTMLButtonElement>('#spend-save')!;
    save.disabled = true;
    save.textContent = 'Saving…';
    try {
      await spendApi.save({
        trip: target.trip, revision: target.revision, log: target.log, store: result.store,
        purchased_on: result.date, paid_pence: result.paid, adjust_pence: result.adjust,
        complete: result.complete, lines: result.lines,
      });
      if (editor === target) {
        editor = null;
        spendDialog.close();
      }
      if (promptTrip === target.trip) promptTrip = null;
      showNotice(target.log ? 'Shop logged.' : 'Spending saved.');
      if (shop === current) await loadSpending();
    } catch (error) {
      if (editor === target) spendError(spendMessage(error));
      console.error('Saving shopping spending failed', error);
    } finally {
      spendBusy = false;
      save.disabled = false;
      save.textContent = 'Save spending';
    }
  }

  async function deleteSpend(confirm: HTMLButtonElement) {
    const current = shop;
    const target = editor;
    if (!target || spendBusy || !current?.ready) return;
    if (!confirm.dataset.armed) {
      confirm.dataset.armed = 'true';
      confirm.textContent = target.items.length ? 'Tap again to delete this spending' : 'Tap again to delete this shop';
      return;
    }
    spendBusy = true;
    try {
      await spendApi.remove(target.trip, target.revision);
      if (editor === target) {
        editor = null;
        spendDialog.close();
      }
      if (opened === target.trip && !target.items.length) opened = null;
      showNotice('Spending deleted.');
      if (shop === current) await loadSpending();
    } catch (error) {
      if (editor === target) spendError(spendMessage(error));
      console.error('Deleting shopping spending failed', error);
    } finally {
      spendBusy = false;
    }
  }

  spendForm.onsubmit = event => {
    event.preventDefault();
    void saveSpend();
  };
  spendForm.oninput = updateReconcile;
  spendForm.onchange = event => {
    if (event.target instanceof HTMLInputElement && event.target.name === 'store') {
      const other = spendForm.querySelector<HTMLInputElement>('#spend-other-store')!;
      other.hidden = !!event.target.value;
      if (!event.target.value) other.focus();
    } else if (event.target instanceof HTMLInputElement && event.target.hasAttribute('data-money')) {
      const pence = parsePence(event.target.value, event.target.id === 'spend-adjust');
      if (typeof pence === 'number') event.target.value = penceInput(pence);
    }
    updateReconcile();
  };
  spendForm.onkeydown = event => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || event.target.type === 'checkbox') return;
    // Enter moves to the next field rather than saving a half-entered receipt.
    event.preventDefault();
    const fields = [...spendForm.querySelectorAll<HTMLInputElement>('input:not([type=radio]):not([type=checkbox]):not([hidden])')]
      .filter(field => field.offsetParent !== null && !field.closest('details:not([open])'));
    fields[fields.indexOf(event.target) + 1]?.focus();
  };
  spendForm.onclick = event => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest('button');
    if (!target) return;
    if (target.id === 'spend-scan' && editor && spending.data) {
      const entered = readSpendEditor(spendForm, editor.items, true);
      scanner.start({
        trip: editor.trip, log: editor.log, revision: editor.revision, items: editor.items, replaces: editor.lines,
        stores: spending.data.stores, store: entered.ok && entered.store ? entered.store : spending.data.stores[0] ?? '',
        date: entered.ok && entered.date ? entered.date : londonDate(), maxDate: londonDate(),
      });
    } else if (target.id === 'spend-cancel') spendDialog.close();
    else if (target.id === 'spend-delete') void deleteSpend(target);
    else if (target.id === 'add-extra') {
      const list = spendForm.querySelector('#spend-extras')!;
      list.insertAdjacentHTML('beforeend', extraRow());
      list.querySelector<HTMLInputElement>('li:last-child [data-label]')?.focus();
    } else if (target.hasAttribute('data-remove-extra')) {
      target.closest('li')?.remove();
      updateReconcile();
    }
  };
  spendDialog.onclose = () => {
    editor = null;
    spendForm.replaceChildren();
  };
  el('budget').onclick = event => {
    if (event.target instanceof Element && event.target.closest('#log-shop')) void openEditor(null);
  };
  button('finish-prompt').onclick = () => { if (promptTrip) void openEditor(promptTrip); };

  const scanner = createScanner(el<HTMLDialogElement>('scan-dialog'), el<HTMLFormElement>('scan-form'), input('scan-file'), spendApi, {
    online: () => !!shop?.ready,
    message: spendMessage,
    async saved(target) {
      const current = shop;
      if (editor?.trip === target.trip && spendDialog.open) spendDialog.close();
      if (promptTrip === target.trip) promptTrip = null;
      showNotice('Receipt saved.');
      if (shop === current) await loadSpending();
    },
  });

  resetForm();
  shop = new ShopSync(session.client, session.user, session.authenticated, render, showNotice);
  shop.start();
  render();

  return {
    authenticate: () => shop?.authenticate(),
    pending: () => shop?.pending ?? 0,
    unmount() {
      clearDictionary();
      shop?.dispose(false);
      shop = null;
      scanner.close();
      for (const open of [dialog, removeDialog, spendDialog]) if (open.open) open.close();
      root.replaceChildren();
      root.classList.remove('mod-shopping');
    },
  };
}
