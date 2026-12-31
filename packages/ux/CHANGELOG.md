# @mushi-mushi/ux

## 0.9.2

### Patch Changes

- 78dcef6: The first-user test and the page check no longer press buttons such as 削除 (delete), 購入 (buy) or ログアウト (sign out). Their lists of buttons to leave alone were in English only. Sending a form and signing up stay allowed for the first-user test, as in English.

## 0.9.1

### Patch Changes

- 04dea64: In the studio (`mushi ux`), changes that a run keeps after its pull request can be sent too. They go to the same pull request while it is open. After it is merged they go to a new one that holds only those changes, also after a squash merge. If they do not fit on the newest version of your app, the studio names the files and sends nothing. When part of a run does not reach the Mushi Mushi console, the studio's page now says so and why, not only the terminal.
- 04dea64: The coding agent the studio starts gets fewer secrets from your environment. Left out are variables whose name looks like a key, a token, a password or a database address, and web addresses with a password in them. Proxy settings and the agent's own sign-in stay, and your app still gets its own variables. The agent can still read the files in the folder it works in, `.env` files too.

## 0.9.0

### Minor Changes

- 2a0ccf6: The studio (`mushi ux ui`) is made for somebody who opens it for the first time. The first page says what it does, what it uses and that your files are not touched, with your coding agent and start command filled in and one Start button; everything else is under More choices. A first run works on 3 screens. Each screen shows the picture before the run beside what was kept, with the measured difference in words, and a run that stops says what to do next. Your last choices are remembered, and one unreadable run no longer empties the page.
- 2a0ccf6: The terminal commands say what is wrong and what to type next.

  - `mushi-ux` alone, and `--help`, start with the three commands most people need and group the rest by what you want to do, each with an example. `--version` works.
  - `audit` uses the sign-in that `mushi-ux login` saved for the same address; `--no-profile` looks at the app signed out. `scorecard`, `explore` and `audit --review` send what they see to a model, so they stay signed out until you add `--signed-in`. `--profile-dir` still wins, and one that does not exist is refused.
  - `--url` takes `localhost:5173` or `example.com` without `http://`. An app that is not running is named at once, before a browser opens.
  - A check that looked at nothing no longer ends as "0 findings": a wrong number or page size is refused, and an address with no page that opens ends with exit code 1.
  - `audit` prints the worst findings in the terminal. `discover` starts at the path of the address. `open` without a run id opens the newest run.
  - `explore` stops after three questions when the model does not answer, and says why.
  - The first download of the browser shows its progress.
  - A mistyped command or option ends with exit code 2 (it was 1); `capture` keeps 1.
  - `upload` also takes `--score`, which it does anyway unless you add `--no-score`; the iOS workflow Mushi Mushi writes for you passes it.

- 2a0ccf6: A repair run keeps fewer bad edits, loses fewer good ones, and says why it stops.

  - An edit that empties a page, makes it answer an error, or adds one problem while repairing another is rolled back. One that removes a button or link is marked for your review.
  - A second look saves an edit that was measured while the dev server was still rebuilding.
  - The agent is told which elements are too small to tap and which ones make the page scroll sideways.
  - A page that shows something else on every load (a dealt card, a clock) is no longer called changed.
  - The run moves on when nothing measured is left on a screen, and stops mapping once it has as many screens as it may take.
  - The agent is told which files make the page, now also for plain HTML, React Router, SvelteKit, Astro and Nuxt.
  - A run that was killed can be resumed at once.
  - Under a kept edit the run log shows what the agent wrote about it, such as a button that still does nothing.
  - When your plan has no usage left, the run stops, says so and can be resumed. A crashed dev server is started again.
  - `npm run dev` without `{port}` works: the run follows the address the server prints. An app without a lockfile gets its packages installed.
  - Uncommitted changes are listed as not part of the run, and a repository without a commit gets a plain sentence.
  - Files the dev server writes no longer end up in the run's commits. Stop also ends an install, and nothing is left running.
  - Claude Code gets file tools only, and its own words no longer reach the console inside a reason.

