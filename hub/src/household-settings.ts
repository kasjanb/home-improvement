import type { SupabaseClient } from '@home-improvement/shared/auth';
import { bindDisplaySettings, displaySettings } from '@home-improvement/shared/display';
import { bankHolidayCard, loadBankHolidays, saveBankHolidays, type BankHolidaySetting } from './bank-holiday-settings';
import { action, card, esc, field, roleName, screen, submit, when } from './household-view';
import { invalidInvite, joinCode, rpc, type Household, type HouseholdContext, type Invite, type NewInvite } from './households';

export function bindInvitePaste(form: HTMLFormElement) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    const value = String(new FormData(form).get('link')).trim();
    const input = form.querySelector('input')!;
    const error = form.querySelector<HTMLElement>('[role=alert]')!;
    let code = joinCode(value);
    if (!code) {
      try {
        const url = new URL(value);
        if (url.origin === location.origin && url.pathname === location.pathname) code = joinCode(url.hash);
      } catch {
        // Relative and malformed URLs aren't full Home Hub invite links.
      }
    }
    error.hidden = !!code;
    if (code) location.hash = `/join/${code}`;
    else input.focus();
  });
}

export function renderJoin(root: HTMLElement, db: SupabaseClient, context: HouseholdContext, joined: () => void) {
  const ui = screen(root);
  const code = joinCode(location.hash);
  if (!code || context.status !== 'none' || !context.invitesEnabled) {
    const message = !code ? invalidInvite : context.status === 'member'
      ? 'You already belong to a household. You can only belong to one.'
      : context.status === 'disabled' ? 'Your household is disabled. Contact the platform admin.'
      : 'Household invites are turned off right now.';
    ui.content.innerHTML = card('Household invite', `<p>${message}</p><a href="#/">Back to Home Hub</a>`);
    return;
  }

  const load = async () => {
    const invite = await rpc<{ kind: 'owner' | 'member'; household_name: string | null } | null>(db, 'invite_preview', { p_code: code });
    if (!invite) {
      ui.content.innerHTML = card('Household invite', `<p>${invalidInvite}</p><a href="#/">Back to Home Hub</a>`);
      return;
    }
    const owner = invite.kind === 'owner';
    const name = esc(invite.household_name ?? '');
    ui.content.innerHTML = card(owner ? 'Name your household' : `Join ${name}`, `
      <p>${owner ? 'Set up your household. You’ll be its first owner and can invite others from Settings.'
        : 'Choose the name your household will see, then accept the one-use invite.'}</p>
      <form id="join-household" class="household-form">
        ${owner ? field('Household name', 'household', '', 'maxlength="60" required') : ''}
        ${field('Your preferred name', 'preferred', context.me.preferred_name ?? '', `maxlength="40" autocomplete="nickname" ${owner ? 'required' : ''}`)}
        ${owner ? '' : '<small>Leave blank to keep your current name.</small>'}
        ${submit(owner ? 'Create household' : 'Join household')}
      </form>`);
    ui.form('join-household', async data => {
      const p_preferred_name = String(data.get('preferred')).trim();
      const p_household_name = String(data.get('household') ?? '').trim();
      if (owner && (!p_preferred_name || !p_household_name)) throw new Error('Enter a household name and your preferred name.');
      const args = { p_code: code, p_preferred_name };
      const result = owner
        ? await rpc<Household | null>(db, 'household_create_from_owner_invite', { ...args, p_household_name })
        : await rpc<Household | null>(db, 'household_redeem_member_invite', args);
      if (!result) {
        ui.content.innerHTML = card('Household invite', '<a href="#/">Back to Home Hub</a>');
        throw new Error(invalidInvite);
      }
      joined();
    });
  };
  ui.content.innerHTML = card('Household invite', '<p>Checking the invite link…</p>' + action('Retry', 'data-load'));
  ui.clicks('[data-load]', load);
  void ui.run(load);
}

type MemberInvite = Invite & { created_by_name: string | null; used_by_name: string | null };

