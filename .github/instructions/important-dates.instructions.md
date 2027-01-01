---
applyTo: "modules/important-dates/**"
---
# Important Dates

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates the lists and forms.
- `model.ts` computes occurrences and ages; `view.ts` renders month groups and Coming up.
- `backend.ts` handles Supabase CRUD; `style.css` is scoped to the module.
- `bank-holidays.ts` reads the bundled gov.uk `bank-holidays.json`; `regions.ts` (also used by `hub/src/bank-holiday-settings.ts`) names the regions.
- `scripts/update-bank-holidays.mjs` refreshes the JSON; `.github/workflows/bank-holidays.yml` runs it weekly, commits changes and starts Pages.

## Database
- `011` creates `important_dates`; `023` backfills the founding household and scopes RLS.
- `033` stores `kind` as a key, adds `important_date_notes` (author-private unless `shared`) and `important_dates_settings` (owner-updated `bank_holiday_region`, null is off, seeded by `household_seed_important_dates`).
- This module uses direct table CRUD under RLS, not a module-specific RPC.

## Tests and gotchas
- `npm run test:db -w important-dates`: `schema.test.mjs`.
- `npm run test:browser -- modules/important-dates/tests`: `important-dates.spec.ts`.
- Don't persist entries offline; only month expansion choices are device-local.
- Category labels live in `kindLabels` in `model.ts`; store only keys. Bank holidays are never rows in `important_dates`.
- Keep original February 29 dates distinct from their observed date used for countdowns.

## Decisions
- All approved members of the household manage the same dates; no cross-household sharing (2027-01-01).
- Notes and gift ideas are private to their author by default, enforced by RLS; the author can share one with the household. Never visible to another household (2027-01-01).
- Categories: Birthday, Anniversary, Holidays, Bank holiday, Other, stored by key for later translation (2027-01-01).
- Automatic UK bank holidays from gov.uk, bundled in the app and refreshed weekly by a workflow (no runtime third-party calls). Owners pick the region or Off in Settings; every household, including Our home, defaults to England and Wales. Shown for the next 12 months, marked Automatic, not editable (2027-01-01).
- Default to the current month open; remember manual toggles. Coming up includes today and the next 30 days regardless of toggles (2026-12-31).
- Observe leap-day entries on February 28 in non-leap years. The original year is optional; no notification or offline entries (2026-12-31).
