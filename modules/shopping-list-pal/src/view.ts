import { icon, svgIcon } from '@home-improvement/shared/icons';
import { categories, type Category, type Item, type ItemDetails, type Snapshot, type Trip } from './model';
import { date, esc } from './text';
import type { SpendLine, TripSpend } from './spending';
import { lineDetail, reconcileText, spendSummary, tripDay, tripPriceList } from './spend-view';

const paths = {
  basket: '<path d="m8 10 4-6 4 6M3 10h18l-2 9a2 2 0 0 1-2 1H7a2 2 0 0 1-2-1zM9 15l2 2 4-4"/>',
  leaf: '<path d="M20 4c-9 0-15 3-15 10a5 5 0 0 0 5 5c7 0 10-6 10-15ZM4 20l9-9"/>',
  fish: '<path d="M3 12s4-6 9-6c4 0 7 6 7 6s-3 6-7 6c-5 0-9-6-9-6Zm15 0 4-3v6l-4-3Z"/><path d="M9 11h.01"/>',
  snack: '<circle cx="12" cy="12" r="8"/><path d="M9 9h.01m5 1h.01m-3 5h.01m5 0h.01"/>',
  home: '<path d="m3 11 9-7 9 7M5 10v10h14V10m-9 10v-6h4v6"/>',
  box: '<path d="M4 8h16v13H4zM3 4h18v4H3zm7 8h4"/>',
  finish: '<path d="M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0"/>',
  pound: '<path d="M17 6.5A4 4 0 0 0 9 8v12m-3 0h12M6 13h8"/>',
} as const;

function shoppingIcon(name: keyof typeof paths, size = 20) {
  return svgIcon(paths[name], size);
}


