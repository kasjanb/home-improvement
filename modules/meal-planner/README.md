# Meal Planner

Open **Meal Planner** in [Home Hub](https://kasjanb.github.io/home-improvement/#/meal-planner). Recipes are shared with every household on Home Hub. Anyone in your household can add recipes, and edit or delete the ones your household added. Another household's recipe shows **Added by** with that household's name (never a person's) and has no Edit or Delete. Deleting hides a recipe from everyone but keeps it, so the platform admin can restore it; nothing is removed for good unless the admin purges recipes deleted more than 90 days ago. Record servings, list ingredients, and use **Move up** or **Move down** to reorder the cooking steps. Servings are a note; changing them does not scale quantities.

**Scan a card.** Tap **Scan a card**, take or choose up to three photos (front and back of a Gousto card), and tap **Read card**. Google Gemini reads the title, servings, ingredients and steps into the recipe editor as an unsaved draft. Check each line against the card, fix anything wrong, then tap **Save recipe**. Nothing is saved without that step. Drafts use the 2-person amounts: the printed list on older cards ("Double for 4 people") or the x2 column on newer cards. Items from the card's **You need** line, such as salt and oil, are added too, so untick them when sending ingredients to the shopping list if you already have them.

Scanning reuses Shopping List Pal's [`scan-receipt` Edge Function](../../supabase/functions/scan-receipt/index.ts) in its `recipe_card` mode, with the same `GEMINI_API_KEY` secret and safeguards. Photos are re-encoded on the phone, which removes location and other hidden details. Only the photos and fixed instructions are sent, never a name, email or account ID. The function checks household membership first, and photos and scanned text aren't stored or logged. Each member can scan 50 cards a day. This is separate from Shopping List Pal's 20 receipt scans, so loading cards never uses up the receipt allowance. Only successful reads count: if the reader times out or fails, the scan is given back. A read of a card with no recipe on it still counts.

Open a recipe, tick the ingredients you need, and tap **Add to Shopping List Pal**. The module suggests aisles and keeps quantities and variants. If a matching name and variant are already on the active list, the existing item stays unchanged. Meal Planner requires a connection.

## Set up the database

The [012 — Meal Planner migration](../../supabase/migrations/012_meal_planner.sql) applies automatically: merging it to `main` runs **Actions → Supabase migrations** (see [Database migrations](../../README.md#database-migrations)). Existing Google sign-in and household approvals still apply. [026 — Shared recipes across households](../../supabase/migrations/026_meal_planner_households.sql) records which household added each recipe (existing ones belong to "Our home"), makes deletes soft and adds the platform admin's recipe RPCs for the Admin menu:

- `platform_recipes(p_include_deleted)` lists recipes with their household name, `deleted_at` and `purgeable` (deleted more than 90 days ago).
- `platform_update_recipe(p_recipe, p_details)` edits any live recipe; `p_details` holds any of `title`, `servings`, `ingredients` and `steps`.
- `platform_delete_recipe(p_recipe)` and `platform_restore_recipe(p_recipe)` soft-delete and restore.
- `platform_purge_recipes()` permanently removes only recipes deleted more than 90 days ago and returns how many.

Each needs a platform admin with a live session, and every change is written to the audit log. Members use `meal_planner_delete_recipe(p_recipe)` and `meal_planner_recipe_credits()`. Scanning needs no extra setup: the function deploys from `main` in the same workflow and uses the existing Gemini secret.
