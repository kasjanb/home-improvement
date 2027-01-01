---
applyTo: "modules/home-bills/**"
---
# Home Bills

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates list, editor and category management.
- `model.ts` computes payment schedules and totals; `view.ts` renders the UI; `backend.ts` wraps Supabase access.

## Database
- `007` creates `home_bills_bills` and `home_bills_payers`; `018` adds schedules and `home_bills_categories`.
- `024` scopes bills, payers and categories to the household and adds `home_bills_payers_view`, `home_bills_uncategorize`, and member/household payer seeding.
- `029` backfills individual payers for existing founding-household members.

## Tests and gotchas
- `npm run test:db -w home-bills`: `schema.test.mjs`, `households.test.mjs`.
- `npm run test:browser -- modules/home-bills/tests`: `home-bills.spec.ts`.
- Filter both bills and totals by payer; archives are excluded from all totals.
- Use the payer view for current preferred names; don't rewrite historical bill references when someone leaves.

## Decisions
- Every member gets a preferred-name payer alongside Joint; the payer and its bills survive departure (2027-01-01).
- Monthly and annual are scheduled payments, not bank debit predictions. Clamp missing days to month end (2026-12-31).
- Skip months recur; finite plans count start and skip months in the term. The year total covers the full calendar year (2026-12-31).
- Deleting a category keeps bills as Uncategorized. No offline financial data without an explicit decision (2026-12-31).