export function renderShell(root: HTMLElement) {
  root.innerHTML = `
      <section id="gate" class="gate">
        <p class="eyebrow">YOUR WEEKLY SHOP</p>
        <h2>One list, two shoppers.</h2>
        <p id="gate-message">Opening your shopping list…</p>
        <button id="gate-retry" class="secondary" type="button" hidden>Retry connection</button>
      </section>
      <div id="shop" hidden>
        <nav class="tabs" aria-label="Shopping views">
          <button type="button" id="list-tab" aria-pressed="true">${icon('list', 18)} Shopping list</button>
          <button type="button" id="history-tab" aria-pressed="false">${icon('history', 18)} Trip history</button>
          <button type="button" id="spending-tab" aria-pressed="false">${shoppingIcon('pound', 18)} Spending</button>
        </nav>
        <div class="statusline"><span id="sync-state" role="status"></span> <button id="retry" type="button" hidden>Retry</button></div>
        <p id="notice" class="notice" role="status" hidden></p>
        <button type="button" id="finish-prompt" class="primary spend-prompt" hidden>${icon('plus', 17)} Add what you paid</button>
        <section id="list-page" aria-labelledby="list-heading">
          <section class="summary">
            <p class="eyebrow">THE WEEKLY SHOP</p>
            <h2 id="list-heading">In your basket</h2>
            <p id="count"></p>
            <progress id="progress" max="1" value="0" aria-label="Items picked up"></progress>
          </section>
          <form id="add-form">
            <label id="item-label" for="item-name">Add something to the list</label>
            <div class="quick-add">
              <input id="item-name" name="name" required maxlength="100" placeholder="e.g. Lemons" autocomplete="off" enterkeyhint="done">
              <button type="submit" class="primary" id="submit-item" aria-label="Add item">${icon('plus', 17)} <span>Add</span></button>
            </div>
            <div id="item-suggestions" role="group" aria-label="Suggestions from past lists" hidden></div>
            <div class="form-actions">
              <button type="button" id="more" class="quiet" aria-expanded="false" aria-controls="details">${icon('settings', 16)} Quantity, variant &amp; category</button>
              <button type="button" id="cancel-edit" class="quiet" hidden>Cancel edit</button>
            </div>
            <div id="details" hidden>
              <label>Quantity<input id="quantity" maxlength="24" placeholder="e.g. 2 or 500 g"></label>
              <label>Variant<input id="variant" maxlength="80" placeholder="e.g. unwaxed"></label>
              <label>Category<select id="category"><option value="">Automatic</option>
                ${Object.entries(categories).map(([key, info]) => `<option value="${key}">${info.label}</option>`).join('')}
              </select></label>
            </div>
            <button type="button" class="quiet remove" id="remove-item" hidden>${icon('trash', 18)} Remove from list</button>
          </form>
          <div id="groups"></div>
          <button type="button" id="finish" class="secondary finish">${shoppingIcon('finish', 18)} Finish shopping</button>
        </section>
        <section id="history-page" aria-labelledby="history-heading" hidden>
          <section class="summary">
            <p class="eyebrow">THE WEEKLY SHOP</p>
            <h2 id="history-heading">Trip history</h2>
            <p>Look back at what you bought, skipped and spent.</p>
          </section>
          <section id="budget" class="budget" aria-label="Spending totals"></section>
          <div id="history"></div>
        </section>
        <section id="spending-page" aria-labelledby="spending-heading" hidden>
          <section class="summary">
            <p class="eyebrow">THE WEEKLY SHOP</p>
            <h2 id="spending-heading">Spending</h2>
            <p>Where the money goes, and whether prices went up or down.</p>
          </section>
          <div id="report"></div>
        </section>
      </div>
      <dialog id="finish-dialog" aria-labelledby="finish-title">
        <form method="dialog">
          <h2 id="finish-title">Finish this trip?</h2>
          <p id="finish-summary">Some items are still unchecked.</p>
          <p class="finish-hint">The trip is saved in history either way, including what wasn’t bought.</p>
          <div class="dialog-actions finish-actions">
            <button type="submit" value="carry" class="primary" id="finish-carry" autofocus>Finish and carry over unchecked items</button>
            <button type="submit" value="finish" class="secondary">Finish with a blank list</button>
            <button type="submit" value="cancel" class="secondary">Keep shopping</button>
          </div>
        </form>
      </dialog>
      <dialog id="spend-dialog" class="sheet" aria-labelledby="spend-title">
        <form id="spend-form" novalidate></form>
      </dialog>
      <dialog id="scan-dialog" class="sheet scan" aria-labelledby="scan-title">
        <form id="scan-form" novalidate></form>
      </dialog>
      <input type="file" id="scan-file" accept="image/*" multiple hidden aria-hidden="true" tabindex="-1">
      <dialog id="past-dialog" class="sheet" aria-labelledby="past-title">
        <form id="past-form" novalidate></form>
      </dialog>
      <dialog id="remove-dialog" aria-labelledby="remove-title" aria-describedby="remove-description">
        <form method="dialog">
          <h2 id="remove-title">Remove item?</h2>
          <p id="remove-description"></p>
          <div class="dialog-actions">
            <button type="submit" value="cancel" class="secondary" autofocus>Keep item</button>
            <button type="submit" value="remove" class="danger">Remove item</button>
          </div>
        </form>
      </dialog>
`;
}

export function renderSuggestions(el: HTMLElement, items: ItemDetails[]) {
  el.hidden = !items.length;
  el.innerHTML = items.length ? `<p>From past lists</p><ul>${items.map((item, index) => {
    const details = [item.variant, item.quantity, categories[item.category].label].filter(Boolean).join(' · ');
    return `<li><button type="button" class="quiet" data-suggestion="${index}">
      <strong>${esc(item.name)}</strong><span class="variant">${esc(details)}</span>
    </button></li>`;
  }).join('')}</ul>` : '';
}

function itemInfo(item: Item, needsReview = false) {
  return `<span class="item-info"><span class="item-name">${esc(item.name)}</span>${item.variant ? `<span class="variant">${esc(item.variant)}</span>` : ''}
    ${needsReview ? '<span class="needs-review">Needs review</span>' : ''}</span>
    ${item.quantity ? `<span class="quantity">${esc(item.quantity)}</span>` : ''}`;
}

