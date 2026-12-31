# Home Bills

Open **Home Bills** from the Home Hub menu. Everyone approved for Home Hub can see and edit the same bills. A payer is just a reusable label: choose **Joint**, choose a name already in use, or choose **Add a payer…**. Selecting a payer filters both the bills and their totals; **Everyone** shows the full list.

Add the name, GBP amount, category and scheduled payment day. For annual bills, also pick the payment month. The scheduled day is what you enter, not a prediction of when the bank will debit the account. Annual bills and their category totals are separate and never added to monthly costs.

Optionally mark a date as **Review** or **Renewal**. The bill flags it as **Due soon** within 30 days, **Due today** on the date or **Overdue** afterwards. These cues only appear in the app; they do not send notifications. Home Bills needs a connection and does not save bills for offline viewing or editing.

## Supabase setup

The [Home Bills migration](../../supabase/migrations/007_home_bills.sql) applies automatically: merging it to `main` runs **Actions → Supabase migrations** (see [Database migrations](../../README.md#database-migrations)). Then open [Home Bills](https://kasjanb.github.io/home-improvement/#/home-bills) using an approved Home Hub account. The migration adds Home Bills tables; it does not change existing modules' tables or approvals.

## Tests and screenshots

Run `npm run test:db -w home-bills` for the schema and `npm test -w hub -- home-bills` for the phone flows. Set `BILLS_SCREENSHOTS` to an output folder to save light and dark phone screenshots using sample bills.
