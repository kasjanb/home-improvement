---
applyTo: "supabase/**"
---
# Supabase

## Map and ownership
- `migrations/` is one global `NNN_snake_case.sql` sequence. Find module-owned tables/RPCs in the matching area guide.
- Platform ownership: `003` membership; `020` session cutoff; `021` households, profiles, invites, platform settings/admin/audit and access helpers; `027` onboarding, settings and admin RPCs.
- Scanning: `013`/`016` add allowance/reservation/refund; `030` scopes spending, receipts and scan reservation. `functions/scan-receipt/index.ts` calls Gemini for both scan kinds.

## Tests and gotchas
- `npm run test:db -w shared`: `households.test.mjs`, `catalogue.test.mjs` and `onboarding.test.mjs`.
- `shared/tests/households.mjs` sets up two households and a nonmember; cover cross-household reads, writes and references.
- `npm run test:db -w shopping-list-pal`: SQL, receipt matching and `scan-function.test.mjs`; `npm run test:db -w meal-planner` includes `scan-card.test.mjs`.
- Run each affected module's DB script too. The catalogue checks table scope, definer review, search paths and write grants against the full schema.
- Use `household_id NOT NULL`, defaulting to `public.current_household_id()` where appropriate; scope RLS with `(select public.current_household_id())` and filter explicitly inside definers.
- Scope foreign references as well as row reads; no admin bypass for household data. Use optional `household_seed_<module>(uuid)` to initialize new households.
- Every update/delete needs `WHERE`; definers use `search_path = ''`. Review function bodies on `main` before replacement, rebase and check numbering before push.
- Don't edit/rename applied migrations or use the CLI's timestamp generator. Actions runs migrations then deploys functions; Pages deploys independently. See the [operator setup](../../README.md#database-migrations).

## Decisions (2027-01-01)
- Eight hours from original session creation, even after JWT refresh. One household per user; only the platform admin admits new households via owner invites.
- Recipes and the product-name dictionary are the only cross-household data. Admin recipe recovery is audited; household data has no in-app superuser.
- 20 receipt and 50 card scans per person daily; default app caps are 200 receipts and 300 cards, and each household has an on/off switch.
- Send no names, emails or addresses to cloud AI; strip metadata, cover private content and don't store or log scan input/output.
