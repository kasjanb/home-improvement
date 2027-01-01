---
applyTo: "hub/**,shared/**"
---
# Hub and shared

## Map
- `hub/src/main.ts`, `modules.ts`, `view.ts` and `updates.ts` run the shell, routes, menu, module registry and updates.
- `session.ts` and `storage.ts` handle access/expiry and device state; `households.ts`, `household-view.ts`, `household-settings.ts` and `admin.ts` cover onboarding, settings and admin; `bank-holiday-settings.ts` is the owner's Important Dates region card.
- `hub/vite.config.ts` builds the single PWA; legacy routes in `hub/public/` retire their old service workers.
- `shared/src/auth.ts`, `module.ts`, `display.ts`, `styles.css` and `icons.ts` own common auth, module contract and UI.
- New modules use a workspace `package.json` and `defineModule` in `module.ts`; the lazy entry point exports `mount`, `pendingOffline` and `forgetOffline`.
- Add one registry entry, scope styles to the module root, and add its README and `REVIEW.md`. Run `npm install` from the root to update the workspace lockfile.

## Database
- `003` creates `household_members`; `020` adds the session lifetime check.
- `021` adds `households`, `user_profiles`, invites/attempts, `platform_settings`, `platform_admins`, `platform_audit_log` and `current_household_id()`.
- `027` supplies `household_context`, `profile_*`, `invite_preview`, invite redemption and owner `household_*` / admin `platform_*` RPCs.

## Tests and gotchas
- `npm run test:db -w hub`: `session.test.mjs`.
- `npm run test:db -w shared`: `households.test.mjs`, `catalogue.test.mjs`, `onboarding.test.mjs` and cross-module `go-live.test.mjs`.
- `npm run test:browser -- hub/tests`: `hub.spec.ts` with `mock-household.ts`.
- Expiry retains queued changes for the same account; explicit sign-out clears them after confirmation. Clear module caches and queues when membership changes.

## Decisions (2027-01-01)
- One household per user. Only platform admin issues single-use owner invites; the owner names and creates the household, then invites members.
- The founding household is Our home; all previously approved users start as owners. Owners can rename, invite and promote; a populated household must keep an owner.
- Everyone can set a preferred name. Admin can see Google emails for membership management, not private module data.
- Admin actions are audited and limited to housekeeping, shared recipe recovery and the recipe tag list; full diagnostics are only in the 2FA-protected Supabase dashboard.
- `031` turns on household onboarding; `multi_household_enabled` remains the safety switch for invites.

## Decisions (2027-01-15)
- The drawer's theme/fullscreen dropdown was merged into the Settings page as a Display section (`shared/src/display.ts`'s `displaySettings`/`bindDisplaySettings`), removing the duplicate menu entry with the same gear icon. Admin keeps a distinct icon.
- The Settings link and route are always reachable, signed in or out and online or offline: `main.ts` renders the Display section with a null household context (`renderSettings(households, client, null, ...)`) whenever full household context isn't available, so theme/fullscreen keep working in every module and fully offline.
