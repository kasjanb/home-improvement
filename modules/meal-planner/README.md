# Meal Planner

Open **Meal Planner** in [Home Hub](https://kasjanb.github.io/home-improvement/#/meal-planner). Both approved household members can add, edit and delete recipes. Record servings, list ingredients, and use **Move up** or **Move down** to reorder the cooking steps. Servings are a note; changing them does not scale quantities.

**Scan a card.** Tap **Scan a card**, take or choose up to three photos (front and back of a Gousto card), and tap **Read card**. Google Gemini reads the title, servings, ingredients and steps into the recipe editor as an unsaved draft. Check each line against the card, fix anything wrong, then tap **Save recipe**. Nothing is saved without that step. Drafts use the 2-person amounts: the printed list on older cards ("Double for 4 people") or the x2 column on newer cards. Items from the card's **You need** line, such as salt and oil, are added too, so untick them when sending ingredients to the shopping list if you already have them.

Scanning reuses Shopping List Pal's [`scan-receipt` Edge Function](../../supabase/functions/scan-receipt/index.ts) in its `recipe_card` mode, with the same `GEMINI_API_KEY` secret and safeguards. Photos are re-encoded on the phone, which removes location and other hidden details. Only the photos and fixed instructions are sent, never a name, email or account ID. The function checks household membership first, and photos and scanned text aren't stored or logged. Each member can scan 50 cards a day. This is separate from Shopping List Pal's 20 receipt scans, so loading cards never uses up the receipt allowance. Only successful reads count: if the reader times out or fails, the scan is given back. A read of a card with no recipe on it still counts.

Open a recipe, tick the ingredients you need, and tap **Add to Shopping List Pal**. The module suggests aisles and keeps quantities and variants. If a matching name and variant are already on the active list, the existing item stays unchanged. Meal Planner requires a connection.

## Set up the database

The [012 — Meal Planner migration](../../supabase/migrations/012_meal_planner.sql) applies automatically: merging it to `main` runs **Actions → Supabase migrations** (see [Database migrations](../../README.md#database-migrations)). Existing Google sign-in and household approvals still apply. Scanning needs no extra setup: the function deploys from `main` in the same workflow and uses the existing Gemini secret.
