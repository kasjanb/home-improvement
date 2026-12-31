# To Do

A to-do app for the household. **Household** is one list everyone approved can see and tick off. **Mine** is your own private list; nobody else can see it.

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
- **Offline:** after you've opened the app online on a device, it reopens your saved lists offline. You can still cross tasks off and un-cross them. Those taps sync when you reconnect and keep the time you tapped. Adding, editing, archiving and deleting need a connection. Signing out clears this device's saved lists and any ticks that haven't synced.

Open **Display settings** to choose **System**, **Light** or **Dark**, or to go **Full screen** in browsers that support it. On iPhone, use **Safari → Share → Add to Home Screen** instead.

Ideas and things to review are kept in [the To Do review list](REVIEW.md).

## Set up the backend

To Do uses the same Supabase project, Google sign-in and approved people as Shopping List Pal. Approvals live in `public.household_members` (see [the repository README](../../README.md#shared-household-approvals)).

Do these steps only after the integration below has landed on main.

1. In Supabase, open **SQL Editor → New query**. Paste the whole of `supabase/migrations/004_todo.sql` and click **Run** once. Until integration, the draft is at [supabase/004_todo.sql](supabase/004_todo.sql). Migration 003 must already be applied.
2. In **Authentication → URL Configuration → Redirect URLs**, add `https://kasjanb.github.io/home-improvement/todo/` exactly, including the trailing slash. For local sign-in, also add `http://localhost:5173/` if it isn't there already.

Names next to crossed-off tasks come from each person's Google profile.

## Integration checklist

To Do is kept inside `apps/todo/` until the repository reorganization is confirmed on main. To plug it in:

1. Move `apps/todo/supabase/004_todo.sql` to `supabase/migrations/004_todo.sql` and remove its draft header. In `tests/schema.test.mjs`, load it with the other migrations.
2. Add a To Do link to `pages/index.html` and a row to the apps table in the root `README.md`, with the [review list](REVIEW.md).
3. From the repository root, run `npm install` so `package-lock.json` includes the `apps/todo` workspace.
4. Run `npm run test:db --workspaces --if-present`, `npm test --workspaces --if-present` and `npm run build:pages`.

## Develop locally

Use Node.js 22 or later. From the repository root, run `npm install` (use `npm ci` after integration, once the lockfile lists this app). Then, in `apps/todo/`, copy `.env.example` to `.env.local`, fill in the public Supabase URL and publishable key, and run `npm run dev`.

- `npm run build` creates the production bundle.
- `npm run test:db` applies every migration to an in-memory Postgres and checks the access rules and task functions.
- Run `npx playwright install chromium` once, then `npm test` to run the phone-browser flows against a stubbed Supabase service. Set `TODO_SCREENSHOTS=<folder>` to save phone screenshots.
