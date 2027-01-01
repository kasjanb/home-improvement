import { createHouseholdClient, readGoogleRedirectError, signInWithGoogle } from '@home-improvement/shared/auth';
import { initDisplayTheme } from '@home-improvement/shared/display';
import { svgIcon } from '@home-improvement/shared/icons';
import type { ModuleDefinition, ModuleImplementation, MountedModule } from '@home-improvement/shared/module';
import { renderAdmin } from './admin';
import { bindInvitePaste, renderJoin, renderSettings } from './household-settings';
import { rpc, type HouseholdContext } from './households';
import { modules } from './modules';
import { watchSession, type Access } from './session';
import { adoptLegacyStorage, authKey, householdKey, restoreReturnRoute, saveReturnRoute, themeKey } from './storage';
import { setupUpdates } from './updates';
import { hubIcon, renderFrame } from './view';
import '@home-improvement/shared/styles.css';
import './style.css';

type Phase = 'setup' | 'starting' | Access['phase'];

adoptLegacyStorage();
restoreReturnRoute();
const client = createHouseholdClient(authKey);
const root = document.querySelector<HTMLElement>('#app')!;
renderFrame(root, modules);
initDisplayTheme(themeKey);

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const menu = el<HTMLDialogElement>('hub-menu');
const container = el('hub-module');
const households = el('hub-households');
const pasteForm = el<HTMLFormElement>('hub-invite-paste');
bindInvitePaste(pasteForm);

let phase: Phase = client ? 'starting' : 'setup';
let account: { id: string; confirmed: boolean } | null = null;
let householdContext: HouseholdContext | null = null;
let renderedScreen = '';
let accessRevision = 0;
let reconnecting = false;
let recheck = () => {};
let active: { id: string; instance: MountedModule } | null = null;
let mounting = 0;
let authError = readGoogleRedirectError();