### Patch Changes

- 2a0ccf6: Uploading a folder of screenshots no longer follows a link that leads out of that folder. Before, a `facts.json` or a screen folder that was a link to another place on the computer was read and sent to your own project; a downloaded folder could contain such a link. Now nothing is sent and the message names the link (issue 1660).
- 2a0ccf6: The studio (`mushi ux ui`): Ctrl+C now stops the run that is going, with its agent and app, before the program ends. Pressing Start in two tabs at once starts one run. The estimate counts again when you let the run follow links and names the written review that is billed to your Anthropic API key, "Check again" after signing in keeps what you typed, and a run whose agent never finished says so instead of saying that every attempt made something worse.
- 2a0ccf6: What an install, a dev server or a reviewing agent printed stays on your computer. Before, it was sent to the console with the error of a run when you show runs there. The terminal and the local page still show it.
- 2a0ccf6: The README now starts with what the tool is for, who it is not for, and one first run from start to finish. It says which command answers which question, what each one costs, and what to do when something goes wrong. The full list of options moved to the docs.
- 2a0ccf6: Ctrl+C in `mushi-ux run` ends the run at once, also while a page loads or a review runs, and an edit nobody reviewed is taken back. It ends with one line that says how to carry on, and with exit code 130. Before, the browser's own Ctrl+C handling could end the program first: the console then said "Running" for good.
- 2a0ccf6: A run mirrored to the console now ends there the way it ended on your computer. A run that failed or that you stopped with Ctrl+C no longer stays "Running". One picture that does not upload no longer holds back the result and the other pictures. Resume and "Open draft PR" keep the pictures that are already there and upload only new ones, each once. The list of problems on a screen covers phone and desktop, like its score. An expired key says how to get a new one.

## 0.8.2

### Patch Changes

- 246a30e: Messages and help that send you to a console page now use the name that page has today, such as "Rules for your agent" for Lessons and "Is it safe to ship?" for Security.

## 0.8.1

### Patch Changes

- 96e0032: After an update, `mushi work` downloads the browser its captures need by itself, before a fix's screenshots start in the sandbox. A failed download now says why and which command to run, and `mushi-ux install-browser` does it on its own.

## 0.8.0

### Minor Changes

- 41a9abf: A fix's or a pull request's pages are opened once before the first picture and then loaded twice on each side, so a page that was still being built or a request that failed once is no longer taken for a difference. The capture stops starting loads when its time is used up, and each page keeps the commit it was taken from.

### Patch Changes

- 41a9abf: A capture waits for loading placeholders that are marked only by their running skeleton or shimmer animation. A page of grey boxes was taken for a finished page without buttons. Small pulsing dots, such as a "live" mark, no longer keep any scorecard capture waiting.
- 41a9abf: The pictures of a fix or a pull request are taken after a page has held still for 5 seconds, so an in-between stage such as "You are offline" is not compared with the finished page. Other captures wait as before. A compared capture also keeps two facts of each load: that the page still showed a placeholder or a spinner when the wait ended, and the status of an address that did not open (404).
- 41a9abf: A capture no longer waits for an element that says it is busy but is not visible. A hidden button that stayed busy made every page of an app count as still loading after 15 seconds.
- 8c411d2: A pull request that Mushi Mushi writes shows a picture found in a report or in a model's answer as words, for example "[Picture not shown: a chart]". The Slack app no longer adds link previews under its messages.
- bd315f2: A fix's screen capture keeps a keyed fingerprint of the address behind each link, so Mushi check can tell a renamed link from one that is gone. The address itself is not kept, and the key is made for one capture and then forgotten.
- 8fcb3f0: A screen check no longer counts a request its own sandbox refused (a font or picture on another site) as an error of the page. Those counts changed from load to load and held pull requests that changed nothing there.
- b77e564: `mushi-ux scorecard` now also says when a public page looks plain, for example no picture or the same box repeated, and names one change to make first. It asks only about pages opened without a sign-in, and the answer never changes a score.
- 07d7380: A screen check no longer counts the development server's live reload (Next.js and Vite) as errors of the page, and keeps the words of each error. A pull request is held for a new error, not for the same one printed once more.
- 427a786: A fix's screen check scores a page once when it shows the same before and after the change. The "after" waits for its "before" and reuses that score. Pages that differ are scored side by side as before.
- 41a9abf: `mushi-ux upload` keeps the words of a page's console errors and its link fingerprints. It dropped both, so two captures were compared by the number of errors, and a renamed link counted as gone. Error words go without the query of an address, at most 20 of 200 characters each.

