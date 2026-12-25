# 0137. Screens explores your app as a persona, on your own computer, and says what it covered

Status: Accepted (2026-12-09). The owner asked for "a better crawler that actually uses the
specified persona or account or test accounts defined or generated via the Mushi console, and
allows screen checking thoroughly through each page and nooks and crannies, even the panels and
modals, to get a full picture of the sitemap and screens … It should also reconcile with the code
map and site map." The lead decided the shape on the owner's delegation, after the research of
2026-12-09.
Date: 2026-12-09
Serves promise: N4 (displays agree with reality: Screens says which routes it reached and which it
did not, and why, instead of showing a set of pictures as "your app") and N7 (join what users felt
with what the system saw: the map joins the routes real visitors opened with the routes the code
defines and what the explorer reached), ADR [0131](0131-the-experience-promise-and-seven-promises.md)

Amends: [0110](0110-screens-checks-signed-in-pages-on-your-own-computer.md) (a new worker take
and claim, a persona, a coverage map) and [0073](0073-native-ux-captures-and-project-personas.md)
(the test-account hook's `persona.traits`).

Related: ADR [0048](0048-local-workers.md) (local workers), [0079](0079-screens-captures-run-on-your-own-computer.md)
(worker captures and the worker-key upload), [0118](0118-one-status-vocabulary-and-a-comprehension-guard.md)
(four status words), [0122](0122-hosted-changes-ship-in-rings-with-a-widget-switch-and-one-step-rollback.md)
(release flags).

## Context

Facts read on 2026-12-09:

- "Check signed-in pages" (ADR 0110) photographs a fixed list of at most 25 paths, the most visited
  routes. `packages/ux/src/capture-signed-in.ts` never calls `discover()`.
- `packages/ux/src/discover.ts` already crawls same-origin pages from the sitemap and the source's
  routes and opens tabs, dialogs and menus one click deep. It dedupes by the body's DOM shape, which
  collides on app shells (the console kept 3 of 75 loads, 2026-10-24).
- `packages/ux/src/guard.ts` keeps the browser read-only at the network: non-GET requests are
  aborted, form submits cancelled, payments, third-party sign-in and public sign-up refused.
- The test-account hook (ADR 0073) gets `persona: { name, locale }` and nothing about what kind of
  account the persona would have.
- A self-hosted Firecrawl cannot take screenshots or run actions ("Not available in the default
  stack … both require Fire-engine", docs.firecrawl.dev/contributing/self-host).
- Playwright 1.61 (already the dependency) has `locator.ariaSnapshot()`.
- No maintained open-source tool explores app states for a persona: Crawljax (the reference
  algorithm) last released 2023-06-01.

## Decision

1. **A new worker take, `screens_explore`, never a new meaning of `screens_web`.** "Check signed-in
   pages" offers "Every page, tab and dialog it can reach" and a persona picker while release flag
   `screens_explore` is on for the app. The run is a web `worker_capture` with
   `current_progress.explore = { budget, persona, visitorRoutes }`, claimed only by a daemon whose
   `work_hosts.takes` has `screens_explore` (migration `20261215150000_screen_coverage.sql` widens the
   CHECK; the server stores a heartbeat without it until then). An older daemon is never offered
   one, so it can never take the planned pages and call that exploring.
2. **The explorer is Crawljax's design on Playwright, inside mushi-ux** (`packages/ux/src/explore-plan.ts`,
   `discover.ts`):
   - a state is a page plus the clicks that reached it, replayed from a fresh load each time;
   - the state key is the route, the shape of the main region's aria snapshot (roles only; names,
     text, counts and link targets stripped; selected and expanded kept) and the open overlay's role
     and shape, so app shells no longer collide;
   - controls: the old set plus `details > summary`, `aria-controls`, menu items inside an open menu,
     `role=button`, and plain buttons whose name passes a verb filter; inside the open overlay only;
     none while a password field shows;
   - each control is clicked once per page; a click counts only when it shows a state the run has
     not seen; a click that navigates becomes a page to crawl;
   - budgets: 150 states, 3 clicks deep and 15 minutes by default (at most 200, 4 and 18, under the
     worker's 20-minute timeout); mapping takes at most 45% of the time, pictures stop at 92%, pages
     are photographed before their states, and states past the time box are listed, not photographed;
   - one made-up path per run (`/__mushi_nf_<random>`) fingerprints the app's own not-found page
     (title and heading, text, or heading and shape), so no wording rule is needed; a short "no
     access" page reads as needing a role.
   The defaults of `discover()` do not change for its other callers (audit, the CLI, the loop, the
   scorecard): explore is on only with `maxDepth > 1` or `triggers: 'extended'`.
3. **The guard stays the boundary; the verbs only stop a click from starting a write.** The explorer
   never clicks delete, remove, pay, buy, upgrade, cancel a plan, close an account, send, submit,
   publish, share, invite, transfer, save, sign out or log out, and their Japanese equivalents
   (`exploreClickVerdict`; `\b` does not work beside Japanese characters, so those are substrings).
   `isDestructiveLabel` is unchanged for its other callers. A request may carry per-project read-only
   POST rules, only one named Supabase function (`POST /rest/v1/rpc/<name>`, never a `*`) or one
   GraphQL endpoint; a GraphQL body with a mutation, a subscription, or a persisted query whose kind
   cannot be read is still refused (`graphqlWriteRefusal`). Phase 1 ships the protocol for these
   rules and for "don't click" selectors, and sends none: there is no project setting for them yet.
4. **Sign in as the persona, under the existing grant.** The account comes from the app's mode
   (`hook` or `mushi`) under ADR 0110's grant (the person's own computer, 2 hours, made at the claim,
   sent once, never stored). The hook payload gains optional `persona.traits` (`{ role?, plan?,
   state?: "new" | "returning" }`), only when there are some; today only `state` is sent, from the
   persona's experience (new → "new", otherwise "returning"), because personas have no role or plan
   yet. The app's hook decides whether to honour them: Mushi Mushi cannot make a paid or admin
   account in someone else's app. The persona also sets the browser size (unless the person picks
   one), the language of each picture and the run's label.
