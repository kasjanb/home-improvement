# Home Improvement

Small apps for everyday household chores, published together at [Home Improvement](https://kasjanb.github.io/home-improvement/).

| App | About | Review list |
|---|---|---|
| [Shopping List Pal](apps/shopping-list-pal/README.md) | A shared supermarket checklist | [Shopping List Pal review](apps/shopping-list-pal/REVIEW.md) |
| [To Do](apps/todo/README.md) | A household to-do list plus a private list each, with due dates and history | [To Do review](apps/todo/REVIEW.md) |

## Repository layout

- `apps/<app>/` — Everything specific to an app: source, assets, tests, build config, README and `REVIEW.md` for features to check, add, remove or improve, plus ideas.
- `shared/` — The internal npm workspace `@home-improvement/shared`. It provides the Supabase client, Google sign-in and unapproved-account handling, display settings, common styles and icons. Apps bundle these imports at build time.
- `supabase/migrations/` — One numbered sequence for the shared project. App-specific schemas live here too so migrations can be applied in order. Never renumber or edit an applied migration.
- `pages/index.html` — The app directory at the root of the Pages site. `.github/workflows/pages.yml` tests the workspaces and deploys a single artifact with the index and all app builds.

## Add an app

1. Add `apps/<slug>/package.json` and a `build` script that writes a static site to `dist/`. Use relative asset URLs (for Vite, `base: './'`) so it works at `/home-improvement/<slug>/`. Keep the app's PWA manifest and service worker scoped to that path.
2. Import common code through `@home-improvement/shared` rather than copying it. Keep app-specific UI and data code inside the app. Add a README, a `REVIEW.md`, and a link in `pages/index.html`.
3. If the app uses Supabase, add its schema as the next numbered root migration, use `public.household_is_member()` in its access policies, and register its exact deployed app URL under Supabase **Authentication → URL Configuration → Redirect URLs**. Do not expose a database password, secret key or service-role key. The existing GitHub Actions variables `SHOPPING_LIST_PAL_SUPABASE_URL` and `SHOPPING_LIST_PAL_SUPABASE_PUBLISHABLE_KEY` already configure the shared project for all builds; their names stay unchanged.
4. From the repository root, run `npm install` to update the workspace lockfile, then `npm run build:pages` to assemble the combined site in `site-build/`. Push to `main` to deploy all apps together, or run **Actions → Home Improvement Pages → Run workflow** on `main`. The Pages source remains **GitHub Actions**.

## Shared household approvals

An existing Shopping List Pal project that already applied migrations 001 and 002 needs only [003 — Shared household members](supabase/migrations/003_shared_household_members.sql). In Supabase, open **SQL Editor → New query**, paste the entire file and click **Run** once. It copies the approvals already in `shopping_members` and makes `public.household_members` the source of truth without breaking existing app versions. After that, manage approvals in `household_members` only. A fresh project should apply all migrations in order.
