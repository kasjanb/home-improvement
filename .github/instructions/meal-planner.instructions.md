---
applyTo: "modules/meal-planner/**"
---
# Meal Planner

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates recipes, editing and card review.
- `model.ts`, `view.ts` and `backend.ts` cover form rules, UI and Supabase calls.
- `scan.ts` calls `scan-receipt` in `recipe_card` mode; `shopping.ts` sends selected ingredients to the active list.

## Database
- `012` creates `meal_planner_recipes` and ingredient/step validators.
- `026` adds household ownership, insert stamping, credits, soft-delete RPC and platform recipe edit/delete/restore/purge RPCs.
- Recipe reads are a reviewed sharing exception; writes must not bypass ownership or the explicit audited admin RPCs.

## Tests and gotchas
- `npm run test:db -w meal-planner`: `schema.test.mjs`, `households.test.mjs`, `scan-card.test.mjs`.
- `npm run test:browser -- modules/meal-planner/tests`: `meal-planner.spec.ts`.
- Run `npm run test:db -w shopping-list-pal` as well for Edge Function changes.
- Ingredients add to the caller's private shopping list; exact name/variant duplicates remain unchanged.

## Decisions
- Recipes are shared; the contributing household or platform admin may edit or delete. Credit shows household name only (2027-01-01).
- Soft-deleted recipes are hidden and restorable; only a manual admin purge removes recipes deleted more than 90 days ago (2027-01-01).
- Gousto drafts use the two-person amounts and include pantry basics, not equipment; users must review and save explicitly (2026-12-31).
- Servings are descriptive, not a scaling control. Meal Planner requires a connection (2026-12-31).
- 50 card scans per person daily, separate from 20 receipts, with app-wide caps and a household switch (2027-01-01).
