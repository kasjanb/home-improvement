// Everything is stored per origin, so Home Hub can pick up what the separate apps saved on this device.
export const authKey = 'home-hub-auth';
export const themeKey = 'home-hub:theme';
const accountKey = 'home-hub:last-account';
const returnKey = 'home-hub:return';
const legacyAuth = ['todo-auth', 'shopping-list-pal-auth'];
const legacyThemes = ['todo:theme', 'shopping-list-pal:theme'];
const legacyAccounts = ['todo:last-account', 'shopping-list-pal:last-account'];

function expiry(raw: string | null) {
  try {
    return raw ? Number(JSON.parse(raw)?.expires_at) || 0 : -1;
  } catch {
    return -1;
  }
}

/** Moves a sign-in and theme from the separate apps into Home Hub, once. */
export function adoptLegacyStorage() {
  try {
    if (!localStorage.getItem(authKey)) {
      const newest = legacyAuth.map(key => localStorage.getItem(key))
        .reduce<string | null>((best, raw) => expiry(raw) > expiry(best) ? raw : best, null);
      if (newest) localStorage.setItem(authKey, newest);
    }
    // Leaving the old sessions behind would sign people back in after they sign out of Home Hub.
    for (const key of legacyAuth) localStorage.removeItem(key);
    if (!localStorage.getItem(themeKey)) {
      const theme = legacyThemes.map(key => localStorage.getItem(key)).find(Boolean);
      if (theme) localStorage.setItem(themeKey, theme);
    }
  } catch (error) {
    console.error('Adopting saved app data failed', error);
  }
}

/** The last account confirmed as an approved household member on this device. */
export function approvedAccount() {
  try {
    return localStorage.getItem(accountKey) ?? legacyAccounts.map(key => localStorage.getItem(key)).find(Boolean) ?? null;
  } catch (error) {
    console.error('Reading the saved account failed', error);
    return null;
  }
}

export function rememberApproved(user: string) {
  try {
    localStorage.setItem(accountKey, user);
  } catch (error) {
    console.error('Saving the approved account failed', error);
  }
}

export function forgetApproved(user: string) {
  try {
    for (const key of [accountKey, ...legacyAccounts]) if (localStorage.getItem(key) === user) localStorage.removeItem(key);
  } catch (error) {
    console.error('Clearing the saved account failed', error);
  }
}

/** Keeps the module someone was heading to across the Google sign-in round trip. */
export function saveReturnRoute() {
  try {
    if (location.hash) sessionStorage.setItem(returnKey, location.hash);
    else sessionStorage.removeItem(returnKey);
  } catch (error) {
    console.error('Saving the sign-in return route failed', error);
  }
}

export function restoreReturnRoute() {
  try {
    const route = sessionStorage.getItem(returnKey);
    sessionStorage.removeItem(returnKey);
    const params = new URLSearchParams(location.search);
    if (route && !location.hash && (params.has('code') || params.has('error'))) {
      history.replaceState(history.state, '', location.pathname + location.search + route);
    }
  } catch (error) {
    console.error('Restoring the sign-in return route failed', error);
  }
}
