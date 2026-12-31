import { icon } from '@home-improvement/shared/icons';
import { categories, suggestCategory, type Category, type Item } from './model';
import { calendarDay, formatPence, parsePence, parseQuantity, penceInput } from './money';
import type { Excluded, PeriodTotal, SpendLine, Spending, TripSpend, Unit } from './spending';
import { priceChangeText } from './report-view';
import { cameraIcon } from './scan-view';
import { esc } from './text';

export type SpendingState =
  | { status: 'loading' | 'missing' | 'error'; data: Spending | null }
  | { status: 'ready'; data: Spending };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function period(label: string, total: PeriodTotal) {
  return `<div class="period"><small>${label}</small><strong>${formatPence(total.spent_pence)}</strong>
    <span>${plural(total.counted, 'shop')}</span></div>`;
}

function coverage(total: PeriodTotal, label: string) {
  const notes = [];
  if (total.unrecorded) notes.push(`${plural(total.unrecorded, 'trip')} without spending`);
  if (total.partial) notes.push(`${formatPence(total.partial_pence)} priced on ${plural(total.partial, 'trip')} with no total`);
  return notes.length ? `${label}: ${notes.join(' · ')}` : '';
}

export function renderBudget(el: HTMLElement, state: SpendingState, online: boolean) {
  if (state.status === 'missing') {
    el.innerHTML = `<p class="budget-setup">Spending isn’t switched on yet. The list owner needs to run the
      <strong>Shopping spending</strong> database update (migration 008) in Supabase.</p>`;
    return;
  }
  const data = state.data;
  if (!data) {
    el.innerHTML = `<p class="budget-setup" role="status">${state.status === 'error'
      ? 'Couldn’t load spending. Reconnect and open Trip history again.' : 'Loading spending…'}</p>`;
    return;
  }
  const notes = [coverage(data.week, 'This week'), coverage(data.month, 'This month')].filter(Boolean);
  el.innerHTML = `<div class="totals">${period('This week', data.week)}${period('This month', data.month)}</div>
    ${notes.map(note => `<p class="coverage">${esc(note)}</p>`).join('')}
    <button type="button" id="log-shop" class="secondary" ${online ? '' : 'disabled'}>${icon('plus', 17)} Log a shop</button>`;
}

export function tripDay(trip: { completed_at: string }, spend?: TripSpend) {
  return spend ? calendarDay(spend.purchased_on) : new Date(trip.completed_at);
}

export function spendSummary(spend: TripSpend | undefined) {
  if (!spend) return 'No spending recorded';
  const amount = spend.counted_pence ?? spend.lines_pence;
  const qualifier = spend.counted_pence === null ? ' priced so far' : spend.paid_pence === null ? ' itemised' : '';
  return `${spend.store} · ${formatPence(amount)}${qualifier}`;
}

export function reconcileText(paid: number | null, itemised: number, adjust: number, complete: boolean, lines: number) {
  if (!lines) return paid === null ? '' : `Total paid ${formatPence(paid)}. Item prices are optional.`;
  const calculated = itemised + adjust;
  const parts = [`Items ${formatPence(itemised)}`];
  if (adjust) parts.push(`${adjust < 0 ? 'discounts' : 'fees'} ${formatPence(Math.abs(adjust))}`);
  if (paid === null) {
    return `${parts.join(' · ')}. ${complete ? `Counts as ${formatPence(calculated)} spent.` : 'Not counted in totals until you enter the total paid or tick that every item has a price.'}`;
  }
  const difference = paid - calculated;
  parts.push(`paid ${formatPence(paid)}`);
  return `${parts.join(' · ')}. ${difference === 0 ? 'Matches the receipt.'
    : `${formatPence(Math.abs(difference))} ${difference > 0 ? 'not yet itemised' : 'more than paid'}.`}`;
}

export interface EditorContext {
  title: string;
  subtitle: string;
  stores: string[];
  store: string;
  date: string;
  maxDate: string;
  paid: number | null;
  adjust: number;
  complete: boolean;
  items: Item[];
  lines: SpendLine[];
  canDelete: boolean;
  log: boolean;
}

const units: Record<Unit, string> = { each: 'packs', kg: 'kg', l: 'litres' };

function moneyField(attributes: string, value: number | null | undefined, label: string, placeholder = 'price') {
  return `<span class="money-input"><span aria-hidden="true">£</span><input ${attributes} data-money inputmode="decimal"
    autocomplete="off" enterkeyhint="next" placeholder="${placeholder}" aria-label="${esc(label)}" value="${esc(penceInput(value))}"></span>`;
}

