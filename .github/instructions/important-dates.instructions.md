---
applyTo: "modules/important-dates/**"
---
# Important Dates

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates the lists and forms.
- `model.ts` computes occurrences and ages; `view.ts` renders month groups and Coming up.
- `backend.ts` handles Supabase CRUD; `style.css` is scoped to the module.

## Database
- `011` creates `important_dates`; `023` backfills the founding household and scopes RLS.
- This module uses direct table CRUD under RLS, not a module-specific RPC.

## Tests and gotchas
- `npm run test:db -w important-dates`: `schema.test.mjs`.
- `npm run test:browser -- modules/important-dates/tests`: `important-dates.spec.ts`.
- Don't persist entries offline; only month expansion choices are device-local.
- Keep original February 29 dates distinct from their observed date used for countdowns.

## Decisions
- All approved members of the household manage the same dates; no cross-household sharing (2027-01-01).
- Default to the current month open; remember manual toggles. Coming up includes today and the next 30 days regardless of toggles (2026-12-31).
- Observe leap-day entries on February 28 in non-leap years. The original year is optional; no notification or offline entries (2026-12-31).
