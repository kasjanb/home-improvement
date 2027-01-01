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

export function approvalGate(member: boolean, resource: string) {
  return member ? null : {
    message: `This Google account hasn’t been approved for ${resource}. Ask your household owner for an invite link and open it in Home Hub.`,
    signOut: true,
    retry: true,
  };
}