## 0.7.6

### Patch Changes

- ac237c0: The UX scorecard measures how each captured page's words look: of the visible text elements in the main content, the share set under 14 px and the share in a red ink. Both are stored with the page's facts and given to the scorer as one fact line; they never gate a score.
- c60cb19: `mushi-ux clips` points to the release's Video tab, where recording clips is now turned on.

## 0.7.5

### Patch Changes

- 45c6e20: Screens captures keep the elements each serious or critical axe rule flagged (up to 5 a rule), not only the rule's id, so a finding on every page can be traced to its control.
- 30a7b16: A capture that starts right after an upgrade installs the browser its Playwright needs, once, instead of failing with "Executable doesn't exist".
- 0c9cdb0: `mushi-ux upload --file` no longer fails an upload whose pages were already scored and closed when the filing is refused: the reason is printed with the other errors.

## 0.7.4

### Patch Changes

- e9a545a: Screenshots uploaded by `mushi ux` (upload, scorecard, `--sync` and Fresh Eyes) and by the MCP `upload_ux_captures` tool (with a folder) now carry `Cache-Control: max-age=31536000`. Storage keeps the header it is sent, and without it every picture was stored as `no-cache`, so the console's Screens page downloaded each screenshot again on every visit.
- 44de2e9: Screens' explorer reads only real page routes from your code. In a Vite or React Router app, files like `src/pages/ActivityPage.tsx` are components, not the route `/ActivityPage`: a `pages/` folder counts as routes only in a Next.js app (one with `next.config.*`, or a `pages/_app.*`). Strings that are not pages are skipped: unfilled templates (`/${path}`), `{param}` paths, API paths (`/v1/…`, `/api/…`, `/functions/v1/…`, `/rest/v1/…`, `/auth/v1/…`, GitHub's `/repos/…`), files such as `/og.png`, and component names. In a monorepo the routes come from one app: the one whose routes match the pages asked for and the routes visitors reached, so a docs app's catch-all no longer lands on the console's map.
- 13856c5: Screens' explorer works under a base path: when your app is served under a folder (`/glot-it`), the routes it reads from your code are matched without the folder and visited under it, so it picks the right app and opens the right addresses.
- cb26cc3: Screens' explorer opens every route it knows before it opens any panel. It loads each route once, without clicking: the code's routes, the sitemap, the routes visitors open, and the links on the pages it reaches, one link per route. A code route with a value in it (`/reports/[id]`) is opened with an address taken from a link the app itself showed. It never makes a value up. This pass stops at 40% of the time box. The rest of the states and time goes to tabs, dialogs, menus and sections, a fair share for each reached page, most-linked pages first. The app shell's controls are clicked once per run, not on every page. Routes still waiting when time runs out are listed as not tried, with the reason.

## 0.7.3

### Patch Changes

- b227284: Screens can explore your app as one of your personas, on your own computer (ADR 0137). It is in early access behind the release flag `screens_explore`. The old "Check signed-in pages" still photographs the most visited pages. The new choice, "Every page, tab and dialog it can reach", signs in with the persona's test account. It then opens every page it can reach and the tabs, dialogs, menus and sections each page opens. Afterwards Screens shows which of your app's routes it reached, and why it did not reach the others.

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

## 0.7.2

### Patch Changes

