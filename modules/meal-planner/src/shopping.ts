import type { SupabaseClient } from '@home-improvement/shared/auth';
import { backend, ShopError } from '../../shopping-list-pal/src/backend';
import { itemKey, suggestCategory } from '../../shopping-list-pal/src/model';
import type { Ingredient } from './model';

export async function transferIngredients(
  client: SupabaseClient,
  ingredients: Iterable<[number, Ingredient]>,
  expectedTrip: string | null,
  onTrip: (trip: string) => void,
  onComplete: (index: number, outcome: 'added' | 'skipped') => void,
  canContinue: () => boolean,
) {
  const shop = backend(client);
  const data = await shop.snapshot();
  if (!data.member) throw new ShopError('Household access is required.', '42501', false);
  if (expectedTrip && expectedTrip !== data.tripId) {
    throw new ShopError('The previous shopping list has been closed.', 'SL001', false);
  }
  if (!data.tripId) throw new ShopError('There is no active shopping list.', 'no-active-list', false);
  onTrip(data.tripId);
  const keys = new Set(data.items.map(itemKey));
  for (const [index, ingredient] of ingredients) {
    if (!canContinue()) return;
    const key = itemKey(ingredient);
    if (keys.has(key)) {
      onComplete(index, 'skipped');
      continue;
    }
    await shop.save(data.tripId, null, { ...ingredient, category: suggestCategory(ingredient.name) });
    keys.add(key);
    onComplete(index, 'added');
  }
}