const routeParts = () => location.hash.replace(/^#\/?/, '').split(/[/?]/);
const currentModule = (): ModuleDefinition | null => modules.find(module => module.id === routeParts()[0]) ?? null;
const screenKey = (route: string, context: HouseholdContext) => JSON.stringify([
  location.hash, context.me.id, context.household?.id, context.status, context.platformAdmin,
  route !== 'admin' && context.invitesEnabled,
  route === 'settings' && [context.household?.name, context.me, context.role, context.members],
]);

const updates = setupUpdates(() => !currentModule());

function unmountModule() {
  mounting++;
  active?.instance.unmount();
  active = null;
  container.replaceChildren();
  el('hub-loading').hidden = true;
}

function gate(message: string, actions: { signIn?: boolean; retry?: boolean; signOut?: boolean } = {}) {
  el('hub-gate').hidden = false;
  el('hub-gate-message').textContent = message;
  button('hub-signin').hidden = !actions.signIn;
  button('hub-retry').hidden = !actions.retry;
  button('hub-gate-signout').hidden = !actions.signOut;
  el('hub-gate-error').textContent = authError;
  el('hub-gate-error').hidden = !authError;
}

function lockAccess(goHome = false) {
  accessRevision++;
  phase = 'starting';
  householdContext = null;
  if (goHome) history.replaceState(null, '', '#/');
  update();
}

function recheckAccess(goHome = false) {
  lockAccess(goHome);
  recheck();
}

function update() {
  const module = currentModule();
  const [route, section] = routeParts();
  const title = module?.name ?? (route === 'join' ? 'Join Home Hub' : route === 'settings' ? 'Settings' : route === 'admin' ? 'Admin' : null);
  el('hub-eyebrow').textContent = module?.eyebrow ?? (route === 'admin' ? 'PLATFORM' : 'YOUR HOUSEHOLD');
  el('hub-title').textContent = title ?? 'Home Hub';
  el('hub-brand').innerHTML = svgIcon(module?.icon ?? hubIcon, 23);
  document.title = title ? `${title} · Home Hub` : 'Home Hub';
  for (const link of menu.querySelectorAll<HTMLAnchorElement>('a[data-route]')) {
    if (link.dataset.route === (title ? route : '')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const signedIn = !!account;
  el('hub-account').hidden = !signedIn;
  for (const link of menu.querySelectorAll<HTMLElement>('[data-module-link]')) link.hidden = phase !== 'ready';
  el('hub-admin-link').hidden = !householdContext?.platformAdmin;

  el('hub-gate').hidden = true;
  if (!pasteForm.hidden && (route === 'join' || phase !== 'denied')) {
    pasteForm.reset();
    pasteForm.querySelector<HTMLElement>('[role=alert]')!.hidden = true;
  }
  pasteForm.hidden = true;
  const managesHousehold = route === 'join' || route === 'settings' || route === 'admin';
  if (managesHousehold) {
    unmountModule();
    el('hub-home').hidden = true;
    if (client && householdContext && (route !== 'admin' || householdContext.platformAdmin)) {
      households.hidden = false;
      const key = screenKey(route, householdContext);
      if (renderedScreen !== key) {
        renderedScreen = key;
        const user = householdContext.me.id;
        const routeAtStart = location.hash;
        const membershipChanged = () => {
          if (account?.id === user) recheckAccess(location.hash === routeAtStart);
        };
        if (route === 'join') renderJoin(households, client, householdContext, membershipChanged);
        else if (route === 'settings') renderSettings(households, client, householdContext, membershipChanged, context => {
          if (householdContext?.me.id !== user || householdContext.household?.id !== context.household?.id) return;
          householdContext = context;
          if (location.hash === routeAtStart) renderedScreen = screenKey(route, context);
        });
        else renderAdmin(households, client, householdContext, section, () => {
          if (account?.id === user) recheck();
        });
      }
      return;
    }
    if (route === 'settings') {
      // The Display section works offline and signed out; only household management needs an account.
      households.hidden = false;
      const key = 'settings:offline';
      if (renderedScreen !== key) {
        renderedScreen = key;
        renderSettings(households, client, null, () => {}, () => {});
      }
      return;
    }
  }
  if (renderedScreen) {
    households.replaceChildren();
    households.hidden = true;
    renderedScreen = '';
  }
  if (route === 'admin' && householdContext) {
    gate('This page is only available to the platform admin.');
    return;
  }
  if (managesHousehold && phase === 'ready') {
    gate('Reconnect to manage your household.', { retry: true });
    return;
  }
  if (phase !== 'ready') {
    unmountModule();
    el('hub-home').hidden = true;
    if (phase === 'setup') gate('This deployment still needs its Supabase project URL and publishable client key.');
    else if (phase === 'starting') gate('Opening Home Hub…');
    else if (phase === 'signed-out') gate(route === 'join' ? 'Sign in with Google to check this invite link.'
      : 'Sign in with Google to open Home Hub. If you have an invite, open its link to get started.', { signIn: true });
    else if (phase === 'expired') gate('Your eight-hour session ended. Sign in with Google again to continue.', { signIn: true });
    else if (phase === 'expiring') gate('Your eight-hour session ended. Reconnect or retry to finish signing out.', { retry: true });
    else if (phase === 'check-failed') gate('Couldn’t verify your sign-in and household access. Reconnect and retry.', { retry: true, signOut: signedIn });
    else if (householdContext?.status === 'disabled') gate('Your household is disabled. Contact the platform admin.', { retry: true, signOut: true });
    else {
      gate('This Google account hasn’t been approved for the household. Ask your household owner for an invite link.', { retry: true, signOut: true });
      pasteForm.hidden = false;
    }
    return;
  }
  el('hub-home').hidden = !!module;
  if (!module) unmountModule();
  else if (active?.id !== module.id) {
    if (reconnecting) {
      unmountModule();
      el('hub-loading').textContent = 'Checking household access…';
      el('hub-loading').hidden = false;
    } else void mountModule(module);
  }
}

async function mountModule(module: ModuleDefinition) {
  unmountModule();
  const token = mounting;
  const loading = el('hub-loading');
  loading.textContent = `Opening ${module.name}…`;
  loading.hidden = false;
  let implementation: ModuleImplementation;
  try {
    implementation = await module.load();
  } catch (error) {
    console.error(`Loading ${module.name} failed`, error);
    if (token === mounting) loading.textContent = `Couldn’t open ${module.name}. Reconnect, then reopen it from the menu.`;
    return;
  }
  if (token !== mounting || !account || !client) return;
  loading.hidden = true;
  active = { id: module.id, instance: implementation.mount(container, { client, user: account.id, authenticated: account.confirmed }) };
}

async function implementations() {
  const loaded = await Promise.all(modules.map(module => module.load().catch(error => {
    console.error(`Loading ${module.name} failed`, error);
    return null;
  })));
  return loaded.filter((implementation): implementation is ModuleImplementation => !!implementation);
}

async function onAccess(access: Access) {
  const revision = ++accessRevision;
  const previous = account;
  let nextContext: HouseholdContext | null = null;
  let nextPhase: Phase = access.phase;
  if ('user' in access) {
    const user = access.user.id;
    if (user !== previous?.id) {
      unmountModule();
      householdContext = null;
      account = null;
      phase = 'starting';
      update();
    }
    try {
      if (access.online && client) {
        nextContext = await rpc<HouseholdContext>(client, 'household_context');
        if (revision !== accessRevision) return;
        if (nextContext.me.id !== user || (nextContext.status === 'member') !== Boolean(nextContext.household)) {
          throw new Error('Invalid household context for this account');
        }
        const next = nextContext.household?.id ?? '';
        const key = householdKey(user);
        // Pre-Hub household caches belong to the founding household.
        const previousScope = localStorage.getItem(key) ?? '00000000-0000-4000-8000-000000000001';
        if (previousScope !== next) {
          unmountModule();
          const loaded = await Promise.all(modules.map(module => module.load()));
          if (revision !== accessRevision) return;
          for (const implementation of loaded) implementation.forgetOffline(user);
        }
        localStorage.setItem(key, next);
        nextPhase = nextContext.status === 'member' ? 'ready' : 'denied';
      } else if (!localStorage.getItem(householdKey(user))) {
        nextPhase = 'check-failed';
      }
    } catch (error) {
      if (revision !== accessRevision) return;
      console.error('Checking household access failed', error);
      nextContext = null;
      nextPhase = 'check-failed';
    }
    account = { id: user, confirmed: access.online && nextPhase !== 'check-failed' };
    const email = access.user.email;
    el('hub-account-name').textContent = email ? `Signed in as ${email}` : 'Signed in with Google';
    authError = '';
  } else if (access.phase !== 'check-failed') {
    account = null;
  }
  if (account?.id !== previous?.id) unmountModule();
  householdContext = nextContext;
  reconnecting = false;
  phase = nextPhase;
  update();
  if (account?.confirmed && !previous?.confirmed) active?.instance.authenticate();
}

window.addEventListener('hashchange', () => {
  if (menu.open) menu.close();
  update();
  updates.routeChanged();
});
button('hub-menu-open').onclick = () => menu.showModal();
button('hub-menu-close').onclick = () => menu.close();
menu.addEventListener('click', event => {
  if (event.target === menu) menu.close();
  else if ((event.target as Element).closest('a[href]')) menu.close();
});
if (client) {
  const db = client;
  const session = watchSession(db, authKey, access => void onAccess(access));
  recheck = session.recheck;
  button('hub-retry').onclick = recheck;
  // Stop queued writes before module reconnect listeners run. Keep state in modules without queued work.
  window.addEventListener('online', () => {
    if (phase !== 'ready' && phase !== 'denied') return;
    reconnecting = true;
    if (!active || active.instance.pending()) lockAccess();
  }, { capture: true });
  window.addEventListener('offline', () => {
    accessRevision++;
    reconnecting = false;
    householdContext = null;
    update();
  });
  window.addEventListener('storage', event => {
    if (account && event.key === householdKey(account.id)) recheckAccess();
  });

  button('hub-signin').onclick = async () => {
    if (!navigator.onLine) {
      authError = 'Reconnect to sign in.';
      update();
      return;
    }
    const signin = button('hub-signin');
    signin.disabled = true;
    saveReturnRoute();
    const { error } = await signInWithGoogle(db);
    if (error) {
      console.error('Starting Google sign-in failed', error);
      authError = 'Couldn’t start Google sign-in. Please try again.';
      update();
    }
    signin.disabled = false;
  };

  const signOut = async () => {
    const user = account?.id;
    if (!user) return;
    const loaded = await implementations();
    const pending = loaded.reduce((total, implementation) => total + implementation.pendingOffline(user), 0);
    if (pending && !window.confirm(`Sign out and discard ${pending === 1 ? 'a change that hasn’t' : `${pending} changes that haven’t`} synced?`)) return;
    const problem = el('hub-signout-error');
    problem.hidden = true;
    const { error } = await db.auth.signOut({ scope: 'local' });
    if (error) {
      console.error('Sign-out returned an error', error);
      if ((await db.auth.getSession()).data.session) {
        problem.textContent = 'Couldn’t sign out. Please try again.';
        problem.hidden = false;
        return;
      }
      authError = 'Signed out on this device. The server couldn’t be reached.';
      onAccess({ phase: 'signed-out' });
    }
    for (const implementation of loaded) implementation.forgetOffline(user);
    if (menu.open) menu.close();
  };
  button('hub-signout').onclick = button('hub-gate-signout').onclick = () => void signOut();
}

update();
