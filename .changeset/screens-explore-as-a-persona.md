---
'@mushi-mushi/ux': patch
'@mushi-mushi/cli': minor
---

Screens can explore your app as one of your personas, on your own computer (ADR 0137). It is in early access behind the release flag `screens_explore`. The old "Check signed-in pages" still photographs the most visited pages. The new choice, "Every page, tab and dialog it can reach", signs in with the persona's test account. It then opens every page it can reach and the tabs, dialogs, menus and sections each page opens. Afterwards Screens shows which of your app's routes it reached, and why it did not reach the others.

**`@mushi-mushi/ux`**

- `mushi-ux capture --request-stdin` takes `mode: "explore"`, with a budget (150 states, 3 clicks deep and 15 minutes by default; at most 200, 4 and 18), a persona, the routes real visitors opened, and `sourceDir`, the worker's clone of the app. It refuses a mode it does not know instead of taking pages under it. In explore mode it maps the app in the read-only browser and photographs pages first, then their states, in a fresh browser context each. It labels each state by its click path ("Settings › Billing tab › Change plan dialog") and writes `coverage.json`. It prints `Explored N state(s) …` so the worker knows the request was understood.
- `discover()` gains optional `maxDepth`, `triggers: 'extended'`, `dedupe: 'route+main'`, `notFound`, `budget`, `viewport`, `dontClick`, `seeds` and `record`. Its defaults do not change, so `audit`, `discover`, the loop and the scorecard behave as before.
  - The new state key is built from the main region's aria snapshot, with names and text stripped, so app shells no longer collide.
  - One made-up path per run fingerprints the app's own not-found page.
- `guard.ts` adds three functions:
  - `exploreClickVerdict` covers verbs the explorer never clicks, in English and Japanese, such as delete, pay, upgrade, send, publish, invite, save, sign out and ログアウト. `isDestructiveLabel` is unchanged.
  - `parseReadAllowRules` takes read-only POSTs: only one named `rpc/` function or one GraphQL endpoint.
  - `graphqlWriteRefusal` still refuses a GraphQL mutation, a subscription or a persisted query whose kind cannot be read, whatever the allow rules say.
- `routes.ts` reads Expo Router: files under an `app/` folder that holds `_layout.*`. The new `routePatternsFromSource` keeps parameter routes (`/words/[id]`) for the coverage map.
- `capturePage` can replay clicks (`steps`) and take a screen key (`key`, `<path>?panel=<slug>` for a state).
- `openSession` takes `locale` and `captureMode`. In explore mode the run uses the persona's language for mapping and for the pictures, so a state found by name replays by the same name. It also turns on the web SDK's capture switch, so the widget stays hidden and shows no prompts while the explorer clicks.
- A state whose page could not be photographed is skipped, so it never uploads under its page's key.
- An overlay already on the page when it loaded, such as a cookie banner or a chat widget, does not count as something a click opened, and controls are not limited to it.
- `mushi-ux upload` sends `<dir>/coverage.json`, when there is one, to `POST /v1/ux/captures/:runId/coverage`. The limit is 512 KB.
- Playwright stays at `^1.61.1`: `locator.ariaSnapshot()` is enough. The explorer ships as a 0.7 patch so the CLI's `@mushi-mushi/ux@^0.7.0` range reaches it.

**`@mushi-mushi/cli`**

- `mushi work --daemon` says it takes `screens_explore` and runs explore claims. It passes the lane's clone as `sourceDir`, so code routes are read on this computer and never leave it.
- If the mushi-ux on the computer (for example an old `MUSHI_UX_BIN`) took the pages without exploring, the claim fails with "too old to explore" and nothing is uploaded.
- A plain `screens_web` claim means what it always meant.