5. **Code routes are read on the worker's own clone** (`routePatternsFromSource`, now with Expo
   Router: files under an `app/` folder that holds `_layout.*`), passed to mushi-ux as `sourceDir` on
   stdin. They never leave the machine except as route patterns in coverage.json.
6. **Coverage is a table, reconciled on the server.** mushi-ux writes `coverage.json` (every route it
   tried and how it ended, every state with its click path, the code routes and the sitemap);
   `mushi-ux upload` sends it to `POST /v1/ux/captures/:runId/coverage` (a worker key writes only into
   the run its machine claimed). `_shared/screen-coverage.ts` joins it with the routes real visitors
   opened in the last 7 days and writes one `screen_coverage` row per route key (members read; the
   service role writes). Statuses are reasons, never new status words: reached, redirected, needs a
   sign-in, needs a role, needs an example value (a code route with a parameter no visit filled in),
   not found, did not load, orphan (reached, but neither the code nor the sitemap has it), public
   page not in the code, not tried. A route only opened directly says so in its reason. A code route
   with a parameter is one row with "N pages like this".
7. **The console never calls public pages "your app".** Screens shows one line, "Your app as Alice
   (owner): 41 of 58 app routes reached · 6 need a role · 3 not found · 2 orphans · 12 public pages"
   ("signed out" when the claim made no test account), one of ADR 0118's four words (OK when every app route was reached, Needs you
   when a route did not load, was not found or needs a role, sign-in or example value, Not checked
   when only the budget left routes), and every route behind a closed disclosure, filterable, with
   the click paths that reached its states.
8. **Release flag `screens_explore`** (2026-12-24: an operators' feature with no end date, ADR 0122), ring 0, owner only (a click can still reach an app that
   writes on GET), added 2026-12-09, removed by 2027-01-08. With it off the choice is hidden, the
   POST refuses explore and the coverage GET answers `available: false`.

## Rejected

- **A self-hosted Firecrawl for Screens**: its default stack has no screenshots or actions without
  the cloud-only Fire-engine.
- **Sending credentials to any HTTP provider** (Firecrawl, Browserbase, a hosted browser): ADR 0110
  keeps a session on the person's own computer only.
