# Home Hub language support

## In plain language

Launch with English (UK), Simplified Chinese, German and Polish. Home Hub should start in the first supported language on the phone and let each person override it in **Settings → Language**. The choice should follow their account; it should never change the language for their household. The app's own words should work offline wherever the app already works offline.

Translate buttons, navigation, help, errors and built-in category labels. Keep the things people type or scan in their original language, including recipe instructions, shopping items and household names. A Polish interface should still show UK spending in pounds and count shopping weeks Monday to Sunday.

Use machine translation to draft the app's text, then ask native speakers you know to review it in the app. The main costs aren't the translation files: they're finding all the text, making layouts fit, and checking what happens when two household members use different languages. **For recipe tags now:** store stable identifiers for built-in tags; don't use a displayed English label as the saved value.

## Technical design

### 1. Extract text without adding a framework

Start with a small shared TypeScript `t(key, params)` API and per-module catalogs. Use a typed English source catalog, an `Intl.PluralRules` helper for counted messages, and native `Intl` for formatting. No full runtime library at launch: the DOM-based Vite app does not need one for these requirements. If nested plurals, gender or selectors become common, evaluate build-time ICU compilation rather than growing a home-made message language. Measure compressed startup and total precache size against the English baseline before rolling out.

- Walk the Hub shell, sign-in/invites, Settings, admin, registry metadata, shared components and all six modules. Include empty/loading/offline states, validation, accessible names and status announcements, tooltips, prompts, scan review and update notices. Keep developer diagnostics separate; map known backend errors to localized messages and show a safe generic message for unknown errors rather than translating raw server text.
- Move full messages, not fragments, into stable semantic keys. Document placeholders and give translators sample values and screenshots. Use `textContent` or safe DOM nodes for interpolated text; don't put raw translated strings or household content into HTML. Keep links and icons as structured UI elements. Keep route names and module IDs stable.
- Import locale catalogs as Vite-generated JS assets, loaded on demand by locale and module; retain English with each corresponding app/module bundle. Confirm Workbox actually precaches every locale chunk in the production build. After the first successful precache, switching language offline must work even if that locale was never opened. Ship catalogs and code in the same service-worker release; exercise an update from the previous release. No network translation service or downloaded fonts at runtime.
- Resolve missing or blank entries to English, with developer-visible warnings and a CI failure for missing entries in supported releases. An entire miss (including an unresolved key) needs a safe UI message, not a blank screen. If an English fallback fragment appears in another language, mark its language where practical for assistive technology. Keep the static install name and manifest stable at launch; browser/OS install and sign-in surfaces may use system language.

### 2. Save a personal language choice

Use `en-GB`, `zh-Hans`, `de` and `pl` for messages, and offer **Device language**, **English**, **简体中文**, **Deutsch** and **Polski** as self-named options. Match `navigator.languages` in order, then fall back to English. Map `zh-Hans`, `zh-CN`, `zh-SG` and unqualified `zh` to Simplified; honor an explicit `zh-Hant` script or Traditional regional preference (`zh-TW`, `zh-HK`, `zh-MO`) by trying the next supported phone preference, otherwise English. Let Traditional readers explicitly select Simplified if they want.

Store only the override (nullable, server-validated allowlist) in the person's existing Supabase profile, not a household setting. Read/write it through the existing profile/context boundary, with self-only writes. Use an account-keyed device mirror for fast startup/offline reads where the account is known; clear it on explicit sign-out and never apply the previous user's setting to a new or signed-out user. Signed-out and invite screens start from the device language. Make a failed save explicit; for the initial release, require a connection to save the account setting rather than adding an offline mutation queue. A device-language change can be picked up on next launch.

Update `document.documentElement.lang` when applying the language; use logical CSS properties when touching layouts. Re-render localized views without losing drafts, focus, route or queued checkmarks; if an existing module cannot safely re-render, defer the visible switch to the next clean navigation instead of remounting a dirty form. Keep the control easy to find even if the current language is unfamiliar.

### 3. Translate for people, not just for keys

Use machine drafts for app-owned text only. Give one native reviewer per target language a small glossary, screenshots and a short walkthrough; prioritize onboarding, sign-out, delete/restore, labels used by assistive technology, and amounts/dates. The app maintainer owns the English source, key checks and final approval. Keep review status tied to the English wording so changed copy is re-reviewed. Do not send household or recipe data to a translation provider.

