import { suggestCategory, type Category, type Item } from './model';
import { parsePence, penceInput } from './money';
import {
  buildReview, candidatesFor, readableName, receiptLines, reviewTotals, storeFor, unresolved,
  type Choice, type ReviewRow,
} from './receipt';
import { exportPhoto, loadPhoto, paint, type Photo } from './scan-photo';
import { dateNote, renderCapture, renderReview, renderRow, totalsText, type ReviewView } from './scan-view';
import { ScanError, spendingMissing, type spendingApi } from './spending';

export interface ScanTarget {
  trip: string;
  log: boolean;
  revision: number;
  items: Item[];
  /** Item prices already saved for this trip, which a confirmed receipt replaces. */
  replaces: number;
  stores: string[];
  store: string;
  date: string;
  maxDate: string;
}

interface Hooks {
  online(): boolean;
  /** Turns a save failure into a message for the shopper. */
  message(error: unknown): string;
  saved(target: ScanTarget): void | Promise<void>;
}

const MAX_PHOTOS = 3;
const priority = (row: ReviewRow) => !row.choice ? (row.confidence === 'low' ? 0 : 1) : row.uncertain ? 2 : 3;

export function createScanner(dialog: HTMLDialogElement, form: HTMLFormElement, picker: HTMLInputElement,
  api: ReturnType<typeof spendingApi>, hooks: Hooks) {
  let target: ScanTarget | null = null;
  let photos: Photo[] = [];
  let reading = false;
  let saving = false;
  let error = '';
  let review: (ReviewView & { importId: string }) | null = null;
  let run = 0;
  let drawing: { index: number; x: number; y: number; id: number } | null = null;

  const field = <T extends HTMLElement = HTMLInputElement>(selector: string) => form.querySelector<T>(selector);

  function release() {
    for (const photo of photos) if ('close' in photo.source) photo.source.close();
    photos = [];
  }

  function drawPhotos(preview?: { index: number; x: number; y: number; width: number; height: number }) {
    form.querySelectorAll<HTMLCanvasElement>('canvas[data-photo]').forEach(canvas => {
      const index = Number(canvas.dataset.photo);
      const photo = photos[index];
      if (!photo) return;
      const width = Math.min(900, photo.width);
      const height = Math.max(1, Math.round(photo.height * width / photo.width));
      paint(canvas, photo, width, height);
      if (preview?.index === index) {
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#111a';
        context.fillRect(preview.x * width, preview.y * height, preview.width * width, preview.height * height);
      }
      field(`[data-undo="${index}"]`)!.hidden = !photo.covers.length;
    });
  }

  function showCapture() {
    review = null;
    renderCapture(form, photos.length, reading, error);
    drawPhotos();
  }

  function showError(message: string) {
    error = message;
    const alert = field('#scan-error');
    if (!alert) return;
    alert.textContent = message;
    alert.hidden = !message;
  }

  function updateTotals() {
    if (!review) return;
    const paid = parsePence(field('#scan-paid')?.value ?? '');
    const totals = reviewTotals(review.rows, review.adjustments, typeof paid === 'number' ? paid : null);
    const summary = totalsText(totals, typeof paid === 'number' ? paid : null);
    const text = field('#scan-totals')!;
    text.textContent = summary.text;
    text.toggleAttribute('data-mismatch', !summary.ok);
  }

  /** Keeps the header fields when the review is re-rendered. */
  function readHeader() {
    if (!review) return;
    review.store = field<HTMLSelectElement>('#scan-store')?.value ?? review.store;
    review.date = field('#scan-date')?.value ?? review.date;
    const paid = parsePence(field('#scan-paid')?.value ?? '');
    if (paid !== undefined) review.paid = paid;
  }

  function showReview() {
    if (!review) return;
    renderReview(form, review);
    updateTotals();
  }

  function rerenderRow(index: number, focus?: string) {
    if (!review) return;
    const row = form.querySelector<HTMLElement>(`.scan-row[data-row="${index}"]`);
    if (!row) return;
    row.outerHTML = renderRow(review.rows[index], index, review.candidates);
    if (focus) form.querySelector<HTMLElement>(`.scan-row[data-row="${index}"] ${focus}`)?.focus();
    updateTotals();
  }

  function choose(index: number, key: string) {
    if (!review) return;
    const row = review.rows[index];
    let choice: Choice | null = null;
    if (key === 'extra') {
      const name = readableName(row.label);
      choice = { type: 'extra', name, category: suggestCategory(name) };
    } else if (key === 'fee' || key === 'ignore') choice = { type: key };
    else if (key) {
      const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      if (kind === 'item' || kind === 'product') choice = { type: kind, id };
    }
    row.choice = choice;
    rerenderRow(index, choice?.type === 'extra' ? '[data-extra-name]' : '[data-choice]');
  }

  async function addFiles(files: File[]) {
    error = '';
    for (const file of files.slice(0, MAX_PHOTOS - photos.length)) {
      try {
        photos.push(await loadPhoto(file));
      } catch {
        error = 'That file couldn’t be opened as a photo. Try taking the photo again.';
      }
    }
    if (files.length > MAX_PHOTOS) error = `Only the first ${MAX_PHOTOS} photos are used.`;
    showCapture();
    if (!dialog.open) dialog.showModal();
  }

  async function read() {
    const current = target;
    if (!current || reading || !photos.length) return;
    if (!hooks.online()) {
      showError('You’re offline. Reconnect and tap Read receipt again, or type the total.');
      return;
    }
    reading = true;
    error = '';
    showCapture();
    const attempt = ++run;
    try {
      const images = await Promise.all(photos.map(exportPhoto));
      const { receipt, scans_left } = await api.scan(images);
      const store = storeFor(receipt.store, current.stores, current.store);
      const context = await api.receiptContext(store);
      if (attempt !== run || target !== current) return;
      if (!receipt.items.length && receipt.total_pence === null) {
        throw new ScanError('No prices could be read from these photos. Try a flatter, well-lit photo, or type the total.', 'empty');
      }
      const candidates = candidatesFor(current.items, context.products);
      const built = buildReview(receipt, candidates, context.aliases);
      built.rows.sort((a, b) => priority(a) - priority(b));
      const dateRead = !!receipt.date && receipt.date >= '2000-01-01' && receipt.date <= current.maxDate;
      const date = dateRead ? receipt.date! : current.date;
      review = {
        ...built, candidates, stores: current.stores, store, date, dateRead, maxDate: current.maxDate, paid: receipt.total_pence,
        replaces: current.replaces, scansLeft: typeof scans_left === 'number' ? scans_left : null, importId: crypto.randomUUID(),
      };
      reading = false;
      release();
      showReview();
      field<HTMLElement>('.scan-row select')?.focus();
    } catch (failure) {
      if (attempt !== run || target !== current) return;
      reading = false;
      error = failure instanceof ScanError ? failure.message
        : spendingMissing(failure) ? 'Receipt scanning needs the receipt database update (migration 013). You can still type the total.'
          : failure instanceof Error && failure.message === 'photo too large' ? 'That photo is too large to send. Try a closer photo of the receipt.'
            : 'Couldn’t read the receipt. Try again, or type the total.';
      console.error('Scanning a receipt failed', failure instanceof ScanError ? failure.code : 'unexpected');
      showCapture();
    }
  }

  async function save() {
    const current = target;
    const draft = review;
    if (!current || !draft || saving) return;
    readHeader();
    const paidText = field('#scan-paid')!.value;
    const paid = parsePence(paidText);
    if (paid === undefined) {
      showError('Enter the total paid as pounds and pence, e.g. 52.40.');
      field('#scan-paid')?.focus();
      return;
    }
    for (const input of form.querySelectorAll<HTMLInputElement>('[data-amount]')) {
      if (typeof parsePence(input.value) !== 'number') {
        const label = draft.rows[Number(input.closest<HTMLElement>('.scan-row')!.dataset.row)].label;
        showError(`Enter the amount for ${label} as pounds and pence.`);
        input.focus();
        return;
      }
    }
    const open = unresolved(draft.rows);
    if (open.length) {
      showError(open.length === 1 ? 'Choose what the highlighted line is, add it as a new item, or ignore it.'
        : `Choose what ${open.length} highlighted lines are, add them as new items, or ignore them.`);
      form.querySelector<HTMLElement>(`.scan-row[data-row="${draft.rows.indexOf(open[0])}"] select`)?.focus();
      return;
    }
    if (!draft.store.trim()) return showError('Choose the store.');
    if (!draft.date) {
      showError('Enter the receipt date.');
      field('#scan-date')?.focus();
      return;
    }
    const lines = receiptLines(draft.rows, draft.candidates);
    if (paid === null && !lines.length) {
      showError('Enter the total paid.');
      field('#scan-paid')?.focus();
      return;
    }
    if (!hooks.online()) return showError('You’re offline. Your review is kept — reconnect and tap Save receipt again.');
    const totals = reviewTotals(draft.rows, draft.adjustments, paid);
    const button = field<HTMLButtonElement>('#scan-save')!;
    const back = field<HTMLButtonElement>('#scan-cancel');
    saving = true;
    showError('');
    button.disabled = true;
    if (back) back.disabled = true;
    button.textContent = 'Saving…';
    try {
      await api.saveReceipt(draft.importId, {
        trip: current.trip, revision: current.revision, log: current.log, store: draft.store.trim(), purchased_on: draft.date,
        paid_pence: paid, adjust_pence: totals.adjust, complete: true, lines,
      });
      // Refresh even if the scanner was closed meanwhile, so a saved receipt is always shown.
      if (target === current) close();
      await hooks.saved(current);
    } catch (failure) {
      if (review === draft) showError(hooks.message(failure));
      console.error('Saving a scanned receipt failed', failure);
    } finally {
      saving = false;
      if (review === draft) {
        button.disabled = false;
        if (back) back.disabled = false;
        button.textContent = 'Save receipt';
      }
    }
  }

  function close() {
    run++;
    target = null;
    review = null;
    reading = false;
    drawing = null;
    release();
    if (dialog.open) dialog.close();
    form.replaceChildren();
  }

  picker.onchange = () => {
    const files = [...picker.files ?? []];
    picker.value = '';
    if (target && files.length) void addFiles(files);
  };

  form.onsubmit = event => event.preventDefault();
  form.onclick = event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button');
    if (!button) return;
    const data = button.dataset;
    if (button.id === 'scan-cancel') close();
    else if (button.id === 'scan-read') void read();
    else if (button.id === 'scan-add') picker.click();
    else if (button.id === 'scan-save') void save();
    else if (button.id === 'scan-extras' && review) {
      readHeader();
      for (const row of review.rows) {
        if (row.choice || row.confidence !== 'low') continue;
        const name = readableName(row.label);
        row.choice = { type: 'extra', name, category: suggestCategory(name) };
      }
      showReview();
    } else if (data.removePhoto !== undefined) {
      const [removed] = photos.splice(Number(data.removePhoto), 1);
      if (removed && 'close' in removed.source) removed.source.close();
      showCapture();
    } else if (data.cover !== undefined) {
      const on = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(on));
      field(`canvas[data-photo="${data.cover}"]`)?.classList.toggle('covering', on);
    } else if (data.undo !== undefined) {
      photos[Number(data.undo)]?.covers.pop();
      drawPhotos();
    } else if (data.pick !== undefined) {
      const index = Number(button.closest<HTMLElement>('.scan-row')!.dataset.row);
      choose(index, data.pick);
    }
  };
  form.onchange = event => {
    const element = event.target;
    if (!review || !(element instanceof HTMLElement)) return;
    const index = Number(element.closest<HTMLElement>('.scan-row')?.dataset.row);
    const row = review.rows[index];
    if (element instanceof HTMLSelectElement && element.hasAttribute('data-choice')) choose(index, element.value);
    else if (element instanceof HTMLSelectElement && element.hasAttribute('data-extra-category') && row?.choice?.type === 'extra') {
      row.choice.category = element.value as Category;
    } else if (element instanceof HTMLInputElement && element.hasAttribute('data-adjustment')) {
      review.adjustments[Number(element.dataset.adjustment)].include = element.checked;
      updateTotals();
    } else if (element instanceof HTMLInputElement && element.hasAttribute('data-money')) {
      const pence = parsePence(element.value);
      if (typeof pence === 'number') element.value = penceInput(pence);
      updateTotals();
    }
  };
  form.oninput = event => {
    const element = event.target;
    if (!review || !(element instanceof HTMLInputElement)) return;
    const row = review.rows[Number(element.closest<HTMLElement>('.scan-row')?.dataset.row)];
    if (element.id === 'scan-date') {
      review.date = element.value;
      const note = field('#scan-date-note');
      if (note) {
        note.textContent = dateNote(element.value, review.maxDate, true);
        note.hidden = !note.textContent;
      }
    } else if (element.hasAttribute('data-amount') && row) {
      const pence = parsePence(element.value);
      if (typeof pence === 'number') row.amount_pence = pence;
    } else if (element.hasAttribute('data-extra-name') && row?.choice?.type === 'extra') {
      row.choice.name = element.value;
    }
    updateTotals();
  };

  // Covering: drag across a photo while "Cover an area" is on for it.
  const point = (canvas: HTMLCanvasElement, event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) };
  };
  const box = (start: { x: number; y: number }, end: { x: number; y: number }) => ({
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
  });
  form.onpointerdown = event => {
    const canvas = event.target;
    if (!(canvas instanceof HTMLCanvasElement) || !canvas.classList.contains('covering')) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    drawing = { index: Number(canvas.dataset.photo), id: event.pointerId, ...point(canvas, event) };
  };
  form.onpointermove = event => {
    const canvas = event.target;
    if (!drawing || drawing.id !== event.pointerId || !(canvas instanceof HTMLCanvasElement)) return;
    drawPhotos({ index: drawing.index, ...box(drawing, point(canvas, event)) });
  };
  form.onpointerup = event => {
    const canvas = event.target;
    if (!drawing || drawing.id !== event.pointerId || !(canvas instanceof HTMLCanvasElement)) return;
    const cover = box(drawing, point(canvas, event));
    if (cover.width > 0.01 && cover.height > 0.003) photos[drawing.index]?.covers.push(cover);
    drawing = null;
    drawPhotos();
  };
  form.onpointercancel = () => {
    drawing = null;
    drawPhotos();
  };
  dialog.oncancel = event => {
    if (saving) event.preventDefault();
  };
  dialog.onclose = () => {
    if (target) close();
  };

  return {
    /** Opens the phone's camera or photo picker for this trip's receipt. */
    start(next: ScanTarget) {
      close();
      target = next;
      error = '';
      picker.value = '';
      picker.click();
    },
    close,
  };
}