function moreFields(name: string, line?: SpendLine, extra = false) {
  const unit = line?.unit ?? 'each';
  return `<details class="row-more"><summary aria-label="More details for ${esc(name)}">${icon('settings', 15)}</summary>
    <div class="row-fields">
      <label>Quantity<input data-quantity inputmode="decimal" placeholder="1" value="${line && line.quantity !== 1 ? esc(String(line.quantity)) : ''}"></label>
      <label>Sold by<select data-unit>${(Object.keys(units) as Unit[]).map(key => `<option value="${key}" ${key === unit ? 'selected' : ''}>${units[key]}</option>`).join('')}</select></label>
      <label>Nectar/Sparks saving${moneyField('data-saving', line?.saving_pence || null, `Loyalty saving for ${name}`, '0.00')}</label>
      ${extra ? `<label>Category<select data-category>${(Object.keys(categories) as Category[]).map(key => `<option value="${key}" ${key === (line?.category ?? 'other') ? 'selected' : ''}>${categories[key].label}</option>`).join('')}</select></label>` : ''}
    </div></details>`;
}

export function extraRow(line?: SpendLine) {
  return `<li class="price-row extra" data-extra>
    <input data-label maxlength="100" placeholder="Extra item" aria-label="Extra item name" value="${esc(line?.label ?? '')}">
    ${moneyField('data-amount', line?.amount_pence, 'Extra item price')}
    ${moreFields('extra item', line, true)}
    <button type="button" class="quiet" data-remove-extra aria-label="Remove extra item">${icon('trash', 16)}</button>
  </li>`;
}

export function renderSpendEditor(form: HTMLElement, ctx: EditorContext) {
  const byItem = new Map(ctx.lines.filter(line => line.item_id).map(line => [line.item_id!, line]));
  const items = [...ctx.items].sort((a, b) => Number(b.checked) - Number(a.checked));
  const extras = ctx.lines.filter(line => !line.item_id || !items.some(item => item.id === line.item_id));
  const stores = ctx.stores.includes(ctx.store) || !ctx.store ? ctx.stores : [...ctx.stores, ctx.store];
  form.innerHTML = `
    <h2 id="spend-title">${esc(ctx.title)}</h2>
    <p class="spend-sub">${esc(ctx.subtitle)}</p>
    <button type="button" id="spend-scan" class="secondary scan-button">${cameraIcon()} Scan receipt</button>
    <p class="hint">Reads the receipt for you. You check every line before it’s saved.</p>
    <fieldset class="stores"><legend>Store</legend>
      <div class="chips">${stores.map(name => `<label class="chip"><input type="radio" name="store" value="${esc(name)}" ${name === ctx.store ? 'checked' : ''}>${esc(name)}</label>`).join('')}
        <label class="chip"><input type="radio" name="store" value="" ${ctx.store ? '' : 'checked'}>Other</label></div>
      <input id="spend-other-store" maxlength="60" placeholder="Store name, e.g. Co-op" aria-label="Other store name" ${ctx.store ? 'hidden' : ''}>
    </fieldset>
    <div class="spend-main">
      <label class="paid">Total paid${moneyField('id="spend-paid"', ctx.paid, 'Total paid', '0.00')}</label>
      <label>Receipt date<input type="date" id="spend-date" value="${esc(ctx.date)}" max="${esc(ctx.maxDate)}" required></label>
    </div>
    <p class="hint">The card or cash amount after Nectar or Sparks. Leave it blank if you don’t have the receipt.</p>
    <details id="spend-prices" ${ctx.lines.length || ctx.log ? 'open' : ''}>
      <summary>${icon('edit', 16)} ${ctx.log ? 'Items bought (optional)' : 'Item prices (optional)'}</summary>
      ${items.length ? `<ul class="price-rows">${items.map(item => `<li class="price-row" data-item="${esc(item.id)}">
        <span class="item-info"><span class="item-name">${esc(item.name)}</span>${item.variant ? `<span class="variant">${esc(item.variant)}</span>` : ''}
          ${item.checked ? '' : '<span class="variant">Not ticked</span>'}</span>
        ${moneyField('data-amount', byItem.get(item.id)?.amount_pence, `Price for ${item.name}`)}
        ${moreFields(item.name, byItem.get(item.id))}
      </li>`).join('')}</ul>` : ''}
      <h3 class="extras-heading">${items.length ? 'Extras not on the list' : 'Items'}</h3>
      <ul class="price-rows" id="spend-extras">${extras.map(line => extraRow(line)).join('')}</ul>
      <button type="button" id="add-extra" class="quiet">${icon('plus', 16)} Add ${items.length ? 'an extra' : 'an item'}</button>
      <label class="adjust">Basket discount or fee<span class="hint">Use minus for a discount not shown against an item, e.g. -2.00</span>
        ${moneyField('id="spend-adjust"', ctx.adjust || null, 'Basket discount or fee', '0.00')}</label>
      <label class="check"><input type="checkbox" id="spend-complete" ${ctx.complete ? 'checked' : ''}> Every item on the receipt has a price</label>
    </details>
    <p id="spend-reconcile" class="reconcile" role="status"></p>
    <p id="spend-error" class="notice" role="alert" hidden></p>
    <div class="dialog-actions">
      <button type="button" id="spend-cancel" class="secondary">Cancel</button>
      <button type="submit" id="spend-save" class="primary">Save spending</button>
    </div>
    ${ctx.canDelete ? `<button type="button" id="spend-delete" class="quiet remove">${icon('trash', 18)} ${ctx.log ? 'Delete this shop' : 'Delete spending'}</button>` : ''}`;
}