- **Chinese:** launch with Simplified, not a generic "Chinese" catalog. Traditional Chinese is a separate reviewed locale, not a character-conversion toggle. Apply the right language tag so iPad/system font fallback chooses appropriate glyphs; use system CJK fonts instead of bundling a web font. Chinese can be compact but won't always fit; test mixed Chinese/Latin text, full-width punctuation and CJK wrapping without spaces. Use normal line breaking and flexible containers, not global `word-break: break-all`.
- **Polish and German:** give translators full messages and let them reorder placeholders. Polish counts need `one`, `few`, `many` and `other` (test 1, 2, 5, 12, 22 and decimals where used). German typically needs `one` and `other` for cardinal messages; allow long compounds and wrapped buttons without truncating important actions. Test accents and long names. Avoid forcing grammatical case or gender on arbitrary household names: use a standalone label such as `Added by: {household}`, with localized label and punctuation, and keep the name unchanged. Use the same approach for other user-entered proper names when a sentence would require inflection.
- **Accessibility:** localize accessible names, input instructions and live announcements. Check keyboard focus, reading order and VoiceOver on iPad; test at narrow width and enlarged text. These four languages are left-to-right. Do not implement RTL now; logical CSS, direction-neutral layout and isolation of mixed-direction user names keep that option open.

### 4. Keep language separate from regional rules

Replace the mix of browser-default and hard-coded English display formatters with active-locale `Intl.DateTimeFormat`, `Intl.NumberFormat` and `Intl.Collator`. Do not change stored ISO dates, pence values or time-zone rules. Keep date-only values date-only (including February 29 birthdays), UK spending days in `Europe/London`, and weeks Monday–Sunday regardless of device language. Use the transaction's currency explicitly (GBP today), not the language's default currency. Review amount inputs separately: accept and round-trip the expected decimal separator without treating grouping as a decimal; refuse ambiguous input instead of guessing.

UK store data and receipt matching remain UK-oriented and household stores stay private; don't translate store names or seed foreign stores. No bank-holiday integration surfaced in this checkout. If added later, select a UK jurisdiction explicitly (England and Wales, Scotland, or Northern Ireland), not from the UI language, and keep holiday names separate from official dates. Keep the existing Gousto-specific two-person quantities, pantry basics and human review; a translated UI is not support for another country's cards or receipt formats.

### 5. Preserve data and make search predictable

| Data | Launch behavior |
| --- | --- |
| Recipes and household names | Preserve title, ingredients, steps and attribution as entered or scanned. Localize controls and credits, not the contributed content. Recipes keep their existing sharing and edit rules. |
| Recipe tags | Built-in tags use immutable nonlocalized keys (for example `quick`) plus catalog labels. Custom tags keep author text and a stable ID if referenced; preserve the existing scope and permissions. Save/filter by ID, not label, and never create four copies of a tag. |
| Shopping categories | Reuse existing machine values as stable keys where suitable; translate display labels only. Don't rename values already used by receipts, matching or reporting. For custom categories (such as bill categories), preserve the user's label and existing identity; only explicit system defaults are candidates for localized labels. |
| Product dictionary | Preserve contributed names, variants, aliases and receipt keys. Translate category labels, not the shared UK starter names at launch. Later, add reviewed language aliases keyed to the same product identity as a separate feature; don't overwrite names or bypass contribution thresholds. |

**Recipe-tag work in flight:** decide built-in vs custom now; keep IDs independent of displayed labels in storage, filters and tests. Put built-in labels behind one name lookup, even if it only returns English today. Keep custom names untouched and protect scope when adding references. Do not require the localization work before releasing tags.

Search localized built-in labels and original content, with Unicode normalization and locale-aware sorting; accept directly typed Han characters and let the OS input method handle composition. Make accent-insensitive matching a search affordance, not a rule for deduplication or receipt identity; verify Polish characters such as `ł` rather than assuming accent stripping covers them. At launch, searching "milk" won't automatically find "Milch" or "牛奶"; cross-language aliases, Pinyin and translated recipe search are follow-ups if people need them.

Gemini does **not** need the interface language at launch. Continue extracting printed text and structured values in the source language; localize the review screen and let users correct it. Don't pass account or household details to scanning. An explicit, non-identifying source-language hint could be a later experiment if real non-UK scans justify it; avoid translating recognized text before matching or saving.

## Tests and launch gates

