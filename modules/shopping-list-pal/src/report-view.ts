import { categories } from './model';
import { calendarDay, formatPence } from './money';
import type { PriceObservation, ProductPrices, Report, Unit } from './spending';
import { date, esc } from './text';

export const ranges = {
  month: 'This month',
  last: 'Last month',
  quarter: 'Last 3 months',
  year: 'This year',
} as const;
export type RangeKey = keyof typeof ranges;

export type ReportState = { status: 'loading' | 'missing' | 'error'; data: Report | null } | { status: 'ready'; data: Report };

const iso = (value: Date) => value.toISOString().slice(0, 10);
const monthStart = (year: number, month: number) => new Date(Date.UTC(year, month, 1));

/** First and last day of a report range, where today is a Europe/London YYYY-MM-DD. */
export function rangeDates(key: RangeKey, today: string): [string, string] {
  const [year, month] = today.split('-').map(Number);
  if (key === 'last') return [iso(monthStart(year, month - 2)), iso(new Date(monthStart(year, month - 1).getTime() - 86_400_000))];
  if (key === 'quarter') return [iso(monthStart(year, month - 3)), today];
  if (key === 'year') return [`${year}-01-01`, today];
  return [iso(monthStart(year, month - 1)), today];
}

const per: Record<Unit, string> = { each: ' each', kg: '/kg', l: '/litre' };
const short = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const monthName = new Intl.DateTimeFormat(undefined, { month: 'short', year: '2-digit' });

export function unitPrice(pence: number | string, unit: Unit) {
  return `${formatPence(Math.round(Number(pence)))}${per[unit]}`;
}

type Comparable = { unit_pence: number | string | null; previous_unit_pence: number | string | null; previous_on: string | null };

export function priceChange(observation: Partial<Comparable>) {
  if (observation.previous_unit_pence === null || observation.previous_unit_pence === undefined
    || observation.unit_pence === null || observation.unit_pence === undefined) return null;
  const difference = Math.round(Number(observation.unit_pence)) - Math.round(Number(observation.previous_unit_pence));
  return { direction: difference > 0 ? 'up' : difference < 0 ? 'down' : 'same', difference } as const;
}

/** e.g. "Up 10p on 2 Mar"; empty when there is no earlier comparable purchase. */
export function priceChangeText(observation: Partial<Comparable>, unit: Unit) {
  const change = priceChange(observation);
  if (!change || !observation.previous_on) return '';
  const when = short.format(calendarDay(observation.previous_on));
  if (change.direction === 'same') return `Unchanged since ${when}`;
  const amount = Math.abs(change.difference) < 100 ? `${Math.abs(change.difference)}p` : formatPence(Math.abs(change.difference));
  return `${change.direction === 'up' ? 'Up' : 'Down'} ${amount}${unit === 'each' ? '' : per[unit]} on ${when}`;
}

function badge(observation: PriceObservation | null) {
  const change = observation ? priceChange(observation) : null;
  if (!observation || !change) return '<span class="change none">No comparable purchase</span>';
  const arrow = change.direction === 'up' ? '↑' : change.direction === 'down' ? '↓' : '=';
  return `<span class="change ${change.direction}"><span aria-hidden="true">${arrow}</span> ${esc(priceChangeText(observation, observation.unit))}</span>`;
}