- bc8b169: A phone capture that lands on the home screen is no longer scored as the page it was asked to open. Its picture is kept and marked "Didn't reach this screen", with the app link the capture recorded (`mushi` link walks now record it). A capture that recorded no link names none.

  It counts as a miss when its picture is within 2 bits of the home screen's and it read the same words. When one side read no words and the screen has no score yet, it is marked "Looks like the launch screen" instead: no model call is made, no link is named, and Screens offers "Score it anyway". A score already given stays unless the words confirm the miss. A picture close to home whose words differ keeps its score, and so does one that only matches some other screen.

  Closing a check sent in parts sends the screens that did not reach their link in their own list (`notReached`) beside an empty `pages`.

## 0.7.1

### Patch Changes

- 8803011: A phone capture whose AI budget runs out before every screen is scored no longer reports a raw 402 per screen. It scores up to the budget, sends nothing after the first refusal, and closes the rest with "Not scored: the AI budget held for this check covered N screens."; the Screens page then offers Score the rest.
- 8803011: A phone capture of an app that never goes idle (a looping animation) stops the emulator's animations for the capture, tries the screen dump once more, and puts the old animation speeds back at the end. A screen whose words still cannot be read is marked "No screen text (app never idles)" and reviewed from its picture alone.
- 8803011: A phone screen's picture is hashed without its status bar and navigation bar, so a clock that moved never makes one screen two or misses the score cache. A phone screen with too few words to tell apart, whose picture is an earlier screen's, is counted once: kept with its picture, never scored.

## 0.7.0

### Minor Changes

- 158e090: A phone capture of an app with no web view (React Native, Flutter, Kotlin) now opens each screen by the app's own link instead of taking only the launch screen. The worker reads the link scheme the installed app answers, opens Mushi's planned routes and an Expo Router app's own routes (`am start -a VIEW -d <scheme>://<path>`), and marks a screen that opened as another one (a sign-in or onboarding gate) as not checked. `mushi-ux upload` keeps a screen with a `not-checked.txt` next to its picture, never scores it, and closes it with the reason. A repo's own Maestro flow still runs first when it has one.
- 158e090: `mushi-ux upload --confirm-changed`: for a fix's branch capture (pages keyed `/__base__…` and `/__head__…`), ask the judge a second time on both sides of every pair whose picture changed, before the run closes, so a drop never rests on one judgment (ADR 0112).

## 0.6.0

### Minor Changes

- 7fd8348: A first-time user test counts the goal as reached only with proof: the goal check's address or API answer, or its words or selector showing in the page's main content when they were not already on the start page. A match that proves nothing about the visit (the words were only in a menu or footer, or already on the start page) ends the visit as "not verified" (stall reason `unverified`), never reached. The proof is written into the trace, on the step that reached the goal. Self-hosted servers must be updated before this version syncs runs (they accept `unverified` from this release on).
- 7fd8348: New `mushi-ux capture --request-stdin --out <dir>`: the Screens capture a local worker runs for a web app, signed in with the app's test account when it has one. It signs in through the app's password form (no model), then takes each page in a second, read-only browser, into a folder `mushi-ux upload --platform web --source playwright` sends. The account comes on stdin only and never reaches a log, an error or the page facts. Exit code 2 means the sign-in did not work, with the reason.
- 7fd8348: `mushi-ux upload` sends a folder of up to 200 screens as one check, in parts of 60, the same way the console does: the first part names every screen (`totalPages`, its scoring budget held for all of them), later parts add to the same run, and the check closes from the pages the server holds. A folder of 60 or fewer goes in one request, as before.

## 0.5.2

### Patch Changes

