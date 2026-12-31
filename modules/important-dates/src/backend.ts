import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { DateDetails, ImportantDate } from './model';

const table = 'important_dates';
const pageSize = 500;

export class DatesError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export async function loadDates(client: SupabaseClient): Promise<ImportantDate[]> {
  const { data: approved, error: approvalError } = await client.rpc('household_is_member');
  if (approvalError) throw new DatesError(approvalError.message, approvalError.code);
  if (approved !== true) throw new DatesError('Household approval required', 'unapproved');
  const rows: ImportantDate[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from(table).select('id,label,kind,month,day,original_year')
      .order('id').range(offset, offset + pageSize - 1).returns<ImportantDate[]>();
    if (error) throw new DatesError(error.message, error.code);
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

export async function saveDate(client: SupabaseClient, id: string | null, details: DateDetails) {
  const dates = client.from(table);
  const operation = id === null ? dates.insert(details) : dates.update(details).eq('id', id);
  const { data, error } = await operation.select('id').maybeSingle();
  if (error) throw new DatesError(error.message, error.code);
  if (!data) throw new DatesError('No date was saved', 'missing');
}

export async function removeDate(client: SupabaseClient, id: string) {
  const { data, error } = await client.from(table).delete().eq('id', id).select('id').maybeSingle();
  if (error) throw new DatesError(error.message, error.code);
  if (!data) throw new DatesError('No date was removed', 'missing');
}
