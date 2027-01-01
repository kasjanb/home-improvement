# Home Hub review list

Platform features to check, add, remove or improve, plus ideas. Each module keeps its own list.

## To check
- Old Home Screen icons for Shopping List Pal and To Do open Home Hub and their offline copy removes itself, on both iPhone and Android.
- Signing in from the installed iPhone app returns to Home Hub rather than Safari.
- On an installed iPhone and Android, verify an update appears on foreground or return to Main menu, and applying it keeps the Google sign-in and saved offline changes.
- Check the eight-hour expiry on a sleeping phone, including reconnecting to finish signing out.
- After household go-live, redeem an owner invite with a second Google account in a separate browser profile. Confirm the new household starts with no private data from the founding household and that shared recipes still appear. Switch back to the primary account and confirm Admin lists the second household but cannot open its private module data. See the [dashboard hardening checklist](../README.md#dashboard-hardening-checklist).

## Next building sprint

- **Language support (English, Polish, German, Simplified Chinese as beta)** – [Plan](../docs/language-support-plan.md). Decisions confirmed, queued for implementation.

## Ideas
- Review the colour scheme and overall look across Home Hub and its modules. The owner's wife wants to suggest and try changes; gather her ideas before starting design or implementation.
- Show a small summary on each main-menu tile, such as items left to buy or tasks due today.
- Let each person reorder or hide tiles on the main menu.
- Open the last-used module automatically when Home Hub starts.
- A shared household page to see and manage who is approved, without the Supabase dashboard.
- Notifications for overdue tasks or when the other shopper finishes a trip.

## Split candidates when next touched

- [Hub phone tests](tests/hub.spec.ts) — ~670 lines; separate shell/session flows from onboarding and admin.
- [Shopping orchestrator](../modules/shopping-list-pal/src/main.ts) — ~860 lines; separate list and trip history from spending and scanning.
- [Shopping DB tests](../modules/shopping-list-pal/tests/schema.test.mjs) — ~880 lines; separate checklist, spending and receipt suites.
- [Shopping phone tests](../modules/shopping-list-pal/tests/shopping.spec.ts) — ~1,100 lines; separate active list/history from spending/receipt flows.
- [To Do phone tests](../modules/todo/tests/todo.spec.ts) — ~620 lines; separate task/history flows from offline and repeats.
- Historical SQL is large too ([027 onboarding](../supabase/migrations/027_households_onboarding.sql) ~730 lines; [030 spending](../supabase/migrations/030_households_shopping_spending.sql) ~710). Keep applied migrations intact; split future work at migration boundaries.
