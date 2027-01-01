import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { DateDetails, DateNote, ImportantDate, NoteDetails } from './model';
import { isBankHolidayRegion, type BankHolidayRegion } from './regions';

const table = 'important_dates';
const notesTable = 'important_date_notes';
const pageSize = 500;

export class DatesError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export interface DatesData {
  dates: ImportantDate[];
  /** The caller's own notes and the household's shared notes; the database hides everyone else's private notes. */
  notes: DateNote[];
  region: BankHolidayRegion | null;
  names: Map<string, string>;
}

async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await page(offset, offset + pageSize - 1);
    if (error) throw new DatesError(error.message, error.code);
    rows.push(...data!);
    if (data!.length < pageSize) return rows;
  }
}

export async function loadDates(client: SupabaseClient): Promise<DatesData> {
  const { data: approved, error: approvalError } = await client.rpc('household_is_member');
  if (approvalError) throw new DatesError(approvalError.message, approvalError.code);
  if (approved !== true) throw new DatesError('Household approval required', 'unapproved');
  const [dates, notes, settings, context] = await Promise.all([
    all<ImportantDate>((from, to) => client.from(table).select('id,label,kind,month,day,original_year')
      .order('id').range(from, to).returns<ImportantDate[]>()),
    all<DateNote>((from, to) => client.from(notesTable).select('id,date_id,author_id,notes,gift_ideas,shared')
      .order('id').range(from, to).returns<DateNote[]>()),
    client.from('important_dates_settings').select('bank_holiday_region').returns<{ bank_holiday_region: string | null }[]>(),
    client.rpc('household_context'),
  ]);
  if (settings.error) throw new DatesError(settings.error.message, settings.error.code);
  if (context.error) throw new DatesError(context.error.message, context.error.code);
  const region = settings.data[0]?.bank_holiday_region;
  const members = (context.data as { members?: { id: string; display_name: string }[] } | null)?.members ?? [];
  return {
    dates, notes, region: isBankHolidayRegion(region) ? region : null,
    names: new Map(members.map(member => [member.id, member.display_name])),
  };
}

export async function saveDate(client: SupabaseClient, id: string | null, details: DateDetails): Promise<string> {
  const dates = client.from(table);
  const operation = id === null ? dates.insert(details) : dates.update(details).eq('id', id);
  const { data, error } = await operation.select('id').maybeSingle();
  if (error) throw new DatesError(error.message, error.code);
  if (!data) throw new DatesError('No date was saved', 'missing');
  return data.id as string;
}

/** Saves or clears the caller's own note on a date. */
export async function saveNote(client: SupabaseClient, dateId: string, author: string, note: NoteDetails) {
  const notes = client.from(notesTable);
  const { error } = note.notes.trim() || note.gift_ideas.trim()
    ? await notes.upsert({ date_id: dateId, author_id: author, ...note }, { onConflict: 'date_id,author_id' })
    : await notes.delete().eq('date_id', dateId).eq('author_id', author);
  if (error) throw new DatesError(error.message, error.code);
}

export async function removeDate(client: SupabaseClient, id: string) {
  const { data, error } = await client.from(table).delete().eq('id', id).select('id').maybeSingle();
  if (error) throw new DatesError(error.message, error.code);
  if (!data) throw new DatesError('No date was removed', 'missing');
}
