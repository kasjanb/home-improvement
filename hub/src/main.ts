import { createHouseholdClient, observeHouseholdAccount, readGoogleRedirectError, signInWithGoogle } from '@home-improvement/shared/auth';
import { setupDisplay } from '@home-improvement/shared/display';
import { svgIcon } from '@home-improvement/shared/icons';
import type { ModuleDefinition, ModuleImplementation, MountedModule } from '@home-improvement/shared/module';
import { modules } from './modules';
import {
  adoptLegacyStorage, approvedAccount, authKey, forgetApproved, rememberApproved, restoreReturnRoute, saveReturnRoute, themeKey,
} from './storage';
import { hubIcon, renderFrame } from './view';
import '@home-improvement/shared/styles.css';
import './style.css';

type Phase = 'setup' | 'starting' | 'signed-out' | 'checking' | 'check-failed' | 'denied' | 'ready';

adoptLegacyStorage();
restoreReturnRoute();
const client = createHouseholdClient(authKey);
const root = document.querySelector<HTMLElement>('#app')!;
renderFrame(root, modules);
setupDisplay(themeKey);

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const menu = el<HTMLDialogElement>('hub-menu');
const container = el('hub-module');

let phase: Phase = client ? 'starting' : 'setup';
let account: { id: string; confirmed: boolean } | null = null;
let verified: string | null = null;
let active: { id: string; instance: MountedModule } | null = null;
let mounting = 0;
let checks = 0;
let authError = readGoogleRedirectError();
let email = '';

function showAccount() {
  el('hub-account-name').textContent = email ? `Signed in as ${email}` : 'Signed in with Google';
}

function currentModule(): ModuleDefinition | null {
  const id = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return modules.find(module => module.id === id) ?? null;
}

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

function update() {
  const module = currentModule();
  el('hub-eyebrow').textContent = module?.eyebrow ?? 'YOUR HOUSEHOLD';
  el('hub-title').textContent = module?.name ?? 'Home Hub';
  el('hub-brand').innerHTML = svgIcon(module?.icon ?? hubIcon, 23);
  document.title = module ? `${module.name} · Home Hub` : 'Home Hub';
  for (const link of menu.querySelectorAll<HTMLAnchorElement>('a[data-route]')) {
    if (link.dataset.route === (module?.id ?? '')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const signedIn = !!account;
  el('hub-account').hidden = !signedIn;
  for (const link of menu.querySelectorAll<HTMLElement>('[data-module-link]')) link.hidden = phase !== 'ready';

  el('hub-gate').hidden = true;
  if (phase !== 'ready') {
    unmountModule();
    el('hub-home').hidden = true;
    if (phase === 'setup') gate('This deployment still needs its Supabase project URL and publishable client key.');
    else if (phase === 'starting') gate('Opening Home Hub…');
    else if (phase === 'signed-out') gate('Sign in with an approved Google account to open your household modules.', { signIn: true });
    else if (phase === 'checking') gate('Checking your household access…');
    else if (phase === 'check-failed') gate('Couldn’t check your household access. Reconnect and retry.', { retry: true, signOut: true });
    else gate('This Google account hasn’t been approved for the household. Ask the owner to add it, then retry.', { retry: true, signOut: true });
    return;
  }
  el('hub-home').hidden = !!module;
  if (!module) unmountModule();
  else if (active?.id !== module.id) void mountModule(module);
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

async function forgetUser(user: string) {
  forgetApproved(user);
  for (const implementation of await implementations()) implementation.forgetOffline(user);
}

async function checkApproval(user: string) {
  if (!client) return;
  const check = ++checks;
  const { data, error } = await client.rpc('household_is_member');
  if (check !== checks || account?.id !== user) return;
  if (error) {
    console.error('Checking household access failed', error);
    // Without the shared approvals function each module still checks access itself.
    if (error.code === 'PGRST202') phase = 'ready';
    else if (phase !== 'ready') phase = 'check-failed';
  } else if (data === true) {
    verified = user;
    rememberApproved(user);
    phase = 'ready';
  } else {
    forgetApproved(user);
    phase = 'denied';
  }
  update();
}

function onAccount(id: string | null, confirmed: boolean) {
  const previous = account?.id ?? null;
  if (id !== previous) {
    unmountModule();
    verified = null;
    if (previous) void forgetUser(previous);
  }
  if (!id) {
    account = null;
    phase = 'signed-out';
    update();
    return;
  }
  const wasConfirmed = id === previous && !!account?.confirmed;
  account = { id, confirmed };
  showAccount();
  if (confirmed) authError = '';
  // A cached account is only offered offline, and only after it was approved on this device.
  if (!confirmed || approvedAccount() === id) phase = 'ready';
  else if (phase !== 'ready') phase = 'checking';
  update();
  if (confirmed && !wasConfirmed) active?.instance.authenticate();
  if (confirmed && verified !== id) void checkApproval(id);
}

window.addEventListener('hashchange', () => {
  if (menu.open) menu.close();
  update();
});
button('hub-menu-open').onclick = () => menu.showModal();
button('hub-menu-close').onclick = () => menu.close();
menu.addEventListener('click', event => {
  if (event.target === menu) menu.close();
  else if ((event.target as Element).closest('a[href]')) menu.close();
});
button('hub-retry').onclick = () => {
  if (account?.confirmed) {
    phase = 'checking';
    update();
    void checkApproval(account.id);
  }
};

if (client) {
  const db = client;
  const session = observeHouseholdAccount(db, onAccount, approvedAccount);
  db.auth.onAuthStateChange((_event, current) => {
    email = current?.user.email ?? '';
    showAccount();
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
    const pending = (await implementations()).reduce((total, implementation) => total + implementation.pendingOffline(user), 0);
    if (pending && !window.confirm(`Sign out and discard ${pending === 1 ? 'a change that hasn’t' : `${pending} changes that haven’t`} synced?`)) return;
    const problem = el('hub-signout-error');
    problem.hidden = true;
    const { error } = await db.auth.signOut({ scope: 'local' });
    if (error) {
      console.error('Sign-out returned an error', error);
      if (session.signedIn()) {
        problem.textContent = 'Couldn’t sign out. Please try again.';
        problem.hidden = false;
        return;
      }
      authError = 'Signed out on this device. The server couldn’t be reached.';
      onAccount(null, false);
    }
    if (menu.open) menu.close();
  };
  button('hub-signout').onclick = button('hub-gate-signout').onclick = () => void signOut();
}

update();
