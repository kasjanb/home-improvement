// Catalogue guard for multiple households. It inspects the database after every migration, so a new table,
// function or grant can't skip household isolation unnoticed. Keep it forever.
//
// While a module is being moved to households, its objects sit in a PENDING list with the task that moves them.
// When the task lands, delete its entries: the test fails if a pending object already complies or no longer
// exists, so the lists only shrink. The go-live task (T10) empties them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHouseholds } from './households.mjs';

// Tables whose rows belong to a household: household_id not null, and every policy uses current_household_id().
const PENDING_TABLES = {
};

// Tables that aren't household-scoped by design. Clients get no table privileges at all; access is through RPCs.
const RPC_ONLY_TABLES = {
  households: 'Membership; read through household and platform RPCs',
  household_members: 'Membership; read through household and platform RPCs',
  household_invites: 'Invites; codes are stored hashed',
  household_invite_attempts: 'Per-person rate limit',
  user_profiles: 'Per-person preferred name, kept when someone leaves',
  platform_admins: 'Platform admins, added by hand in the SQL Editor',
  platform_settings: 'Safety switch and whole-app caps',
  platform_audit_log: 'Append-only audit log',
  shopping_scan_usage: 'Per-person daily scan allowance',
  shopping_dictionary: 'Names and categories only through the thresholded dictionary RPCs',
  shopping_dictionary_votes: 'Private household votes; never readable by clients',
  todo_create_receipts: 'Per-person offline create receipts',
  shopping_members: 'Legacy approvals, superseded by household_members',
};

// Shared tables that clients read directly, each with its reviewed rule.
const SHARED_TABLES = {
  meal_planner_recipes: 'Recipes are shared by every household; only the adding household edits or soft-deletes them (meal-planner tests)',
};

// Security definer functions reviewed for household scoping, with the reason each is safe.
const REVIEWED_DEFINER = {
  current_household_id: 'Returns only the caller’s own household',
  household_is_member: 'Returns only whether the caller has a household',
  household_is_owner: 'Returns only whether the caller owns their household',
  household_session: 'Returns only the caller’s own session status',
  platform_is_admin: 'Returns only whether the caller is a platform admin',
  display_name: 'Not granted to clients; callers must limit whom they name',
  household_seed: 'Not granted to clients',
  platform_audit: 'Not granted to clients',
  shopping_delete_spend: 'Locks a finished trip in the caller’s household and deletes only its spending',
  shopping_edit_past_item: 'Locks a finished list trip in the caller’s household before updating its item and price',
  shopping_finish: 'Locks and finishes only the caller’s active trip and opens its replacement in the same household',
  shopping_remove_item: 'Locks and removes from the caller’s active trip only',
  shopping_remove_past_item: 'Locks a finished list trip in the caller’s household before removing its item',
  shopping_save_item: 'Locks and writes only to the caller’s active trip',
  shopping_save_receipt: 'Import IDs from another household are rejected; saves through shopping_save_spend',
  shopping_save_spend: 'Client trip IDs are locked within the caller’s household; stores, products and lines are written there',
  shopping_scan_allowance: 'Legacy wrapper around shopping_scan_reserve',
  shopping_scan_refund: 'Service role only; gives back one per-person scan',
  shopping_scan_reserve: 'Uses the caller’s own per-person allowance after the household switch and whole-app cap',
  shopping_set_checked: 'Locks and checks items only in the caller’s active trip',
  shopping_dictionary_capture: 'Trigger only; casts a vote from the item’s household',
  shopping_dictionary_suggest: 'Only own votes, curated entries and thresholded names and categories',
  shopping_dictionary_category: 'Only curated or thresholded categories for approved household members',
  home_bills_payers_view: 'Lists only the caller’s household payers; names only its current members',
  todo_archive: 'Uses the household- and owner-scoped task lock',
  todo_archive_done: 'Archives only done tasks on the chosen list in the caller’s household',
  todo_bump_household: 'Not granted to clients; updates only the caller’s household revision',
  todo_create_task: 'Creates in the caller’s household; retries must match household and visibility',
  todo_delete: 'Uses the household- and owner-scoped task lock',
  todo_edit_task: 'Uses the household- and owner-scoped task lock',
  todo_lock_task: 'Not granted to clients; locks only tasks visible in the caller’s household',
  todo_require_member: 'Not granted to clients; requires a live household session',
  todo_save_task: 'Both overloads create in the caller’s household and use the scoped task lock for edits',
  todo_set_done: 'Uses the household- and owner-scoped task lock',
  todo_snapshot: 'Tasks, history and people are limited to the caller’s household',
  meal_planner_delete_recipe: 'Soft-deletes only a recipe the caller’s household added',
  meal_planner_recipe_credits: 'Shared recipes with their adding household’s name only',
  live_user_id: 'Not granted to clients; returns only the caller’s own ID',
  profile_set_preferred_name: 'Changes only the caller’s own preferred name',
  invite_preview: 'Returns only an invite’s kind and household name, for a valid code; rate limited',
  household_redeem_member_invite: 'Joins the household named by a valid code; rate limited',
  household_create_from_owner_invite: 'Creates a new household from a valid owner code; rate limited',
  household_rename: 'Owner only, of the caller’s current household',
  household_create_member_invite: 'Owner only, for the caller’s current household',
  household_list_invites: 'Owner only, the caller’s current household’s invites, never codes',
  household_revoke_invite: 'Owner only, filtered by the caller’s current household',
  household_set_role: 'Owner only, filtered by the caller’s current household',
  household_remove_member: 'Owner only, filtered by the caller’s current household',
  household_leave: 'Removes only the caller from their current household',
};

