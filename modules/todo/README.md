# To Do

[Review list](REVIEW.md) · [Home Hub guide](../../README.md)

A [Home Hub](../../README.md) module for household to-dos. **Household** is one list only members of your household can see and tick off. **Mine** is your own private list; nobody else can see it.

- **Add** a task with an optional due date and time. On Household it goes to the shared list; on Mine it stays private.
- **Notes** (optional, up to 2,000 characters) hold details such as a phone number or an address. Add them with **Add notes** or in **Edit**. They show under the task title, two lines at a time with **Show more**, and in History. Phone numbers open the dialler, address lines open Maps (Apple Maps on iPhone and iPad, Google Maps elsewhere), and web links and email addresses open too. Notes on Mine tasks are private like the task.
- **Tap** a task to cross it off. It records the time and who did it, for example *Done 14:32 · Bob*. Tap again to un-cross it, which clears that record.
- **Repeating tasks:** under **Add a due date** or **Edit**, set a due date and choose **Daily**, **Weekly** or **Every 2 weeks**. Crossing off the task creates its next occurrence on the same list with the same notes and time. The next date is calculated from the old due date, not from when you ticked it. If you complete it offline, the next occurrence appears after sync. Un-crossing the old task does not remove or duplicate the next occurrence.
- Crossed-off tasks stay in a **Done** section until you archive them. Use **Archive** on one task or **Archive all done** for the whole list. Archived tasks move to **History**, grouped by the day you archived them. History shows when each task was done, by whom and which list it was on. You see Household history plus your own private tasks.
- **Repeat** in History adds a fresh, open copy to the original list with the same title and notes. It leaves the archived task alone and doesn't copy its old due date, time or repeat schedule.
- **Edit** opens a task to change its name, notes, due date, time or repeat schedule, or to move it between Household and Mine. Removing the due date also clears the repeat schedule. From Edit you can archive crossed-off tasks or permanently delete any task. Delete also works in History and always asks for confirmation.
- **Due dates** are colour coded:

  | Colour | When |
  |---|---|
  | Green | More than 3 days left |
  | Amber | 1–3 days left |
  | Strong amber | Due today |
  | Red, with an **Overdue** label | Past the due date and time |

  Tasks without a time are due by the end of their day. Open tasks are sorted by due date, so overdue tasks come first and tasks with no date come last.
- **Offline:** after you've opened To Do online on a device, it reopens your saved lists offline. New tasks and copies from History appear immediately and sync when you reconnect, alongside crossing tasks off or un-crossing them. Offline ticks keep the time you tapped. Editing, archiving and deleting need a connection. Signing out clears this device's saved lists and any unsynced changes.

Theme, full screen and sign-out are in the Home Hub menu.

Ideas and things to review are kept in [the To Do review list](REVIEW.md).

## Set up the backend

To Do uses Home Hub's Supabase project, Google sign-in and approved people. Approvals live in `public.household_members` (see [Supabase settings](../../README.md#supabase-settings)).

These migrations apply automatically, in order, when they're merged to `main` (see [Database migrations](../../README.md#database-migrations)). They need migration 003. To Do needs no sign-in settings of its own.

1. [004 — To Do](../../supabase/migrations/004_todo.sql)
2. [005 — Fix moving and deleting household tasks](../../supabase/migrations/005_todo_bump_where.sql)
3. [006 — Task notes](../../supabase/migrations/006_todo_notes.sql)
4. [017 — Offline additions and repeating tasks](../../supabase/migrations/017_todo_offline_and_repeat.sql)
5. [Household isolation](../../supabase/migrations/024_todo_households.sql), after the households foundation.

Names next to crossed-off tasks use each household member's preferred name, falling back to their Google profile.
Saved lists and queued changes belong to the current account and household. When To Do confirms you joined a different household, it clears the old lists and does not send their queued changes to the new household.
Realtime task deletes cannot be filtered by household in Supabase; those events carry only a task UUID and trigger a refresh of the caller's own lists.

## Develop locally

Run To Do inside Home Hub; see [Develop, test and deploy](../../README.md#develop-test-and-deploy).

- `npm run test:db -w todo` applies the To Do migrations and their prerequisites to an in-memory Postgres and checks the access rules and task functions. It also fails on any UPDATE or DELETE without a WHERE clause, because Supabase rejects those on API requests (pg-safeupdate) while the test database doesn't.
- `npm test -w hub` includes the To Do phone-browser flows in `tests/todo.spec.ts`. Set `TODO_SCREENSHOTS=<folder>` to save phone screenshots.
