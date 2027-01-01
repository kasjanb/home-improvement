# Home Hub

Home Hub is one installable app for everyday chores across invited households.
The Vite/TypeScript PWA runs on GitHub Pages; Supabase provides Postgres and Google sign-in.
The Supabase `scan-receipt` Edge Function uses Gemini for receipts and recipe cards.

## Map

- `hub/`: app shell, module registry, auth/session lifecycle, settings, onboarding and admin UI, PWA.
- `modules/`: shopping-list-pal, todo, home-bills, contacts-trades, important-dates, meal-planner.
- `shared/`: workspace package `@home-improvement/shared` and cross-module DB test harness.
- `supabase/`: numbered migrations and Edge Functions for the shared backend.
- `scripts/`: Pages assembly after the Hub build; guide check; workflow wait helper for backups and migrations; bank holiday refresh.
- `.github/workflows/`: Pages build/deploy, Supabase migration/function deploy, nightly encrypted database backup and weekly gov.uk bank holiday refresh.

## Run from the repository root

- Use Node.js 22 (CI version); install with `npm ci`.
- Copy `hub/.env.example` to `hub/.env.local`, set the public Supabase URL/key, then `npm run dev -w hub`.
- Install the browser once with `npx playwright install chromium`.
- All DB tests: `npm run test:db --workspaces --if-present`.
- All browser tests: `npm test -w hub`.
- Full suite before shipping: `npm run test:db --workspaces --if-present && npm test -w hub`.
- Production build: `npm run build:pages` (writes `site-build/`).

Test output is quiet by default (dot reporters: failures plus a summary). For
full output add `-- --test-reporter=spec` (DB) or `-- --reporter=list` (browser).
`npm run check:guides` fails on guide paths or npm scripts that don't exist (runs in CI).

Run only the changed area's tests while working. Browser selectors are relative
to the repository; for example, `npm run test:browser -- modules/todo/tests`.
Use no selector only when you intend to run every browser test.

| Area | DB / local tests | Browser selector for `npm run test:browser --` |
|---|---|---|
| Hub | `npm run test:db -w hub` | `hub/tests` |
| Shared / Supabase | `npm run test:db -w shared` | `hub/tests` for shell integration |
| Shopping List Pal | `npm run test:db -w shopping-list-pal` | `modules/shopping-list-pal/tests` |
| To Do | `npm run test:db -w todo` | `modules/todo/tests` |
| Home Bills | `npm run test:db -w home-bills` | `modules/home-bills/tests` |
| Contacts & Trades | `npm run test:db -w contacts-trades` | `modules/contacts-trades/tests` |
| Important Dates | `npm run test:db -w important-dates` | `modules/important-dates/tests` |
| Meal Planner | `npm run test:db -w meal-planner` | `modules/meal-planner/tests` |

Supabase changes also need the affected module's DB tests; run Shopping's DB
script for `scan-receipt` and Meal Planner's for recipe-card behavior.

## Hard rules

- Every SQL `UPDATE` and `DELETE` needs a `WHERE` clause (`pg-safeupdate`).
- Security-definer functions use `search_path = ''` and schema-qualified references.
- Number new migrations after the latest on `main`; rebase and re-check the number before pushing.
- Re-read the current function body on `main` before any `CREATE OR REPLACE`. Never edit applied migrations.
- Scope every household table and function to its household; changes must pass the isolation harness and catalogue guard.
- Only recipes and the product-name dictionary are shared across households.
- No in-app god mode, including for platform admins. Full diagnostics stay in the 2FA-protected Supabase dashboard.
- Sign-ins last at most eight hours from the original Supabase session creation, not the last JWT refresh.
- Cloud AI may process data, but never names, emails or addresses. Don't send identifying metadata or log scan content.
- Never commit secrets or ask the user to run SQL or paste secrets.

## Workflow and decisions

- Read the matching [area guide](instructions/) for its file map, DB ownership, scoped test files and Decisions list.
- Don't re-ask recorded decisions. Put ideas in the module's `REVIEW.md` (shell ideas in `hub/REVIEW.md`).
- Add a feature module in its own folder and register it in `hub/src/modules.ts`; keep styles scoped.
- If a guide and the code disagree, trust the code and fix the guide in the same change.
- Only one session at a time should change the database (migrations, schema, Edge Functions).
- Update the relevant instructions in the same commit when structure, commands, rules or decisions change.
- Run the full suite once before shipping. Once it passes, ship straight to `main`.
- Confirm **Home Improvement Pages** succeeds after pushing app or package changes.
- On backend changes, GitHub Actions applies migrations and deploys Edge Functions automatically.
- Check **Supabase migrations** separately for backend pushes; Pages does not wait for it.
- The [user guide](../README.md) covers installation, first-time setup and Diagnostics.
