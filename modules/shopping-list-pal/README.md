# Shopping List Pal

[Review list](REVIEW.md) · [Home Hub guide](../../README.md)

A [Home Hub](../../README.md) module where two shoppers share one grocery checklist. Type or dictate an item, optionally add a quantity and variant, and change its suggested aisle if needed. Tap a row to check or uncheck it. Tap **Edit** beside an item to fix its name, quantity, variant or category, or choose **Remove from list** and confirm. Removal syncs to both shoppers and the item won't appear in trip history. **Finish shopping** saves the trip in history, including unchecked items, and starts a blank list.

After you’ve opened the list online on a device, the installed Home Hub can reopen the saved list and queue checkmarks offline. Reconnect to sync. Adding, editing, removing, finishing, and opening trip details require a connection. If another device finishes a trip first, pending checkmarks for that trip aren’t applied to the new one. There’s no need to sign in again each shopping trip, but signing out of Home Hub clears this device’s saved list and pending changes.

**Spending.** After **Finish shopping**, tap **Add what you paid**, or open the trip in **Trip history** and tap **Add spending**. Choose the store (Sainsbury's, M&S, or **Other** to type one), check the receipt date and type the **Total paid**. That one amount is enough for the budget. Item prices are optional: type them against the list items, add extras you bought that weren't on the list, and open a row's settings for quantity, kg or litres, and any Nectar or Sparks saving already included in the price. **Log a shop** in Trip history records a separate shop, such as a top-up or another store, without touching the live list. Trip history shows **This week** (Monday to Sunday) and **This month** in UK time, plus trips that still have no spending. Spending needs a connection. If the other phone saved first, you're asked to reopen the trip rather than overwrite their version. The design and later phases are in [Prices, spending and receipt scanning](docs/prices-and-spending-plan.md).

**Price history and reports.** The **Spending** tab shows a period (this month, last month, last 3 months or this year) split by store and by aisle category. Spending without item prices is shown as **Not itemised**. It also shows the last six months and the products you buy most often. Each product shows its latest price per pack, kg or litre. It is marked **Up**, **Down** or **Unchanged** compared with the last time you bought the same product (same name and variant) at the same store, or **No comparable purchase**. Tap a product to see its full price history. Prices in Trip history show the same comparison.

**Receipt scanning.** In **Add spending**, **Edit spending** or **Log a shop**, tap **Scan receipt** and take a photo, or pick one. For a long receipt, add up to 3 photos from top to bottom. To hide something such as a loyalty card number or the last digits of a bank card, tap **Cover an area** and drag across it. **Read receipt** sends only the photos to Google Gemini. Hidden photo details such as location are removed first, and no name, email or account details are sent. Then **Check the receipt** lists every line. Lines that need a decision are shown first:
- **Matched** lines are preselected because you confirmed that receipt name before, or the name spells out exactly one list item.
- **Check** lines offer one-tap suggestions.
- **Not matched** lines must be assigned to a list item or a product you've bought before. You can also add them as a new item, mark them as a charge such as a bag, or ignore them if they're duplicates or misread.

You can correct any amount, the store, the date and the total paid. The screen shows whether the lines add up to the receipt total. Nothing is saved until you tap **Save receipt**, which replaces any item prices already typed for that trip. A retried save never records the receipt twice. Your confirmed choices teach the app that store's receipt names for next time. Photos aren't stored. If scanning isn't set up or fails, type the total as usual.

Theme, full screen and sign-out are in the Home Hub menu.

## Set up the backend

1. In the Home Hub project, Shopping List Pal's migrations, [001 — Shopping List Pal](../../supabase/migrations/001_shopping_list_pal.sql), [002 — Item removal](../../supabase/migrations/002_remove_shopping_items.sql), [003 — Shared household members](../../supabase/migrations/003_shared_household_members.sql), [008 — Shopping spending](../../supabase/migrations/008_shopping_spending.sql) and [009 — Shopping price history](../../supabase/migrations/009_shopping_price_history.sql), apply automatically when they're merged to `main` (see [Database migrations](../../README.md#database-migrations)). If a later migration hasn't run yet, the list still works as before, and the app says which update is still needed. For a fresh project of your own, create a **Free** project in [Supabase](https://supabase.com/dashboard) and apply every file in `supabase/migrations/` in order, with `supabase link --project-ref <project-id>` and then `supabase db push`.
2. In [Google Cloud Console](https://console.cloud.google.com/), create or select a project. Under **Google Auth Platform**, complete **Branding** and choose **External** under **Audience** if using personal Google accounts. While the app is in **Testing**, add both Google email addresses as test users if the console requires them.
3. In Supabase, go to **Authentication → Sign In / Providers → Google** and copy the displayed callback URL. Back in Google Cloud, go to **Google Auth Platform → Clients → Create client**, choose **Web application**, and add the callback as an **Authorized redirect URI**. It will look like `https://YOUR_PROJECT_REF.supabase.co/auth/v1/callback`. Save and copy the Google client ID and client secret into the Supabase Google provider settings, enable the provider, and save. Never put the Google secret in GitHub or the frontend.
4. In Supabase **Authentication → URL Configuration**, set **Site URL** to `https://kasjanb.github.io/home-improvement/` (or your real Pages URL) and allow it under **Redirect URLs**, as described in [Supabase settings](../../README.md#supabase-settings). For local sign-in, also add `http://localhost:5173/` exactly. Leave new user sign-ups enabled until both accounts have signed in once.
5. In your Supabase dashboard, copy the project ID from the address bar: `https://supabase.com/dashboard/project/<project-id>`. Your **Project URL** is `https://<project-id>.supabase.co`. Open **Project Settings** (gear icon) → **API Keys** and copy the **Publishable key** (`sb_publishable_…`). If you don’t have a publishable key, use the legacy **anon public** key from the same API Keys page. These are the only backend values that go into the web build. Don’t use a service-role key, secret key, or database password.

## Set up receipt scanning

Scanning is optional. Everything else works without it. You only need a browser for these steps.

1. **Check the database update.** [013 — Shopping receipts](../../supabase/migrations/013_shopping_receipts.sql) applies automatically when it's merged to `main`. Make sure its **Actions → Supabase migrations** run is green (see [Database migrations](../../README.md#database-migrations)).
2. **Create a Gemini API key.** Open [Google AI Studio → API keys](https://aistudio.google.com/api-keys) and sign in with a Google account. Choose **Create API key**, pick or create a project, and copy the key. Don't set up billing; the free tier is enough. On the free tier, Google may use what's sent to improve its products. Keep the key private: never paste it into GitHub, the app or a chat.
3. **Store the key in Supabase.** In your Supabase project, open **Edge Functions → Secrets**. Add a secret named `GEMINI_API_KEY`, paste the key as its value, and save.
4. **Deploy the function.**
   1. In Supabase, open **Edge Functions → Deploy a new function → Via Editor** and name it exactly `scan-receipt`.
   2. Delete the example code and paste everything from [`scan-receipt/index.ts`](https://raw.githubusercontent.com/kasjanb/home-improvement/main/supabase/functions/scan-receipt/index.ts). If the repository is private, open [`index.ts` on GitHub](../../supabase/functions/scan-receipt/index.ts) and use **Copy raw file**.
   3. Choose **Deploy function**.
   4. Leave JWT verification on. If every scan says **Sign in again**, open the function's **Details**, turn off its JWT verification setting (labelled **Verify JWT** or **Enforce JWT verification**), and save. The function still checks that the caller is a signed-in household member.
5. **Try it.** Open Home Hub, finish or open a trip, tap **Add spending → Scan receipt**, and scan a receipt.

The function allows calls from `https://kasjanb.github.io`. If Home Hub is published at another address, add a secret named `ALLOWED_ORIGINS` with that origin, for example `https://example.github.io`. To try another free Gemini model, add a `GEMINI_MODEL` secret, for example `gemini-helium`. The default is `gemini-3.8-flash`. If you prefer the CLI, run `npx supabase login`, then `npx supabase link --project-ref <project-id>`, then `npx supabase secrets set GEMINI_API_KEY=<key>`, then `npx supabase functions deploy scan-receipt`.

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

Run Shopping List Pal inside Home Hub; see [Develop, test and deploy](../../README.md#develop-test-and-deploy). Run `npm run test:db -w shopping-list-pal` for the Postgres policy, trip-state, spending and receipt tests, plus the receipt-matching and `scan-receipt` function tests. These use synthetic receipts and a stubbed Gemini API. `npm test -w hub` includes the phone-browser flows in `tests/shopping.spec.ts`; set `SHOPPING_SCREENSHOTS=<folder>` to save screenshots. The browser tests use a stubbed Supabase service, so test real Google sign-in and Realtime separately on the hosted project.