- **Browserless**: SSPL-1.0 or a commercial licence, not usable inside a hosted product.
- **Skyvern**: AGPL-3.0, and a vision model per step.
- **Crawlee in phase 1**: v4 needs Node 22.15 or later and is ESM only; the CLI supports Node 20.19.
  Reconsider after an engine bump.
- **A model-driven explorer as the default**: it costs a model call per step and is not repeatable;
  a deterministic walk can be compared run to run. A model may later name an unlabelled control,
  within the persona's cost cap.
- **Raising Playwright to 1.63 for `ariaSnapshotJSON`**: `locator.ariaSnapshot()` (YAML) in 1.61 is
  enough for a stripped shape, so no dependency changes.

## Consequences

- `@mushi-mushi/ux` 0.7.x gains the explorer as a patch so the CLI's `^0.7.0` range reaches it; a
  worker whose `MUSHI_UX_BIN` points at an older mushi-ux fails an explore run with "too old to
  explore" instead of uploading the planned pages as if it had explored.
- An explore run's AI budget is held for the planned pages, as before; every further picture waits
  for "Score the rest".
- Not in phase 1 (each needs its own amendment): saved persona accounts in Vault; magic-link or code
  sign-in through the QA mailbox; guest mode; several personas per run with a role diff; resume across
  daemon restarts; the server-side code-route fallback from `project_codebase_files` when no clone is
  on the worker; per-project read-only POST and "don't click" settings in the console; masking
  test-account emails in pictures.
- Risks: an app that writes on GET or over a WebSocket is not stopped by the guard (the verb list,
  click-once, fresh contexts and test accounts only lower it); a page that reads with a blocked POST
  opens empty; magic-link, OAuth and passkey apps stay signed out.

## 2026-12-09 amendment: routes first, then panels

The first live run as "Power user" on the console reached 4 of 185 app routes: the walk spent its
states and minutes on the tabs and dialogs of the first pages before it loaded most of the routes it
knew from the code. The walk now has two phases (`exploreRoutesThenPanels` in `explore-plan.ts`).
Phase 1 loads every known route once, with no clicks and a short settle: start paths, code routes,
the sitemap and visitor routes, then links found on reached pages, one link per route (ids
collapsed). A code route with a parameter (`/reports/[id]`) is opened once with an address taken
from a link the app itself showed on the same origin (`/reports/3fa8…`). No value is ever made up:
with no such link the route still needs an example value. Phase 1 stops loading at 40% of the time
box, and mapping ends at 55% (was 45%). Phase 2 opens tabs, dialogs, menus and sections across the
reached pages, most-linked first. Each page's turn gets the states left divided by the pages still
waiting, rounded up, and the same share of the time left. A page stopped at its cap goes on at its
next turn. Pages fill at most 60% of the state budget first; what panels leave goes back to pages
that did not fit. A reached page that was not kept is still `reached` in coverage, without a
picture. Controls outside the main region (the app shell's account menu) rank last and are clicked
once per run, not once per page. Links a click led to are loaded after the panels while time is
left. What is still queued at the end is `not_tried`, with the reason in coverage.json. The server
still words that reason from `stoppedBy`. The guard, the never-click verbs, overlays already open on
load, the time box and the coverage.json shape do not change.
Code routes are page routes of the checked app only (`sourceRoutes` in `routes.ts`): `pages/` is a
route folder only in a Next app, non-page literals (templates, `{param}`, API, `/repos/`, files,
component names) are dropped, and a monorepo gives one app, picked by the known paths it matches; the
same run counted 97 `/XPage` rows and 5 API or docs paths as missing routes.
On Mushi Mushi's own sign-in (`mushi` test accounts) a persona that is not new to the app
(`traitsFromPersona` → `returning`) signs in with a minted account that is a viewer of the app it
tests: a new account with no app is sent to setup, so the Power user explore of 2026-12-09 met
/onboarding on `/`, `/dashboard`, `/console` and `/reports`. The membership is read only and goes
with the account in the daily sweep. A Screens check with no persona gets the same viewer grant
(review r4). A persona new to the app stays a stranger; first-time user tests never get one. Since
review r5 the console lists the checked app's team as a guest team (name only, read only) and opens
on that app when none of the account's own teams has one. Under a base path (`scopePath`), `discover` matches its hints
to code routes without the base path and visits the code routes under it.