export type EditorResult =
  | { ok: true; store: string; date: string; paid: number | null; adjust: number; complete: boolean; lines: Omit<SpendLine, Excluded>[]; itemised: number }
  | { ok: false; message: string; focus?: HTMLElement };

export function readSpendEditor(form: HTMLElement, items: Item[], partial = false): EditorResult {
  const field = <T extends HTMLElement = HTMLInputElement>(selector: string) => form.querySelector<T>(selector)!;
  const choice = form.querySelector<HTMLInputElement>('input[name=store]:checked')?.value ?? '';
  const store = (choice || field('#spend-other-store').value).trim();
  const date = field('#spend-date').value;
  const paid = parsePence(field('#spend-paid').value);
  const adjust = parsePence(field('#spend-adjust').value, true);
  const lines: Omit<SpendLine, Excluded>[] = [];
  if (paid === undefined) return { ok: false, message: 'Enter the total paid as pounds and pence, e.g. 52.40.', focus: field('#spend-paid') };
  if (adjust === undefined) return { ok: false, message: 'Enter the basket discount or fee as pounds and pence, e.g. -2.00.', focus: field('#spend-adjust') };
  for (const row of form.querySelectorAll<HTMLElement>('.price-row')) {
    const input = (name: string) => row.querySelector<HTMLInputElement>(`[data-${name}]`)!;
    const item = items.find(candidate => candidate.id === row.dataset.item);
    const label = item?.name ?? input('label').value.trim();
    const amount = parsePence(input('amount').value);
    const quantity = parseQuantity(input('quantity').value);
    const saving = parsePence(input('saving').value);
    if (amount === undefined) return { ok: false, message: `Enter the price for ${label || 'the extra item'} as pounds and pence.`, focus: input('amount') };
    if (amount === null) {
      if (!item && label && !partial) return { ok: false, message: `Enter a price for ${label}, or remove it.`, focus: input('amount') };
      continue;
    }
    if (!label) return { ok: false, message: 'Name the extra item or remove it.', focus: input('label') };
    if (quantity === undefined) return { ok: false, message: `Enter the quantity for ${label} as a number, e.g. 0.65.`, focus: input('quantity') };
    if (saving === undefined) return { ok: false, message: `Enter the saving for ${label} as pounds and pence.`, focus: input('saving') };
    lines.push({
      item_id: item?.id ?? null, label, variant: item?.variant ?? '',
      category: item?.category ?? ((row.querySelector<HTMLSelectElement>('[data-category]')?.value as Category) || suggestCategory(label)),
      amount_pence: amount, quantity: quantity ?? 1, unit: (row.querySelector<HTMLSelectElement>('[data-unit]')!.value as Unit),
      saving_pence: saving ?? 0,
    });
  }
  const complete = field('#spend-complete').checked;
  const itemised = lines.reduce((sum, line) => sum + line.amount_pence, 0);
  if (partial) return { ok: true, store, date, paid, adjust: adjust ?? 0, complete, lines, itemised };
  if (!store) return { ok: false, message: 'Choose the store or type its name.', focus: field('#spend-other-store') };
  if (!date) return { ok: false, message: 'Enter the receipt date.', focus: field('#spend-date') };
  if (paid === null && !lines.length) return { ok: false, message: 'Enter the total paid, or at least one item price.', focus: field('#spend-paid') };
  return { ok: true, store, date, paid, adjust: adjust ?? 0, complete: complete && lines.length > 0, lines, itemised };
}

export function tripPriceList(items: Item[], lines: SpendLine[]) {
  const byItem = new Map(lines.filter(line => line.item_id).map(line => [line.item_id!, line]));
  const extras = lines.filter(line => !line.item_id || !items.some(item => item.id === line.item_id));
  return { byItem, extras };
}

export function lineDetail(line: SpendLine) {
  const parts = [formatPence(line.amount_pence)];
  if (line.unit !== 'each' && line.quantity > 0) {
    parts.push(`${line.quantity} ${line.unit} · ${formatPence(Math.round(line.amount_pence / line.quantity))}/${line.unit}`);
  } else if (line.quantity !== 1) {
    parts.push(`${line.quantity} × ${formatPence(Math.round(line.amount_pence / line.quantity))}`);
  }
  if (line.saving_pence) parts.push(`saved ${formatPence(line.saving_pence)}`);
  const change = priceChangeText(line, line.unit);
  if (change) parts.push(change);
  return parts.join(' · ');
}
