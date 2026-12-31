import { displaySettings } from '@home-improvement/shared/display';
import { icon, svgIcon } from '@home-improvement/shared/icons';
import { categories, type Category, type Item, type Snapshot, type Trip } from './model';

const paths = {
  basket: '<path d="m8 10 4-6 4 6M3 10h18l-2 9a2 2 0 0 1-2 1H7a2 2 0 0 1-2-1zM9 15l2 2 4-4"/>',
  leaf: '<path d="M20 4c-9 0-15 3-15 10a5 5 0 0 0 5 5c7 0 10-6 10-15ZM4 20l9-9"/>',
  fish: '<path d="M3 12s4-6 9-6c4 0 7 6 7 6s-3 6-7 6c-5 0-9-6-9-6Zm15 0 4-3v6l-4-3Z"/><path d="M9 11h.01"/>',
  box: '<path d="M4 8h16v13H4zM3 4h18v4H3zm7 8h4"/>',
  finish: '<path d="M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0"/>',
} as const;

function shoppingIcon(name: keyof typeof paths, size = 20) {
  return svgIcon(paths[name], size);
}

const escaped: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: string) => value.replace(/[&<>"']/g, char => escaped[char]);

export const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

export function renderShell(root: HTMLElement) {
  root.innerHTML = `
    <header class="masthead">
      <div class="mast-inner">
        <div class="brand">${shoppingIcon('basket', 23)}</div>
        <div class="mast-title"><span>THE HOUSEHOLD LIST</span><h1>Shopping List Pal</h1></div>
        <button id="signout" class="signout" type="button" aria-label="Sign out" title="Sign out" hidden>${icon('logout')}</button>
      </div>
    </header>
    <main>
      ${displaySettings()}
      <section id="gate" class="gate">
        <p class="eyebrow">YOUR WEEKLY SHOP</p>
        <h2>One list, two shoppers.</h2>
        <p id="gate-message">Opening your shopping list…</p>
        <button id="signin" class="primary" type="button" hidden>Continue with Google</button>
        <button id="gate-retry" class="secondary" type="button" hidden>Retry connection</button>
        <p id="gate-error" class="error" role="alert" hidden></p>
      </section>
      <div id="shop" hidden>
        <nav class="tabs" aria-label="Shopping views">
          <button type="button" id="list-tab" aria-pressed="true">${icon('list', 18)} Shopping list</button>
          <button type="button" id="history-tab" aria-pressed="false">${icon('history', 18)} Trip history</button>
        </nav>
        <div class="statusline"><span id="sync-state" role="status"></span> <button id="retry" type="button" hidden>Retry</button></div>
        <p id="notice" class="notice" role="status" hidden></p>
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
              <button id="voice" type="button" aria-label="Dictate item" aria-pressed="false" title="Dictate item" hidden>${icon('mic')}</button>
              <button type="submit" class="primary" id="submit-item" aria-label="Add item">${icon('plus', 17)} <span>Add</span></button>
            </div>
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
            <p>Look back at what you bought and what you skipped.</p>
          </section>
          <div id="history"></div>
        </section>
      </div>
      <dialog id="finish-dialog" aria-labelledby="finish-title">
        <form method="dialog">
          <h2 id="finish-title">Finish this trip?</h2>
          <p>Some items are still unchecked. Finish to save this trip in history and start a blank list.</p>
          <div class="dialog-actions">
            <button type="submit" value="cancel" class="secondary" autofocus>Keep shopping</button>
            <button type="submit" value="finish" class="primary">Finish trip</button>
          </div>
        </form>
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
    </main>`;
}

function itemInfo(item: Item) {
  return `<span class="item-info"><span class="item-name">${esc(item.name)}</span>${item.variant ? `<span class="variant">${esc(item.variant)}</span>` : ''}</span>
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
          <span class="checkbox">${item.checked ? icon('check', 15) : ''}</span>${itemInfo(item)}
        </button>
        <button type="button" class="edit" aria-label="Edit ${esc(item.name)}" data-edit="${esc(item.id)}"
          data-focus="edit-${esc(item.id)}" ${editable ? '' : 'disabled'}>${icon('edit', 16)} Edit</button>
      </li>`).join('')}</ul></section>`;
  }).join('') || `<div class="empty"><span>${shoppingIcon('basket', 25)}</span><h3>Your list is empty</h3><p>Add your first item above to get started.</p></div>`;
  if (focused) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export function renderHistory(
  el: HTMLElement, snapshot: Snapshot, opened: string | null, items: Item[] | null, status: string,
) {
  const focused = document.activeElement?.getAttribute('data-focus');
  el.innerHTML = snapshot.history.map((trip: Trip) => {
    const selected = opened === trip.id;
    return `<article class="trip">
      <button type="button" class="trip-heading" data-trip="${esc(trip.id)}" data-focus="trip-${esc(trip.id)}" aria-expanded="${selected}">
        <span class="category-icon">${icon('history', 18)}</span>
        <span><strong>${date.format(new Date(trip.completed_at))}</strong><small>${trip.bought} of ${trip.total} picked up</small></span>
        ${icon('arrow', 19)}
      </button>
      ${selected ? (items ? `<ul>${items.map(item => `<li><span class="result ${item.checked ? 'bought' : ''}">
        ${item.checked ? icon('check', 16) : '–'}</span>${itemInfo(item)}
        <span class="trip-result">${item.checked ? 'Bought' : 'Skipped'}</span></li>`).join('')}</ul>`
        : `<p class="history-status" role="status">${esc(status)}</p>`) : ''}
    </article>`;
  }).join('') || `<div class="empty"><span>${icon('history', 25)}</span><h3>No trips yet</h3><p>Your completed shopping trips will appear here.</p></div>`;
  if (focused) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}
