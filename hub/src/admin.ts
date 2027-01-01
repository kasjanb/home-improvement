import type { SupabaseClient } from '@home-improvement/shared/auth';
import { action, card, esc, field, roleName, screen, submit, when } from './household-view';
import { rpc, type Household, type HouseholdContext, type Invite, type NewInvite, type Role } from './households';

const pages = [
  ['households', 'Households', 'Manage households, membership and scanning.'],
  ['owner-invites', 'Owner invites', 'Give someone a one-use link to start their household.'],
  ['deleted-recipes', 'Deleted recipes', 'Restore shared recipes or purge those past 90 days.'],
  ['recipe-tags', 'Recipe tags', 'Add, rename or retire the shared recipe tags.'],
  ['settings', 'Platform settings', 'Manage the rollout, scan caps and dictionary threshold.'],
  ['audit-log', 'Audit log', 'Review household and platform changes.'],
] as const;

type Person = { id: string; display_name: string; email: string | null };
type AdminHousehold = Household & {
  disabled_at: string | null; created_at: string; scans_enabled: boolean; open_invites: number;
  members: (Person & { role: Role; joined_at: string })[];
};
type OwnerInvite = Invite & {
  note: string | null; household: Household | null; used_by: Person | null; used_at: string | null; revoked_at: string | null;
};
type Recipe = { id: string; title: string; household_name: string; deleted_at: string | null; purgeable: boolean };
type RecipeTag = { slug: string; name: string; tag_group: string; diet: string | null; retired_at: string | null; recipes: number };
// English labels for the fixed tag groups and diets; tags are stored by slug, so these can be translated later.
const tagGroups = [['dish', 'Dish type'], ['protein', 'Main protein'], ['seafood', 'Seafood'], ['method', 'Cooking method']] as const;
const diets = [['', 'None'], ['meat', 'Meat'], ['fish', 'Fish or seafood'], ['vegetarian', 'Vegetarian']] as const;
const options = (list: readonly (readonly [string, string])[]) => list.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');

type Settings = {
  multi_household_enabled: boolean; daily_receipt_scan_cap: number; daily_card_scan_cap: number; dictionary_min_households: number;
};
type Audit = {
  id: number; at: string; action: string; actor: Person | null; household: Household | null; target: Person | null; details: unknown;
};

const person = (entry: Person) => `${esc(entry.display_name)}${entry.email ? ` · ${esc(entry.email)}` : ''}`;

