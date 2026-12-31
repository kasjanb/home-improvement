import { icon, svgIcon } from '@home-improvement/shared/icons';
import { categories, type Category } from './model';
import { formatPence, penceInput } from './money';
import type { Candidate, Choice, ReviewAdjustment, ReviewRow } from './receipt';
import { esc } from './text';

export const cameraIcon = (size = 17) => svgIcon('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>', size);

export function renderCapture(form: HTMLElement, photos: number, reading: boolean, error: string) {
  form.innerHTML = `
    <h2 id="scan-title">Scan receipt</h2>
    <p class="spend-sub">Take a photo of the whole receipt. For a long one, add up to 3 photos from top to bottom.
      You’ll check every line before anything is saved.</p>
    <ol class="scan-photos">${Array.from({ length: photos }, (_, index) => `<li>
      <canvas data-photo="${index}" role="img" aria-label="Receipt photo ${index + 1}"></canvas>
      <div class="photo-actions">
        <button type="button" class="quiet" data-cover="${index}" aria-pressed="false">${icon('edit', 15)} Cover an area</button>
        <button type="button" class="quiet" data-undo="${index}" hidden>Undo cover</button>
        <button type="button" class="quiet remove" data-remove-photo="${index}" aria-label="Remove photo ${index + 1}">${icon('trash', 15)}</button>
      </div></li>`).join('')}</ol>
    <p class="hint">Optional: tap <strong>Cover an area</strong>, then drag across anything you’d rather not send, such as
      a Nectar or Sparks card number or the last digits of a bank card.</p>
    ${photos < 3 ? `<button type="button" id="scan-add" class="quiet">${icon('plus', 16)} Add another photo</button>` : ''}
    <details class="scan-privacy"><summary>What’s sent to Google</summary>
      <p>Only these photos, with covered areas blacked out and hidden photo details such as location removed. No name,
      email or account details are sent. Google Gemini’s free tier may use them to improve Google’s products.
      Home Hub doesn’t store the photos; only the prices you confirm are saved.</p></details>
    <p id="scan-error" class="notice" role="alert" ${error ? '' : 'hidden'}>${esc(error)}</p>
    <p class="hint" role="status">${reading ? 'Reading the receipt. This can take up to two minutes…' : ''}</p>
    <div class="dialog-actions">
      <button type="button" id="scan-cancel" class="secondary">Type it instead</button>
      <button type="button" id="scan-read" class="primary" ${reading || !photos ? 'disabled' : ''}>${reading ? 'Reading…' : 'Read receipt'}</button>
    </div>`;
}

export interface ReviewView {
  rows: ReviewRow[];
  adjustments: ReviewAdjustment[];
  candidates: Candidate[];
  stores: string[];
  store: string;
  date: string;
  maxDate: string;
  paid: number | null;
  replaces: number;
  scansLeft: number | null;
  /** False when no usable date was read and the default date was filled in. */
  dateRead: boolean;
}

