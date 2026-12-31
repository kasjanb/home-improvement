import type { SupabaseClient } from '@home-improvement/shared/auth';

type Session = NonNullable<Awaited<ReturnType<SupabaseClient['auth']['getSession']>>['data']['session']>;
export type Access =
  | { phase: 'signed-out' | 'check-failed' | 'expiring' | 'expired' }
  | { phase: 'denied' | 'ready'; user: Session['user']; online: boolean };

const approvalKey = 'home-hub:session-approval';
const limit = 8 * 60 * 60 * 1000;

function sessionId(session: Session | null): string | null {
  try {
    const claims = session?.access_token.split('.')[1];
    if (!claims) return null;
    const id = JSON.parse(atob(claims.replace(/-/g, '+').replace(/_/g, '/'))).session_id;
    return typeof id === 'string' && id ? id : null;
  } catch (error) {
    console.error('Reading the sign-in session ID failed', error);
    return null;
  }
}

export function watchSession(client: SupabaseClient, authKey: string, onAccess: (access: Access) => void) {
  let key: string | null = null;
  let deadline = 0;
  let approved = false;
  let timer: number;
  let checking = false;
  let again = false;
  let revision = 0;
  let expired = false;
  let observedId: string | null | undefined;

  function cachedSession(): Session | null {
    try {
      return JSON.parse(localStorage.getItem(authKey) ?? 'null');
    } catch (error) {
      console.error('Reading the saved sign-in failed', error);
      return null;
    }
  }

  function readDeadline(id: string) {
    try {
      const saved = JSON.parse(localStorage.getItem(approvalKey) ?? 'null');
      return saved?.id === id && typeof saved.deadline === 'number' && Number.isFinite(saved.deadline) ? saved.deadline : 0;
    } catch (error) {
      console.error('Reading the saved session deadline failed', error);
      return 0;
    }
  }

  function cacheApproval(id: string, until: number) {
    try {
      localStorage.setItem(approvalKey, JSON.stringify({ id, deadline: until }));
    } catch (error) {
      console.error('Saving the session deadline failed', error);
    }
  }

  function clearApproval(id: string | null) {
    try {
      if (id && readDeadline(id)) localStorage.removeItem(approvalKey);
    } catch (error) {
      console.error('Clearing the saved session deadline failed', error);
    }
  }

  async function expire(session: Session, id: string | null) {
    expired = true;
    onAccess({ phase: 'expiring' });
    if (!navigator.onLine) return;
    // Keep the locked session until the server acknowledges revocation so reconnect can retry it.
    const { error } = await client.auth.admin.signOut(session.access_token, 'local');
    if (error && !['session_not_found', 'user_not_found'].includes(error.code ?? '')) {
      console.error('Revoking the expired sign-in failed', error);
      return;
    }
    if (sessionId(cachedSession()) !== id) return;
    clearApproval(id);
    // The server session is already gone; clear Supabase's local state and notify other tabs.
    const { error: cleanupError } = await client.auth.signOut({ scope: 'local' });
    if (cleanupError) console.error('Clearing the expired sign-in failed', cleanupError);
    onAccess({ phase: 'expired' });
  }

  function schedule() {
    window.clearTimeout(timer);
    if (!expired && deadline) timer = window.setTimeout(recheck, Math.max(0, deadline - Date.now()));
  }

  async function check() {
    const started = revision;
    const online = navigator.onLine;
    const result = online ? await client.auth.getSession() : null;
    const session = result?.data.session ?? (!online || result?.error ? cachedSession() : null);
    if (started !== revision) return;
    const id = sessionId(session);
    if (id !== key) {
      if (!id) clearApproval(key);
      key = id;
      deadline = id ? readDeadline(id) : 0;
      approved = !!deadline;
      if (id) expired = false;
    }
    if (!session) {
      onAccess({ phase: expired ? 'expired' : 'signed-out' });
      return;
    }
    if (!online) {
      if (expired || (deadline && deadline <= Date.now())) await expire(session, id);
      else onAccess(approved ? { phase: 'ready', user: session.user, online: false } : { phase: 'check-failed' });
      return;
    }
    if (result?.error) {
      console.error('Reading the household sign-in failed', result.error);
      onAccess({ phase: 'check-failed' });
      return;
    }

    const requested = Date.now();
    const { data, error } = await client.rpc('household_session');
    if (started !== revision) return;
    if (error) {
      console.error('Checking the household sign-in failed', error);
      onAccess({ phase: 'check-failed' });
    } else if (data?.remaining_ms === null && data.member === false) {
      approved = false;
      deadline = 0;
      clearApproval(id);
      const { error: cleanupError } = await client.auth.signOut({ scope: 'local' });
      if (cleanupError) console.error('Clearing the ended sign-in failed', cleanupError);
      onAccess({ phase: 'signed-out' });
    } else if (!id || typeof data?.remaining_ms !== 'number' || !Number.isFinite(data.remaining_ms) ||
      typeof data.member !== 'boolean') {
      console.error('Supabase returned an invalid household session status');
      onAccess({ phase: 'check-failed' });
    } else {
      deadline = requested + Math.min(limit, data.remaining_ms);
      if (deadline <= Date.now()) await expire(session, id);
      else if (data.member) {
        expired = false;
        approved = true;
        cacheApproval(id, deadline);
        onAccess({ phase: 'ready', user: session.user, online: true });
      } else {
        expired = false;
        approved = false;
        clearApproval(id);
        onAccess({ phase: 'denied', user: session.user, online: true });
      }
    }
  }

  function recheck() {
    if (deadline && deadline <= Date.now()) {
      expired = true;
      onAccess({ phase: 'expiring' });
    }
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    void check().catch(error => {
      console.error('Rechecking the household sign-in failed', error);
      onAccess({ phase: expired ? 'expiring' : 'check-failed' });
    }).finally(() => {
      checking = false;
      if (again) {
        again = false;
        recheck();
      } else schedule();
    });
  }

  client.auth.onAuthStateChange((event, session) => {
    if (event !== 'INITIAL_SESSION' && event !== 'SIGNED_OUT' && event !== 'SIGNED_IN') return;
    const id = sessionId(session);
    if (id === observedId && event !== 'SIGNED_OUT') return;
    observedId = id;
    revision++;
    // Let the auth notification finish before calling back into the client.
    window.setTimeout(recheck, 0);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') recheck();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) recheck(); });
  window.addEventListener('online', recheck);
  return { recheck };
}
