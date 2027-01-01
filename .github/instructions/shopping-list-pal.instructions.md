---
applyTo: "modules/shopping-list-pal/**"
---
# Shopping List Pal

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates the list, history, scanning and spending.
- `model.ts`, `view.ts`, `text.ts`, `backend.ts` and `sync.ts` cover list state, UI, naming, RPCs and queued checkmarks.
- `receipt.ts` matches lines; `scan*.ts` prepare photos, call the Edge Function and review results.
- `spending.ts`, `money.ts`, `spend-view.ts` and `report-view.ts` cover prices and reports.

## Database
- `001`/`002` create `shopping_trips`, `shopping_items` and `shopping_*` list RPCs; `022` scopes them and seeds the active trip.
- `008`/`009` add stores, products, spend, purchases and price/report RPCs; `030` scopes those, receipt data and past-trip edits.
- `013` adds receipt imports, aliases and scan usage; `016` splits scan allowances. `030` enforces household switches and app-wide caps.
- `014`/`015`/`019` add carry-over, past-trip edits and suggestions; `028` adds dictionary/votes and dictionary RPCs.

## Tests and gotchas
- `npm run test:db -w shopping-list-pal`: `schema.test.mjs`, `receipt-match.test.mjs`, `scan-function.test.mjs`.
- `npm run test:browser -- modules/shopping-list-pal/tests`: `shopping.spec.ts`.
- Only queue checkmarks offline; never replay a finished trip's queue into a different trip.
- Re-encode scans and cover private content before sending; keep typed entry and the review step.

## Decisions
- Carry over unchecked items by default at finish; fourth consecutive carry-over flags review. Finished trip history stays intact (2026-12-31).
- Budget records the amount paid after rewards; UK Monday–Sunday weeks use receipt dates. Compare exact product/variant at the same store only (2026-12-31).
- Confirmed receipt totals count even without line prices; sum prices alone only when marked complete (2026-12-31).
- Share only dictionary names/categories: roughly 200 common UK starters, household contributions require at least three households by default (2027-01-01).
- Stores are private: new households start with none; the founding household keeps its stores (2027-01-01).
- Separate 20 receipt / 50 card scans per person daily, with whole-app caps and a per-household switch (2027-01-01).
