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
- `supabase/migrations/` — One numbered sequence for the shared Supabase project. Never renumber or edit an applied migration.

## Add a module

1. Create `modules/<id>/` with a `package.json` and a `module.ts`, modelled on an existing module. `module.ts` exports `defineModule({ id, name, eyebrow, description, icon, load })`. `load()` imports `src/main.ts`, which exports:
   - `mount(root, session)`: renders the module into `root` and returns `authenticate`, `pending` and `unmount`
   - `pendingOffline(user)`
   - `forgetOffline(user)`
2. Scope every style rule under the module's root class, as the existing modules do, so modules don't restyle each other. Import common code from `@home-improvement/shared` rather than copying it.
3. Add the module to the list in `hub/src/modules.ts`. That list sets the order on the main menu and in the slide-out menu.
4. If the module uses Supabase, add its schema as the next numbered migration and use `public.household_is_member()` in its access policies. Never put a database password, secret key or service-role key in the repository or the build.
5. Add its README and `REVIEW.md`, and a row in the table above. Then run `npm install` from the root so the lockfile includes the new workspace.

## Supabase settings

Home Hub signs in from one address, `https://kasjanb.github.io/home-improvement/`. In Supabase, under **Authentication → URL Configuration**:

- Set **Site URL** to `https://kasjanb.github.io/home-improvement/`.
- Make sure **Redirect URLs** allows that address. `https://kasjanb.github.io/home-improvement/**` covers it, along with any future address on the site.
- For local development, also add `http://localhost:5173/`.

Approvals live in `public.household_members`. An existing Shopping List Pal project that has already applied migrations 001 and 002 needs only [003 — Shared household members](supabase/migrations/003_shared_household_members.sql): in Supabase, open **SQL Editor → New query**, paste the entire file and click **Run** once. It copies the approvals already in `shopping_members`. After that, manage approvals in `household_members` only. A fresh project should apply all migrations in order. See [the Shopping List Pal setup](modules/shopping-list-pal/README.md#set-up-the-backend) for the Google provider and first-time approvals.

## Develop, test and deploy

Use Node.js 22 or later, and run `npm ci` from the root.

- **Local dev:** copy `hub/.env.example` to `hub/.env.local`, fill in the public Supabase project URL and publishable key, and run `npm run dev -w hub`.
- **Database tests:** `npm run test:db --workspaces --if-present` applies the migrations to an in-memory Postgres and checks each module's access rules.
- **Phone tests:** run `npx playwright install chromium` once, then `npm test -w hub`. This runs the shell's and every module's phone-browser flows against one Home Hub build with a stubbed Supabase service. Set any of these to a folder to save phone screenshots: `HUB_SCREENSHOTS`, `TODO_SCREENSHOTS` or `SHOPPING_SCREENSHOTS`.
- **Production build:** `npm run build:pages` writes the site to `site-build/`.

Pushing to `main` runs `.github/workflows/pages.yml`, which tests everything and deploys the site to GitHub Pages. You can also run **Actions → Home Improvement Pages → Run workflow**. The Actions variables `SHOPPING_LIST_PAL_SUPABASE_URL` and `SHOPPING_LIST_PAL_SUPABASE_PUBLISHABLE_KEY` hold the shared project's public values. Their names stay as they are.
