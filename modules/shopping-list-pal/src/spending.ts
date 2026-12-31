import type { SupabaseClient } from '@home-improvement/shared/auth';
import { ShopError } from './backend';
import type { Category } from './model';
import type { ReceiptContext, ReceiptLine, ScannedReceipt } from './receipt';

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
  /** Price per pack, kg or litre on this trip, and at the last comparable purchase (009+). */
  unit_pence?: number | string | null;
  previous_unit_pence?: number | string | null;
  previous_on?: string | null;
}

export interface PriceObservation {
  store: string;
  unit: Unit;
  purchased_on: string;
  amount_pence?: number;
  quantity?: number | string;
  saving_pence?: number;
  unit_pence: number | string;
  previous_unit_pence: number | string | null;
  previous_on: string | null;
}

export interface Report {
  from: string;
  to: string;
  total: Omit<PeriodTotal, 'from' | 'to'> & { itemised_pence: number };
  stores: { store: string; spent_pence: number; trips: number }[];
  categories: { category: Category; spent_pence: number }[];
  months: { month: string; spent_pence: number; trips: number }[];
  products: { product_id: string; name: string; variant: string; category: Category; trips: number; latest: PriceObservation | null }[];
}

export interface ProductPrices {
  product: { id: string; name: string; variant: string; category: Category } | null;
  prices: PriceObservation[];
}

export type Excluded = 'product_id' | 'unit_pence' | 'previous_unit_pence' | 'previous_on';

export interface SpendDraft {
  trip: string;
  revision: number;
  log: boolean;
  store: string;
  purchased_on: string;
  paid_pence: number | null;
  adjust_pence: number;
  complete: boolean;
  lines: Omit<SpendLine, Excluded>[];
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
    async report(from: string, to: string): Promise<Report> {
      const { data, error, status } = await db.rpc('shopping_report', { p_from: from, p_to: to });
      check(error, status);
      return data;
    },
    async productPrices(product: string): Promise<ProductPrices> {
      const { data, error, status } = await db.rpc('shopping_product_prices', { p_product: product });
      check(error, status);
      return data;
    },
    async receiptContext(store: string): Promise<ReceiptContext> {
      const { data, error, status } = await db.rpc('shopping_receipt_context', { p_store: store });
      check(error, status);
      return data ?? { aliases: [], products: [] };
    },
    /** Saves a reviewed receipt; retrying with the same import ID never records it twice. */
    async saveReceipt(importId: string, draft: Omit<SpendDraft, 'lines'> & { lines: ReceiptLine[] }): Promise<number> {
      const { data, error, status } = await db.rpc('shopping_save_receipt', {
        p_import: importId, p_trip: draft.trip, p_revision: draft.revision, p_log: draft.log, p_store: draft.store,
        p_purchased_on: draft.purchased_on, p_paid_pence: draft.paid_pence,
        p_adjust_pence: draft.adjust_pence, p_complete: draft.complete, p_lines: draft.lines,
      });
      check(error, status);
      return data;
    },
    /** Sends only the photos to the scan-receipt Edge Function, which reads them with Gemini. */
    async scan(images: { mime_type: string; data: string }[]): Promise<{ receipt: ScannedReceipt; scans_left: number }> {
      const { data, error } = await db.functions.invoke('scan-receipt', { body: { images } });
      if (!error) return data;
      const response = (error as { context?: unknown }).context;
      if (response instanceof Response) {
        const body = await response.clone().json().catch(() => null) as { error?: string; message?: string } | null;
        if (body?.error && body.message) throw new ScanError(body.message, body.error);
        if (response.status === 404) throw new ScanError('Receipt scanning isn’t set up yet. Type the total instead.', 'not_deployed');
        throw new ScanError('Couldn’t read the receipt. Try again, or type the total.', `http_${response.status}`);
      }
      throw new ScanError('Couldn’t reach the receipt reader. Check your connection and try again.', 'offline');
    },
    async remove(trip: string, revision: number) {
      const { error, status } = await db.rpc('shopping_delete_spend', { p_trip: trip, p_revision: revision });
      check(error, status);
    },
  };
}

export class ScanError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

/** True when the backend hasn't had the spending migration applied yet. */
export function spendingMissing(error: unknown) {
  return error instanceof ShopError && (error.code === 'PGRST202' || error.code === '42883');
}
