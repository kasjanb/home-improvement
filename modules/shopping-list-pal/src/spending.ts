import type { SupabaseClient } from '@home-improvement/shared/auth';
import { ShopError } from './backend';
import type { Category } from './model';

export type Unit = 'each' | 'kg' | 'l';

export interface PeriodTotal {
  from: string;
  to: string;
  spent_pence: number;
  /** Trips with a confirmed receipt total or a complete itemised total. */
  counted: number;
  /** Trips with some prices but no total; their sum is shown separately, never added. */
  partial: number;
  partial_pence: number;
  /** Finished trips with no spending recorded. */
  unrecorded: number;
}

export interface TripSpend {
  trip_id: string;
  logged: boolean;
  store: string;
  purchased_on: string;
  paid_pence: number | null;
  adjust_pence: number;
  complete: boolean;
  revision: number;
  lines_pence: number;
  line_count: number;
  counted_pence: number | null;
}

export interface Spending {
  today: string;
  week: PeriodTotal;
  month: PeriodTotal;
  trips: TripSpend[];
  stores: string[];
  last_store: string | null;
}

export interface SpendLine {
  item_id: string | null;
  product_id?: string;
  label: string;
  variant: string;
  category: Category;
  amount_pence: number;
  quantity: number;
  unit: Unit;
  saving_pence: number;
}

export interface SpendDraft {
  trip: string;
  revision: number;
  log: boolean;
  store: string;
  purchased_on: string;
  paid_pence: number | null;
  adjust_pence: number;
  complete: boolean;
  lines: Omit<SpendLine, 'product_id'>[];
}

function check(error: { message: string; code: string } | null, status: number) {
  if (error) throw new ShopError(error.message, error.code, status === 0 || status >= 500 || status === 429);
}

export function spendingApi(db: SupabaseClient) {
  return {
    async spending(): Promise<Spending> {
      const { data, error, status } = await db.rpc('shopping_spending', {});
      check(error, status);
      return data;
    },
    async tripLines(trip: string): Promise<SpendLine[]> {
      const { data, error, status } = await db.rpc('shopping_trip_spend', { p_trip: trip });
      check(error, status);
      return (data?.lines ?? []).map((line: SpendLine) => ({ ...line, quantity: Number(line.quantity) }));
    },
    async save(draft: SpendDraft): Promise<number> {
      const { data, error, status } = await db.rpc('shopping_save_spend', {
        p_trip: draft.trip, p_revision: draft.revision, p_log: draft.log, p_store: draft.store,
        p_purchased_on: draft.purchased_on, p_paid_pence: draft.paid_pence,
        p_adjust_pence: draft.adjust_pence, p_complete: draft.complete, p_lines: draft.lines,
      });
      check(error, status);
      return data;
    },
    async remove(trip: string, revision: number) {
      const { error, status } = await db.rpc('shopping_delete_spend', { p_trip: trip, p_revision: revision });
      check(error, status);
    },
  };
}

/** True when the backend hasn't had the spending migration applied yet. */
export function spendingMissing(error: unknown) {
  return error instanceof ShopError && (error.code === 'PGRST202' || error.code === '42883');
}
