# Contacts & Trades

Open **Contacts & Trades** from either Home Hub menu. All approved members of your household can search, add, edit and remove the same contacts. Choose Trades, Health, Work, Services or Other and enter a name or company. Add any useful contact details; notes can include a phone extension, what a tradesperson did, the price and whether you would hire them again.

Tap a number to open the dialer, an email address to open your email app, an address to look it up in Maps, or **Website** to visit the site. Only the chosen address is sent to Google Maps.

After you’ve loaded the directory, Home Hub saves a copy on this device under your approved account and household. Offline, you can search and use the dialer, but you need a connection to change contacts. Calls, email, Maps and websites still depend on your device and connection. Signing out removes your saved copy.

## Set up the backend

[010 — Contacts & Trades](../../supabase/migrations/010_contacts_trades.sql) applies automatically: merging it to `main` runs **Actions → Supabase migrations** (see [Database migrations](../../README.md#database-migrations)). Once that run is green, reload Home Hub. The migration uses the existing household approvals; it doesn’t require another Google sign-in configuration. [023 — Households for Contacts & Trades and Important Dates](../../supabase/migrations/023_households_contacts_dates.sql) moves existing contacts into “Our home” and keeps each household’s contacts private to it.
