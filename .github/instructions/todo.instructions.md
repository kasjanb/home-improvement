---
applyTo: "modules/todo/**"
---
# To Do

## Map
- `module.ts` registers the tile; `src/main.ts` coordinates tasks, forms, history and offline sync.
- `model.ts` holds task/due-date rules; `view.ts` renders tasks; `notes.ts` detects and renders note links.
- `backend.ts` wraps RPCs; `sync.ts` stores and replays local changes.

## Database
- `004` creates `todo_tasks`, `todo_household` and `todo_*` snapshot/save/complete/archive/delete RPCs.
- `005` adds the mandatory revision-update `WHERE`; `006` adds notes.
- `017` adds `todo_create_receipts`, idempotent create/edit RPCs and repeat spawning.
- `025` adds household scoping and `household_seed_todo`; keep `Mine` tasks user-scoped inside the household.

## Tests and gotchas
- `npm run test:db -w todo`: `schema.test.mjs` (schema, offline/repeat and access).
- `npm run test:browser -- modules/todo/tests`: `todo.spec.ts` (phone flows and sync).
- Check task and revision writes together; retrying queued creates must not create duplicates.
- Repeats with date-only due dates must remain date-only.

## Decisions
- `Household` is shared within a household; `Mine` is private to its owner (2027-01-01).
- Notes stay with the task and in history; support phone, address, web and email links locally (2026-12-31).
- Daily, weekly and fortnightly repeats advance from the old due date when completed; undo does not delete or duplicate the next task (2026-12-31).
- Traffic-light thresholds and the current 300-task history cap are in `REVIEW.md`; reminders and assignment are ideas, not requirements.