const PENDING_DEFINER = {
};

// Functions that may check platform_is_admin(). It must never open household module data (plan 2.7).
// Recipes are shared by design, so the recipe admin RPCs open no household's data. platform_require_admin() wraps
// platform_is_admin(), so the same rule applies to it.
const PLATFORM_RPCS = new Set([
  'platform_is_admin', 'platform_require_admin',
  'platform_recipes', 'platform_update_recipe', 'platform_delete_recipe', 'platform_restore_recipe', 'platform_purge_recipes',
  'household_context', 'platform_create_owner_invite', 'platform_list_invites', 'platform_revoke_invite', 'platform_households',
  'platform_set_household_disabled', 'platform_set_household_scans', 'platform_remove_member', 'platform_get_settings',
  'platform_update_settings', 'platform_audit_log',
]);

// Direct table writes clients may make, all under RLS. Anything else goes through RPCs.
const CLIENT_WRITES = {
  contacts_trades_contacts: 'DELETE,INSERT,UPDATE',
  home_bills_bills: 'DELETE,INSERT,UPDATE',
  home_bills_categories: 'DELETE,INSERT,UPDATE',
  home_bills_payers: 'INSERT',
  important_dates: 'DELETE,INSERT,UPDATE',
  meal_planner_recipes: 'INSERT,UPDATE',
};

// Functions anyone (including signed-out requests) may run: pure helpers that read no tables.
const ANON_EXECUTE = new Set(['meal_planner_valid_ingredients', 'meal_planner_valid_steps', 'shopping_key', 'shopping_receipt_key']);

