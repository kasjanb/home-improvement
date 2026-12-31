import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';

export function createHouseholdClient(storageKey: string) {
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = import.meta.env;
  return url && key ? createClient(url, key, { auth: { flowType: 'pkce', storageKey } }) : null;
}

export function signInWithGoogle(client: SupabaseClient) {
  return client.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${location.origin}${location.pathname}`, queryParams: { prompt: 'select_account' } },
  });
}

export function readGoogleRedirectError() {
  const query = new URL(location.href);
  const inQuery = query.searchParams.has('error');
  if (!inQuery && !new URLSearchParams(query.hash.slice(1)).has('error')) return '';
  // An error in the query leaves the hash route intact; an error in the hash replaces it.
  history.replaceState(null, '', query.pathname + (inQuery ? query.hash : ''));
  return 'Google sign-in wasn’t completed. Check your account and try again.';
}

export function observeHouseholdAccount(
  client: SupabaseClient,
  onAccount: (user: string | null, confirmed: boolean) => void,
  offlineAccount?: () => string | null,
) {
  let sessionUser: string | null = null;
  let restoringOfflineAccount = false;
  client.auth.onAuthStateChange((event, session) => {
    const id = session?.user.id ?? null;
    sessionUser = id;
    // Supabase auth subscribers must return before application code makes further auth requests.
    setTimeout(() => {
      if (id !== sessionUser) return;
      const cached = !id && event === 'INITIAL_SESSION' && !navigator.onLine ? offlineAccount?.() ?? null : null;
      restoringOfflineAccount = !!cached;
      onAccount(id ?? cached, !!id);
    }, 0);
  });
  window.addEventListener('online', async () => {
    if (!restoringOfflineAccount || sessionUser) return;
    const { data: { session }, error } = await client.auth.getSession();
    if (error) console.error('Restoring the household session failed', error);
    if (!restoringOfflineAccount || sessionUser) return;
    if (session) {
      sessionUser = session.user.id;
      restoringOfflineAccount = false;
      onAccount(sessionUser, true);
    } else if (error?.name !== 'AuthRetryableFetchError') {
      restoringOfflineAccount = false;
      onAccount(null, false);
    }
  });
  return { signedIn: () => !!sessionUser };
}

export function approvalGate(member: boolean, resource: string) {
  return member ? null : {
    message: `This Google account hasn’t been approved for ${resource}. Ask the owner to add it, then retry.`,
    signOut: true,
    retry: true,
  };
}
