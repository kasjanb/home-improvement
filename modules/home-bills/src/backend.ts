import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { Bill, BillDetails, Category, Payer, Snapshot } from './model';

const billsTable = 'home_bills_bills';
const payersTable = 'home_bills_payers';
const categoriesTable = 'home_bills_categories';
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

// Payers linked to a member are labelled with that member's preferred name, which only the database can read.
async function payerLabels(client: SupabaseClient): Promise<Payer[]> {
  const { data, error } = await client.rpc('home_bills_payers_view');
  if (error) throw new BillsError(error.message, error.code);
  return (data ?? []) as Payer[];
}

export async function loadBills(client: SupabaseClient): Promise<Snapshot> {
  const { data, error } = await client.rpc('household_is_member');
  if (error) throw new BillsError(error.message, error.code);
  if (data !== true) throw new BillsError('Household approval required', 'unapproved');
  const [bills, payers, categories] = await Promise.all([
    list<Bill>(client, billsTable,
      'id,name,amount_pence,category_id,payer_id,payment_day,payment_month,reminder_kind,reminder_date,renewal_month,skipped_months,plan_start,plan_end,archived_at'),
    payerLabels(client),
    list<Category>(client, categoriesTable, 'id,name'),
  ]);
  const byName = (a: Category, b: Category) => a.name.localeCompare(b.name, 'en-GB');
  return { bills, payers: payers.sort(byName), categories: categories.sort(byName) };
}

export async function addPayer(client: SupabaseClient, name: string): Promise<Payer> {
  const { data, error } = await client.from(payersTable).insert({ name }).select('id,name').single<Payer>();
  if (error) throw new BillsError(error.message, error.code);
  return data;
}

export async function saveBill(client: SupabaseClient, id: string | null, details: BillDetails) {
  const table = client.from(billsTable);
  const operation = id === null ? table.insert(details) : table.update(details).eq('id', id);
  const { data, error } = await operation.select('id').maybeSingle<{ id: string }>();
  if (error) throw new BillsError(error.message, error.code);
  if (!data) throw new BillsError('No bill was saved', 'missing');
}

export async function removeBill(client: SupabaseClient, id: string) {
  const { data, error } = await client.from(billsTable).delete().eq('id', id).select('id').maybeSingle();
  if (error) throw new BillsError(error.message, error.code);
  if (!data) throw new BillsError('No bill was removed', 'missing');
}

export async function archiveBill(client: SupabaseClient, id: string, archive: boolean) {
  const { data, error } = await client.from(billsTable).update({ archived_at: archive ? new Date().toISOString() : null })
    .eq('id', id).select('id').maybeSingle();
  if (error) throw new BillsError(error.message, error.code);
  if (!data) throw new BillsError('No bill archive status was changed', 'missing');
}

export async function changeCategory(client: SupabaseClient, id: string | null, name: string | null) {
  const table = client.from(categoriesTable);
  const operation = id === null ? table.insert({ name }) :
    name === null ? table.delete().eq('id', id) : table.update({ name }).eq('id', id);
  const { data, error } = await operation.select('id').maybeSingle<{ id: string }>();
  if (error) throw new BillsError(error.message, error.code);
  if (!data) throw new BillsError('No category was changed', 'missing');
  return data.id;
}
