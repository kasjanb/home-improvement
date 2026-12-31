# Home Hub

Home Hub is one installable web app for everyday household chores, published at [kasjanb.github.io/home-improvement](https://kasjanb.github.io/home-improvement/). It opens on a main menu with a tile for each module:

| Module | About | Review list |
|---|---|---|
| [Shopping List Pal](modules/shopping-list-pal/README.md) | A shared supermarket checklist | [Shopping List Pal review](modules/shopping-list-pal/REVIEW.md) |
| [To Do](modules/todo/README.md) | A household to-do list plus a private list each, with due dates and history | [To Do review](modules/todo/REVIEW.md) |

Platform ideas are kept in [the Home Hub review list](hub/REVIEW.md).

## Using Home Hub

- **One sign-in.** Sign in once with Google. Home Hub checks that the account is an approved household member (`public.household_members`) before opening any module. Signing out from the menu signs you out of every module and clears this device's saved data. If a module still has changes waiting to sync, Home Hub asks before it discards them.
- **Menu.** Every page has a menu button in the top-left corner. It slides out a menu with **Main menu**, every module, **Settings** and **Sign out**. Settings covers the **System**, **Light** or **Dark** theme, and **Full screen** in browsers that support it. On iPhone, Settings shows how to add Home Hub to the Home Screen instead.
- **Addresses.** Modules open at `#/<module>`, for example [`…/home-improvement/#/todo`](https://kasjanb.github.io/home-improvement/#/todo). The old app addresses, `…/shopping-list-pal/` and `…/todo/`, redirect there.
- **Install and offline.** Install Home Hub once. On iPhone, use **Safari → Share → Add to Home Screen**. On Android Chrome, use **Install app**. Every module is cached with the app, so after you've opened a module online on a device, it reopens offline and works as its README describes.

### Moving from the separate apps

Existing data stays where it is in Supabase. On a device that used the separate apps, Home Hub takes over their sign-in, theme and any changes waiting to sync, so nobody needs to sign in again. Old Home Screen icons still work: they open Home Hub, and their old offline copy removes itself. They keep the old name and icon, so it's tidier to delete them and add Home Hub to the Home Screen once.

## Repository layout

- `hub/` — The Home Hub platform shell, a Vite PWA. It holds the main menu, the slide-out menu, settings, Google sign-in, the approved-member check, routing, the single manifest and service worker, the redirects from the old app addresses, and the shell's phone tests.
- `modules/<id>/` — Everything specific to a module:
  - `module.ts`: its name, description and icon
  - `src/`: its code and styles
  - `tests/`: its database and phone tests
  - a README, and a `REVIEW.md` of features to check, add, remove or improve, plus ideas
- `shared/` — The internal npm workspace `@home-improvement/shared`: the Supabase client and sign-in helpers, the module contract (`module.ts`), display settings, common styles and icons.
- `supabase/migrations/` — One numbered sequence for the shared Supabase project. These apply to production automatically when they're merged to `main` (see [Database migrations](#database-migrations)). Never renumber or edit an applied migration.

## Add a module

1. Create `modules/<id>/` with a `package.json` and a `module.ts`, modelled on an existing module. `module.ts` exports `defineModule({ id, name, eyebrow, description, icon, load })`. `load()` imports `src/main.ts`, which exports:
   - `mount(root, session)`: renders the module into `root` and returns `authenticate`, `pending` and `unmount`
   - `pendingOffline(user)`
   - `forgetOffline(user)`
2. Scope every style rule under the module's root class, as the existing modules do, so modules don't restyle each other. Import common code from `@home-improvement/shared` rather than copying it.
3. Add the module to the list in `hub/src/modules.ts`. That list sets the order on the main menu and in the slide-out menu.
4. If the module uses Supabase, add its schema as the next numbered migration (see [naming](#naming-rule)) and use `public.household_is_member()` in its access policies. Never put a database password, secret key or service-role key in the repository or the build.
5. Add its README and `REVIEW.md`, and a row in the table above. Then run `npm install` from the root so the lockfile includes the new workspace.

## Supabase settings

Home Hub signs in from one address, `https://kasjanb.github.io/home-improvement/`. In Supabase, under **Authentication → URL Configuration**:

- Set **Site URL** to `https://kasjanb.github.io/home-improvement/`.
- Make sure **Redirect URLs** allows that address. `https://kasjanb.github.io/home-improvement/**` covers it, along with any future address on the site.
- For local development, also add `http://localhost:5173/`.

Approvals live in `public.household_members`. [003 — Shared household members](supabase/migrations/003_shared_household_members.sql) copied the approvals already in `shopping_members`. Manage approvals in `household_members` only. See [the Shopping List Pal setup](modules/shopping-list-pal/README.md#set-up-the-backend) for the Google provider and first-time approvals.

## Develop, test and deploy

Use Node.js 22 or later, and run `npm ci` from the root.

- **Local dev:** copy `hub/.env.example` to `hub/.env.local`, fill in the public Supabase project URL and publishable key, and run `npm run dev -w hub`.
- **Database tests:** `npm run test:db --workspaces --if-present` applies the migrations to an in-memory Postgres and checks each module's access rules.
- **Phone tests:** run `npx playwright install chromium` once, then `npm test -w hub`. This runs the shell's and every module's phone-browser flows against one Home Hub build with a stubbed Supabase service. Set any of these to a folder to save phone screenshots: `HUB_SCREENSHOTS`, `TODO_SCREENSHOTS` or `SHOPPING_SCREENSHOTS`.
- **Production build:** `npm run build:pages` writes the site to `site-build/`.

Pushing to `main` runs `.github/workflows/pages.yml`, which tests everything and deploys the site to GitHub Pages. You can also run **Actions → Home Improvement Pages → Run workflow**. The Actions variables `SHOPPING_LIST_PAL_SUPABASE_URL` and `SHOPPING_LIST_PAL_SUPABASE_PUBLISHABLE_KEY` hold the shared project's public values. Their names stay as they are.

## Database migrations

Nobody runs migrations by hand in the SQL Editor any more. When a push to `main` adds or changes a file in `supabase/migrations/` or `supabase/functions/`, [`.github/workflows/supabase-migrations.yml`](.github/workflows/supabase-migrations.yml) (**Actions → Supabase migrations**) does this:

1. **Check migrations.** The workflow checks the file names and runs the database tests (`npm run test:db --workspaces --if-present`). Those tests include the check that every UPDATE or DELETE has a WHERE clause, because Supabase's pg-safeupdate rejects one without it. If anything fails, nothing reaches production.
2. **Apply to production.** The official Supabase CLI (pinned in the workflow) links to project `yytbjoifwvcljsbjgvqg` and runs `supabase db push`. It applies only the migrations that aren't yet in the project's migration history (`supabase_migrations.schema_migrations`). Each file runs in a transaction, so if it fails, nothing from that file is kept, the run turns red and GitHub emails the owner.
3. **Deploy Edge Functions.** Once the migrations are applied, it deploys every function in `supabase/functions/` (currently `scan-receipt`), with JWT verification on. Function secrets such as `GEMINI_API_KEY` stay in Supabase (**Edge Functions → Secrets**) and are never in GitHub. If every receipt scan says **Sign in again**, add the repository variable `SUPABASE_FUNCTIONS_NO_VERIFY_JWT` with the value `true` (**Settings → Secrets and variables → Actions → Variables**) and rerun the workflow. The function still checks household membership itself. Don't change this in the Supabase dashboard, because the next deploy would undo it.

Only one run can push at a time, and the workflow never runs for pull requests, so forks never see the secrets. It deploys separately from the Pages workflow: both start from the same push, and Pages doesn't wait for migrations. The migration run usually finishes first because it skips the phone tests. If a migration fails, the new site may be live but its new feature will report a missing function until the migration is fixed. Check **Actions → Supabase migrations** whenever a migration is merged.

### Naming rule

- Name files `NNN_snake_case.sql`, with exactly three digits, for example `014_garden_jobs.sql`. The CLI reads the digits before the first `_` as the version and compares versions as text, so the zero padding matters.
- Rebase on `main` just before you push, and take the next free number. The workflow fails if two files share a number, or if a name doesn't match the pattern.
- Don't use `supabase migration new`: its 14-digit timestamps would sort after every `NNN` file.
- Never rename, renumber or edit a migration once it's on `main`. Fix things with a new migration.
- If someone merges a lower number after a higher one has already been applied, the push stops with "Found local migration files to be inserted before the last migration". If the two migrations don't depend on each other, run **Actions → Supabase migrations → Run workflow** with **include_all** ticked. Otherwise, renumber the unapplied file to the next free number.

### Secrets

The workflow needs two repository secrets, under **Settings → Secrets and variables → Actions → Repository secrets**:

| Secret | What it is |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Used for migrations and function deploys. A Supabase personal access token from [supabase.com/dashboard/account/tokens](https://supabase.com/dashboard/account/tokens) |
| `SUPABASE_DB_PASSWORD` | The project's database password (Supabase → **Project Settings → Database**, where you can reset it) |

A fine-grained token limited to this project needs only these permissions: **Project settings: Read** and **API keys: Read** (for `supabase link`), **Database pooling config: Read** (so `link` can save the IPv4 pooler address that GitHub runners need), and **Edge Functions: Read and write**. Database changes use the database password, not the token. Never put these in the code, in an issue or in a chat. If the database password is reset, update `SUPABASE_DB_PASSWORD` too.

### One-off baseline

The first migrations were run by hand, so the project had no migration history. Before the first automatic push, the history must record what is already there, so that `db push` doesn't try to run those files again. Run **Actions → Supabase migrations → Run workflow** once with **baseline** ticked. Its default versions, `001`–`009`, are the ones confirmed live on 2026-12-31. For each version, the baseline step:

- refuses to run if the history already has entries
- checks read-only that each version's tables and functions exist in the live database, and stops if any is missing
- runs `supabase migration repair --status applied` for exactly those versions, then pushes the rest (`010` onwards)

Pushes before the baseline stop with an error instead of re-running old migrations.
