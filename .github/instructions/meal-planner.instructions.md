---
applyTo: "modules/meal-planner/**"
---
# Meal Planner

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates recipes, editing and card review.
- `model.ts`, `view.ts` and `backend.ts` cover form rules, tag groups, search, UI and Supabase calls.
- `scan.ts` calls `scan-receipt` in `recipe_card` mode; `shopping.ts` sends selected ingredients to the active list.

## Database
- `012` creates `meal_planner_recipes` and ingredient/step validators.
- `026` adds household ownership, insert stamping, credits, soft-delete RPC and platform recipe edit/delete/restore/purge RPCs.
- `032` adds `meal_planner_tags` (fixed list), recipe `tags`/`oven_temperature`, the tag trigger, `meal_planner_card_context()` and admin tag RPCs; `platform_update_recipe` also takes tags.
- Recipe reads are a reviewed sharing exception; writes must not bypass ownership or the explicit audited admin RPCs.

## Tests and gotchas
- `npm run test:db -w meal-planner`: `schema.test.mjs`, `households.test.mjs`, `scan-card.test.mjs`.
- `npm run test:browser -- modules/meal-planner/tests`: `meal-planner.spec.ts`.
- Run `npm run test:db -w shopping-list-pal` as well for Edge Function changes.
- Ingredients add to the caller's private shopping list; exact name/variant duplicates remain unchanged.
- Recipes store tag slugs (`chicken`, `oven`); labels live only in `meal_planner_tags.name`, group labels in `tagGroups` (`model.ts`). Search and tag filters run client-side over loaded recipes.

## Decisions
- Recipes are shared; the contributing household or platform admin may edit or delete. Credit shows household name only (2027-01-01).
- Soft-deleted recipes are hidden and restorable; only a manual admin purge removes recipes deleted more than 90 days ago (2027-01-01).
- Gousto drafts use the amounts for the household's member count, clamped to 2–4 (2 is normal), with no people picker; they include pantry basics, not equipment; users review and save explicitly (2027-01-01).
- Tags: one fixed, grouped list managed by the platform admin (Admin → Recipe tags); households can't create tags. Tags follow the recipe edit rule; never Vegetarian with a meat or fish tag; multi-tag filters match all (2027-01-01).
- Card scans suggest tags and the oven temperature for the user to confirm. Oven shows a badge and a "Pre-heat the oven to X °C" line (2027-01-01).
- Search matches part of the name, an ingredient or a tag, ignoring capitals and simple plurals. Tags are stored by stable slug so labels can be translated later (2027-01-01).
- Servings are descriptive, not a scaling control. Meal Planner requires a connection (2026-12-31).
- 50 card scans per person daily, separate from 20 receipts, with app-wide caps and a household switch (2027-01-01).
