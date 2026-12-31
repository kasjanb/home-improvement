# To Do

[Review list](REVIEW.md) · [Home Hub guide](../../README.md)

A [Home Hub](../../README.md) module for household to-dos. **Household** is one list everyone approved can see and tick off. **Mine** is your own private list; nobody else can see it.

- **Add** a task with an optional due date and time. On Household it goes to the shared list; on Mine it stays private.
- **Tap** a task to cross it off. It records the time and who did it, for example *Done 14:32 · Bob*. Tap again to un-cross it, which clears that record.
- Crossed-off tasks stay in a **Done** section until you archive them. Use **Archive** on one task or **Archive all done** for the whole list. Archived tasks move to **History**, grouped by the day you archived them. History shows when each task was done, by whom and which list it was on. You see Household history plus your own private tasks.
- **Edit** opens a task to change its name, due date or time, or to move it between Household and Mine. From there you can also archive it or delete it permanently. Delete also works on tasks in History. Deleting always asks for confirmation, and a deleted task is gone for everyone.
- **Due dates** are colour coded:

  | Colour | When |
  |---|---|
  | Green | More than 3 days left |
  | Amber | 1–3 days left |
  | Strong amber | Due today |
  | Red, with an **Overdue** label | Past the due date and time |

  Tasks without a time are due by the end of their day. Open tasks are sorted by due date, so overdue tasks come first and tasks with no date come last.
- **Offline:** after you've opened To Do online on a device, it reopens your saved lists offline. You can still cross tasks off and un-cross them. Those taps sync when you reconnect and keep the time you tapped. Adding, editing, archiving and deleting need a connection. Signing out of Home Hub clears this device's saved lists and any ticks that haven't synced.

Theme, full screen and sign-out are in the Home Hub menu.

Ideas and things to review are kept in [the To Do review list](REVIEW.md).

## Set up the backend

To Do uses Home Hub's Supabase project, Google sign-in and approved people. Approvals live in `public.household_members` (see [Supabase settings](../../README.md#supabase-settings)).

In Supabase, open **SQL Editor → New query**. Paste the whole of [004 — To Do](../../supabase/migrations/004_todo.sql) and click **Run** once. Migration 003 must already be applied. To Do needs no sign-in settings of its own.

Names next to crossed-off tasks come from each person's Google profile.

## Develop locally

Run To Do inside Home Hub; see [Develop, test and deploy](../../README.md#develop-test-and-deploy).

- `npm run test:db -w todo` applies every migration to an in-memory Postgres and checks the access rules and task functions.
- `npm test -w hub` includes the To Do phone-browser flows in `tests/todo.spec.ts`. Set `TODO_SCREENSHOTS=<folder>` to save phone screenshots.