export function renderAdmin(root: HTMLElement, db: SupabaseClient, context: HouseholdContext, section: string, recheck: () => void) {
  const ui = screen(root, 'admin-screen');
  const page = pages.find(([slug]) => slug === section);
  if (!page) {
    ui.content.innerHTML = `<div class="hub-summary"><p class="eyebrow">PLATFORM ADMIN</p><h2>Admin menu</h2>
      <p>Manage households and shared recipes. Private household data isn’t available here.</p></div>
      <ul class="tiles">${pages.map(([slug, title, hint]) => `<li>
        <a class="tile" href="#/admin/${slug}"><span class="tile-text"><strong>${title}</strong><small>${hint}</small></span><span aria-hidden="true">›</span></a>
      </li>`).join('')}</ul>`;
    return;
  }

  const draw = (body: string) => {
    ui.content.innerHTML = `<a class="admin-back" href="#/admin">← Admin menu</a>${card(page[1], body)}`;
  };
  let created: NewInvite | null = null;
  let log: Audit[] = [];
  const pageSize = 25;

  async function loadHouseholds() {
    const households = await rpc<AdminHousehold[]>(db, 'platform_households');
    draw(households.map(household => `<details class="household-record">
      <summary><strong>${esc(household.name)}</strong> <small>${household.disabled_at ? 'Disabled' : 'Active'} · ${household.members.length} members</small></summary>
      <p>Created ${when(household.created_at)} · ${household.open_invites} open invites · Scans ${household.scans_enabled ? 'on' : 'off'}</p>
      <div class="gate-actions">
        ${action(household.disabled_at ? 'Enable household' : 'Disable household', `data-disabled="${esc(household.id)}"`)}
        ${action(household.scans_enabled ? 'Turn scans off' : 'Turn scans on', `data-scans="${esc(household.id)}"`)}
      </div>
      <ul class="household-list" aria-label="Members">${household.members.map(member => `<li>
        <strong>${person(member)}</strong><small>${roleName(member.role)} · Joined ${when(member.joined_at)}</small>
        ${action('Remove member', `data-member="${esc(member.id)}"${member.role === 'owner' && household.members.length > 1 &&
          household.members.filter(other => other.role === 'owner').length === 1 ? ' disabled' : ''}`)}
      </li>`).join('')}</ul>
    </details>`).join('') || '<p>No households yet.</p>');
    ui.clicks('[data-disabled]', async button => {
      const household = households.find(entry => entry.id === button.dataset.disabled)!;
      const disabled = !household.disabled_at;
      if (!confirm(`${disabled ? 'Disable' : 'Enable'} ${household.name}?${disabled ? ' Members will lose access and open member invites will be revoked.' : ''}`)) return;
      await rpc(db, 'platform_set_household_disabled', { p_household: household.id, p_disabled: disabled });
      if (household.members.some(member => member.id === context.me.id)) recheck();
      await loadHouseholds();
      ui.announce(disabled ? 'Household disabled.' : 'Household enabled.');
    });
    ui.clicks('[data-scans]', async button => {
      const household = households.find(entry => entry.id === button.dataset.scans)!;
      await rpc(db, 'platform_set_household_scans', { p_household: household.id, p_enabled: !household.scans_enabled });
      await loadHouseholds();
      ui.announce('Scanning updated.');
    });
    ui.clicks('[data-member]', async button => {
      const member = households.flatMap(entry => entry.members).find(entry => entry.id === button.dataset.member)!;
      if (!confirm(`Remove ${member.display_name} from their household?`)) return;
      await rpc(db, 'platform_remove_member', { p_user: member.id });
      if (member.id === context.me.id) recheck();
      await loadHouseholds();
      ui.announce('Member removed.');
    });
  }

  function drawOwnerInvites(invites: OwnerInvite[]) {
    draw(`<form id="owner-invite" class="household-form">
      ${field('Note (optional, admin only)', 'note', '', 'maxlength="100"')}${submit('Create owner invite')}
      </form>${ui.invite(created)}
      <ul class="household-list" aria-label="Owner invites">${invites.map(invite => `<li>
        <strong class="invite-status">${esc(invite.status)}</strong>
        ${invite.note ? `<span>${esc(invite.note)}</span>` : ''}
        <small>Created ${when(invite.created_at)} · Expires ${when(invite.expires_at)}</small>
        ${invite.used_at ? `<small>Used ${when(invite.used_at)}${invite.used_by ? ` by ${person(invite.used_by)}` : ''}
          ${invite.household?.name ? ` · ${esc(invite.household.name)}` : ''}</small>` : ''}
        ${invite.revoked_at ? `<small>Revoked ${when(invite.revoked_at)}</small>` : ''}
        ${invite.status === 'open' ? action('Revoke invite', `data-revoke="${esc(invite.id)}"`) : ''}
      </li>`).join('')}</ul>${invites.length ? '' : '<p>No owner invites yet.</p>'}`);
    ui.form('owner-invite', async data => {
      created = await rpc<NewInvite>(db, 'platform_create_owner_invite', { p_note: data.get('note') });
      drawOwnerInvites(invites);
      await loadOwnerInvites();
    });
    ui.clicks('[data-revoke]', async button => {
      if (!confirm('Revoke this owner invite?')) return;
      await rpc(db, 'platform_revoke_invite', { p_invite: button.dataset.revoke });
      if (created?.id === button.dataset.revoke) created = null;
      drawOwnerInvites(invites.filter(invite => invite.id !== button.dataset.revoke));
      await loadOwnerInvites();
      ui.announce('Invite revoked.');
    });
    ui.bindInvite(created);
  }

  async function loadOwnerInvites() {
    drawOwnerInvites(await rpc<OwnerInvite[]>(db, 'platform_list_invites'));
  }

  async function loadRecipes() {
    const recipes = (await rpc<Recipe[]>(db, 'platform_recipes', { p_include_deleted: true })).filter(recipe => recipe.deleted_at);
    const eligible = recipes.filter(recipe => recipe.purgeable).length;
    draw(`<p>Recipes can be restored until they’re permanently purged. Only recipes past the 90-day retention period can be purged.</p>
      ${action('Purge eligible recipes', `data-purge${eligible ? '' : ' disabled'}`, 'danger')}
      ${recipes.length ? `<ul class="household-list">${recipes.map(recipe => `<li>
        <strong>${esc(recipe.title)}</strong><small>${esc(recipe.household_name)} · Deleted ${when(recipe.deleted_at!)}</small>
        ${recipe.purgeable ? '<small>Eligible for purge</small>' : ''}
        ${action('Restore recipe', `data-restore="${esc(recipe.id)}"`)}
      </li>`).join('')}</ul>` : '<p>No deleted recipes.</p>'}`);
    ui.clicks('[data-restore]', async button => {
      await rpc(db, 'platform_restore_recipe', { p_recipe: button.dataset.restore });
      await loadRecipes();
      ui.announce('Recipe restored.');
    });
    ui.clicks('[data-purge]', async () => {
      if (!confirm('Permanently purge all eligible recipes? This cannot be undone.')) return;
      const count = await rpc<number>(db, 'platform_purge_recipes');
      await loadRecipes();
      ui.announce(`${count} ${count === 1 ? 'recipe' : 'recipes'} permanently purged.`);
    });
  }

  async function loadTags() {
    const tags = await rpc<RecipeTag[]>(db, 'platform_recipe_tags');
    draw(`<p>Every household picks from this list. A recipe can’t be Vegetarian together with a Meat or Fish tag.
      Retired tags disappear from pickers, filters and card suggestions.</p>
      ${tagGroups.map(([group, label]) => `<h3>${label}</h3><ul class="household-list" aria-label="${label}">${tags.filter(tag => tag.tag_group === group).map(tag => `<li>
        <strong>${esc(tag.name)}</strong>
        <small>${tag.diet ? `${esc(diets.find(([value]) => value === tag.diet)?.[1] ?? tag.diet)} · ` : ''}${tag.recipes} ${tag.recipes === 1 ? 'recipe' : 'recipes'}${tag.retired_at ? ' · Retired' : ''}</small>
        <div class="gate-actions">
          ${action('Rename', `data-rename="${esc(tag.slug)}" aria-label="Rename ${esc(tag.name)}"`)}
          ${action(tag.retired_at ? 'Restore' : 'Retire', `data-retire="${esc(tag.slug)}" aria-label="${tag.retired_at ? 'Restore' : 'Retire'} ${esc(tag.name)}"`)}
        </div>
      </li>`).join('') || '<li>No tags.</li>'}</ul>`).join('')}
      <h3>Add a tag</h3>
      <form id="recipe-tag" class="household-form">
        ${field('Tag name', 'name', '', 'maxlength="40" required')}
        <label>Group<select name="group">${options(tagGroups)}</select></label>
        <label>Diet<select name="diet">${options(diets)}</select></label>
        ${submit('Add tag')}
      </form>`);
    ui.form('recipe-tag', async data => {
      await rpc(db, 'platform_add_recipe_tag', { p_name: data.get('name'), p_group: data.get('group'), p_diet: data.get('diet') || null });
      await loadTags();
      ui.announce('Tag added.');
    });
    ui.clicks('[data-rename]', async button => {
      const tag = tags.find(entry => entry.slug === button.dataset.rename)!;
      const name = prompt(`Rename ${tag.name} to:`, tag.name)?.trim();
      if (!name || name === tag.name) return;
      await rpc(db, 'platform_rename_recipe_tag', { p_slug: tag.slug, p_name: name });
      await loadTags();
      ui.announce('Tag renamed.');
    });
    ui.clicks('[data-retire]', async button => {
      const tag = tags.find(entry => entry.slug === button.dataset.retire)!;
      await rpc(db, 'platform_set_recipe_tag_retired', { p_slug: tag.slug, p_retired: !tag.retired_at });
      await loadTags();
      ui.announce(tag.retired_at ? 'Tag restored.' : 'Tag retired.');
    });
  }

  function drawSettings(settings: Settings) {
    draw(`<p>Turning on multiple households allows invite links to be used and new households to be created.</p>
      <form id="platform-settings" class="household-form">
        <label class="check-field"><input type="checkbox" name="enabled" ${settings.multi_household_enabled ? 'checked' : ''}> Enable multiple households</label>
        ${field('Daily receipt scan cap', 'daily_receipt_scan_cap', String(settings.daily_receipt_scan_cap), 'type="number" min="0" max="2147483647" required')}
        ${field('Daily card scan cap', 'daily_card_scan_cap', String(settings.daily_card_scan_cap), 'type="number" min="0" max="2147483647" required')}
        ${field('Minimum households for dictionary suggestions', 'dictionary_min_households', String(settings.dictionary_min_households), 'type="number" min="3" max="2147483647" required')}
        ${submit('Save platform settings')}
      </form>`);
    ui.form('platform-settings', async data => {
      const args: Record<string, boolean | number> = {};
      for (const key of ['daily_receipt_scan_cap', 'daily_card_scan_cap', 'dictionary_min_households'] as const) {
        const value = Number(data.get(key));
        if (value !== settings[key]) args[`p_${key}`] = value;
      }
      const enabled = data.has('enabled');
      if (enabled !== settings.multi_household_enabled) {
        if (!confirm(`${enabled ? 'Turn on' : 'Turn off'} multiple households?`)) return;
        args.p_multi_household_enabled = enabled;
      }
      if (!Object.keys(args).length) {
        ui.announce('No settings changed.');
        return;
      }
      drawSettings(await rpc<Settings>(db, 'platform_update_settings', args));
      if ('p_multi_household_enabled' in args) recheck();
      ui.announce('Platform settings saved.');
    });
  }

  async function loadAudit(before?: number) {
    const entries = await rpc<Audit[]>(db, 'platform_audit_log', { p_before: before ?? null, p_limit: pageSize });
    log = before === undefined ? entries : [...log, ...entries];
    draw(`<p>Newest changes first.</p>
      ${log.length ? `<ul class="household-list">${log.map(entry => `<li>
        <strong>${esc(entry.action.replaceAll('_', ' '))}</strong>
        <small>${when(entry.at)}${entry.household?.name ? ` · ${esc(entry.household.name)}` : ''}</small>
        ${entry.actor ? `<small>By ${person(entry.actor)}</small>` : ''}
        ${entry.target ? `<small>Target: ${person(entry.target)}</small>` : ''}
        ${entry.details && Object.keys(entry.details).length ? `<details><summary>Details</summary><pre>${esc(JSON.stringify(entry.details, null, 2))}</pre></details>` : ''}
      </li>`).join('')}</ul>` : '<p>No audit entries yet.</p>'}
      ${entries.length === pageSize ? action('Load older entries', 'data-older') : ''}`);
    ui.clicks('[data-older]', async () => {
      await loadAudit(log.at(-1)!.id);
      ui.announce('Audit log updated.');
    });
  }

  const load = {
    households: loadHouseholds,
    'owner-invites': loadOwnerInvites,
    'deleted-recipes': loadRecipes,
    'recipe-tags': loadTags,
    settings: async () => drawSettings(await rpc<Settings>(db, 'platform_get_settings')),
    'audit-log': () => loadAudit(),
  }[page[0]];
  draw('<p>Loading…</p>' + action('Reload', 'data-load'));
  ui.clicks('[data-load]', load);
  void ui.run(load);
}