- fa57067: The hosted console now has its own address, `https://mushi.kensaur.us`. Links, sign-in pages and default console URLs point there. The CLI reads a saved `https://kensaur.us/mushi-mushi/admin` console URL as the new address, and the old address forwards to the same page.
- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- d91f4b2: Screens scores flag AI-sounding copy in your app. The copy dimension now names generic, padded or AI-sounding text as a red flag: filler intros that could open any app, inflated words in place of what a thing does, the same decoration on every heading or card, and look-alike cards that say nothing specific. It counts only as a repeated pattern quoted from the page, never for one word. The rubric is `ux-scorecard-2026-12-02.2`, so pages scored on an older rubric are scored again instead of reused.
- d91f4b2: Screens scores follow the evidence: a page's lowest dimension pulls its overall down only when a measured fact or a serious finding backs it (otherwise the overall is the mean), and the rubric (`ux-scorecard-2026-12-02.2`) asks every problem to say what the user misses. `upload --score` sends the settled screenshot's hash, so an unchanged page reuses its score.
- 2ff6f6f: Phone captures taken by `mushi work --daemon` now record which build they show. The worker reads the app's version name and code from the emulator after it installs the build, and `mushi ux` now runs @mushi-mushi/ux 0.5.2 or later, the first that sends them with the upload. Before, the run said "version not recorded".

## 0.5.1

### Patch Changes

- 0c06725: Dependency updates. `@mushi-mushi/mcp` now accepts `@sentry/node` 10 or 11 as its optional peer. On 11 it sends the same data as before: no user info, cookies, headers, request bodies or tool inputs and outputs. `@mushi-mushi/ux` moves to `@anthropic-ai/sdk` 1.x, and `@mushi-mushi/cli` to `@napi-rs/keyring` 2. `@mushi-mushi/react-native` builds and type-checks against React Native 0.88; its floating button no longer casts its animated style. The Svelte and Vue starter templates now use Vite 8 and TypeScript 6.

## 0.5.0

### Minor Changes

- ec62b78: Phone apps get the same UX scorecard as web pages, and first-time user tests can play a persona (ADR 0073).

  - `mushi-ux upload <dir> --platform android|ios|…` sends the screenshots any driver made (a Maestro flow, `adb exec-out screencap`, `xcrun simctl io booted screenshot`, an SDK debug build) and scores each screen on the written rubric. It reads an Android `uiautomator` dump or a `maestro hierarchy` next to a screenshot for the screen's words and buttons. Templates are in `docs/templates/ux-native/`.
  - `mushi-ux fresh-eyes` plays the persona a queued test carries: its device (viewport, touch), language, 150% zoom for low vision, reduced motion, and its patience as the step cap. The local worker forwards the persona (it now says it can, `fresh_eyes_persona`).
  - `--mint-account` sends the app it is for; the server makes accounts in Mushi's own sign-in only for an app that opted in.
  - New MCP tools: `upload_ux_captures`, `list_personas` and `start_fresh_eyes`.

- ec62b78: `mushi-ux clips` records short Playwright clips of an app's top flows (read-only, at most 5 flows, capped in length and size) and uploads them into a release kit for a product video. Opt-in per app.
- ec62b78: The UX tools now spend fewer tokens and show what each run cost (Plan 025, ADR 0072).

  `@mushi-mushi/ux`: `mushi-ux scorecard` sends a perceptual hash of each page's settled screenshot. When a page's text and look are unchanged from a run in the last 30 days, the server reuses that page's score instead of making a model call, with today's speed and accessibility measurements applied. The UX loop's final review makes no call when a kept version looks the same as the original, and reuses its verdict for an identical pair of screenshots (cached in `.mushi/ux/judge-cache/`). `mushi ux run --sync` now sends the review's token counts, so the console can show the run's cost. `MUSHI_UX_SKILLS_REPO` overrides the default skills repo.

  `@mushi-mushi/mcp`: four new read-only tools. `get_timeline` returns the app release by release: bugs fixed, screens improved, scorecard average and AI cost per release. `get_surface_history` returns one screen's pinned screenshots, scores and kept changes. `get_ux_run` reads one UX run. `start_ux_run` returns the console link and the local command to start a run; it never starts a cloud run itself. Examples in the tool descriptions no longer name the maintainer's own apps, and `MUSHI_PUBLIC_ORIGIN` sets the public site origin (default unchanged).

  `@mushi-mushi/core`: favicon lookup no longer carries a per-app table. It uses the app's icon, repo and SDK origin, skips an SDK origin served under a path of a shared host, and takes `shared_hosts` from the caller.

  `@mushi-mushi/cli`: `MUSHI_PUBLIC_ORIGIN` sets the public site origin used for the hosted console and the MCP sign-in link (default unchanged).

