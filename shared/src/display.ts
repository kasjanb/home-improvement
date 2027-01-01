import { icon } from './icons';

type Theme = 'system' | 'light' | 'dark';

function isTheme(value: string | null): value is Theme {
  return value === 'system' || value === 'light' || value === 'dark';
}

let theme: Theme = 'system';
let themeKey = '';
let initialized = false;
let unbindFullscreen: (() => void) | null = null;

function applyTheme() {
  const root = document.documentElement;
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  root.dataset.theme = theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : theme;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeColor) themeColor.content = getComputedStyle(root).getPropertyValue('--mast').trim();
}

/** Applies the saved theme to the whole app. Safe to call before any Settings UI is mounted. */
export function initDisplayTheme(key: string) {
  if (initialized) return;
  initialized = true;
  themeKey = key;
  try {
    const saved = localStorage.getItem(themeKey);
    if (isTheme(saved)) theme = saved;
  } catch (error) {
    console.error('Loading the display theme failed', error);
  }
  applyTheme();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
}

/** Markup for the Display section of the Settings page. Call `bindDisplaySettings` after inserting it. */
export function displaySettings() {
  return `<section class="hub-panel display-settings">
    <h2>Display</h2>
    <div class="display-controls">
      <label for="theme-choice">Theme</label>
      <select id="theme-choice">
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
      <button type="button" class="secondary" id="fullscreen-toggle" hidden>${icon('fullscreen', 18)} <span>Full screen</span></button>
    </div>
    <p id="iphone-install-hint" hidden>On iPhone, use <strong>Share → Add to Home Screen</strong>, then open Home Hub without browser bars.</p>
    <p id="display-feedback" class="notice" role="status" hidden></p>
  </section>`;
}

/** Wires up the controls rendered by `displaySettings` within `container`. Call every time it's (re)inserted. */
export function bindDisplaySettings(container: ParentNode) {
  const select = container.querySelector<HTMLSelectElement>('#theme-choice');
  const fullscreen = container.querySelector<HTMLButtonElement>('#fullscreen-toggle');
  const hint = container.querySelector<HTMLElement>('#iphone-install-hint');
  const feedback = container.querySelector<HTMLElement>('#display-feedback');
  if (!select || !fullscreen || !hint || !feedback) return;
  unbindFullscreen?.();
  const fullscreenLabel = fullscreen.querySelector('span')!;
  const root = document.documentElement;
  const standalone = window.matchMedia('(display-mode: standalone)');
  const ios = navigator as Navigator & { standalone?: boolean };
  const iphone = /iPhone|iPod/.test(navigator.userAgent);

  function report(message: string) {
    feedback!.textContent = message;
    feedback!.hidden = !message;
  }

  select.value = theme;
  select.onchange = () => {
    if (!isTheme(select.value)) return;
    theme = select.value;
    applyTheme();
    try {
      localStorage.setItem(themeKey, theme);
      report('');
    } catch (error) {
      report('Theme changed, but this browser couldn’t remember it.');
      console.error('Saving the display theme failed', error);
    }
  };

  function updateFullscreen() {
    const installed = standalone.matches || ios.standalone === true;
    const supported = document.fullscreenEnabled && typeof root.requestFullscreen === 'function'
      && typeof document.exitFullscreen === 'function';
    const active = !!document.fullscreenElement;
    fullscreen!.hidden = installed || iphone || !supported;
    fullscreenLabel.textContent = active ? 'Exit full screen' : 'Full screen';
    hint!.hidden = installed || !iphone;
  }

  fullscreen.onclick = async () => {
    fullscreen.disabled = true;
    report('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch (error) {
      report('The browser couldn’t change full screen. Try again from this tab.');
      console.error('Changing full screen mode failed', error);
    } finally {
      fullscreen.disabled = false;
      updateFullscreen();
    }
  };
  document.addEventListener('fullscreenchange', updateFullscreen);
  standalone.addEventListener('change', updateFullscreen);
  unbindFullscreen = () => {
    document.removeEventListener('fullscreenchange', updateFullscreen);
    standalone.removeEventListener('change', updateFullscreen);
  };
  updateFullscreen();
}
