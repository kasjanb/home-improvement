import { icon } from './icons';

type Theme = 'system' | 'light' | 'dark';

function isTheme(value: string | null): value is Theme {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function displaySettings() {
  return `<details class="display-settings">
    <summary>${icon('settings', 18)} Display settings ${icon('arrow', 15)}</summary>
    <div class="display-controls">
      <label for="theme-choice">Theme</label>
      <select id="theme-choice">
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
      <button type="button" class="secondary" id="fullscreen-toggle" hidden>${icon('fullscreen', 18)} <span>Full screen</span></button>
    </div>
    <p id="iphone-install-hint" hidden>On iPhone, use <strong>Share → Add to Home Screen</strong>, then open the app without browser bars.</p>
    <p id="display-feedback" class="notice" role="status" hidden></p>
  </details>`;
}

export function setupDisplay(themeKey: string) {
  const root = document.documentElement;
  const select = document.querySelector<HTMLSelectElement>('#theme-choice')!;
  const fullscreen = document.querySelector<HTMLButtonElement>('#fullscreen-toggle')!;
  const fullscreenLabel = fullscreen.querySelector('span')!;
  const hint = document.querySelector<HTMLElement>('#iphone-install-hint')!;
  const feedback = document.querySelector<HTMLElement>('#display-feedback')!;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!;
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  const standalone = window.matchMedia('(display-mode: standalone)');
  const ios = navigator as Navigator & { standalone?: boolean };
  const iphone = /iPhone|iPod/.test(navigator.userAgent);
  let theme: Theme = 'system';

  function report(message: string) {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function updateTheme() {
    root.dataset.theme = theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : theme;
    themeColor.content = getComputedStyle(root).getPropertyValue('--mast').trim();
  }

  try {
    const saved = localStorage.getItem(themeKey);
    if (isTheme(saved)) theme = saved;
  } catch (error) {
    report('Couldn’t load your saved theme. Using the device theme.');
    console.error('Loading the shopping display theme failed', error);
  }
  select.value = theme;
  updateTheme();
  systemDark.addEventListener('change', updateTheme);
  select.onchange = () => {
    if (!isTheme(select.value)) return;
    theme = select.value;
    updateTheme();
    try {
      localStorage.setItem(themeKey, theme);
      report('');
    } catch (error) {
      report('Theme changed, but this browser couldn’t remember it.');
      console.error('Saving the shopping display theme failed', error);
    }
  };

  function updateFullscreen() {
    const installed = standalone.matches || ios.standalone === true;
    const supported = document.fullscreenEnabled && typeof root.requestFullscreen === 'function'
      && typeof document.exitFullscreen === 'function';
    const active = !!document.fullscreenElement;
    fullscreen.hidden = installed || iphone || !supported;
    fullscreenLabel.textContent = active ? 'Exit full screen' : 'Full screen';
    hint.hidden = installed || !iphone;
  }

  fullscreen.onclick = async () => {
    fullscreen.disabled = true;
    report('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch (error) {
      report('The browser couldn’t change full screen. Try again from this tab.');
      console.error('Changing shopping fullscreen mode failed', error);
    } finally {
      fullscreen.disabled = false;
      updateFullscreen();
    }
  };
  document.addEventListener('fullscreenchange', updateFullscreen);
  standalone.addEventListener('change', updateFullscreen);
  updateFullscreen();
}
