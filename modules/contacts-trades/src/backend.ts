import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { Contact, Details } from './model';

const table = 'contacts_trades_contacts';
const columns = 'id,name,category,role,phone,email,address,website,notes';
const pageSize = 500;

export class ContactsError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export async function loadContacts(client: SupabaseClient) {
  const { data: household, error: approvalError } = await client.rpc('current_household_id');
  if (approvalError) throw new ContactsError(approvalError.message, approvalError.code);
  if (typeof household !== 'string' || !household) throw new ContactsError('Household approval required', 'unapproved');

  const contacts: Contact[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from(table).select(columns).order('id')
      .range(offset, offset + pageSize - 1).returns<Contact[]>();
    if (error) throw new ContactsError(error.message, error.code);
    contacts.push(...data);
    if (data.length < pageSize) return { household, contacts };
  }
}

export async function saveContact(client: SupabaseClient, id: string | null, details: Details) {
  const query = client.from(table);
  const operation = id === null ? query.insert(details) : query.update(details).eq('id', id);
  const { data, error } = await operation.select('id').maybeSingle();
  if (error) throw new ContactsError(error.message, error.code);
  if (!data) throw new ContactsError('No contact was saved', 'missing');
}

export async function removeContact(client: SupabaseClient, id: string) {
  const { data, error } = await client.from(table).delete().eq('id', id).select('id').maybeSingle();
  if (error) throw new ContactsError(error.message, error.code);
  if (!data) throw new ContactsError('No contact was removed', 'missing');
}
