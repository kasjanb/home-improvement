# Meal Planner review

## Check on a phone

- Add a recipe, edit an ingredient and a cooking step, then reorder the steps and reopen it.
- Confirm both approved household members can view and update the same recipe.
- Tick a few ingredients and check the active shopping list for quantities, variants, suggested aisles and skipped duplicates.
- Check dark mode, the quick-switch menu, offline messaging and delete confirmation.

## Card scanning: check with real Gousto cards

Built and tested only with synthetic cards and a stubbed Gemini API so far. Scan at least two real printed cards (front and back) and compare the draft with each card: title, servings, every ingredient amount, and step order and wording. Note any recurring misreads here so the prompt can be tuned.

## Ideas and deferred features

- Let scanning choose the 2- or 4-person amounts when a card prints both.
- Highlight ingredients or steps Gemini was unsure about, instead of a single check-everything note.
- Consider a weekly calendar, ingredient scaling and private saved photos only if needed.