function bars(rows: { label: string; pence: number; note?: string }[]) {
  const largest = Math.max(1, ...rows.map(row => row.pence));
  return `<ul class="bars">${rows.map(row => `<li>
    <span class="bar-label">${esc(row.label)}${row.note ? `<small>${esc(row.note)}</small>` : ''}</span>
    <span class="bar-value">${formatPence(row.pence)}</span>
    <span class="bar" style="width: ${row.pence > 0 ? Math.max(2, Math.round((row.pence / largest) * 100)) : 0}%"></span>
  </li>`).join('')}</ul>`;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function renderReport(
  el: HTMLElement, state: ReportState, range: RangeKey,
  opened: string | null, prices: ProductPrices | null, priceStatus: string,
) {
  const focused = document.activeElement?.getAttribute('data-focus');
  const chips = `<div class="range-chips" role="group" aria-label="Report period">${(Object.keys(ranges) as RangeKey[]).map(key =>
    `<button type="button" class="chip" data-range="${key}" data-focus="range-${key}" aria-pressed="${key === range}">${ranges[key]}</button>`).join('')}</div>`;
  if (state.status === 'missing' || !state.data) {
    el.innerHTML = `${chips}<p class="budget-setup" role="status">${state.status === 'missing'
      ? 'Reports aren’t switched on yet. The list owner needs to run the <strong>Shopping price history</strong> database update (migration 009) in Supabase, after migration 008.'
      : state.status === 'error' ? 'Couldn’t load the report. Reconnect and try again.' : 'Loading report…'}</p>`;
    return;
  }
  const report = state.data;
  const { total } = report;
  const notItemised = total.spent_pence - total.itemised_pence;
  const notes = [];
  if (total.unrecorded) notes.push(`${plural(total.unrecorded, 'trip')} without spending`);
  if (total.partial) notes.push(`${formatPence(total.partial_pence)} priced on ${plural(total.partial, 'trip')} with no total, not included`);
  const categoryRows: { label: string; pence: number; note?: string }[] = report.categories.map(row => ({ label: categories[row.category]?.label ?? row.category, pence: row.spent_pence }));
  if (notItemised > 0 && total.counted) categoryRows.push({ label: 'Not itemised', pence: notItemised, note: 'Paid, but no item prices' });
  const from = calendarDay(report.from);
  const to = calendarDay(report.to);
  el.innerHTML = `${chips}
    <section class="report-card" aria-labelledby="report-total">
      <small>${esc(date.format(from))} – ${esc(date.format(to))}</small>
      <strong id="report-total">${formatPence(total.spent_pence)}</strong>
      <span>${plural(total.counted, 'shop')}${total.counted ? ` · average ${formatPence(Math.round(total.spent_pence / total.counted))}` : ''}</span>
      ${notes.map(note => `<p class="coverage">${esc(note)}</p>`).join('')}
    </section>
    ${report.stores.length ? `<section class="report-card"><h3>By store</h3>${bars(report.stores.map(row => ({ label: row.store, pence: row.spent_pence, note: plural(row.trips, 'shop') })))}</section>` : ''}
    ${categoryRows.length ? `<section class="report-card"><h3>By category</h3>${bars(categoryRows)}
      ${total.counted && total.itemised_pence < total.spent_pence ? `<p class="coverage">Item prices cover ${formatPence(total.itemised_pence)} of ${formatPence(total.spent_pence)}.</p>` : ''}</section>` : ''}
    <section class="report-card"><h3>Last 6 months</h3>${bars(report.months.map(row => ({ label: monthName.format(calendarDay(row.month)), pence: row.spent_pence, note: row.trips ? plural(row.trips, 'shop') : '' })))}</section>
    <section class="report-card products" aria-labelledby="products-heading"><h3 id="products-heading">Bought most often</h3>
      ${report.products.length ? `<ul>${report.products.map(product => {
        const latest = product.latest;
        const selected = opened === product.product_id;
        return `<li><button type="button" class="product" data-product="${esc(product.product_id)}" data-focus="product-${esc(product.product_id)}" aria-expanded="${selected}">
          <span class="item-info"><span class="item-name">${esc(product.name)}</span>${product.variant ? `<span class="variant">${esc(product.variant)}</span>` : ''}
            <span class="variant">${plural(product.trips, 'trip')}${latest ? ` · last ${esc(latest.store)}, ${esc(short.format(calendarDay(latest.purchased_on)))}` : ''}</span></span>
          <span class="product-price">${latest ? `<strong>${esc(unitPrice(latest.unit_pence, latest.unit))}</strong>` : ''}${badge(latest)}</span>
        </button>
        ${selected ? (prices ? `<ol class="price-history" aria-label="Price history for ${esc(product.name)}">${prices.prices.map(price => `<li>
          <span>${esc(date.format(calendarDay(price.purchased_on)))}<small>${esc(price.store)}${price.saving_pence ? ` · saved ${formatPence(price.saving_pence)}` : ''}</small></span>
          <span class="product-price"><strong>${esc(unitPrice(price.unit_pence, price.unit))}</strong>${badge(price)}</span></li>`).join('')}</ol>`
          : `<p class="history-status" role="status">${esc(priceStatus)}</p>`) : ''}</li>`;
      }).join('')}</ul>` : '<p class="coverage">Add item prices to a shop to see what you buy most and how prices change.</p>'}
    </section>`;
  if (focused) el.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}
