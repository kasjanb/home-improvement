import { displaySettings } from '@home-improvement/shared/display';
import { icon, svgIcon } from '@home-improvement/shared/icons';
import type { ModuleDefinition } from '@home-improvement/shared/module';
import { esc, field, submit } from './household-view';

export const hubIcon = '<path d="m3 11 9-7 9 7M5 9.5V20h14V9.5"/><rect x="9" y="12" width="6" height="6" rx="1"/><path d="M12 12v6M9 15h6"/>';

export function renderFrame(root: HTMLElement, modules: ModuleDefinition[]) {
  root.innerHTML = `
    <header class="masthead">
      <div class="mast-inner">
        <button id="hub-menu-open" class="menu-button" type="button" aria-label="Open menu" aria-haspopup="dialog" aria-controls="hub-menu">${icon('menu', 22)}</button>
        <div class="brand" id="hub-brand">${svgIcon(hubIcon, 23)}</div>
        <div class="mast-title"><span id="hub-eyebrow">YOUR HOUSEHOLD</span><h1 id="hub-title">Home Hub</h1></div>
      </div>
    </header>
    <dialog id="hub-menu" class="drawer" aria-labelledby="hub-menu-title">
      <div class="drawer-head">
        <div class="brand">${svgIcon(hubIcon, 21)}</div>
        <h2 id="hub-menu-title">Home Hub</h2>
        <button id="hub-menu-close" class="menu-button" type="button" aria-label="Close menu">${icon('close', 22)}</button>
      </div>
      <nav aria-label="Home Hub">
        <ul class="drawer-links">
          <li><a href="#/" data-route="">${icon('home')} Main menu</a></li>
          ${modules.map(module => `<li data-module-link><a href="#/${module.id}" data-route="${module.id}">${svgIcon(module.icon)} ${esc(module.name)}</a></li>`).join('')}
          <li id="hub-settings-link" hidden><a href="#/settings" data-route="settings">${icon('settings')} Settings</a></li>
          <li id="hub-admin-link" hidden><a href="#/admin" data-route="admin">${icon('settings')} Admin</a></li>
        </ul>
      </nav>
      ${displaySettings()}
      <div class="drawer-updates">
        <button id="hub-update-check" class="secondary" type="button" hidden>Check for updates</button>
        <p id="hub-update-status" role="status"></p>
      </div>
      <div id="hub-account" class="drawer-account" hidden>
        <p id="hub-account-name"></p>
        <button id="hub-signout" class="secondary" type="button">${icon('logout', 18)} Sign out</button>
        <p id="hub-signout-error" class="error" role="alert" hidden></p>
      </div>
    </dialog>
    <main>
      <section id="hub-update" class="hub-panel" aria-label="Home Hub update" hidden>
        <p id="hub-update-message" role="status"></p>
        <button id="hub-update-apply" class="primary" type="button">Update now</button>
      </section>
      <section id="hub-gate" class="hub-panel" hidden>
        <p class="eyebrow">HOME HUB</p>
        <h2>Everything for home, in one place.</h2>
        <p id="hub-gate-message"></p>
        <form id="hub-invite-paste" class="household-form" hidden>
          ${field('Invite link', 'link', '', 'required autocomplete="off" autocapitalize="none" spellcheck="false"')}
          <p class="error" role="alert" hidden>Paste a valid Home Hub invite link.</p>
          ${submit('Open invite')}
        </form>
        <div class="gate-actions">
          <button id="hub-signin" class="primary" type="button" hidden>Continue with Google</button>
          <button id="hub-retry" class="secondary" type="button" hidden>Retry</button>
          <button id="hub-gate-signout" class="secondary" type="button" hidden>${icon('logout', 18)} Sign out</button>
        </div>
        <p id="hub-gate-error" class="error" role="alert" hidden></p>
      </section>
      <section id="hub-home" aria-labelledby="hub-home-heading" hidden>
        <div class="hub-summary">
          <p class="eyebrow">MAIN MENU</p>
          <h2 id="hub-home-heading">What’s on today?</h2>
          <p>Pick a module. You can switch any time from ${icon('menu', 16)} the menu.</p>
        </div>
        <ul class="tiles">
          ${modules.map(module => `<li><a class="tile" href="#/${module.id}">
            <span class="tile-icon">${svgIcon(module.icon, 26)}</span>
            <span class="tile-text"><strong>${esc(module.name)}</strong><small>${esc(module.description)}</small></span>
            ${icon('arrow', 18)}
          </a></li>`).join('')}
        </ul>
      </section>
      <p id="hub-loading" class="hub-panel" role="status" hidden></p>
      <div id="hub-households" hidden></div>
      <div id="hub-module"></div>
    </main>`;
}
