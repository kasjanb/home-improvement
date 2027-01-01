import type { SupabaseClient } from '@home-improvement/shared/auth';
import { exportPhoto, loadPhoto, paint, type Photo } from '../../shopping-list-pal/src/scan-photo';
import { maxScanPhotos, type RecipeDetails } from './model';
import { button, element, message } from './view';

export class CardScanError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

interface ScannedCard {
  title: string;
  servings: number | null;
  ingredients: RecipeDetails['ingredients'];
  steps: string[];
  /** Suggested tags, for the member to confirm; missing from an older deployed function. */
  tags?: string[];
  oven_temperature?: number | null;
}

/** Sends only the prepared photos to the shared scan function, which reads them with Gemini. */
export async function scanCard(client: SupabaseClient, images: { mime_type: string; data: string }[]): Promise<ScannedCard> {
  const { data, error } = await client.functions.invoke('scan-receipt', { body: { kind: 'recipe_card', images } });
  if (!error) {
    if (data?.recipe) return data.recipe;
    throw new CardScanError('Couldn’t read the card. Try again, or type the recipe.', 'unexpected');
  }
  const response = (error as { context?: unknown }).context;
  if (response instanceof Response) {
    const body = await response.clone().json().catch(() => null) as { error?: string; message?: string } | null;
    if (body?.error && body.message) throw new CardScanError(body.message, body.error);
    if (response.status === 404) throw new CardScanError('Card scanning isn’t set up yet. Type the recipe instead.', 'not_deployed');
    throw new CardScanError('Couldn’t read the card. Try again, or type the recipe.', `http_${response.status}`);
  }
  throw new CardScanError('Couldn’t reach the card reader. Check your connection and try again.', 'offline');
}

export function cardScanner(dialog: HTMLDialogElement, picker: HTMLInputElement, hooks: {
  client: SupabaseClient;
  online(): boolean;
  scanned(draft: RecipeDetails): void;
}) {
  const q = <T extends HTMLElement = HTMLElement>(key: string) => dialog.querySelector<T>(`[data-scan="${key}"]`)!;
  const list = q('photos');
  const read = q<HTMLButtonElement>('read');
  const add = q<HTMLButtonElement>('add');
  const status = q('status');
  let photos: Photo[] = [];
  let reading = false;
  let run = 0;

  function release() {
    for (const photo of photos) if ('close' in photo.source) photo.source.close();
    photos = [];
  }

  function render() {
    list.replaceChildren(...photos.map((photo, index) => {
      const item = element('li');
      const canvas = element('canvas');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Card photo ${index + 1}`);
      const width = Math.min(480, photo.width);
      paint(canvas, photo, width, Math.max(1, Math.round(photo.height * width / photo.width)));
      const remove = button('Remove');
      remove.setAttribute('aria-label', `Remove card photo ${index + 1}`);
      remove.disabled = reading;
      remove.onclick = () => {
        const [gone] = photos.splice(index, 1);
        if ('close' in gone.source) gone.source.close();
        render();
      };
      item.append(canvas, remove);
      return item;
    }));
    add.textContent = photos.length ? 'Add another photo' : 'Choose photos';
    add.disabled = reading || photos.length >= maxScanPhotos;
    read.disabled = reading || !photos.length || !hooks.online();
    read.textContent = reading ? 'Reading card…' : 'Read card';
  }

  picker.onchange = async () => {
    const files = [...picker.files ?? []];
    picker.value = '';
    const token = run;
    const room = maxScanPhotos - photos.length;
    let problem = files.length > room ? `Only ${maxScanPhotos} photos can be read at once.` : '';
    for (const file of files.slice(0, room)) {
      try {
        const photo = await loadPhoto(file);
        if (token !== run || !dialog.open) {
          if ('close' in photo.source) photo.source.close();
          return;
        }
        photos.push(photo);
      } catch {
        problem = 'One of the files couldn’t be opened as a photo.';
      }
    }
    message(status, problem);
    render();
  };
  add.onclick = () => picker.click();
  q<HTMLButtonElement>('cancel').onclick = () => dialog.close();
  dialog.onclose = () => {
    run++;
    reading = false;
    release();
  };
  read.onclick = async () => {
    if (reading || !photos.length) return;
    if (!hooks.online()) return message(status, 'Connect to the internet to read the card.');
    const token = ++run;
    reading = true;
    message(status, 'Reading the card. This can take up to two minutes.');
    render();
    try {
      const images = await Promise.all(photos.map(exportPhoto));
      const card = await scanCard(hooks.client, images);
      if (token !== run || !dialog.open) return;
      dialog.close();
      hooks.scanned({
        title: card.title, servings: card.servings ?? 2, ingredients: card.ingredients, steps: card.steps,
        tags: card.tags ?? [], oven_temperature: card.oven_temperature ?? null,
      });
    } catch (error) {
      if (token !== run || !dialog.open) return;
      console.error('Scanning a recipe card failed', error instanceof CardScanError ? error.code : 'photo');
      reading = false;
      message(status, error instanceof CardScanError ? error.message : 'A photo couldn’t be prepared. Try a different photo.');
      render();
    }
  };

  return {
    open() {
      if (!hooks.online() || dialog.open) return;
      release();
      run++;
      reading = false;
      message(status, '');
      render();
      dialog.showModal();
    },
    refresh() {
      if (dialog.open) render();
    },
  };
}
