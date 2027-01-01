# Important Dates

Open **Important Dates** from the Home Hub menu. All approved members of your household can add, edit and remove the same birthdays, anniversaries and other dates. Pick a day and month, and optionally enter the original year to show the age or anniversary number at the next occurrence.

Tap a month heading to expand or collapse its dates. By default, the current month is open and other months show a count. The browser remembers any months you open or close on this device. **Coming up** includes today and the next 30 days, even if those months are collapsed. February 29 dates are observed on February 28 in non-leap years, but still appear as February 29 in the month list. The module needs a connection and does not store entries offline or send notifications.

## Supabase setup

The [Important Dates migration](../../supabase/migrations/011_important_dates.sql) applies automatically: merging it to `main` runs **Actions → Supabase migrations** (see [Database migrations](../../README.md#database-migrations)). Once that run is green, open [Important Dates](https://kasjanb.github.io/home-improvement/#/important-dates) from an approved account. [Migration 023](../../supabase/migrations/023_households_contacts_dates.sql) moves existing dates into “Our home” and keeps each household’s dates private to it.

## Tests and screenshots

Run `npm run test:db -w important-dates` and `npm test -w hub -- important-dates`. Set `DATES_SCREENSHOTS` to an output folder to save light and dark phone screenshots with sample dates.
