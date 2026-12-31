# Shopping List Pal review list

## Features to review

### Dictation: add directly or remove

User feedback:

> I think we can give the dictation option a miss, it doesn't add the itesm directly to the list just creates speach to text and you still need to click add manually it's not good function in the Shopping List Pal I feel, probably add it to the review list

Review whether dictation should add an item directly or whether to remove the in-app microphone and leave phone-keyboard dictation available. The current behavior is unchanged.

### Finish and carry over unchecked items: check in a real shop

User request:

> if something wasn't in the store but I have completed the shopping and that item stays on the list unchecked - I wantto be able to finish the current shopping list, transfer the unchecked items into a new shopping list and archive the rest into the history.

Built: when items are still unchecked, **Finish shopping** offers **Finish and carry over N items** as the recommended choice, plus **Finish with a blank list** and **Keep shopping**. The finished trip stays in history exactly as it was, with the unbought items shown as **Skipped**. The new list gets unchecked copies with the same name, quantity, variant and category, in the same order, and the other phone sees them straight away. Finishing and carrying over happen in one step on the server ([migration 014](../../supabase/migrations/014_shopping_carry_over.sql)), so a trip already finished on the other phone can't be finished twice. App copies that haven't updated yet still finish with a blank list.

To check after the next shop:

- Leave something unchecked, finish with **carry over**, and confirm it appears on both phones' new list.
- Open the trip in **Trip history** and check the item shows as **Skipped**.
- Decide whether items that keep getting carried over (for example, something out of stock for weeks) should eventually stop, or be marked somehow. Right now they're carried over every time until bought or removed.

### Spending: defaults to confirm

Spending tracking uses these defaults until the household confirms or changes them:

- **Budget amount:** the budget counts what was paid by card or cash after Nectar or Sparks. Basket value before redeeming rewards isn't shown separately.
- **Weeks:** weeks start on Monday, in UK time (Europe/London). Months are calendar months. Totals use the receipt date, not the day it was typed in.
- **Price comparisons:** these will compare exact products only, matched by name and variant at the same store. They won't compare equivalents across stores, such as Sainsbury's versus M&S own-brand milk.
- **Trips without a receipt total:** a confirmed receipt total always counts, even if item prices are missing. Item prices alone count only when **Every item on the receipt has a price** is ticked. Otherwise they're shown separately as priced on trips with no total.

### Receipt scanning (Phase 3): check with real receipts

Scanning is built and tested only with synthetic receipts. It reads photos with the Google Gemini API free tier through the `scan-receipt` Supabase Edge Function. Only the photos are sent: hidden photo details such as location are removed, and any areas you cover are blacked out first. No name, email or account details are sent. The household accepted that Google's free tier may use the photos to improve its products. Photos aren't stored and receipt text isn't logged. Each member can scan 20 receipts a day; Meal Planner's card scans have a separate 50-a-day allowance. A scan the reader times out on or fails to read is given back.

Before relying on it, try it on 5–10 real Sainsbury's and M&S receipts and check:

- [ ] **Total paid** matches the card or cash amount on the receipt, not the subtotal or cash handed over.
- [ ] Store and date are right.
- [ ] Every product line appears once, including on long receipts photographed in 2–3 parts.
- [ ] Prices are right to the penny, including weighed items (kg) and multiples such as "2 @ £1.10".
- [ ] Nectar Prices and Sparks offers under one product are taken off that product and shown as **saved**.
- [ ] Multi-buy and meal-deal savings, and any points redeemed, appear under **Discounts and charges** and are counted once.
- [ ] Lines marked **Matched** are really the right list item. A wrong preselection is the most important thing to report.
- [ ] After correcting a line once, scanning the same product at the same store preselects it next time.
- [ ] Faded, creased or angled photos either read correctly or clearly ask you to check.
- [ ] Typing the total by hand still works when scanning fails.

**First real use (31 Dec 2026) and fixes:**

- Reading often timed out or said it couldn't read the receipt, needing 3–4 tries. The function now asks Gemini to think less (it only needs to copy printed text, and its default high thinking was running past the time limit), allows up to 110 seconds, and quietly retries once if Google is briefly overloaded or returns an unreadable answer. Each failed try still uses one of the 20 daily scans. Check whether reading now works first time.
- A scanned M&S receipt added with **Log a shop** didn't show in the week or month totals. The saving and totals code counts logged shops, so the likeliest cause is a misread receipt date (for example the wrong year), which puts the shop outside this week and month. The prompt now spells out UK day-first dates and to ignore offer expiry dates. The review also warns when the date is more than two weeks ago, or when no date could be read. **To fix that shop:** open it in **Trip history**, check the date under the shop, tap **Edit spending** and correct **Receipt date**. If the date was right and it still isn't counted, report it.
- [ ] Reading works first time on most receipts.
- [ ] The receipt date is right, and the warning appears if it isn't recent.

Note anything wrong without sharing the photos, for example "M&S, line 'COOK SHOP BEEF' read £4.50 instead of £5.40". If results aren't good enough, the model can be changed with the `GEMINI_MODEL` secret without changing the app.

See [the plan](docs/prices-and-spending-plan.md#phase-3-receipt-scanning).

### Fixing finished trips: check in use

User request: remove or edit individual items on completed lists, for example "Carrot" and "Carrots" added twice by two people, or Spinach ticked off because it was already at home, leaving a "dead" item with no price on the receipt.

Built ([migration 015](../../supabase/migrations/015_shopping_edit_past_items.sql)): open a finished trip in **Trip history** and tap the pencil beside an item. You can rename it, change its quantity, variant or category, mark it **Bought** or **Not bought**, or **Remove from this trip**. The other phone sees the change.

- A renamed item keeps its price, and its price history moves to the new name.
- Removing an item that has a price keeps the price on the trip as an extra, so totals don't change.
- An item with a price can't be marked **Not bought**; remove its price in **Edit spending** first.
- Logged shops have no list items; change them in **Edit spending**.
- [ ] Fix today's Carrot/Carrots and Spinach this way and check the trip and totals look right.
- Still open: merging two differently named products across many trips (see **Pack sizes** below) isn't built.

### Pack sizes in price comparisons: consider in future

Not needed at first. Products sold by the pack are compared per pack. If the same name and variant covers different pack sizes, such as a 4-pack and a 6-pack, the up/down comparison can be misleading. Ways to fix this or correct the data later:

- record the pack size and its unit (for example 6 × 330 ml, or 500 g), so prices can be compared per unit;
- warn when a new price differs a lot from the last one, in case the pack size changed;
- let people edit past purchase rows to correct the pack size or quantity;
- let people merge or split products that were named inconsistently.

## Ideas

- [Prices, spending and receipt scanning](docs/prices-and-spending-plan.md): phased design for manual spending, price history and reviewed receipt imports.