export function renderItems(el: HTMLElement, items: Item[], editable: boolean, previous: Map<string, boolean>) {
  const focused = document.activeElement?.getAttribute('data-focus');
  el.innerHTML = (Object.keys(categories) as Category[]).map(category => {
    const subset = items.filter(item => item.category === category);
    if (!subset.length) return '';
    const { label, icon: symbol } = categories[category];
    return `<section class="category ${category}" aria-labelledby="category-${category}">
      <header><span class="category-icon">${shoppingIcon(symbol, 18)}</span><h3 id="category-${category}">${label}</h3>
      <span class="category-count">${subset.filter(item => item.checked).length} / ${subset.length}</span></header>
      <ul>${subset.map(item => `<li>
        <button type="button" class="item-toggle${item.checked && previous.get(item.id) === false ? ' just-checked' : ''}"
          data-toggle="${esc(item.id)}" data-focus="toggle-${esc(item.id)}" aria-pressed="${item.checked}">
          <span class="checkbox">${item.checked ? icon('check', 15) : ''}</span>${itemInfo(item, !item.checked && item.carry_count > 3)}
        </button>
        <button type="button" class="edit" aria-label="Edit ${esc(item.name)}" data-edit="${esc(item.id)}"
          data-focus="edit-${esc(item.id)}" ${editable ? '' : 'disabled'}>${icon('edit', 16)} Edit</button>
      </li>`).join('')}</ul></section>`;
  }).join('') || `<div class="empty"><span>${shoppingIcon('basket', 25)}</span><h3>Your list is empty</h3><p>Add your first item above to get started.</p></div>`;
  if (focused) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export interface HistorySpend {
  enabled: boolean;
  online: boolean;
  byTrip: Map<string, TripSpend>;
  lines: SpendLine[] | null;
}

function tripFooter(trip: Trip, spend: TripSpend | undefined, history: HistorySpend) {
  if (!history.enabled) return '';
  const summary = spend ? reconcileText(spend.paid_pence, spend.lines_pence, spend.adjust_pence, spend.complete, spend.line_count) : '';
  return `<div class="trip-spend">${summary ? `<p>${esc(summary)}</p>` : ''}
    <button type="button" class="secondary" data-spend="${esc(trip.id)}" ${history.online ? '' : 'disabled'}>
      ${icon(spend ? 'edit' : 'plus', 16)} ${spend ? 'Edit spending' : 'Add spending'}</button></div>`;
}

export function renderHistory(
  el: HTMLElement, snapshot: Snapshot, opened: string | null, items: Item[] | null, status: string,
  history: HistorySpend,
) {
  const focused = document.activeElement?.getAttribute('data-focus');
  const trips = [...snapshot.history].sort((a, b) =>
    tripDay(b, history.byTrip.get(b.id)).getTime() - tripDay(a, history.byTrip.get(a.id)).getTime()
    || Date.parse(b.completed_at) - Date.parse(a.completed_at));
  el.innerHTML = trips.map((trip: Trip) => {
    const selected = opened === trip.id;
    const spend = history.byTrip.get(trip.id);
    const logged = spend?.logged || (trip.total === 0 && !!spend);
    const picked = logged ? 'Logged shop' : `${trip.bought} of ${trip.total} picked up`;
    const money = history.enabled ? `<small class="trip-money${spend ? '' : ' missing'}">${esc(spendSummary(spend))}</small>` : '';
    const prices = items && history.lines ? tripPriceList(items, history.lines) : null;
    return `<article class="trip">
      <button type="button" class="trip-heading" data-trip="${esc(trip.id)}" data-focus="trip-${esc(trip.id)}" aria-expanded="${selected}">
        <span class="category-icon">${icon('history', 18)}</span>
        <span><strong>${date.format(tripDay(trip, spend))}</strong><small>${picked}</small>${money}</span>
        ${icon('arrow', 19)}
      </button>
      ${selected ? (items ? `${items.length ? `<ul>${items.map(item => {
        const line = prices?.byItem.get(item.id);
        return `<li><span class="result ${item.checked ? 'bought' : ''}">
        ${item.checked ? icon('check', 16) : '–'}</span>${itemInfo(item)}
        <span class="trip-result">${item.checked ? 'Bought' : 'Skipped'}${line ? `<span class="price">${esc(lineDetail(line))}</span>` : ''}</span>
        ${logged ? '' : `<button type="button" class="past-edit quiet" data-past-edit="${esc(item.id)}" aria-label="Edit ${esc(item.name)} on this trip">${icon('edit', 15)}</button>`}</li>`;
      }).join('')}</ul>` : ''}
        ${prices?.extras.length ? `<h4 class="extras-title">${logged ? 'Items' : 'Extras'}</h4><ul>${prices.extras.map(line => `<li>
          <span class="result bought">${icon('plus', 15)}</span><span class="item-info"><span class="item-name">${esc(line.label)}</span></span>
          <span class="trip-result"><span class="price">${esc(lineDetail(line))}</span></span></li>`).join('')}</ul>` : ''}
        ${tripFooter(trip, spend, history)}`
        : `<p class="history-status" role="status">${esc(status)}</p>`) : ''}
    </article>`;
  }).join('') || `<div class="empty"><span>${icon('history', 25)}</span><h3>No trips yet</h3><p>Your completed shopping trips will appear here.</p></div>`;
  if (focused) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

/** The sheet for fixing an item on a finished trip, or confirming its removal. */
export function renderPastEditor(form: HTMLFormElement, item: Item, priced: boolean, confirmRemove: boolean) {
  if (confirmRemove) {
    form.innerHTML = `
      <h2 id="past-title">Remove ${esc(item.name)} from this trip?</h2>
      <p class="spend-sub">${priced ? 'Its price stays on the trip as an extra, so your spending totals don’t change.'
        : 'It won’t appear in this trip’s history any more.'}</p>
      <p id="past-error" class="notice" role="alert" hidden></p>
      <div class="dialog-actions past-actions">
        <button type="button" class="danger" data-past="remove">Remove item</button>
        <button type="button" class="secondary" data-past="back" autofocus>Keep item</button>
      </div>`;
    return;
  }
  form.innerHTML = `
    <h2 id="past-title">Edit item on this trip</h2>
    <p class="spend-sub">Fix a typo, a duplicate or something you didn’t actually buy. The live list isn’t affected.</p>
    <div class="past-fields">
      <label class="wide">Name<input id="past-name" maxlength="100" autocomplete="off" value="${esc(item.name)}" required></label>
      <label>Quantity<input id="past-quantity" maxlength="24" autocomplete="off" value="${esc(item.quantity)}"></label>
      <label>Variant<input id="past-variant" maxlength="80" autocomplete="off" value="${esc(item.variant)}"></label>
      <label class="wide">Category<select id="past-category">${(Object.keys(categories) as Category[]).map(key =>
        `<option value="${key}" ${key === item.category ? 'selected' : ''}>${esc(categories[key].label)}</option>`).join('')}</select></label>
    </div>
    <fieldset>
      <legend>On this trip</legend>
      <div class="chips">
        <label class="chip"><input type="radio" name="past-bought" value="yes" ${item.checked ? 'checked' : ''}>Bought</label>
        <label class="chip"><input type="radio" name="past-bought" value="no" ${item.checked ? '' : 'checked'}>Not bought</label>
      </div>
      ${priced ? '<span class="hint">This item has a price from the receipt, so it counts as bought.</span>' : ''}
    </fieldset>
    <p id="past-error" class="notice" role="alert" hidden></p>
    <div class="dialog-actions past-actions">
      <button type="submit" class="primary" id="past-save">Save changes</button>
      <button type="button" class="secondary" data-past="cancel">Cancel</button>
      <button type="button" class="remove quiet" data-past="confirm-remove">${icon('trash', 16)} Remove from this trip</button>
    </div>`;
}