- CI compares every supported catalog to English: fail on missing/blank keys, mismatched placeholder names, invalid plural forms or missing required variants. Handle intentional locale-specific variants without requiring all languages to have identical plural branches. Add a separate fallback test and a lint/extraction check for newly introduced hard-coded UI text, with exceptions for names and technical literals.
- Use Playwright on the production PWA or an equivalent service-worker-enabled build: verify locale resolution, switching, reload, two accounts on one device, English fallback, first-ever offline locale switch after precache, and a deployment update. Confirm active-language changes preserve unfinished input and focus. Profile tests check own-account writes, another user in the same household, another household, and signed-out access.
- Keep a screenshot per locale at phone width for Settings and a dense screen such as Shopping or Meal Planner, with stable sample data; add an iPad and enlarged-text pass for native reviewers. Check fitting and tap targets as well as screenshots; test `lang`, accessible names and localized announcements. Verify GBP, decimal entry, UK Monday boundaries, date-only values and Polish count variants. Translation coverage does not imply correct translation: native approval is a separate rollout gate.

## Difficulties and risks

| Difficulty | Rating | What to do |
| --- | --- | --- |
| Missing text and awkward grammar | High | Inventory edge states early; translate messages whole and add the catalog gate before expanding. |
| UI clipping, CJK glyphs and mixed scripts | High | Use flexible layouts, system fonts and real iPad checks; test long German/Polish and Chinese/Latin mixtures. |
| Personal preferences and offline startup | Medium–high | Separate account and device state; exercise sign-out, first precache and version updates. Never silently report a failed save as successful. |
| User data identity and cross-language search | High if combined with launch | Keep original data and stable keys; defer translation aliases and migration of user content. |
| UK semantics changing with UI language | Medium | Keep explicit currency, timezone and calendar rules; test them with non-English display locales. |
| Translation maintenance | Medium | Give reviewers a glossary and compact batches; treat changes to English text as translation work. |

## Build order

Each row is a bounded session task. Estimates are working time for one developer, not elapsed time waiting for reviewers. Follow the rows in order except for the immediate recipe-tag note and parallelizable module work; serialize any database work.

| Task | Effort | Done when |
| --- | --- | --- |
| 1. Establish the i18n foundation | 1–1.5 days | Typed catalogs, formatting helpers, locale resolver, coverage checks and offline proof with a small sample. |
| 2. Localize the Hub and personal Settings | 1.5–2 days | Profile storage, sign-in/onboarding/admin copy, locale switching and account isolation are covered. |
| 3. Shopping List Pal | 1–2 days | List, reports, categories and scan review translate without changing receipt matching or spending rules. |
| 4. Meal Planner | 0.75–1.5 days | Recipe editor and scan review translate; tag labels resolve by stable key and shared content stays original. |
| 5. To Do and Important Dates | 0.75–1.25 days | Counts, recurring/date displays and empty states are localized; original date logic is unchanged. |
| 6. Home Bills and Contacts & Trades | 0.75–1.25 days | GBP display and inputs work in each locale; names and custom labels stay intact. |
| 7. Native review and release | 1–2 days plus reviewer availability | Reviewers approve all three translated catalogs; screenshots, offline/update, accessibility and full regression suite pass before enabling the languages. |

## Decisions to confirm

| Decision | Recommended default |
| --- | --- |
| Chinese script at launch | Simplified first. Add Traditional only when there is demand and a reviewer. |
| Language vs regional settings | Default to phone language, allow per-person override; keep UK domain rules including Monday weeks and GBP. |
| Saving while offline | Allow reading the saved language and offline rendering; require connection for a persisted settings change. |
| Shared content and findability | No translation of user data or Gemini extraction at launch. Start with original text and localized built-in labels; revisit aliases based on real misses. |
| Release approval | Machine draft plus one native reviewer per translated locale; publish only after critical flows, catalog parity and per-language screenshots are reviewed. |

## Decisions confirmed (2027-01-01)

- **Chinese:** Simplified Chinese. It's shown as **beta** (AI-translated) until a native reviewer approves it.
- **Reviewers:** native speakers review English and Polish; a friend checks German.
- **Shared product dictionary:** each common product has one stable key, such as `milk`, with a name in every supported language (Milk / Mleko / Milch / 牛奶), plus optional aliases per language. The category belongs to the key. Suggestions appear in the person's chosen language and match aliases. The ~200-item starter list is AI-translated first, then reviewed.
- **Household-added names** that aren't in the dictionary stay in the language they were typed in, and are pooled only with households using that language, under the existing 3-household rule.
- **Mixed-language households:** option A. List items show exactly what was typed, and suggestions follow each person's language. Translating items into each viewer's language (option B) is left for later.
- Prices, spending and purchase history stay tied to each household's own products and are unaffected.
