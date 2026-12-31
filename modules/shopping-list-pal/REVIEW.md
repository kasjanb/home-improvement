# Shopping List Pal review list

## Features to review

### Dictation: add directly or remove

User feedback:

> I think we can give the dictation option a miss, it doesn't add the itesm directly to the list just creates speach to text and you still need to click add manually it's not good function in the Shopping List Pal I feel, probably add it to the review list

Review whether dictation should add an item directly or whether to remove the in-app microphone and leave phone-keyboard dictation available. The current behavior is unchanged.

### Spending: defaults to confirm

Spending tracking uses these defaults until the household confirms or changes them:

- **Budget amount:** the budget counts what was paid by card or cash after Nectar or Sparks. Basket value before redeeming rewards isn't shown separately.
- **Weeks:** weeks start on Monday, in UK time (Europe/London). Months are calendar months. Totals use the receipt date, not the day it was typed in.
- **Price comparisons:** these will compare exact products only, matched by name and variant at the same store. They won't compare equivalents across stores, such as Sainsbury's versus M&S own-brand milk.
- **Trips without a receipt total:** a confirmed receipt total always counts, even if item prices are missing. Item prices alone count only when **Every item on the receipt has a price** is ticked. Otherwise they're shown separately as priced on trips with no total.

### Receipt scanning (Phase 3): not started

Scanning is deliberately left for later. It needs:

- a private set of real, anonymised Sainsbury's and M&S receipts to test accuracy against, kept out of Git;
- the household's decision on privacy and cost: on-device only, or an opt-in cloud service with acceptable terms.

See [the plan](docs/prices-and-spending-plan.md#phase-3-receipt-scanning).

### Pack sizes in price comparisons: consider in future

Not needed at first. Products sold by the pack are compared per pack. If the same name and variant covers different pack sizes, such as a 4-pack and a 6-pack, the up/down comparison can be misleading. Ways to fix this or correct the data later:

- record the pack size and its unit (for example 6 × 330 ml, or 500 g), so prices can be compared per unit;
- warn when a new price differs a lot from the last one, in case the pack size changed;
- let people edit past purchase rows to correct the pack size or quantity;
- let people merge or split products that were named inconsistently.

## Ideas

- [Prices, spending and receipt scanning](docs/prices-and-spending-plan.md): phased design for manual spending, price history and reviewed receipt imports.
