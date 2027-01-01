# Meal Planner review

## Check on a phone

- Add a recipe, edit an ingredient and a cooking step, then reorder the steps and reopen it.
- Confirm both approved household members can view and update the same recipe.
- Delete a recipe, then check it's gone for everyone and that the platform admin can still restore it.
- Tick a few ingredients and check the active shopping list for quantities, variants, suggested aisles and skipped duplicates.
- Check dark mode, the quick-switch menu, offline messaging and delete confirmation.
- Scan a Gousto card with an oven step: check the suggested tags, the pre-heat temperature and that amounts match the household's member count (2–4).
- Search for "tomato", part of a title and a tag; filter by two tags and check only recipes with both show.
- Card scans have their own 50-a-day allowance, separate from the 20 receipt scans. A read that times out or fails on Gemini's side is given back; a card with no recipe found, or a photo Gemini rejects, still counts so bad uploads can't make unlimited calls.

## Card scanning: checked with real Gousto cards

Checked on 31 Dec 2026 with two real cards, both read on the live app:

- **Chicken Schnitzel Burger** (older layout, "Ingredients for 2 [Double for 4 people]"): title, servings, all 12 ingredients with amounts, the "You need" basics and all 8 steps matched the card. Allergen codes such as A1 and A10 were dropped.
- **Spiced Scotch Egg** (newer layout, x2/x3/x4 table): all 10 x2 amounts, the basics and all 8 steps matched. Fixed afterwards: baking paper (equipment) was listed as an ingredient, and the first two reads timed out. Card reads now use Gemini's low thinking level with a longer timeout.
- Step boxes now grow to show each multi-line step in full.

Rechecked after the fixes: the newer-layout card read first time, without baking paper.

## Ideas and deferred features

- Highlight ingredients or steps Gemini was unsure about, instead of a single check-everything note.
- Consider a weekly calendar, ingredient scaling and private saved photos only if needed.
