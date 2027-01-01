import { isContact, type Contact } from './model';

// Each household's directory is saved under its own key. The pointer records which household this user's saved
// directory belongs to, so it can be read offline before the household is confirmed.
const legacyKey = (user: string) => `contacts-trades:directory:${user}`;
const directoryKey = (user: string, household: string) => `${legacyKey(user)}:${household}`;
const householdKey = (user: string) => `contacts-trades:household:${user}`;

export function readOffline(user: string): Contact[] | null {
  const household = localStorage.getItem(householdKey(user));
  // Saved before households existed; it can only be "Our home", and the next load moves it.
  const raw = localStorage.getItem(household === null ? legacyKey(user) : directoryKey(user, household));
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || !value.every(isContact)) throw new Error('Invalid offline contact directory');
  return value;
}

export function saveOffline(user: string, household: string, contacts: Contact[]) {
  const previous = localStorage.getItem(householdKey(user));
  if (previous !== null && previous !== household) localStorage.removeItem(directoryKey(user, previous));
  localStorage.removeItem(legacyKey(user));
  localStorage.setItem(directoryKey(user, household), JSON.stringify(contacts));
  localStorage.setItem(householdKey(user), household);
}

export function forgetOffline(user: string) {
  try {
    const prefix = `${legacyKey(user)}:`;
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .filter((key): key is string => key !== null && key.startsWith(prefix));
    for (const key of [...keys, legacyKey(user), householdKey(user)]) localStorage.removeItem(key);
  } catch (error) {
    console.error('Clearing saved Contacts & Trades data failed', error);
  }
}