export function renderSettings(root: HTMLElement, db: SupabaseClient | null, initial: HouseholdContext | null,
  membershipChanged: () => void, contextUpdated: (context: HouseholdContext) => void) {
  const ui = screen(root);
  let context = initial;
  let invites: MemberInvite[] = [];
  let created: NewInvite | null = null;
  let bankHolidays: BankHolidaySetting = undefined;

  async function loadInvites() {
    if (context?.role === 'owner' && db) invites = await rpc<MemberInvite[]>(db, 'household_list_invites');
    draw();
  }

  async function refresh(message: string) {
    if (!db) return;
    context = await rpc<HouseholdContext>(db, 'household_context');
    if (context.household?.id !== initial?.household?.id) {
      membershipChanged();
      return;
    }
    contextUpdated(context);
    draw();
    await loadInvites();
    ui.announce(message);
  }

  function draw() {
    ui.content.innerHTML = displaySettings();
    bindDisplaySettings(ui.content);
    if (!context || !db) return;
    const owner = context.role === 'owner';
    const ownerCount = context.members.filter(member => member.role === 'owner').length;
    const canLeave = !owner || ownerCount > 1 || context.members.length === 1;
    const name = esc(context.household?.name ?? '');
    ui.content.insertAdjacentHTML('beforeend', card('Your name', `
      <p>Shown to your household as <strong>${esc(context.me.display_name)}</strong>. Leave blank to use your Google name.</p>
      <form id="preferred-name" class="household-form">
        ${field('Preferred name', 'name', context.me.preferred_name ?? '', 'maxlength="40" autocomplete="nickname"')}
        ${submit('Save your name')}
      </form>`));
    if (context.household) {
      ui.content.insertAdjacentHTML('beforeend', card('Household', `
        ${owner ? `<form id="household-name" class="household-form">
          ${field('Household name', 'name', context.household.name, 'maxlength="60" required')}${submit('Rename household')}
        </form>` : `<p>${name}</p>`}
        <ul class="household-list" aria-label="Members">${context.members.map(member => {
          const lastOwner = member.role === 'owner' && ownerCount === 1;
          return `<li><strong>${esc(member.display_name)}${member.me ? ' (you)' : ''}</strong><small>${roleName(member.role)}</small>
          ${owner ? `<div class="gate-actions">
            ${action(member.role === 'owner' ? 'Make member' : 'Make owner', `data-role="${esc(member.id)}"${lastOwner ? ' disabled' : ''}`)}
            ${member.me ? '' : action('Remove', `data-remove="${esc(member.id)}"${lastOwner ? ' disabled' : ''}`)}
          </div>` : ''}</li>`;
        }).join('')}</ul>`));
      ui.content.insertAdjacentHTML('beforeend', bankHolidayCard(bankHolidays, owner));
      if (owner) ui.content.insertAdjacentHTML('beforeend', card('Member invites', `
        <p>${context.invitesEnabled ? 'Invite someone who doesn’t already belong to a household.' : 'New member invites are off right now.'}</p>
        ${action('Create member invite', `data-create${context.invitesEnabled ? '' : ' disabled'}`, 'primary')}
        ${ui.invite(created)}
        <ul class="household-list" aria-label="Recent invites">${invites.map(invite => `
          <li><strong class="invite-status">${esc(invite.status)}</strong>
          <small>Created ${when(invite.created_at)}${invite.created_by_name ? ` by ${esc(invite.created_by_name)}` : ''} · Expires ${when(invite.expires_at)}</small>
          ${invite.used_by_name ? `<small>Used by ${esc(invite.used_by_name)}</small>` : ''}
          ${invite.status === 'open' ? action('Revoke invite', `data-revoke="${esc(invite.id)}"`) : ''}</li>`).join('')}</ul>`));
      ui.content.insertAdjacentHTML('beforeend', card('Leave household', `
        <p>${canLeave ? 'Leaving removes access to this household and clears its cached data on this device.'
          : 'Make another member an owner before leaving.'}</p>
        ${action('Leave household', `data-leave${canLeave ? '' : ' disabled'}`, 'danger')}`));
    }

    ui.form('preferred-name', async data => {
      await rpc(db, 'profile_set_preferred_name', { p_name: data.get('name') });
      await refresh('Your name was saved.');
    });
    ui.form('household-name', async data => {
      await rpc(db, 'household_rename', { p_name: data.get('name') });
      await refresh('Household renamed.');
    });
    ui.form('bank-holidays', async data => {
      bankHolidays = await saveBankHolidays(db, context!.household!.id, data.get('region'));
      draw();
      ui.announce('Bank holidays saved.');
    });
    ui.clicks('[data-role]', async button => {
      const member = context!.members.find(member => member.id === button.dataset.role)!;
      const role = member.role === 'owner' ? 'member' : 'owner';
      if (!confirm(`Make ${member.display_name} ${role === 'owner' ? 'an owner' : 'a member'}?`)) return;
      await rpc(db, 'household_set_role', { p_user: member.id, p_role: role });
      if (member.me) created = null;
      await refresh('Role updated.');
    });
    ui.clicks('[data-remove]', async button => {
      const member = context!.members.find(member => member.id === button.dataset.remove)!;
      if (!confirm(`Remove ${member.display_name} from this household?`)) return;
      await rpc(db, 'household_remove_member', { p_user: member.id });
      await refresh('Member removed.');
    });
    ui.clicks('[data-leave]', async () => {
      if (!confirm('Leave this household and discard any unsynced changes on this device?')) return;
      await rpc(db, 'household_leave');
      membershipChanged();
    });
    ui.clicks('[data-create]', async () => {
      created = await rpc<NewInvite>(db, 'household_create_member_invite');
      draw();
      await loadInvites();
    });
    ui.clicks('[data-revoke]', async button => {
      if (!confirm('Revoke this invite link?')) return;
      await rpc(db, 'household_revoke_invite', { p_invite: button.dataset.revoke });
      if (created?.id === button.dataset.revoke) created = null;
      invites = invites.map(invite => invite.id === button.dataset.revoke ? { ...invite, status: 'revoked' } : invite);
      draw();
      await loadInvites();
      ui.announce('Invite revoked.');
    });
    ui.bindInvite(created);
  }

  draw();
  if (context?.household && db) {
    const client = db;
    void ui.run(async () => {
      bankHolidays = await loadBankHolidays(client);
      if (context?.role === 'owner') await loadInvites();
      else draw();
    });
  }
}