test('catalogue guard: every table, function and grant is household-scoped or reviewed', async () => {
  const h = await createHouseholds();
  try {
    const rows = async text => (await h.db.query(text)).rows;
    const problems = [];

    const tables = await rows(`
      select c.relname as name, c.relrowsecurity as rls,
        coalesce((select a.attnotnull from pg_attribute a
          where a.attrelid = c.oid and a.attname = 'household_id' and not a.attisdropped), false) as scoped,
        coalesce((select array_agg(concat_ws(' ', p.qual, p.with_check)) from pg_policies p
          where p.schemaname = 'public' and p.tablename = c.relname), '{}') as policies,
        exists (select 1 from information_schema.role_table_grants g
          where g.table_schema = 'public' and g.table_name = c.relname
            and g.grantee in ('anon', 'authenticated', 'PUBLIC')) as granted
      from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
      order by 1`);
    const byName = new Map(tables.map(table => [table.name, table]));
    const householdScoped = table => table.scoped && table.policies.length > 0
      && table.policies.every(policy => policy.includes('current_household_id'));

    for (const table of tables) {
      if (!table.rls) problems.push(`${table.name}: row level security is off`);
      if (RPC_ONLY_TABLES[table.name]) {
        if (table.granted) problems.push(`${table.name}: RPC-only table has client privileges`);
      } else if (SHARED_TABLES[table.name]) {
        // Reviewed individually in its module's tests.
      } else if (PENDING_TABLES[table.name]) {
        if (householdScoped(table)) problems.push(`${table.name}: now household-scoped; remove it from PENDING_TABLES (${PENDING_TABLES[table.name]})`);
      } else if (!householdScoped(table)) {
        problems.push(`${table.name}: needs a not-null household_id and policies using current_household_id(), or a reviewed allowlist entry`);
      }
    }
    for (const name of [...Object.keys(PENDING_TABLES), ...Object.keys(RPC_ONLY_TABLES), ...Object.keys(SHARED_TABLES)]) {
      if (!byName.has(name)) problems.push(`${name}: allowlisted but doesn't exist; remove the entry`);
    }

    const functions = await rows(`
      select p.proname as name, p.prosecdef as definer, p.prosrc as body,
        coalesce(p.proconfig @> array['search_path=""'], false) as empty_path,
        has_function_privilege('anon', p.oid, 'execute') as anon
      from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`);
    const names = new Set(functions.map(fn => fn.name));
    for (const fn of functions) {
      if (!fn.empty_path) problems.push(`${fn.name}: must set search_path = ''`);
      if (fn.definer && !REVIEWED_DEFINER[fn.name] && !PENDING_DEFINER[fn.name] && !PLATFORM_RPCS.has(fn.name)) {
        problems.push(`${fn.name}: security definer function is not on the reviewed list`);
      }
      if (PENDING_DEFINER[fn.name] && fn.body.includes('current_household_id')) {
        problems.push(`${fn.name}: now uses current_household_id(); move it from PENDING_DEFINER (${PENDING_DEFINER[fn.name]}) to REVIEWED_DEFINER`);
      }
      if (fn.name !== 'platform_is_admin' && /platform_is_admin|platform_require_admin/.test(fn.body) && !PLATFORM_RPCS.has(fn.name)) {
        problems.push(`${fn.name}: checks platform_is_admin() or platform_require_admin() but isn't a reviewed platform RPC`);
      }
      if (fn.anon && !ANON_EXECUTE.has(fn.name)) problems.push(`${fn.name}: signed-out requests can run it`);
    }
    for (const name of [...Object.keys(REVIEWED_DEFINER), ...Object.keys(PENDING_DEFINER), ...ANON_EXECUTE]) {
      if (!names.has(name)) problems.push(`${name}: allowlisted function doesn't exist; remove the entry`);
    }

    for (const policy of await rows(`select tablename, policyname from pg_policies
      where schemaname = 'public' and concat_ws(' ', qual, with_check) like '%platform_is_admin%'`)) {
      problems.push(`${policy.tablename}.${policy.policyname}: policies must not use platform_is_admin()`);
    }

    const writes = Object.fromEntries((await rows(`
      select table_name as name, grantee, string_agg(privilege_type, ',' order by privilege_type) as privileges
      from information_schema.role_table_grants
      where table_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC') and privilege_type <> 'SELECT'
      group by 1, 2 order by 1, 2`)).map(grant => {
      if (grant.grantee !== 'authenticated') problems.push(`${grant.name}: ${grant.grantee} may ${grant.privileges}`);
      return [grant.name, grant.privileges];
    }));
    for (const name of new Set([...Object.keys(writes), ...Object.keys(CLIENT_WRITES)])) {
      if ((writes[name] ?? '') !== (CLIENT_WRITES[name] ?? '')) {
        problems.push(`${name}: clients may ${writes[name] || 'not write'}, allowlisted ${CLIENT_WRITES[name] || 'none'}`);
      }
    }

    assert.deepEqual(problems, []);
  } finally {
    await h.close();
  }
});
