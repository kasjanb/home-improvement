# Home Hub

Home Hub is one installable web app for everyday household chores, published at [kasjanb.github.io/home-improvement](https://kasjanb.github.io/home-improvement/). It opens on a main menu with a tile for each module:

| Module | About | Review list |
|---|---|---|
| [Shopping List Pal](modules/shopping-list-pal/README.md) | A shared supermarket checklist | [Shopping List Pal review](modules/shopping-list-pal/REVIEW.md) |
| [To Do](modules/todo/README.md) | A household to-do list plus a private list each, with due dates and history | [To Do review](modules/todo/REVIEW.md) |
| [Home Bills](modules/home-bills/README.md) | Shared bills and scheduled payments | [Home Bills review](modules/home-bills/REVIEW.md) |
| [Contacts & Trades](modules/contacts-trades/README.md) | A household contact directory | [Contacts & Trades review](modules/contacts-trades/REVIEW.md) |
| [Important Dates](modules/important-dates/README.md) | Birthdays, anniversaries, bank holidays and private gift notes | [Important Dates review](modules/important-dates/REVIEW.md) |
| [Meal Planner](modules/meal-planner/README.md) | Shared recipes and ingredients for the shopping list | [Meal Planner review](modules/meal-planner/REVIEW.md) |

Platform ideas are kept in [the Home Hub review list](hub/REVIEW.md).

## Using Home Hub

- **One sign-in for up to eight hours.** Sign in once with Google. Home Hub verifies the session and household approval at launch, when the app returns to the foreground, and on reconnect. Offline, it only opens previously approved sessions before their saved deadline. At eight hours the app locks, signs the current session out on Supabase (or retries on reconnect), and asks you to sign in again. Automatic expiry keeps saved changes for the same account. Signing out yourself from the menu clears this device's saved data; Home Hub asks first if there are changes waiting to sync.
- **Menu.** Every page has a menu button in the top-left corner. It slides out a menu with **Main menu**, every module, **Settings** and **Sign out**. Settings covers the **System**, **Light** or **Dark** theme, and **Full screen** in browsers that support it. On iPhone, Settings shows how to add Home Hub to the Home Screen instead.
- **Addresses.** Modules open at `#/<module>`, for example [`…/home-improvement/#/todo`](https://kasjanb.github.io/home-improvement/#/todo). The old app addresses, `…/shopping-list-pal/` and `…/todo/`, redirect there.
- **Install and offline.** Install Home Hub once. On iPhone, use **Safari → Share → Add to Home Screen**. On Android Chrome, use **Install app**. Every module is cached with the app, so after you've opened a module online on a device, it reopens offline and works as its README describes.
- **Updates.** Home Hub checks online at launch, when you return to the app or Main menu, and when you reconnect. You can also select **Menu → Check for updates**. Finish any unsaved work, then select **Update now** from Main menu; this reloads the app without signing out or clearing queued offline changes. If you're still on a build from before this control was added, close all Home Hub tabs and the installed app, then reopen it once.

### Moving from the separate apps

Existing data stays where it is in Supabase. On a device that used the separate apps, Home Hub takes over their theme, any changes waiting to sync, and any sign-in that's still within its eight-hour window. Old Home Screen icons still work: they open Home Hub, and their old offline copy removes itself. They keep the old name and icon, so it's tidier to delete them and add Home Hub to the Home Screen once.

## Supabase settings

Home Hub signs in from one address, `https://kasjanb.github.io/home-improvement/`. In Supabase, under **Authentication → URL Configuration**:

- Set **Site URL** to `https://kasjanb.github.io/home-improvement/`.
- Make sure **Redirect URLs** allows that address. `https://kasjanb.github.io/home-improvement/**` covers it, along with any future address on the site.
- For local development, also add `http://localhost:5173/`.

See [the Shopping List Pal setup](modules/shopping-list-pal/README.md#set-up-the-backend) for configuring the Google provider. Approvals live in `public.household_members`, not the legacy `shopping_members` table.

### Households

Sign in with Google from an invite link to join or create a household. Each person can belong to one household. **Settings** lets everyone set their preferred name or leave; owners can also rename the household, choose its UK bank holiday region for Important Dates, manage members and issue or revoke member invites. Copy or share a link when it appears; it can only be used once, expires after seven days, and cannot be retrieved again. Changing household membership clears cached module data and unsynced changes.

The **Admin** menu manages households, owner invites, scanning, platform settings, audit history and deleted shared recipes. It does not open another household's private data. While the multi-household switch is off, the admin can prepare owner invites, but nobody can redeem them or create or redeem member invites.

**Set up the first platform admin:** Sign in to Home Hub once with your primary Google account. In the Supabase dashboard, go to **Authentication → Users**, find that account and copy its user ID. In **Table Editor → public → platform_admins**, choose **Insert row**, set `user_id` to that ID, and save. Record the change in the audit log as described in [Diagnostics](#diagnostics). Reopen Home Hub to load **Admin**. For a fresh project that needs a founding member, the operator can add a `public.household_members` row with the user's `user_id`, an explicit `household_id` from `public.households`, and `role` set to `owner`. Audit that change too. Use invites after setup.

**Invite a second household:** In Home Hub, choose **Menu → Admin → Owner invites → Create owner invite**. Copy the link and open it in a separate browser profile or private window, then sign in with the second Google account and name its household. Use **Settings** to issue a member invite instead if the second account should join the same household. First-time Google accounts need **Allow new users to sign up** enabled in Supabase Auth; signing in alone does not grant household access.

### Session lifetime

[Supabase Auth](https://supabase.com/docs/guides/auth/sessions) normally issues a short-lived access JWT (one hour by default) and rotates its refresh token without a fixed session lifetime. JWT renewal does not start a new eight-hour window. Home Hub's [session migration](supabase/migrations/020_household_session_lifetime.sql) uses the original Supabase session creation time to enforce eight hours on household data requests on **any plan**, even if an access JWT has not expired. It also rejects revoked sessions and users whose household approval has been removed. If a device is offline or closed at the cutoff, Supabase cannot receive its sign-out request; Home Hub blocks access and attempts sign-out when the device comes online and the app is open.

Supabase-native time-boxing is **Pro and above** and takes effect only at the next refresh; an already-issued JWT can outlive it. No paid setting is required for Home Hub's household data cutoff. To also stop refreshes at eight hours even if Home Hub never reconnects, check the project's organization under **Supabase Dashboard → Organization → Billing**. On Pro or higher, open the project, go to **Authentication → Sessions**, set **Time-box user sessions** to `8` hours, and select **Save changes**. Leave **JWT expiry** at one hour (`3600` seconds) unless you have a separate reason to change it. On Free, this native control isn't available. The project's current plan and dashboard settings are not recorded in this repository.

## Develop, test and deploy

Use Node.js 22 and run `npm ci` from the root. Copy `hub/.env.example` to `hub/.env.local`, fill in the public Supabase project URL and publishable key, then run `npm run dev -w hub`. The [contributor guide](.github/copilot-instructions.md) lists test and build commands and links to the module guides.

For phone screenshots, set `HUB_SCREENSHOTS`, `TODO_SCREENSHOTS` or `SHOPPING_SCREENSHOTS` to an output folder before running the relevant browser tests. Those tests use a stubbed backend rather than real Google sign-in.

Pushing to `main` runs `.github/workflows/pages.yml`, which tests everything and deploys the site to GitHub Pages. You can also run **Actions → Home Improvement Pages → Run workflow**. The Actions variables `SHOPPING_LIST_PAL_SUPABASE_URL` and `SHOPPING_LIST_PAL_SUPABASE_PUBLISHABLE_KEY` hold the shared project's public values. Their names stay as they are.

## Database migrations

[**Actions → Supabase migrations**](.github/workflows/supabase-migrations.yml) tests and applies pending migrations on backend pushes to `main`, then deploys Edge Functions. Do not apply routine migrations by hand. Pages deploys independently, so the new site can be live before its backend is ready. See the [Supabase contributor guide](.github/instructions/supabase.instructions.md) for migration naming and validation.

### Secrets

The workflow needs two repository secrets, under **Settings → Secrets and variables → Actions → Repository secrets**:

| Secret | What it is |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Used for migrations and function deploys. A Supabase personal access token from [supabase.com/dashboard/account/tokens](https://supabase.com/dashboard/account/tokens) |
| `SUPABASE_DB_PASSWORD` | The project's database password (Supabase → **Project Settings → Database**, where you can reset it) |

A fine-grained token limited to this project needs only these permissions: **Project settings: Read** and **API keys: Read** (for `supabase link`), **Connection pooling: Read** (so `link` can save the IPv4 pooler address that GitHub runners need), and **Edge Functions: Read and write**. Database changes use the database password, not the token. Never put these in the code, in an issue or in a chat. If the database password is reset, update `SUPABASE_DB_PASSWORD` too.

Function secrets such as `GEMINI_API_KEY` belong in Supabase under **Edge Functions → Secrets**, not GitHub. See [receipt scan setup](modules/shopping-list-pal/README.md#set-up-receipt-scanning).

### One-off baseline

The first migrations were run by hand, so the project had no migration history. Before the first automatic push, the history must record what is already there, so that `db push` doesn't try to run those files again. Run **Actions → Supabase migrations → Run workflow** once with **baseline** ticked. Its default versions, `001`–`009`, are the ones confirmed live on 2026-12-31. For each version, the baseline step:

- refuses to run if the history already has entries
- checks read-only that each version's tables and functions exist in the live database, and stops if any is missing
- runs `supabase migration repair --status applied` for exactly those versions, then pushes the rest (`010` onwards)

Pushes before the baseline stop with an error instead of re-running old migrations.

## Backups

[**Actions → Database backup**](.github/workflows/database-backup.yml) runs nightly at 02:17 UTC, and you can run it by hand. It dumps the `public`, `auth` (accounts) and `supabase_migrations` schemas with `pg_dump`, encrypts the file with GnuPG (AES-256) and pushes only the encrypted file to the private repository [kasjanb/home-improvement-backups](https://github.com/kasjanb/home-improvement-backups). The newest 30 copies are kept; each run replaces that repository's history, so older copies are really removed. Before storing, every run decrypts the copy, restores it into a throwaway Postgres and fails unless accounts, households, members, profiles and migration history all have rows. It waits for any running **Supabase migrations** run (and vice versa), and its database connection and API call keep the free project from pausing. GitHub notifies you when a scheduled run fails.

It uses the two migration secrets plus:

| Secret | What it is |
|---|---|
| `BACKUP_PASSPHRASE` | Encryption passphrase, at least 16 characters. Keep it in your password manager: without it no backup can be opened. If you change it, older files still need the old one. |
| `BACKUP_DEPLOY_KEY` | Private half of a write deploy key on the backups repository (**home-improvement-backups → Settings → Deploy keys**). To replace it, make a new key pair, add the public half there with write access and put the private half in this secret. |

### Restore checklist

Restore into a **new, empty** Supabase project (restoring accounts over existing ones fails). You need GnuPG and Postgres 17 client tools (on a Mac: `brew install gnupg libpq`).

1. Download the newest `backups/home-hub-*.dump.gpg` from the backups repository.
2. Decrypt it (asks for the passphrase): `gpg --output home-hub.dump --decrypt home-hub-<date>.dump.gpg`.
3. In the new project, copy the **Session pooler** connection string from **Connect**, then in the terminal: `export DB='<connection string without the password>'` and `read -rs PGPASSWORD && export PGPASSWORD` (type the database password; nothing is shown).
4. Accounts first: `pg_restore --data-only --schema=auth -f auth.sql home-hub.dump`, then `psql "$DB" -v ON_ERROR_STOP=1 --single-transaction -c 'set session_replication_role = replica' -f auth.sql`.
5. App data and migration history: `pg_restore -l home-hub.dump | grep -v ' SCHEMA - public ' > restore.list`, then `pg_restore -d "$DB" -L restore.list --schema=public --schema=supabase_migrations --no-owner --exit-on-error --single-transaction home-hub.dump`.
6. Point Home Hub at the new project: update `SUPABASE_PROJECT_REF` in both workflows, the Actions variables under [Develop, test and deploy](#develop-test-and-deploy), the [migration secrets](#secrets), Google sign-in and redirect URLs (see [Supabase settings](#supabase-settings)) and the Edge Function secret `GEMINI_API_KEY`. Then run **Supabase migrations** to deploy the functions.
7. Sign in and check your household, then delete `home-hub.dump`, `auth.sql` and `restore.list`.

## Diagnostics

- **Site or backend out of date:** check **Actions → Home Improvement Pages** and, after backend changes, **Actions → Supabase migrations**. In the app, use **Menu → Check for updates**.
- **Every receipt scan says Sign in again:** set the Actions repository variable `SUPABASE_FUNCTIONS_NO_VERIFY_JWT` to `true`, then rerun **Supabase migrations**. The function still verifies household access. Don't change this in the Supabase dashboard; deployment would undo it.
- **An unapplied migration sorts before the last applied one:** use the workflow's **include_all** option only if the migrations are independent. Otherwise fix the unapplied migration in the repository.
- **Membership or invites:** check Settings or the audited Admin menu. Full data access for diagnostics and fixes is available **only in the Supabase dashboard**. The app has no impersonation or access to another household's private data, even for platform admins.

### Dashboard hardening checklist

- [ ] Enable two-factor authentication on your Supabase account and on the Google and GitHub accounts you use to sign in.
- [ ] Keep the Supabase organization membership limited to the project operator.
- [ ] Record every manual data change: in **Table Editor → public → platform_audit_log**, insert a row with `action` set to `manual`, your Auth ID as `actor`, and the affected `household_id` or `target_user` when applicable. In `details`, record what changed and why without copying private data.

Prefer read-only diagnostics in the dashboard. For example, an open shopping list is the non-removed items on the active trip for one explicit household. Read-only SQL reference (`:household_id` is a placeholder for the household UUID):

```sql
select i.name, i.quantity, i.checked
from public.shopping_items i
join public.shopping_trips t on (t.household_id, t.id) = (i.household_id, i.trip_id)
where t.household_id = :household_id
  and t.completed_at is null and i.removed_at is null
order by i.name;
```

Review logging volume and data exposure before considering the optional `pgaudit` extension for dashboard access.
