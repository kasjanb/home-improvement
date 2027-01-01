---
applyTo: "supabase/**"
---
# Supabase

## Map and ownership
- `migrations/` is one global `NNN_snake_case.sql` sequence. Find module-owned tables/RPCs in the matching area guide.
- Platform ownership: `003` membership; `020` session cutoff; `021` households, profiles, invites, platform settings/admin/audit and access helpers; `027` onboarding, settings and admin RPCs.
- `031` enables household onboarding and removes the `household_members.household_id` default; all membership inserts must give the household explicitly.
- Important Dates: `033` adds author-private notes and the per-household bank holiday region (public gov.uk dates are bundled in the app, not stored).
- Scanning: `013`/`016` add allowance/reservation/refund; `030` scopes spending, receipts and scan reservation. `functions/scan-receipt/index.ts` calls Gemini for both scan kinds.

## Tests and gotchas
- `npm run test:db -w shared`: `households.test.mjs`, `catalogue.test.mjs`, `onboarding.test.mjs` and `go-live.test.mjs`.
- `shared/tests/households.mjs` sets up two households and a nonmember; cover cross-household reads, writes and references.
- `npm run test:db -w shopping-list-pal`: SQL, receipt matching and `scan-function.test.mjs`; `npm run test:db -w meal-planner` includes `scan-card.test.mjs`.
- Run each affected module's DB script too. The catalogue checks table scope, definer review, search paths and write grants against the full schema.
- Use `household_id NOT NULL`, defaulting to `public.current_household_id()` where appropriate; scope RLS with `(select public.current_household_id())` and filter explicitly inside definers.
- Scope foreign references as well as row reads; no admin bypass for household data. Use optional `household_seed_<module>(uuid)` to initialize new households.
- Every update/delete needs `WHERE`; definers use `search_path = ''`. Review function bodies on `main` before replacement, rebase and check numbering before push.
- Don't edit/rename applied migrations or use the CLI's timestamp generator. Actions runs migrations then deploys functions; Pages deploys independently. See the [operator setup](../../README.md#database-migrations).
- `.github/workflows/database-backup.yml` backs up `public`, `auth` and `supabase_migrations` nightly and test-restores each copy. A new schema or key table needs adding there; it and the migrations workflow wait for each other via `scripts/wait-for-workflow.sh`. Restore checklist: [README → Backups](../../README.md#backups).

## Decisions (2027-01-01)
- Eight hours from original session creation, even after JWT refresh. One household per user; only the platform admin admits new households via owner invites.
- Owner invites are one-use (7 days); the owner names the household, then invites members. Founding household is "Our home"; its existing members are all owners.
- Owners can promote members; at least one owner must remain. Every user can set a preferred name.
- Recipes and the product-name dictionary are the only cross-household data. Stores stay private per household; new households start with no stores.
- Dictionary: curated UK starter names in `028`; a household's own names are shown to others only once 3+ households use them.
- Recipes: household or platform admin can edit/delete (including tags, `032`); deletes are soft, restorable from Admin, purged only by the admin's manual "older than 90 days" action. Credit shows the household name only.
- No in-app god mode, superuser, impersonation or "view as household". `platform_is_admin()` appears only in reviewed platform and recipe-admin RPCs; Admin sees member emails but never household data, and every action is audited.
- Fixes and diagnostics happen in the Supabase dashboard (2FA) only; record any manual data change as a `platform_audit_log` row with `action = 'manual'`.
- 20 receipt and 50 card scans per person daily; default app caps are 200 receipts and 300 cards, and each household has an on/off switch.
- Backups: free nightly encrypted `pg_dump` (GnuPG, `BACKUP_PASSPHRASE`) to the private home-improvement-backups repo, newest 30 kept, instead of Supabase Pro. Never store or upload an unencrypted dump.
- Send no names, emails or addresses to cloud AI; strip metadata, cover private content and don't store or log scan input/output.
