import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { Bill, BillDetails, Payer, Snapshot } from './model';

const billsTable = 'home_bills_bills';
const payersTable = 'home_bills_payers';
const pageSize = 500;

export class BillsError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

async function list<T>(client: SupabaseClient, table: string, columns: string): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from(table).select(columns).order('id').range(offset, offset + pageSize - 1).returns<T[]>();
    if (error) throw new BillsError(error.message, error.code);
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

export async function loadBills(client: SupabaseClient): Promise<Snapshot> {
  const { data, error } = await client.rpc('household_is_member');
  if (error) throw new BillsError(error.message, error.code);
  if (data !== true) throw new BillsError('Household approval required', 'unapproved');
  const [bills, payers] = await Promise.all([
    list<Bill>(client, billsTable, 'id,name,amount_pence,category,payer_id,payment_day,payment_month,reminder_kind,reminder_date'),
    list<Payer>(client, payersTable, 'id,name'),
  ]);
  return { bills, payers: payers.sort((a, b) => a.name.localeCompare(b.name, 'en-GB')) };
}

export async function addPayer(client: SupabaseClient, name: string): Promise<Payer> {
  const { data, error } = await client.from(payersTable).insert({ name }).select('id,name').single<Payer>();
  if (error) throw new BillsError(error.message, error.code);
  return data;
}

export async function saveBill(client: SupabaseClient, id: string | null, details: BillDetails) {
  const table = client.from(billsTable);
  const operation = id === null ? table.insert(details) : table.update(details).eq('id', id);
  const { data, error } = await operation.select('id').maybeSingle();
  if (error) throw new BillsError(error.message, error.code);
  if (!data) throw new BillsError('No bill was saved', 'missing');
}

export async function removeBill(client: SupabaseClient, id: string) {
  const { data, error } = await client.from(billsTable).delete().eq('id', id).select('id').maybeSingle();
  if (error) throw new BillsError(error.message, error.code);
  if (!data) throw new BillsError('No bill was removed', 'missing');
}