/** Explains a receipt date worth double-checking, since it decides which week and month the shop counts in. */
export function dateNote(date: string, maxDate: string, dateRead: boolean) {
  if (!date) return '';
  const days = Math.round((Date.parse(`${maxDate}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86_400_000);
  const shown = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (!dateRead) return 'No date could be read, so the usual date is filled in. Check it matches the receipt.';
  if (days > 14) return `Dated ${shown}, more than two weeks ago, so it won’t count in this week’s totals${days > 31 ? ' or this month’s' : ''}. Check it matches the receipt.`;
  return '';
}

const badges = { high: ['matched', 'Matched'], medium: ['warn', 'Check'], low: ['unmatched', 'Not matched'] } as const;

const describe = (candidate: Candidate) => `${candidate.name}${candidate.variant ? ` · ${candidate.variant}` : ''}`;
const value = (choice: Choice | null) => !choice ? '' : choice.type === 'item' || choice.type === 'product' ? `${choice.type}:${choice.id}` : choice.type;

function options(candidates: Candidate[], selected: string) {
  return candidates.map(candidate => {
    const key = `${candidate.kind}:${candidate.id}`;
    return `<option value="${esc(key)}" ${key === selected ? 'selected' : ''}>${esc(describe(candidate))}</option>`;
  }).join('');
}

function quantityText(row: ReviewRow) {
  if (row.unit !== 'each') return `${row.quantity} ${row.unit}`;
  return row.quantity !== 1 ? `${row.quantity} packs` : '';
}

export function renderRow(row: ReviewRow, index: number, candidates: Candidate[]) {
  const selected = value(row.choice);
  const items = candidates.filter(candidate => candidate.kind === 'item');
  const products = candidates.filter(candidate => candidate.kind === 'product').slice(0, 200);
  const [badgeClass, badgeText] = row.choice ? (row.confidence === 'high' ? badges.high : ['chosen', 'Chosen']) : badges[row.confidence];
  const details = [quantityText(row), row.saving_pence ? `saved ${formatPence(row.saving_pence)}` : '', row.choice ? '' : row.reason].filter(Boolean);
  const extra = row.choice?.type === 'extra' ? row.choice : null;
  return `<li class="scan-row" data-row="${index}" data-state="${row.choice ? 'done' : row.confidence}">
    <div class="scan-line">
      <span class="receipt-text">${esc(row.label)}</span>
      <span class="badges"><span class="badge ${badgeClass}">${badgeText}</span>${row.uncertain ? '<span class="badge warn">Hard to read</span>' : ''}</span>
      ${details.length ? `<small>${esc(details.join(' · '))}</small>` : ''}
    </div>
    <span class="money-input"><span aria-hidden="true">£</span><input data-amount data-money inputmode="decimal" autocomplete="off"
      aria-label="Amount for ${esc(row.label)}" value="${esc(penceInput(row.amount_pence))}"></span>
    <select data-choice aria-label="What is ${esc(row.label)}?">
      <option value="" ${selected ? '' : 'selected'}>Choose…</option>
      ${!row.choice && row.suggestions.length ? `<optgroup label="Suggested">${options(row.suggestions, '')}</optgroup>` : ''}
      ${items.length ? `<optgroup label="On this trip’s list">${options(items, selected)}</optgroup>` : ''}
      ${products.length ? `<optgroup label="Bought before">${options(products, selected)}</optgroup>` : ''}
      <optgroup label="Something else">
        <option value="extra" ${selected === 'extra' ? 'selected' : ''}>New item, not on the list</option>
        <option value="fee" ${selected === 'fee' ? 'selected' : ''}>Charge, not a product (e.g. bag)</option>
        <option value="ignore" ${selected === 'ignore' ? 'selected' : ''}>Ignore: duplicate or misread line</option>
      </optgroup>
    </select>
    ${!row.choice && row.suggestions.length ? `<div class="picks">${row.suggestions.map(candidate =>
      `<button type="button" class="chip" data-pick="${esc(`${candidate.kind}:${candidate.id}`)}">${esc(describe(candidate))}</button>`).join('')}</div>` : ''}
    ${extra ? `<div class="extra-fields">
      <label>Name<input data-extra-name maxlength="100" value="${esc(extra.name)}"></label>
      <label>Category<select data-extra-category>${(Object.keys(categories) as Category[]).map(key =>
        `<option value="${key}" ${key === extra.category ? 'selected' : ''}>${categories[key].label}</option>`).join('')}</select></label>
    </div>` : ''}
  </li>`;
}

export function totalsText(totals: { items: number; adjust: number; calculated: number; difference: number | null }, paid: number | null) {
  const parts = [`Lines ${formatPence(totals.items)}`];
  if (totals.adjust) parts.push(`${totals.adjust < 0 ? 'discounts' : 'fees'} ${totals.adjust < 0 ? '−' : '+'}${formatPence(Math.abs(totals.adjust))}`);
  const sum = `${parts.join(' · ')} = ${formatPence(totals.calculated)}.`;
  if (paid === null || totals.difference === null) return { text: `${sum} No receipt total.`, ok: false };
  if (totals.difference === 0) return { text: `${sum} Matches the receipt total of ${formatPence(paid)}.`, ok: true };
  return {
    text: `${sum} Paid ${formatPence(paid)}: ${formatPence(Math.abs(totals.difference))} ${totals.difference > 0
      ? 'on the receipt isn’t in these lines.' : 'more than paid.'}`,
    ok: false,
  };
}

export function renderReview(form: HTMLElement, view: ReviewView) {
  const stores = view.stores.some(store => store.toLowerCase() === view.store.toLowerCase()) ? view.stores : [...view.stores, view.store];
  const toCheck = view.rows.filter(row => !row.choice).length;
  form.innerHTML = `
    <h2 id="scan-title">Check the receipt</h2>
    <p class="spend-sub">${toCheck ? `${toCheck} ${toCheck === 1 ? 'line needs' : 'lines need'} you to choose what ${toCheck === 1 ? 'it is' : 'they are'}.`
      : 'Every line is matched. Check the amounts, then save.'}${view.scansLeft !== null ? ` ${view.scansLeft} scans left today.` : ''}</p>
    <div class="scan-head">
      <label>Store<select id="scan-store">${stores.map(store => `<option ${store === view.store ? 'selected' : ''}>${esc(store)}</option>`).join('')}</select></label>
      <label>Receipt date<input type="date" id="scan-date" value="${esc(view.date)}" max="${esc(view.maxDate)}" required></label>
      <label class="paid">Total paid<span class="money-input"><span aria-hidden="true">£</span><input id="scan-paid" data-money inputmode="decimal"
        autocomplete="off" placeholder="0.00" aria-label="Total paid" value="${esc(penceInput(view.paid))}"></span></label>
    </div>
    <p id="scan-date-note" class="replace-note" role="status"${dateNote(view.date, view.maxDate, view.dateRead) ? '' : ' hidden'}>${esc(dateNote(view.date, view.maxDate, view.dateRead))}</p>
    ${view.replaces ? `<p class="replace-note">This trip already has ${view.replaces} item ${view.replaces === 1 ? 'price' : 'prices'}. Saving the receipt replaces ${view.replaces === 1 ? 'it' : 'them'}.</p>` : ''}
    <p id="scan-totals" class="reconcile" role="status"></p>
    ${view.rows.some(row => !row.choice && row.confidence === 'low') ? `<button type="button" id="scan-extras" class="quiet">${icon('plus', 16)} Add all unmatched lines as new items</button>` : ''}
    <ul class="scan-rows">${view.rows.map((row, index) => renderRow(row, index, view.candidates)).join('')}</ul>
    ${view.adjustments.length ? `<h3 class="extras-heading">Discounts and charges</h3>
      <ul class="scan-adjustments">${view.adjustments.map((entry, index) => `<li>
        <label class="check"><input type="checkbox" data-adjustment="${index}" ${entry.include ? 'checked' : ''}>
          <span>${esc(entry.label)}${entry.already_in_item_prices ? '<small>Already taken off the item prices</small>' : ''}</span>
          <strong>${entry.kind === 'fee' ? '+' : '−'}${formatPence(entry.amount_pence)}</strong></label></li>`).join('')}</ul>` : ''}
    <p id="scan-error" class="notice" role="alert" hidden></p>
    <div class="dialog-actions">
      <button type="button" id="scan-cancel" class="secondary">Back</button>
      <button type="button" id="scan-save" class="primary">Save receipt</button>
    </div>`;
}
