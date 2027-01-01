import { inviteLink, type NewInvite } from './households';

const escaped: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: string) => value.replace(/[&<>"']/g, char => escaped[char]);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const when = (value: string) => date.format(new Date(value));
export const roleName = (role: string) => role === 'owner' ? 'Owner' : 'Member';

export function card(title: string, body: string) {
  return `<section class="hub-panel"><h2>${title}</h2>${body}</section>`;
}

export function field(label: string, name: string, value = '', attrs = '') {
  return `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
}

export function submit(label: string) {
  return `<button class="primary" type="submit">${label}</button>`;
}

export function action(label: string, attrs = '', kind = 'secondary') {
  return `<button type="button" class="${kind}" ${attrs}>${label}</button>`;
}

export function screen(root: HTMLElement, className = '') {
  const shell = document.createElement('div');
  shell.className = `household-screen ${className}`;
  shell.innerHTML = '<p class="error" role="alert" tabindex="-1" hidden></p><p class="notice" role="status" hidden></p><div class="household-content"></div>';
  root.replaceChildren(shell);
  const content = shell.querySelector<HTMLElement>('.household-content')!;
  const error = shell.querySelector<HTMLElement>('.error')!;
  const status = shell.querySelector<HTMLElement>('[role=status]')!;
  let busy = false;

  function announce(message: string) {
    status.textContent = message;
    status.hidden = !message;
  }

  async function run(work: () => Promise<void>) {
    if (busy || !shell.isConnected) return;
    busy = true;
    content.setAttribute('aria-busy', 'true');
    error.hidden = true;
    announce('');
    // Keep originally unavailable controls disabled after the request.
    const buttons = [...content.querySelectorAll<HTMLButtonElement>('button:enabled')];
    buttons.forEach(button => { button.disabled = true; });
    try {
      await work();
    } catch (problem) {
      if (!shell.isConnected) return;
      error.textContent = problem instanceof Error ? problem.message : 'Something went wrong. Try again.';
      error.hidden = false;
      error.focus();
    } finally {
      busy = false;
      content.removeAttribute('aria-busy');
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  function form(id: string, work: (data: FormData) => Promise<void>) {
    const node = content.querySelector<HTMLFormElement>(`#${id}`);
    if (node) node.onsubmit = event => {
      event.preventDefault();
      void run(() => work(new FormData(node)));
    };
  }

  function clicks(selector: string, work: (button: HTMLButtonElement) => Promise<void>) {
    for (const button of content.querySelectorAll<HTMLButtonElement>(selector)) {
      button.onclick = () => void run(() => work(button));
    }
  }

  function invite(invite: NewInvite | null) {
    if (!invite) return '';
    const link = inviteLink(invite.code);
    return `<div class="invite-result">
      <p><strong>Invite ready</strong> · Single use, expires ${when(invite.expires_at)}. Copy it now; it won’t be shown again.</p>
      ${field('Invite link', 'invite-link', link, 'readonly')}
      <div class="gate-actions">${action('Copy link', 'data-copy')}${typeof navigator.share === 'function' ? action('Share link', 'data-share') : ''}</div>
    </div>`;
  }

  function bindInvite(invite: NewInvite | null) {
    if (!invite) return;
    const url = inviteLink(invite.code);
    clicks('[data-copy]', async () => {
      try {
        await navigator.clipboard.writeText(url);
        announce('Invite link copied.');
      } catch {
        const input = content.querySelector<HTMLInputElement>('[name=invite-link]')!;
        input.focus();
        input.select();
        throw new Error('Couldn’t copy automatically. Copy the link from the Invite link field.');
      }
    });
    clicks('[data-share]', async () => {
      try {
        await navigator.share({ title: 'Home Hub invite', url });
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
      }
    });
  }

  return { content, run, announce, form, clicks, invite, bindInvite };
}