## 0.4.0

### Minor Changes

- 1e4f022: - **`mushi-ux scorecard` scores every page of a live app** — each page gets a 1–10 score on eight written dimensions (clarity, hierarchy, consistency, states, truthfulness, copy, accessibility, speed), its top problems with quoted evidence and a fix, and the overall score follows its worst dimension. It reads the page as a person meets it: the tab title, the text, a screenshot early in the load and one once it settles, the settle time and axe. The settle time and axe cap the speed and accessibility scores (ADR 0067).
  - **Problems that repeat across pages become one root cause** — the same shared component, banner or status rule on ten pages is one cause with ten pages, and two pages that disagree about the same fact are flagged. `--file` files the top causes as Mushi reports, one per cause and at most five a run; a cause already open only gets its pages refreshed.
  - **Score on Mushi or on your machine** — `--score-via server` (the default) uses your app's AI key, then Mushi's; `claude-code`, `cursor` and `anthropic-api` score locally. `--sync` puts the scorecard on the console (UX runs → Scorecard) with each page's trend across runs. Pages come from `--path` / `--paths-file`, your source (`--routes-from`) or a crawl; `/team?view=sso` counts as its own page. `--from-captures` scores captures another browser driver made, so no second browser opens on a profile already in use.

### Patch Changes

- 0e9fb5d: - **A scorecard run keeps its top 60 root causes** — causes that span pages or contradict come first, then the rest by rank, so a large app's run syncs and files instead of failing with "at most 60" (the first real run on Mushi's console grouped 235). `scorecard.json` on your machine still lists every cause.
  - **A server-scored run keeps its screenshots** — `--score-via server` sends the screenshot names it uploaded with the final sync, so the console no longer loses them.

## 0.3.1

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.

## 0.3.0

### Minor Changes

- 0c93c23: `mushi-ux fresh-eyes --request-stdin` reads a run the console queued (its id, start page, goal, visitors and test accounts) as JSON on stdin, so a local worker passes nothing in arguments. `--dry-run --sync` now shows the run in the console, marked look around only; it still writes nothing to your app and files nothing. A failed console sync exits with code 1.

  Fixes from the first live run on Mushi:

  - The model reads a page's main content first, then its navigation, so a long docs sidebar no longer hides the article. Controls a mouse user cannot see, such as a "Skip to content" link, are left out, and a click always goes to the copy you can see.
  - A click that opens a window on the app (a sign-in popup) is followed. A window outside the app is closed and noted.
  - An opinion that the page shows nothing, or only a menu, is not filed when the page's main content has text.
  - Waiting for content no longer counts small pulsing dots, such as a notification badge, as loading. Real skeletons, spinners and progress bars still count. A wait that hits its cap is marked on its step and never counted as the app's time.
  - With a test account, the default is 60 steps (30 without). The minted account's user id is printed in the log and the timeline, never its password.
  - The terminal setup runs in a home folder of its own, so it cannot replace the CLI login on the machine.

