export function setupUpdates(onMainMenu: () => boolean) {
  const checkButton = document.querySelector<HTMLButtonElement>('#hub-update-check')!;
  const notice = document.querySelector<HTMLElement>('#hub-update')!;
  const message = document.querySelector<HTMLElement>('#hub-update-message')!;
  const applyButton = document.querySelector<HTMLButtonElement>('#hub-update-apply')!;
  const status = document.querySelector<HTMLElement>('#hub-update-status')!;
  let registration: ServiceWorkerRegistration | undefined;
  let registering: Promise<ServiceWorkerRegistration> | undefined;
  let checking = false;
  let applying = false;
  let controlled = false;
  let needsReload = false;
  let activationTimer: number;

  function render() {
    const waiting = registration?.waiting;
    const canApply = onMainMenu();
    notice.hidden = !waiting && !applying && !needsReload;
    applyButton.hidden = !canApply;
    applyButton.disabled = applying;
    message.textContent = applying ? 'Updating Home Hub…' : canApply
      ? 'An update is ready. Updating won’t sign you out or discard saved offline changes.'
      : 'An update is ready. Finish your work, then return to Main menu to update.';
  }

  const supported = import.meta.env.PROD && 'serviceWorker' in navigator;
  checkButton.hidden = !supported;
  if (!supported) return { routeChanged: render };

  const workers = navigator.serviceWorker;
  controlled = !!workers.controller;
  function register() {
    return registering ??= workers.register('./sw.js', { updateViaCache: 'none' }).then(result => {
      registration = result;
      const watchInstalling = () => result.installing?.addEventListener('statechange', render);
      result.addEventListener('updatefound', watchInstalling);
      watchInstalling();
      render();
      return result;
    }).catch(error => {
      registering = undefined;
      throw error;
    });
  }

  async function check(manual = false) {
    if (checking || applying) return;
    if (!navigator.onLine) {
      if (manual) status.textContent = 'Reconnect to check for updates.';
      return;
    }
    checking = true;
    checkButton.disabled = true;
    if (manual) status.textContent = 'Checking for updates…';
    try {
      const worker = await register();
      if (worker.active && !worker.waiting) {
        await worker.update();
        const installing = worker.installing;
        if (installing?.state === 'installing') {
          await new Promise<void>(resolve => {
            installing.addEventListener('statechange', () => resolve(), { once: true });
          });
        }
        if (installing?.state === 'redundant' && !worker.waiting) throw new Error('The update could not be installed');
      }
      render();
      if (manual) status.textContent = worker.waiting || needsReload ? 'Update ready. Close the menu to see it.' : 'Home Hub is up to date.';
    } catch (error) {
      console.error('Checking for a Home Hub update failed', error);
      if (manual) status.textContent = 'Couldn’t check for updates. Try again.';
    } finally {
      checking = false;
      checkButton.disabled = false;
    }
  }

  workers.addEventListener('controllerchange', () => {
    needsReload ||= controlled;
    controlled = !!workers.controller;
    if (applying) {
      window.clearTimeout(activationTimer);
      applying = false;
      if (onMainMenu()) {
        location.reload();
        return;
      }
      needsReload = true;
    }
    render();
  });
  applyButton.onclick = () => {
    if (!onMainMenu() || applying) return;
    const worker = registration?.waiting;
    if (!worker) {
      if (needsReload) location.reload();
      return;
    }
    applying = true;
    render();
    activationTimer = window.setTimeout(() => {
      applying = false;
      render();
      notice.hidden = false;
      message.textContent = 'The update didn’t open. Check for updates again.';
    }, 15_000);
    worker.postMessage({ type: 'SKIP_WAITING' });
  };
  checkButton.onclick = () => void check(true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
  window.addEventListener('online', () => void check());
  void check();
  return { routeChanged: () => {
    render();
    if (onMainMenu()) void check();
  } };
}
