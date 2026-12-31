import { isContact, type Contact } from './model';

const cacheKey = (user: string) => `contacts-trades:directory:${user}`;

export function readOffline(user: string): Contact[] | null {
  const raw = localStorage.getItem(cacheKey(user));
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || !value.every(isContact)) throw new Error('Invalid offline contact directory');
  return value;
}

export function saveOffline(user: string, contacts: Contact[]) {
  localStorage.setItem(cacheKey(user), JSON.stringify(contacts));
}

export function forgetOffline(user: string) {
  try {
    localStorage.removeItem(cacheKey(user));
  } catch (error) {
    console.error('Clearing saved Contacts & Trades data failed', error);
  }
}
