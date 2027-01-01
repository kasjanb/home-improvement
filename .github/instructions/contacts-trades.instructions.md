---
applyTo: "modules/contacts-trades/**"
---
# Contacts & Trades

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates search, edit and cached opening.
- `model.ts` holds categories and validation; `view.ts` renders contacts and links.
- `backend.ts` handles Supabase CRUD; `cache.ts` holds the offline copy.

## Database
- `010` creates `contacts_trades_contacts`; `023` backfills the founding household and scopes RLS.
- This module uses direct table CRUD under RLS, not a module-specific RPC.

## Tests and gotchas
- `npm run test:db -w contacts-trades`: `schema.test.mjs`.
- `npm run test:browser -- modules/contacts-trades/tests`: `contacts.spec.ts`.
- Key the cache to both approved user and household, and clear it on sign-out.
- External apps receive only the field explicitly opened; never send contact records to AI.

## Decisions
- All approved household members can edit the same directory; entries are private to the household (2027-01-01).
- Keep Trades, Health, Work, Services and Other; use free-form notes for job history for now (2026-12-31).
- Offline search and dialer are allowed after loading; edits require a connection. Map lookup sends only the selected address (2026-12-31).
