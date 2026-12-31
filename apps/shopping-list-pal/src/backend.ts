import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Item, ItemDetails, Snapshot } from './model';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const client = url && key
  ? createClient(url, key, {
    auth: { flowType: 'pkce', storageKey: 'shopping-list-pal-auth' },
  })
  : null;

export class ShopError extends Error {
  constructor(message: string, public readonly code: string, public readonly retryable: boolean) {
    super(message);
  }
}

function assertSuccess(error: { message: string; code: string } | null, status: number) {
  if (error) throw new ShopError(error.message, error.code, status === 0 || status >= 500 || status === 429);
}

export function backend(db: SupabaseClient) {
  return {
    async snapshot(): Promise<Snapshot> {
      const { data, error, status } = await db.rpc('shopping_snapshot');
      assertSuccess(error, status);
      return data;
    },
    async tripItems(trip: string): Promise<Item[]> {
      const { data, error, status } = await db.from('shopping_items').select()
        .eq('trip_id', trip).order('created_at').order('id');
      assertSuccess(error, status);
      return data ?? [];
    },
    async save(trip: string, item: string | null, details: ItemDetails) {
      const { error, status } = await db.rpc('shopping_save_item', {
        p_trip: trip, p_item: item, p_name: details.name, p_quantity: details.quantity,
        p_variant: details.variant, p_category: details.category,
      });
      assertSuccess(error, status);
    },
    async check(trip: string, item: string, checked: boolean) {
      const { error, status } = await db.rpc('shopping_set_checked', {
        p_trip: trip, p_item: item, p_checked: checked,
      });
      assertSuccess(error, status);
    },
    async remove(trip: string, item: string) {
      const { error, status } = await db.rpc('shopping_remove_item', { p_trip: trip, p_item: item });
      assertSuccess(error, status);
    },
    async finish(trip: string, confirmed: boolean) {
      const { error, status } = await db.rpc('shopping_finish', {
        p_trip: trip, p_confirm_unchecked: confirmed,
      });
      assertSuccess(error, status);
    },
  };
}