- 346cc0e: `mushi-ux fresh-eyes` tries one goal as a first-time visitor: signed out, from your landing page, with a model that reads only what is on screen. It times what the app makes the visitor wait plus reading time (never the model's own thinking) until a goal check passes, and records where each session stalled: a sign-in it cannot pass, a captcha, a dead end, an error, or a step that needs an inbox, an API key, a terminal or another account. Measured problems are filed once a replay without the model shows them again; opinions only when two sessions agree. Writes reach only your app's own origins; payments, third-party sign-in and public sign-up endpoints are refused, and `--dry-run` writes nothing. `--terminal` runs a CLI setup step itself, `--sync` mirrors the run to the console, and `timeline.md` keeps every step with its screenshot.

  The write guard gains a `writes: 'same-origin'` mode (the default stays read-only), and every mode now refuses navigations to payment and third-party sign-in pages.

### Patch Changes

- df227b7: Compare screenshots with pixelmatch 8. Color distance is now OKLab instead of YIQ. The 0.1 threshold stays: it is still a tenth of black versus white, and the same high-contrast changes still count.

## 0.2.1

### Patch Changes

- 271abb8: The `mushi-ux` and `mushi-mcp-ci` downloads no longer include source maps, like `@mushi-mushi/cli` and `@mushi-mushi/mcp`. That is about 1 MB less for every `npx @mushi-mushi/ux` and every CI job that runs the Action. The mcp-ci npm page also describes what the Action does for a pull request.

## 0.2.0

### Minor Changes

- 3910786: New `mushi-ux audit`: finds UI/UX bugs on the signed-in screens of a live app, read-only, and files them as Mushi reports. It reuses a cached, signed-in browser profile (`--profile-dir`, opened with the installed Chrome) and never opens a fresh sign-in window. Findings come from measurements first (serious accessibility rules, sideways scrolling, console errors, layout shift, a blank screen); `--review claude-code|anthropic-api` adds concrete visual defects on whole pages. `--file` files at most 15 deduped reports a run; `--dry-run` lists them. `discover` and `run` also take `--profile-dir` and `--channel`.
- 74e95e6: `mushi-ux explore` lets a model (the Cursor CLI, Grok by default) use the signed-in app like a careless user in the audit's read-only browser, and files only errors that happen again when its steps are replayed without the model (ADR 0046). `mushi-ux audit --review cursor` and `--checker-via cursor` review screenshots through the Cursor CLI in read-only ask mode.
- 863ccf9: Two new layout probes. `overlap` finds in-flow siblings drawn on top of each other, and `outgrows` finds buttons and links that stick out of their container, wrap past two lines or cut their own label off. Deliberate overlap is skipped: positioned layers, negative margins (avatar stacks), transforms, grid items placed in one cell and scroll containers. `mushi-ux audit` files them as one finding per page and rule, the agent packet and judge see them, and a run that adds overlapping or oversized boxes is rolled back.

### Patch Changes

- 6b485ac: Require zod 4.6.7 or later, which fixes GHSA-mrhx-c7xc-m3w5: validating an oversized constrained collection could exhaust memory.

## 0.1.2

### Patch Changes

- f220653: Comment-only change: no code changed in these packages. Helpers that are exported only so the package's own tests can reach them now carry an `@internal` doc tag. None of them is reachable from a package entry point, and the published type declarations differ only by that comment.

## 0.1.1

### Patch Changes

- 5ad0452: Internal cleanup with no change to what these packages export or do. Helpers and types that nothing imported, including the package's own tests, are now private to their module or removed. None of them was reachable from a package entry point.

## 0.1.0

### Minor Changes

- 2b66be6: New `@mushi-mushi/ux` (`mushi-ux`, or `mushi ux` through the CLI): maps every page, tab and dialog of a running app, runs your coding agent (Claude Code, Cursor, Codex) on one screen at a time in a separate git worktree, keeps an edit only when accessibility, layout and console measurements do not get worse, flags screens a shared change moved, and shows it all in a local dashboard. Exploring the app never sends a write request. `--agent cursor-cloud` runs each edit in a Cursor Cloud agent, and the public `ux-loop` GitHub Action plus the `mushi-ux.yml` workflow template run the pass on your repo's CI and open one draft PR. `--sync` mirrors runs to the console's UX runs page; `mushi ux-runs` and `mushi portfolio groups` read them and group projects from the terminal. `mushi-ux ui` opens a local studio: pick the agent, a model from your own account's live list (Cursor, Cursor Cloud, Anthropic, OpenAI), a skill by name from kensaurus/skills, the pages and the ref to branch from, then watch the phase, progress and every attempt's screenshot. `--sync` refuses to mirror a run to a project other than the one the app reports to. A run first checks, in about a minute, that the agent can read a file, and names the fix when it cannot (signed out; a Claude Code hook blocking the Cursor CLI under Git Bash). Screenshots and checks skip dev overlays, build stamps, screen-reader-only links and anything passed with `--ignore` or marked `data-mushi-ux-ignore`. The studio and the console show the agent's live steps, the files changed so far, the time used out of the time box, and a warning when a run stops checking in. Agent output stays local: the console gets only the files each attempt read and edited. Page names drop the site name the titles share. Every run can be resumed with only its id (studio **Resume**, or `mushi-ux run --resume <runId>`): its settings and skill are saved when it starts, the branch returns to its last kept commit, a half-finished attempt or install runs again, and a run still checking in elsewhere is never resumed twice. Layout shift counts against an edit only past the 0.1 "good" threshold, and a rollback names what got worse ("tap targets under 24 px 0 → 2"). The agent's brief lists the files that render the screen (Next.js page, layout and co-located components) and asks for a first edit within a third of the time box; an attempt that runs out of time gets one more try with that note, and a screen whose agent never finishes shows as "Not finished", not "No change needed". Console messages from the framework's own dev tooling (React's key warning from Next's `OuterLayoutRouter`, Fast Refresh) are no longer reported as the app's problems, and the agent is told to stay out of `node_modules`. Captures wait for skeleton placeholders (by class or by a running skeleton/shimmer animation), and a screen is flagged as moved by another change only when a second screenshot confirms it. When an edit's only new problem is layout shift past 0.1, the screen is shot once more and the steadier reading counts, so a hot-reload blip does not roll back a good edit. New small-steps mode (`--steps`, on by default in the studio): the agent plans each screen as 2–5 small, separate improvements without editing, then makes one per attempt; each step is measured, committed or rolled back on its own (a step over 6 files is rolled back as too big), and the studio shows the plan as a checklist. When an agent that can resume its session (Cursor) runs out of time with nothing to show, the loop continues that same session once with "time is up, write it now" (2 minutes for a plan, 3 for an edit), keeping everything it read. The console's UX runs page shows each screen's plan as a checklist ("Plan: 2 of 4 steps kept"), names attempts by their step, counts kept edits rather than improved screens, folds repeated searches in the agent's step list, puts the plan beside the phone screenshot on wide screens (attempts stay full width below), offers "File as bug" only for screens with something wrong, and lists the start-a-run form after the results. A long plan step is shortened at a word, never inside a `code` span, and file names in a step show as code. The studio launcher asks four questions in order (what to improve: the whole app or pages you pick, and a skill; who does the work: agent, model, and the account and plan it spends, with published token prices and a link to the usage page, since no agent reports remaining credit; how much: a worst-case time; your app: the dev command, with the one that last mapped screens in this repo first). The skill list comes from the skill folders, so a skill the repo index misses can still be picked. A run whose mapping finds no screen fails and says why ("every page returned HTTP 500, so the app's dev server is failing", with the dev server's first error) instead of finishing as done, and the studio shows each mapping line as it happens. A page that changes while it is read (a client-side redirect) is skipped instead of failing the run, and redirect chains and page loads are capped. Each capture now runs in a fresh browser context seeded with the session's starting storage, so app state one screen writes no longer changes how another screen renders (it caused false "moved by another change" flags). Runs are faster: each step resumes the planning session instead of re-reading the files, regression re-shoots run once per screen, phone and desktop captures run side by side, and named pages are compiled together before mapping. An optional checker (`--checker claude-opus-5-5`, through Claude Code or the Anthropic API) reviews each kept step from crops of the changed area, twice in swapped order, and rolls it back only when both reviews prefer the original (ADR 0021); a change with nothing visible is kept and flagged for review. Skills come from the `@kensaurus/skills` npm package by default and several can be chained (`--skill a,b`); the studio suggests the next skill from each skill's Related list. The studio compares each attempt with the screen it started from in three views (Changes: zoomed crops of each changed area; Side by side; Slider), and the console opens on Side by side.
