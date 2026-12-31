# Home Bills

Open **Home Bills** from the Home Hub menu. Everyone approved for Home Hub can see and edit the same bills. A payer is just a reusable label: choose **Joint**, choose a name already in use, or choose **Add a payer…**. Selecting a payer filters both the bills and their totals; **Everyone** shows the full list.

Add the name, GBP amount and scheduled payment day. For annual bills, also pick the payment month. The scheduled day is what you enter, not a prediction of when the bank will debit the account. Use **Manage categories** from the list or bill form to add, rename or delete shared categories. Deleting a category keeps its bills and marks them **Uncategorized**.

For monthly bills, mark any **Skip months** that recur every year. For a finite payment plan, enter an inclusive end date or choose a start date and number of calendar months. The start month counts as month one, including any skipped months; the computed end date can be edited later. Payments scheduled for a day the month doesn't have count on its last day.

**Monthly total** counts monthly bills scheduled this month; **Annual total** counts annual bills scheduled this year. The separate **year total** counts all scheduled payments in the calendar year, including payments scheduled earlier in the year. All three respect skipped months and plan dates. **Archive** keeps a bill under **Archived bills** and removes it from every total; restore it later or permanently **Delete** it after confirmation.

Optionally mark an exact date as **Review** or **Renewal**. Exact dates are **Due soon** within 30 days, **Due today** on the date and **Overdue** afterwards. A renewal can instead use a recurring month: it's **Due soon** within 30 days before the month, **Due this month** during it and **Overdue** for 30 days after it ends. These cues only appear in the app; they do not send notifications. Home Bills needs a connection and does not save bills for offline viewing or editing.

## Supabase setup

Home Bills migrations apply automatically on pushes to `main` via **Actions → Supabase migrations** (see [Database migrations](../../README.md#database-migrations)). They preserve existing bills and approvals. Open [Home Bills](https://kasjanb.github.io/home-improvement/#/home-bills) using an approved Home Hub account.

## Tests and screenshots

Run `npm run test:db -w home-bills` for the schema and `npm test -w hub -- home-bills` for the phone flows. Set `BILLS_SCREENSHOTS` to an output folder to save the phone screenshots using sample bills.
