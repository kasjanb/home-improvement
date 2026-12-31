# Important Dates

Open **Important Dates** from the Home Hub menu. All approved household members can add, edit and remove the same birthdays, anniversaries and other dates. Pick a day and month, and optionally enter the original year to show the age or anniversary number at the next occurrence.

The month list keeps each saved date. **Coming up** includes today and the next 30 days. February 29 dates are observed on February 28 in non-leap years, but still appear as February 29 in the month list. The module needs a connection and does not store entries offline or send notifications.

## Supabase setup

In the existing Home Hub [Supabase SQL Editor](https://supabase.com/dashboard/project/yytbjoifwvcljsbjgvqg/sql/new), paste the complete [Important Dates migration](../../supabase/migrations/011_important_dates.sql) into a new query and click **Run** once. Then open [Important Dates](https://kasjanb.github.io/home-improvement/#/important-dates) from an approved account.

## Tests and screenshots

Run `npm run test:db -w important-dates` and `npm test -w hub -- important-dates`. Set `DATES_SCREENSHOTS` to an output folder to save light and dark phone screenshots with sample dates.
