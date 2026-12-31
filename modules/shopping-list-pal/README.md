# Shopping List Pal

[Review list](REVIEW.md) · [Home Hub guide](../../README.md)

A [Home Hub](../../README.md) module where two shoppers share one grocery checklist. Type or dictate an item, optionally add a quantity and variant, and change its suggested aisle if needed. Tap a row to check or uncheck it. Tap **Edit** beside an item to fix its name, quantity, variant or category, or choose **Remove from list** and confirm. Removal syncs to both shoppers and the item won't appear in trip history. **Finish shopping** saves the trip in history, including unchecked items, and starts a blank list.

After you’ve opened the list online on a device, the installed Home Hub can reopen the saved list and queue checkmarks offline. Reconnect to sync. Adding, editing, removing, finishing, and opening trip details require a connection. If another device finishes a trip first, pending checkmarks for that trip aren’t applied to the new one. There’s no need to sign in again each shopping trip, but signing out of Home Hub clears this device’s saved list and pending changes.

**Spending.** After **Finish shopping**, tap **Add what you paid**, or open the trip in **Trip history** and tap **Add spending**. Choose the store (Sainsbury's, M&S, or **Other** to type one), check the receipt date and type the **Total paid**. That one amount is enough for the budget. Item prices are optional: type them against the list items, add extras you bought that weren't on the list, and open a row's settings for quantity, kg or litres, and any Nectar or Sparks saving already included in the price. **Log a shop** in Trip history records a separate shop, such as a top-up or another store, without touching the live list. Trip history shows **This week** (Monday to Sunday) and **This month** in UK time, plus trips that still have no spending. Spending needs a connection. If the other phone saved first, you're asked to reopen the trip rather than overwrite their version. The design and later phases are in [Prices, spending and receipt scanning](docs/prices-and-spending-plan.md).

Theme, full screen and sign-out are in the Home Hub menu.

## Set up the backend

1. For a fresh project, create a **Free** project in [Supabase](https://supabase.com/dashboard). In **SQL Editor → New query**, paste and run [001 — Shopping List Pal](../../supabase/migrations/001_shopping_list_pal.sql), [002 — Item removal](../../supabase/migrations/002_remove_shopping_items.sql) and [003 — Shared household members](../../supabase/migrations/003_shared_household_members.sql) in order, once each. If 001 and 002 have already been applied, run **only 003**; it preserves existing approvals and works with both old and new builds. For spending, run [008 — Shopping spending](../../supabase/migrations/008_shopping_spending.sql) once. Until then the list works as before and Trip history says spending isn't switched on yet.
2. In [Google Cloud Console](https://console.cloud.google.com/), create or select a project. Under **Google Auth Platform**, complete **Branding** and choose **External** under **Audience** if using personal Google accounts. While the app is in **Testing**, add both Google email addresses as test users if the console requires them.
3. In Supabase, go to **Authentication → Sign In / Providers → Google** and copy the displayed callback URL. Back in Google Cloud, go to **Google Auth Platform → Clients → Create client**, choose **Web application**, and add the callback as an **Authorized redirect URI**. It will look like `https://YOUR_PROJECT_REF.supabase.co/auth/v1/callback`. Save and copy the Google client ID and client secret into the Supabase Google provider settings, enable the provider, and save. Never put the Google secret in GitHub or the frontend.
4. In Supabase **Authentication → URL Configuration**, set **Site URL** to `https://kasjanb.github.io/home-improvement/` (or your real Pages URL) and allow it under **Redirect URLs**, as described in [Supabase settings](../../README.md#supabase-settings). For local sign-in, also add `http://localhost:5173/` exactly. Leave new user sign-ups enabled until both accounts have signed in once.
5. In your Supabase dashboard, copy the project ID from the address bar: `https://supabase.com/dashboard/project/<project-id>`. Your **Project URL** is `https://<project-id>.supabase.co`. Open **Project Settings** (gear icon) → **API Keys** and copy the **Publishable key** (`sb_publishable_…`). If you don’t have a publishable key, use the legacy **anon public** key from the same API Keys page. These are the only backend values that go into the web build. Don’t use a service-role key, secret key, or database password.

## Deploy and share

1. GitHub Pages requires GitHub Pro (or another eligible paid plan) for a private repository; GitHub Free supports Pages from public repositories. Keep the repo private and upgrade if needed, or explicitly approve a visibility change after checking what the repository and its history contain. A public Pages URL is okay: the database still restricts the shopping data to approved accounts.
2. In GitHub **Settings → Secrets and variables → Actions → Variables**, add repository variables `SHOPPING_LIST_PAL_SUPABASE_URL` and `SHOPPING_LIST_PAL_SUPABASE_PUBLISHABLE_KEY` with the two public values from Supabase. Under **Settings → Pages → Build and deployment**, choose **GitHub Actions** as the source.
3. Once the app and workflow are on `main`, run **Actions → Home Improvement Pages → Run workflow** on `main` if the deploy hasn’t already run. Open [Home Hub](https://kasjanb.github.io/home-improvement/) after deployment. If the site shows the setup screen, set both Actions variables and run the workflow again. For a fresh setup, both shoppers should choose **Continue with Google** once. The app will say the accounts aren't approved yet; that’s expected.
4. In Supabase **Authentication → Users**, confirm the two email addresses and copy their user IDs. In **SQL Editor**, replace both placeholders and run:

   ```sql
   insert into public.household_members (user_id)
   values ('FIRST_USER_UUID'), ('SECOND_USER_UUID');
   ```

   Then turn off **Allow new users to sign up** in Supabase Auth settings. Both shoppers should tap **Retry connection** or reopen the link. Verify sharing by adding an item on one phone and checking it on the other. To revoke access, remove that account’s membership row in Supabase; it won’t receive new data, though saved data may remain until its device reconnects or signs out.
5. Share the Home Hub URL. On iPhone, open it in **Safari → Share → Add to Home Screen**. On Android Chrome, use the browser menu’s **Install app** or **Add to Home screen**. Open Shopping List Pal in the installed app online before using it away from a connection. If the in-app microphone isn’t available, use the phone keyboard’s dictation button.

## Develop locally

Run Shopping List Pal inside Home Hub; see [Develop, test and deploy](../../README.md#develop-test-and-deploy). Run `npm run test:db -w shopping-list-pal` for the Postgres policy, trip-state and spending tests. `npm test -w hub` includes the phone-browser flows in `tests/shopping.spec.ts`; set `SHOPPING_SCREENSHOTS=<folder>` to save screenshots. The browser tests use a stubbed Supabase service, so test real Google sign-in and Realtime separately on the hosted project.
