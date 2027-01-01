# mushi-mushi

## 1.53.0

### Minor Changes

- 3468194: `npx mushi-mushi --yes` no longer counts visits in a new app. Nobody is asked in such a run, so it now writes `trackSessions: 'on-demand'` into the code: no visits are sent until you start a recording in the console. The last line of the run says so. An app that already has Mushi Mushi keeps the setting it has.

### Patch Changes

- Updated dependencies [3468194]
- Updated dependencies [3468194]
- Updated dependencies [3468194]
- Updated dependencies [3468194]
- Updated dependencies [3468194]
- Updated dependencies [3468194]
  - @mushi-mushi/cli@0.58.0
  - @mushi-mushi/core@1.53.0
  - @mushi-mushi/web@1.53.0

## 1.52.2

### Patch Changes

- Updated dependencies [17daae7]
- Updated dependencies [17daae7]
- Updated dependencies [17daae7]
  - @mushi-mushi/cli@0.57.0

## 1.51.0

### Patch Changes

- 2a0ccf6: The terminal says what to do next.

  - An error from the server ends with one line to run: sign in again, make a key that may change things, check the connection. A web page from a gateway is no longer printed as text.
  - `mushi reports list` fits the terminal: two lines per bug with the whole id. In a pipe it is the same table as before. `--status resolved` finds fixed reports, and a status nobody knows is refused instead of finding nothing.
  - An Expo app with Expo Router is told to edit `app/_layout.tsx`. Before, it was `App.tsx`, which such an app never runs.
  - `mushi setup` without `--ide` sets up Claude Code when the folder or the terminal is Claude Code's and has no `.cursor` folder.
  - `mushi connect` after the setup uses the project and server that were saved; `--project-id` and `--endpoint` are only for another one.
  - `mushi login --project-id` tells the approval page which app it is for, and the page warns when the account in the browser cannot make a key for it.
  - `mushi ping --json` ends with exit code 1 when the server answers that it is not well.
  - The setup says what to do about a key it cannot use. Before, it asked you to report a bug. `mushi init` then ends with exit code 2 (or 3 when the server cannot be reached), where it was 1; `npx mushi-mushi` still ends with 1.

- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
  - @mushi-mushi/cli@0.56.0
  - @mushi-mushi/web@1.51.0
  - @mushi-mushi/core@1.51.0

## 1.50.3

### Patch Changes

- 67da438: `mushi security scan` says what a stranger could do with an AI agent in your GitHub workflow.

  - When the job can write, the finding names what it can write and stays high.
  - When its permissions are read-only and the only secret is a model key, such as `ANTHROPIC_API_KEY`, the finding is one level lower: medium instead of high. It then no longer fails CI by default; use `--fail-on medium` to keep that. Any other secret keeps it high.
  - When there is no `permissions:` line, the finding says that the repository's default decides and that the scan does not know it, where to look on GitHub, and which line to add.

- Updated dependencies [67da438]
  - @mushi-mushi/cli@0.55.3

## 1.50.2

### Patch Changes

- 63dd03a: The on-device spam filter lets a report through in any language. It refused every sentence in Thai, Russian, Korean, Arabic, Hindi, Hebrew or Greek as spam, and Chinese or Japanese written without spaces as "needs at least 2 words". The person was told to add more detail, which never helped. A report in capitals arrives too.
- 38729b8: `mushi security scan` notes agent skills with no owner in CODEOWNERS (low, never fails CI). After a bad skill, the steps now start with signing out everywhere, then new tokens, then your browser and wallet extensions. The MCP docs index lists the new headings.
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [38729b8]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
  - @mushi-mushi/core@1.50.2
  - @mushi-mushi/web@1.50.2
  - @mushi-mushi/cli@0.55.2

## 1.50.1

### Patch Changes

- 96e0032: The setup no longer asks "Enable Mushi Rewards?". A yes changed no setting: it only printed a code sample. You turn rewards on in the console, under Tester rewards.
- 96e0032: The last line of the setup tells you to send one report with the report button in your app.
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
- Updated dependencies [96e0032]
  - @mushi-mushi/core@1.50.1
  - @mushi-mushi/cli@0.55.0

## 1.50.0

### Minor Changes

- 41a9abf: The rewards question remembers a no. "No thanks" used to be forgotten, so people were asked again on every visit. Nothing is recorded and no points are read before a yes. The question now speaks every language of the widget, sits by the launcher without covering your page's buttons, has 44 px buttons and closes with Escape. New: `setRewardsConsent('granted' | 'denied' | 'ask')` for a switch on your own settings page.

  A yes now names the text it answers. The question sends its own version, and now says what is recorded: pages, time, buttons and other steps, and that reports earn points unless the person says no. If your app asks by itself, pass yours: `setRewardsConsent('granted', { textVersion: 'terms-2026-12' })`; without it the yes does not count. When your app proves who the person is, the answer reaches the server and counts on every device.

  **What changes for your app**

  - `consentMode: 'auto'` no longer counts as a yes. Activity and points stay off until you pass one.
  - People who answered before, also with "No thanks", are asked once more, and see no points or tier until they say yes: an old yes does not say which text they saw, and an old no was not kept.
  - React Native has `setRewardsConsent` too, and `recordActivity()` records nothing before a yes. Before, it recorded for everybody.
  - Points for a report a person sends need no yes. After a no there are none. If your app proves who the person is (`verifyUserToken` or `identifyWithToken()`), a no counts everywhere. Without proof, a known person's no stays on their device: activity stops there, and each report they send from it carries the no and earns nothing.

- 88e8778: The setup wizard asks a new app once whether to count visits, says in one line what a yes sends, and writes the answer into your snippet as `trackSessions`. After a no, nothing is sent until you start a recording on the Journeys page. Apps that already use the SDK are not asked and not changed, and a second run keeps the `trackSessions` and `analytics` settings of the init block it refreshes. With `--yes` nothing is asked: visits are counted as before, and the wizard ends by saying so and how to turn it off.

  React Native has `trackSessions: 'on-demand'` like the web SDK: visits are sent only while the console has a recording window open, for its share of devices.

- 88e8778: The setup ends with a question: "What is wrong in your app right now?" Your sentence goes in as your own report, and the likely cause is printed in the terminal within 30 seconds, or a link if it takes longer. Press Enter to send the short test report instead. With `--yes`, in CI or without a terminal, nothing is asked.

### Patch Changes

- 88e8778: In an Angular app the setup writes your project ID and key to `src/environments/mushi.ts`, with the address of your own server if you use one, and prints the `app.config.ts` code that reads it. The Angular CLI reads no `.env.local` and has no `import.meta.env`. `mushi connect` writes the same file and `mushi doctor` finds it.
- b77e564: Brings the report form that fits every screen and works with a keyboard to apps that install `mushi-mushi`. The form lives in `@mushi-mushi/web`, so without a new version here an app with a lockfile would keep the old one.
- 88e8778: With your own server, the setup now makes sure your app sends its reports there.

  If you run your own server and set up Expo, React Native, Node, Express, Fastify, Hono, Nuxt, Remix, Astro, Create React App or Capacitor with an earlier version, run `mushi doctor` once. Your app may still be sending its reports to our hosted server. You can also check the address in your app's Mushi Mushi settings. Until it names your server, reports may have gone to ours.

  The code the setup prints passes the address on for the SDKs that do not read it from the env file: Expo, React Native, Node (Express, Fastify, Hono), Nuxt, Remix, Astro, Create React App and the Capacitor plugin. `mushi connect` writes the address to the env file and prints the same line, and `mushi doctor` says when your app would still send to the hosted server.

- 41a9abf: Page inventory (`capture.discoverInventory`) now follows Do Not Track, Global Privacy Control and the analytics consent, like visits. With `analytics: { consent: 'required' }` it starts after `setConsent('granted')`. `analytics: { respectDoNotTrack: false }` counts for it too.
- 41a9abf: The SDK follows the console's "Count visits" switch. When it is off, no visits, page views, product events or found pages leave the page; bug reports still do. The web SDK remembers the answer, so the next visit sends nothing from its first moment.
- 41a9abf: The setup wizard now ends by saying that Mushi Mushi counts visits, so you can name it in your privacy page or turn it off. The docs list every call the SDK makes without a report, what it carries and which setting stops it.
- Updated dependencies [9b16f0a]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [1d5f90c]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [6940369]
- Updated dependencies [39ae4d1]
- Updated dependencies [41a9abf]
- Updated dependencies [9b16f0a]
- Updated dependencies [9b16f0a]
- Updated dependencies [59d6c70]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [9b16f0a]
- Updated dependencies [6940369]
- Updated dependencies [88e8778]
- Updated dependencies [6940369]
- Updated dependencies [d352ea7]
- Updated dependencies [9b16f0a]
- Updated dependencies [d352ea7]
- Updated dependencies [36078cf]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [41a9abf]
- Updated dependencies [9b16f0a]
- Updated dependencies [8c411d2]
- Updated dependencies [6940369]
- Updated dependencies [bd315f2]
- Updated dependencies [427a786]
- Updated dependencies [9b16f0a]
- Updated dependencies [41a9abf]
- Updated dependencies [41a9abf]
- Updated dependencies [88e8778]
- Updated dependencies [39ae4d1]
- Updated dependencies [8fcb3f0]
- Updated dependencies [07d7380]
- Updated dependencies [41a9abf]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [427a786]
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [d352ea7]
- Updated dependencies [9b16f0a]
- Updated dependencies [6940369]
- Updated dependencies [88e8778]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [205aa8f]
- Updated dependencies [59d6c70]
- Updated dependencies [9b16f0a]
- Updated dependencies [59d6c70]
- Updated dependencies [8c411d2]
- Updated dependencies [41a9abf]
  - @mushi-mushi/cli@0.54.0
  - @mushi-mushi/core@1.50.0
  - @mushi-mushi/web@1.50.0
  - @mushi-mushi/node@1.3.10

## 1.49.1

### Patch Changes

- 731e67c: The README says what `npx mushi-mushi` changes without asking when you pass `--yes`, and that a Node server's settings go to `.env`.
- Updated dependencies [90e7b6b]
- Updated dependencies [42af6bb]
- Updated dependencies [c60cb19]
- Updated dependencies [731e67c]
- Updated dependencies [c60cb19]
- Updated dependencies [731e67c]
  - @mushi-mushi/web@1.49.1
  - @mushi-mushi/cli@0.53.0
  - @mushi-mushi/core@1.49.1

## 1.49.0

### Patch Changes

- Updated dependencies [6c37984]
- Updated dependencies [d1111e4]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [a22e9a6]
- Updated dependencies [a22e9a6]
- Updated dependencies [6c37984]
  - @mushi-mushi/cli@0.52.0
  - @mushi-mushi/core@1.49.0
  - @mushi-mushi/web@1.49.0
  - @mushi-mushi/node@1.3.9

## 1.48.0

### Patch Changes

- Updated dependencies [689485f]
- Updated dependencies [689485f]
- Updated dependencies [689485f]
- Updated dependencies [928c496]
- Updated dependencies [0c9cdb0]
- Updated dependencies [b3ee456]
- Updated dependencies [b3ee456]
- Updated dependencies [0611a07]
- Updated dependencies [689485f]
- Updated dependencies [689485f]
- Updated dependencies [689485f]
  - @mushi-mushi/cli@0.51.0
  - @mushi-mushi/web@1.48.0
  - @mushi-mushi/core@1.48.0

## 1.47.0

### Patch Changes

- Updated dependencies [e9a545a]
- Updated dependencies [13856c5]
- Updated dependencies [e9a545a]
  - @mushi-mushi/cli@0.50.0
  - @mushi-mushi/core@1.47.0
  - @mushi-mushi/web@1.47.0

## 1.46.0

### Patch Changes

- Updated dependencies [b227284]
- Updated dependencies [b227284]
- Updated dependencies [b227284]
  - @mushi-mushi/cli@0.49.0
  - @mushi-mushi/core@1.46.0
  - @mushi-mushi/web@1.46.0

## 1.44.0

### Minor Changes

- 283ba4b: Self-hosted databases upgraded by `mushi-mushi selfhost up` drop the retired Experiments tables (`experiments`, `experiment_variants`, `experiment_assignments`), as the 1.43.0 upgrade note said. Their rows are kept in `mushi.mb118_experiments_backup` for one release. A database with any experiment assignment stops the upgrade instead and changes nothing: export the assignments first, or stay on 1.43.

## 1.43.0

### Minor Changes

- c7b990e: From this release (1.43.0), self-hosted servers deployed with `mushi-mushi selfhost up` no longer include the Experiments API. No published Mushi Mushi SDK, CLI or MCP called it, and no hosted app had assigned a visitor.

  - Removed routes (they answer 404): `GET` and `POST /v1/admin/experiments`, `GET /v1/admin/experiments/stats`, `GET`, `PATCH` and `DELETE /v1/admin/experiments/:id`, `POST /v1/admin/experiments/:id/variants`, `PATCH` and `DELETE /v1/admin/experiments/:id/variants/:vid`, `POST /v1/admin/experiments/:id/analyze`, `/launch` and `/stop`, and `POST /v1/sdk/experiment/assign` and `/v1/sdk/experiment/convert`.
  - Removed function: `experiment-analyzer`. `selfhost up` no longer deploys it; one already deployed stays until you run `supabase functions delete experiment-analyzer`.
  - The tables `experiments`, `experiment_variants` and `experiment_assignments` stay through 1.43.x, unread, and 1.44.0 drops them. Export their rows before you upgrade to 1.44.0 or later if you want to keep them: [Upgrade notes](https://kensaur.us/mushi-mushi/docs/self-hosting/operate#upgrade-notes).

### Patch Changes

- bc8b169: A shorter npm page: what it does in one picture, a before and after table, which start fits you, and a comparison with Sentry, Jam, Marker.io, BugHerd and Userback. No code change.
- Updated dependencies [bc8b169]
- Updated dependencies [bc8b169]
- Updated dependencies [f2c3edb]
- Updated dependencies [bc8b169]
- Updated dependencies [f2c3edb]
  - @mushi-mushi/cli@0.48.0
  - @mushi-mushi/core@1.43.0
  - @mushi-mushi/web@1.43.0

## 1.42.0

### Patch Changes

- Updated dependencies [f1a80bc]
- Updated dependencies [ea0bea3]
- Updated dependencies [8803011]
- Updated dependencies [ea0bea3]
- Updated dependencies [8803011]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [0aa4edc]
- Updated dependencies [ab7069a]
- Updated dependencies [ab7069a]
- Updated dependencies [ecbfc85]
- Updated dependencies [f1a80bc]
- Updated dependencies [ea0bea3]
- Updated dependencies [f1a80bc]
- Updated dependencies [0aa4edc]
- Updated dependencies [8803011]
- Updated dependencies [f1a80bc]
- Updated dependencies [ea0bea3]
- Updated dependencies [0aa4edc]
- Updated dependencies [436fc9e]
- Updated dependencies [460efc2]
- Updated dependencies [436fc9e]
- Updated dependencies [c06a552]
  - @mushi-mushi/cli@0.47.0
  - @mushi-mushi/core@1.42.0
  - @mushi-mushi/web@1.42.0

## 1.41.2

### Patch Changes

- Updated dependencies [158e090]
- Updated dependencies [158e090]
- Updated dependencies [158e090]
- Updated dependencies [158e090]
  - @mushi-mushi/cli@0.46.0

## 1.41.1

### Patch Changes

- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
- Updated dependencies [7fd8348]
  - @mushi-mushi/cli@0.45.0

## 1.41.0

### Patch Changes

- e0b44d8: `mushi-mushi/eslint` ships its rules once: the `import` entry loads the CommonJS build instead of carrying a second copy, so the package is about 60 kB smaller unpacked. Both `import mushi from 'mushi-mushi/eslint'` and `require('mushi-mushi/eslint')` work as before.
- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- Updated dependencies [e0b44d8]
- Updated dependencies [fa57067]
- Updated dependencies [7e89bcc]
- Updated dependencies [fa57067]
- Updated dependencies [d91f4b2]
- Updated dependencies [fa57067]
- Updated dependencies [d91f4b2]
- Updated dependencies [2ff6f6f]
- Updated dependencies [fa57067]
- Updated dependencies [bbe9af2]
- Updated dependencies [366fe80]
- Updated dependencies [366fe80]
- Updated dependencies [366fe80]
- Updated dependencies [e0b44d8]
- Updated dependencies [e63c3b1]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [d91f4b2]
- Updated dependencies [0a111be]
- Updated dependencies [2ff6f6f]
- Updated dependencies [e63c3b1]
- Updated dependencies [fa57067]
- Updated dependencies [032713a]
- Updated dependencies [5d4bd0e]
- Updated dependencies [0a111be]
- Updated dependencies [d91f4b2]
  - @mushi-mushi/cli@0.44.0
  - @mushi-mushi/web@1.41.0
  - @mushi-mushi/core@1.41.0
  - @mushi-mushi/node@1.3.8

## 1.40.1

### Patch Changes

- Updated dependencies [ec62b78]
- Updated dependencies [ec62b78]
  - @mushi-mushi/cli@0.43.0
  - @mushi-mushi/core@1.40.1

## 1.39.0

### Patch Changes

- bdaa2dd: A new user's first ten minutes are clearer.

  - **A disabled Dispatch fix says what it needs.** Thanks to [Adam](https://x.com/adamdotenv) for this and the four changes below. Under both Dispatch fix buttons on a report, the setup still missing is written out, each step a link, with a count: "To dispatch a fix: Connect GitHub · Index your code · Turn on Autofix (1 of 4 done)". "The story so far" names the same steps instead of telling you to click a button you can't click, and the setup card on the report no longer calls them optional.
  - **One setup count everywhere.** The first-run screens said "Step 1 of 2" and "Step 2 of 2", the sidebar said "2 required setup steps remaining" and Home said "3 of 4 done". The first-run screens and the sidebar now use Home's 4-step count and words: "Set up · 2 of 4 done".
  - **Journeys says what needs a key.** The map from real visits needs no key; only "Scan my site", which also maps pages nobody has visited yet, needs your own Firecrawl key. The page now says so.
  - **A clean Free Check shows what passed.** It used to say only "Nothing to fix on the pages Mushi Mushi could read". It now says "No problems found on 3 pages", lists every check with a tick, a cross or "not checked", and names each page it read and any page it could not read, with the reason.
  - **Self-host is easier to find in the README.** The top links say "Self-host with Docker", and the self-host section starts with the one-command Docker install.

- 529bcfc: - **The npm page shows setup and the free check in motion** — a 27-second clip of `npx mushi-mushi --dry-run` (the real output: what a run installs and writes, with nothing changed) ending on the report button in an app, and a 30-second clip of the free check, from typing an address to the prompts that fix what it found. A new "Check your live app free" section says how to run it with no sign-up.
- Updated dependencies [bdaa2dd]
- Updated dependencies [ef79529]
- Updated dependencies [ef79529]
- Updated dependencies [facd8c1]
- Updated dependencies [bdaa2dd]
  - @mushi-mushi/web@1.39.0
  - @mushi-mushi/cli@0.42.0
  - @mushi-mushi/core@1.39.0

## 1.38.0

### Patch Changes

- Updated dependencies [11c99a5]
- Updated dependencies [e5f813d]
- Updated dependencies [c98879e]
  - @mushi-mushi/cli@0.41.0
  - @mushi-mushi/web@1.38.0

## 1.37.2

### Patch Changes

- fa71919: Self-hosting is easier to follow and to check:

  - `mushi selfhost doctor` exits 0 on a healthy minimal install. Optional extras that are not set up (Langfuse, Sentry, an AI key, a console address) print as `INFO` and never change the exit code; `WARN` exits 2 and `FAIL` exits 1 as before.
  - The doctor now also checks that the console answers at the saved address (and warns when the CLI would sign you in on Mushi Mushi Cloud instead), that `/health` reports a stamped, self-hosted deploy, and, on the server, the AI key, that cron jobs no longer call Mushi Mushi Cloud, and that the private screenshots bucket exists. Lines lead with a plain name and the app's name, never `codebase_index:<uuid>`. `--console-url` checks another address.
  - `mushi selfhost up` stamps the deploy with your commit (using the clone's own `scripts/deploy-edge-function.mjs` helper), so `/health` no longer reports `"dev"`, and sets `MUSHI_INSTANCE_MODE=self-hosted` so the server and console agree on what the instance is.
  - With `--console-url`, `up` also sets `MUSHI_ADMIN_ORIGIN_ALLOWLIST` to the console's origin, so the API answers a console served on your own domain (before, only Mushi Mushi Cloud and localhost dev ports were allowed). The server now sends `mushi login` to that console (`ADMIN_BASE_URL`) on a self-host, instead of Mushi Mushi Cloud's.
  - The no-key note points at Settings → AI keys (it said API Keys).
  - The MCP docs index includes the new self-hosting pages (Environment variables, Operate and upgrade).

- Updated dependencies [fa71919]
  - @mushi-mushi/cli@0.40.4

## 1.37.1

### Patch Changes

- 141c554: The setup wizard's first run is easier:

  - No more false "newer version 0.40.2 → 1.37.0" line on every run. The wizard now checks the package you ran (`mushi-mushi`, `create-mushi-mushi`, or the CLI for `mushi init`) against its own latest version, and says nothing when you are on it.
  - `--yes` now adds the init snippet to your entry file, the same safe way the interactive run does (a marker block a re-run updates in place, only for plain-import entry files). When it can't, it names the one file to paste the snippet into.
  - New `--dry-run`: prints what the wizard would install and write, then stops. No sign-in, no install, no file changes.
  - When a run ends with only the app's ingest key (a pasted or `--api-key` key, or a reused one), the wizard says your editor's MCP server needs a key that can read reports, and offers one browser approval to make it (or prints `npx mushi-mushi login --project-id <id>` under `--yes`). `mushi setup` prints the same one command in a non-interactive shell, and no longer asks for the project again when it upgrades the key.
  - After the test report, the wizard prints the one call that sends a sample bug from your own app, for your framework, plus `npx mushi-mushi test` for no code change.

- 141c554: `mushi selfhost up` now deploys a working self-hosted instance:

  - Cron jobs call your project, not Mushi Mushi Cloud. `up` writes `supabase_url`, `service_role_key` and `internal_caller_token` into `mushi_runtime_config`, using the same secret it sets as `MUSHI_INTERNAL_CALLER_SECRET`. Before this, the migrations' Mushi Mushi Cloud URL stayed in place and no token was written.
  - Works with Supabase CLI 3.x. `db push` and `db query` target the linked project (`--remote`; `--linked` on 2.x), and `up` asks once for consent (or takes `--yes`), so the CLI's own consent prompts don't fail when output is piped.
  - No Mushi Mushi Cloud plan limits on your instance. `up` updates every `pricing_plans` row on your project: unlimited diagnoses, apps and seats, retention of at least 3650 days, and the `byok`, `sso`, `plugins`, `intelligence_reports`, `audit_log`, `self_hosted` and `teams` feature flags on. Before, a new org stopped at 100 diagnoses a month (reports went to `quota_exceeded`), with 1 app and 14-day retention. `inventory_v2` and `soc2` are left as the plan has them, because they start background jobs.
  - `up` refuses to run against the Mushi Mushi Cloud project, including a checkout already linked to it.
  - The broken `supabase storage create` step is gone, along with the "fine if it already exists" message that hid its failure. The private `screenshots` bucket is checked with SQL.
  - Every edge function is deployed, with `verify_jwt` taken from `config.toml` as in production. Before, only six were deployed.
  - The LLM key is optional. Pass `--anthropic-key` or `--openai-key` (either provider works), set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, or paste one at the prompt. If you skip it, `up` says what won't work.
  - Secrets go through 0600 temp files, never argv. `MUSHI_INTERNAL_CALLER_SECRET` from your shell is reused.
  - `--console-url` sets `ADMIN_BASE_URL` and saves the console URL to the CLI config, so `mushi login` signs in on your console instead of Mushi Mushi Cloud. The endpoint is saved too, unless the config holds a key for another endpoint.
  - The `/v1/admin/bootstrap` call was removed. It always returned 401.
  - New command: `mushi selfhost secrets` writes a `.env` for `deploy/docker-compose.yml`. It contains a random Postgres password, JWT secret and internal caller secret, plus anon and service_role JWTs signed with the JWT secret.

- Updated dependencies [141c554]
- Updated dependencies [141c554]
  - @mushi-mushi/cli@0.40.3

## 1.37.0

### Patch Changes

- ef8ca8d: README: a page-by-page tour of the console, with a short clip of each page recorded on real apps and a line on when to open it. Lazycow Studio joins "More apps from the same maker".
- Updated dependencies [fd05f9a]
  - @mushi-mushi/core@1.37.0
  - @mushi-mushi/web@1.37.0

## 1.36.0

### Minor Changes

- 0ce3357: One package for users, continued (ADR 0060 Phase 1b).

  - `mushi-mushi/eslint`: the Mushi Mushi ESLint rules (`no-dead-handler`,
    `no-mock-leak`) now ship inside `mushi-mushi`. Use
    `import mushi from 'mushi-mushi/eslint'` and `mushi.configs.recommended`
    (or `import { recommended } from 'mushi-mushi/eslint'`) in a flat config.
    `eslint` is an optional peer. `eslint-plugin-mushi-mushi` is no longer
    published; 0.3.7 is its last version.
  - `npx mushi-mushi --template <vue|svelte|node> [dir]` scaffolds a starter app.
    The starters moved from `create-mushi-mushi` into `@mushi-mushi/cli`, and
    they now install `mushi-mushi` and import from `mushi-mushi/vue`,
    `mushi-mushi/svelte` and `mushi-mushi/node`, the same as the docs.
  - `create-mushi-mushi` is now an alias of `npx mushi-mushi`: it forwards every
    argument to the same code, so `npm create mushi-mushi` also forwards `mushi`
    commands (`npm create mushi-mushi setup`). A bare word that is not a command
    (`npm create mushi-mushi my-app`) still runs the wizard, after one hint line
    about `--template`. Errors from both bins now start with the bin name.

### Patch Changes

- 0ce3357: The npm page and the setup docs now explain Mushi Mushi in plain words: one command, what happens next, and a prompt to paste into your AI editor.
- Updated dependencies [0ce3357]
  - @mushi-mushi/cli@0.40.0

## 1.35.0

### Minor Changes

- f318574: `mushi-mushi` is now the one package you install. `npm install mushi-mushi`, then import from `mushi-mushi` (the browser SDK) or `mushi-mushi/react`, `mushi-mushi/vue`, `mushi-mushi/svelte`, `mushi-mushi/angular` and `mushi-mushi/node`. `npx mushi-mushi` still runs the setup wizard, and the wizard now installs `mushi-mushi` and writes imports from it (React Native and Capacitor still get their own package). `mushi upgrade` and `mushi doctor` recognise `mushi-mushi` next to the `@mushi-mushi/*` names. Already on `@mushi-mushi/react`, `@mushi-mushi/web` or another scoped SDK? Nothing changes: it keeps working and keeps getting updates.

  The MCP server's built-in docs search (`search_mushi_docs`) now answers install questions with `mushi-mushi`.

### Patch Changes

- Updated dependencies [f318574]
- Updated dependencies [f318574]
- Updated dependencies [f318574]
  - @mushi-mushi/core@1.35.0
  - @mushi-mushi/web@1.35.0
  - @mushi-mushi/cli@0.39.0
  - @mushi-mushi/node@1.3.7

## 0.8.15

### Patch Changes

- d597fb0: New npm description and README hero (ADR 0058): Mushi Mushi is one place to improve AI-built apps. It fixes bugs, smooths the journeys people take through the app and cleans up the code, from your editor. Bug fixing is now one of three pillars instead of the whole product. No API changes.
- Updated dependencies [d597fb0]
- Updated dependencies [d597fb0]
  - @mushi-mushi/cli@0.38.0

## 0.8.14

### Patch Changes

- Updated dependencies [59d7cd0]
  - @mushi-mushi/cli@0.37.0

## 0.8.13

### Patch Changes

- Updated dependencies [7f3dd9a]
- Updated dependencies [7f3dd9a]
  - @mushi-mushi/cli@0.36.0

## 0.8.12

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/cli@0.35.6

## 0.8.11

### Patch Changes

- Updated dependencies [e421853]
- Updated dependencies [2de87bf]
- Updated dependencies [0c93c23]
- Updated dependencies [0c93c23]
- Updated dependencies [c7ee4d6]
- Updated dependencies [0c93c23]
- Updated dependencies [2de87bf]
- Updated dependencies [c7ee4d6]
- Updated dependencies [e421853]
- Updated dependencies [346cc0e]
- Updated dependencies [0c93c23]
- Updated dependencies [0c93c23]
- Updated dependencies [2de87bf]
- Updated dependencies [0c93c23]
- Updated dependencies [0c93c23]
  - @mushi-mushi/cli@0.35.0

## 0.8.10

### Patch Changes

- 271abb8: The npm pages link to each package's docs page, and their commands, flags and rule names match the current release. The eslint plugin and inventory packages describe what you get instead of internal pipeline names.
- Updated dependencies [271abb8]
- Updated dependencies [15ba9ce]
- Updated dependencies [15ba9ce]
  - @mushi-mushi/cli@0.34.1

## 0.8.9

### Patch Changes

- Updated dependencies [af68d85]
- Updated dependencies [863ccf9]
- Updated dependencies [7314cc5]
- Updated dependencies [972ac1f]
- Updated dependencies [3d73196]
- Updated dependencies [2939281]
- Updated dependencies [863ccf9]
- Updated dependencies [11bca54]
- Updated dependencies [3d73196]
- Updated dependencies [60c5359]
- Updated dependencies [be9fb01]
- Updated dependencies [f10339f]
- Updated dependencies [2939281]
  - @mushi-mushi/cli@0.34.0

## 0.8.8

### Patch Changes

- Updated dependencies [148ba7f]
- Updated dependencies [6c0155f]
- Updated dependencies [897e79d]
- Updated dependencies [b9c7667]
- Updated dependencies [51407d0]
- Updated dependencies [9a492e4]
- Updated dependencies [32daae2]
  - @mushi-mushi/cli@0.33.0

## 0.8.7

### Patch Changes

- Updated dependencies [238acef]
  - @mushi-mushi/cli@0.32.0

## 0.8.6

### Patch Changes

- Updated dependencies [f80c828]
  - @mushi-mushi/cli@0.31.0

## 0.8.5

### Patch Changes

- 8378a94: - When a forwarded command can't start `@mushi-mushi/cli` (for example a missing install), the launcher now prints the reason instead of exiting 1 silently.
- Updated dependencies [8378a94]
- Updated dependencies [0829cc6]
  - @mushi-mushi/cli@0.30.4

## 0.8.4

### Patch Changes

- Updated dependencies [2b66be6]
- Updated dependencies [2b66be6]
- Updated dependencies [6f389a3]
- Updated dependencies [2b66be6]
  - @mushi-mushi/cli@0.30.0

## 0.8.3

### Patch Changes

- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
  - @mushi-mushi/cli@0.29.0

## 0.8.2

### Patch Changes

- f5e94ce: npm metadata. Each entry package's description is now a short role followed by one shared pitch — "The bug mediator for AI-built apps: plain-English diagnosis + a ready fix, in your editor." — so the `mushi-mushi` card no longer stops mid-word at npm's 255-character cut. The author link points at the maintainer's GitHub account (the Bluesky handle it used to name was never registered), the Node floor is `>=20.19.0` everywhere to match `@mushi-mushi/core`, and the `sentry-alternative` keyword is gone (Mushi runs alongside Sentry). The `funding` field is gone too, because it pointed at a GitHub Sponsors page that is not enabled. `@mushi-mushi/react-native` no longer packs its 60 KB CHANGELOG.
- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/cli@0.28.0

## 0.8.1

### Patch Changes

- Updated dependencies [b858f5d]
- Updated dependencies [b858f5d]
- Updated dependencies [b858f5d]
- Updated dependencies [76ec932]
  - @mushi-mushi/cli@0.27.0

## 0.8.0

### Minor Changes

- 0c1639b: `npx mushi-mushi` and `npm create mushi-mushi` now share one arg parser and say plainly what they do.

  - Arg parsing, the Node-version guard, and the flags help are consolidated into `@mushi-mushi/cli/wizard-args` — the two entry points can no longer drift apart.
  - Minimum Node version is now 20 for both (create-mushi-mushi previously allowed 18, below what the wizard actually needs).
  - Help text states up front that the wizard **adds Mushi to an existing project** — it does not scaffold a new app.

### Patch Changes

- Updated dependencies [0c1639b]
- Updated dependencies [3fb91ad]
  - @mushi-mushi/cli@0.26.0

## 0.7.17

### Patch Changes

- 7533082: Fix the unscoped `mushi-mushi` launcher: any non-`init` subcommand (`setup`,
  `login`, `status`, ...) is now forwarded verbatim to `@mushi-mushi/cli`
  instead of throwing `Unknown flag` on its trailing options or silently
  falling through to the init wizard. `npx mushi-mushi setup --ide cursor` —
  the headline command in the README and every install guide — now works.

  `mushi setup` also triggers the same browser-guided device-auth flow as
  `mushi login` inline when no credentials are configured yet, instead of
  erroring out and telling the user to run `mushi login` first. `npx
mushi-mushi setup --ide cursor` is now a true one-command onboarding path.

- Updated dependencies [7533082]
  - @mushi-mushi/cli@0.25.0

## 0.7.16

### Patch Changes

- Updated dependencies [44b68c3]
  - @mushi-mushi/cli@0.24.0

## 0.7.15

### Patch Changes

- Updated dependencies [8544e22]
  - @mushi-mushi/cli@0.23.0

## 0.7.14

### Patch Changes

- Updated dependencies [90bc9d5]
  - @mushi-mushi/cli@0.22.0

## 0.7.13

### Patch Changes

- Updated dependencies [55e35a7]
  - @mushi-mushi/cli@0.21.0

## 0.7.12

### Patch Changes

- Updated dependencies [7b44c97]
- Updated dependencies [8a58313]
  - @mushi-mushi/cli@0.20.0

## 0.7.11

### Patch Changes

- 08108e6: Fix broken console URLs in CLI — setup wizard now opens the correct admin path

  The `npx mushi-mushi` setup wizard and `mushi login` were sending users to
  `https://kensaur.us/mushi-mushi/projects` (missing the `/admin` segment), which
  times out and does not resolve. All hardcoded console URLs in `cli-shared.ts`,
  `commands/diagnostics.ts`, `commands/project.ts`, and `index.ts` now route
  through the `consoleUrl()` / `resolveConsoleUrlSync()` helpers that include the
  correct `/admin` base path. The published dist previously predated this fix.

  Also corrects the `index.ts` help text: `MUSHI_API_KEY` is a `report:write`
  ingest key (from Onboarding → Verify), not a Settings → API Keys BYOK key.

- Updated dependencies [08108e6]
- Updated dependencies [08108e6]
  - @mushi-mushi/cli@0.19.0

## 0.7.10

### Patch Changes

- 3e1a441: Republish the `npx mushi-mushi` launcher so it tracks the latest `@mushi-mushi/cli` again.

  The launcher was accidentally added to the Changesets `ignore` list on 2026-06-15 (PR #181), which froze it at `0.7.9` (pinned to `@mushi-mushi/cli@^0.17.0`) while the CLI kept shipping through `0.18.x`. As a result `npx mushi-mushi` users were stuck a week behind. Un-ignoring the package restores the automatic `workspace:^` patch cascade from the CLI, and this changeset forces an immediate republish that re-pins the launcher to the current CLI range.

## 0.7.9

### Patch Changes

- Updated dependencies [59d6fce]
  - @mushi-mushi/cli@0.17.0

## 0.7.8

### Patch Changes

- Updated dependencies [c0eb84b]
  - @mushi-mushi/cli@0.16.0

## 0.7.7

### Patch Changes

- Updated dependencies [ae878a1]
  - @mushi-mushi/cli@0.15.0

## 0.7.6

### Patch Changes

- Updated dependencies [144906a]
  - @mushi-mushi/cli@0.14.0

## 0.7.5

### Patch Changes

- Updated dependencies [be12eae]
  - @mushi-mushi/cli@0.13.0

## 0.7.4

### Patch Changes

- Updated dependencies [fe80cd2]
  - @mushi-mushi/cli@0.12.0

## 0.7.3

### Patch Changes

- Updated dependencies [a7d6ae8]
  - @mushi-mushi/cli@0.11.0

## 0.7.2

### Patch Changes

- Updated dependencies
- Updated dependencies [0c66aa9]
  - @mushi-mushi/cli@0.10.0

## 0.7.1

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @mushi-mushi/cli@0.9.0

## 0.7.0

### Minor Changes

- 506df78: feat(admin): Codebase Atlas (/explore) — force-directed graph of indexed source

  New `/explore` route in the admin console visualises your indexed codebase as a
  force-directed ReactFlow graph. Nodes are coloured by architectural layer
  (UI, Lib, Backend, Test, Config, Other). Three view modes:
  - **Graph** — interactive ReactFlow canvas with layer-filter pills
  - **Layer Sankey** — horizontal lane diagram showing files per architectural tier
  - **Search** — semantic search via the `match_codebase_files` embedding RPC

  New server endpoints supporting the page:
  - `GET /v1/admin/projects/:id/codebase/explore` — returns `{ nodes, edges, layers, total_files }`
  - `POST /v1/admin/projects/:id/codebase/search` — semantic search returning top-k similar files

  New semver utility (`semver.ts`) for build-time vs changelog version comparison
  in the VersionBadge component, replacing ad-hoc string splits.

- c2fe328: feat(admin): Cost console overhaul + Settings UX polish

  **Cost page (`/cost`)**
  - Merged `llm_invocations` (primary telemetry) with legacy `llm_cost_usd` ledger into
    one unified cost view — no gaps between old and new telemetry sources.
  - New `CostRawLogTable`: server-side pagination, sort (7 columns), and full-text search
    across operation names, models, and IDs. Powered by URL-synced query params so deep
    links work (`?log_sort=cost_usd&log_order=desc`).
  - Backend `/v1/admin/costs` endpoint rewritten to support `page`, `limit`, `sort`,
    `order`, `q` params and return a `{ rows, total, capped }` payload. Falls back to
    the legacy ledger for search across both sources with dedup by ID.
  - Summary cards (By operation, By model) now use `OperationChip` for click-through
    to the operation's admin page.

  **Settings panels**
  - New shared primitives: `SettingsPanelLayout` (2-col lg grid), `SettingsCard`,
    `SettingsFormFooter` (sticky save/discard bar), `SettingsChangeHint` (inline
    "Was: X" delta), `settingsDiff` utilities.
  - `GeneralPanel`, `FirecrawlPanel`, `DevToolsPanel`, and `ByokPanel` all migrated
    to the new layout primitives — unsaved changes tracked, change count shown,
    sticky save bar replaces scattered per-field save buttons.

  **New chip components**
  - `OperationChip` — colour-coded by pipeline category (ingest/fix/iterate/release/intel/qa/ops).
  - `PipelineStageChip` — links to the owning admin page.
  - `AuditResourceChip` — resource-type chip with tooltip and nav link.
  - All chips backed by typed registries (`llmOperations.ts`, `pipelineStages.ts`,
    `auditResources.ts`) with ELI5 descriptions.

  **`PageHelp` component enhanced**
  - New `PageHelpPanel` with full-width 2-col layout, related-page flow links,
    rich text body, and a "Keep tips open on every page" localStorage preference.
    Cross-tab sync via `CustomEvent`. Auto-open for first-time visitors only.

  **Tooltip API widened**
  - `Tooltip.content` now accepts `ReactNode` (was `string`), enabling rich tooltip
    bodies used by all new chip components.

### Patch Changes

- 506df78: fix(cli): robust sync endpoints, new commands, shell-safe setup wizard

  **CLI v0.7.0 additions:**
  - New commands: `whoami`, `ping`, `reports resolve/reopen/dismiss/search`, `lessons list/show`
  - All commands use `/v1/sync/*` API-key-authenticated endpoints — no Supabase JWT required
  - Robust `apiCall()`: safe JSON parsing, 15 s timeout, typed `ApiResult<T>`, clear exit codes (0/1/2/3)
  - Config loading now respects `MUSHI_API_KEY`, `MUSHI_PROJECT_ID`, `MUSHI_API_ENDPOINT` env vars over `~/.mushirc`

  **Server `/v1/sync/*` endpoints (apiKeyAuth):**
  - `GET /v1/sync/whoami` — verify key + return project name and report summary
  - `GET /v1/sync/stats` — accurate DB-level counts (no 1 000-row cap) for status/severity/fixes/lessons
  - `GET /v1/sync/reports` + `GET /v1/sync/reports/:id` + `PATCH /v1/sync/reports/:id` — list, show, triage/resolve/reopen/dismiss
  - `GET /v1/sync/lessons/:id` — fetch a lesson by ID
  - `POST /v1/sync/codebase/upload` — ingest source file into the vector index

  **Bug fixes:**
  - `@mushi-mushi/mcp` setup guidance now uses the correct package name (`@mushi-mushi/mcp`, not `mushi-mcp`)
  - `/v1/sync/stats` uses DB-level HEAD count queries instead of client-side row counting, eliminating silent 1 000-row cap
  - Setup wizard SDK banner respects the user's selected framework tab when detection confidence < 50%
  - frameworkDetect uses shell-safe `your-app` placeholder (no angle brackets) and `your-app` fallback (no spaces)

- 76501f1: fix(seo): add X-Robots-Tag noindex to /mushi-mushi/\* 302 redirect responses

  CloudFront SPA router now sets `x-robots-tag: noindex, nofollow` on the 302
  redirect that bounces bare `/mushi-mushi/<route>` paths to `/mushi-mushi/admin/`.
  Google Search Console was indexing 47 redirect-source URLs because the 3xx
  response itself carried no hint — even though the destination SPA shell already
  has `<meta name="robots" content="noindex">`. Adding the header at the edge
  drops those entries on the next crawl without waiting for the destination to
  be re-evaluated.

  Also adds:
  - `scripts/bootstrap-publish-new-packages.mjs` — one-shot npm bootstrap script
    for new `@mushi-mushi/*` packages that can't use OIDC on first publish (npm
    limitation, see npm/cli#8544). Run with `pnpm bootstrap:new-npm-packages`.
  - `docs/HANDOVER-2026-05-05-npm-trusted-publisher-bootstrap.md` — step-by-step
    handover guide for configuring Trusted Publisher after first publish.

- acdf1fe: fix(cli): accept UUID project IDs and read config from env vars
  - `PROJECT_ID_PATTERN` now accepts both UUID format (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`)
    and the `proj_xxx` prefix format. All existing projects use UUID format from
    `gen_random_uuid()`. The `proj_xxx` format was never actually used by the backend.
  - `loadConfig()` now overlays `MUSHI_API_KEY`, `MUSHI_PROJECT_ID`, and
    `MUSHI_API_ENDPOINT` env vars over the `~/.mushirc` file so CI pipelines and
    `npx @mushi-mushi/cli sync-lessons` work without an interactive `mushi init` first.
  - Error messages, placeholders and the non-interactive example now show the UUID format.
  - `sync-lessons` command now calls `/v1/sync/lessons` (API-key-authenticated) instead of
    `/v1/admin/lessons` (JWT-authenticated) so it works with the project API key.

- Updated dependencies [506df78]
- Updated dependencies [acdf1fe]
- Updated dependencies [acdf1fe]
- Updated dependencies [506df78]
  - @mushi-mushi/cli@0.8.0

## 0.6.5

### Patch Changes

- Updated dependencies [59627e2]
  - @mushi-mushi/cli@0.7.0

## 0.6.4

### Patch Changes

- 2d27c86: Re-publish to refresh the npm landing page with the v2-era README and
  description updates.

  The previous publish (`0.6.3`, 2026-04-29) shipped before the v2
  "bidirectional inventory + agentic-failure gates" changes landed and
  before the README enhancement pass that documents v2 capabilities,
  the bundled glot.it integration, and the updated supported-frameworks
  matrix. Local `0.6.3` and the registry tarball drifted apart even
  though the version numbers matched.

  This patch is a no-op runtime change — same `dist/` artefacts — but
  bumps the version so `npm publish` ships the current README + package
  description tarball-side. End users hitting npmjs.com/package/mushi-mushi
  will now see the v2 positioning and the up-to-date framework list.

## 0.6.3

### Patch Changes

- Updated dependencies [b9666a7]
  - @mushi-mushi/cli@0.6.0

## 0.6.2

### Patch Changes

- b441c55: - **Supply-chain hardening** workspace-wide 7-day cooldown on new dep
  versions (pnpm `minimumReleaseAge` + npm `min-release-age` + Dependabot
  `cooldown`), plus PR-time `dependency-review-action`, post-publish
  `npm audit signatures`, `strictDepBuilds`, and `blockExoticSubdeps`.
  Closes the window real-world npm attacks operate in (Axios 1.14.x: ~5h to
  detection; Shai-Hulud worm: ~12h) — every publicly-disclosed 2025–2026
  npm supply-chain attack would have been blocked by these defaults.
  - **Launcher README** adds a Socket.dev badge and a new "Supply-chain &
    verification" section that explains, up front, what each external scanner
    reports about `mushi-mushi` (npm provenance, Socket.dev alerts,
    Bundlephobia `EntryPointError`, Snyk Advisor crawler lag) and why none
    of them are actionable bugs.
  - **CLI** bumped `@clack/prompts` from `^0.11.0` to `^1.2.0`. v1 widened
    the `text({ validate })` callback parameter to `string | undefined`; the
    `requireSecret()` helper was updated to handle the new signature
    explicitly. No user-visible change; the v1 spinner-API breaking change
    isn't used here.

  Repo settings (no code change): GitHub Discussions and Dependabot security
  updates were enabled via `gh api`.

- Updated dependencies [b441c55]
  - @mushi-mushi/cli@0.5.3

## 0.6.1

### Patch Changes

- d4d6933: Growth plan — storefronts pass (2026-04-24)

  Phase 0 of the zero-budget 90-day growth plan: polishing the npm pages and
  README so they convert attention into stars and installs. No behaviour changes;
  metadata only.
  - **npm keyword arrays expanded across all 14 publishable packages.** Added
    discoverability terms developers actually type into npm search:
    `user-report`, `feedback-widget`, `sentry-alternative`, `auto-fix`,
    `llm-ops`, `ai-agent`, plus framework-appropriate specifics (e.g.
    `claude-code`, `codex`, `copilot` on `@mushi-mushi/mcp`). Keyword counts
    after the pass: 14–32 per package.
  - **README star CTA footer.** Added the bilingual _"もしMushi-chanのお役に立てたら、
    ⭐ をひとつ"_ line with links to the stargazers page, issue tracker, and
    Bluesky handle. Research says a single explicit star ask converts 2–5% of
    lurkers.
  - **New `docs/marketing/` folder** with the full growth kit: `VOICE.md`,
    `STOREFRONTS.md`, `snippets.md` (drafted hooks, Show HN, Reddit, LinkedIn,
    dev.to, Product Hunt, YouTube Short), `launch-week.md`, `content-plan.md`
    (8 compounding blog post outlines), `drip-channels.md` (11 awesome-lists,
    9 newsletter targets, Discord / Slack etiquette), `social-cadence.md`
    (Bluesky / X weekly rhythm), and `measurement.md` (the 5 numbers to watch
    each Friday).

  No SDK surface or runtime changes — safe to land before any launch week.

- d4d6933: Marketing automation toolkit (`scripts/marketing/`) + mascot kit + GitHub repo chrome live

  Implements the automatable half of the [`docs/marketing/`](../docs/marketing/)
  growth plan. Six zero-dep scripts that handle everything boring and
  transactional, while keeping the relational parts (HN / Reddit / Product
  Hunt / Discord engagement) where they belong — with a human, on the
  keyboard, in the comments.

  **Scripts (all under `scripts/marketing/`):**
  - `setup-github.mjs` — sets repo About + 20 topics + opens the awesome-list
    contributor good-first-issue. Idempotent. **Already applied** to
    `kensaurus/mushi-mushi` (issue [#38](https://github.com/kensaurus/mushi-mushi/issues/38)).
  - `seed-demo.mjs` — fires 5 realistic, classifier-spread bug reports
    (covers `bug`/`slow`/`visual`/`confusing`) into the live admin so first-time
    visitors land on a dashboard that looks alive. Tags every report with a
    `seed_batch` so the seed set is identifiable / sweepable.
  - `post-devto.mjs <slug>` — publishes a markdown post under
    `docs/marketing/posts/<slug>.md` to dev.to via their first-class API.
    Drafts by default; `--publish` to go live. Re-runs UPDATE in place
    (matched by title) so we never duplicate articles.
  - `post-bluesky.mjs` — drains
    `docs/marketing/social/queue.json` to Bluesky via the AT Protocol.
    Self-labels as a bot, persists session, computes rich-text facets for
    links + hashtags. Zero deps.
  - `propose-awesome-pr.mjs` — one PR at a time: forks an awesome-list,
    alphabetically slots the Mushi entry into the named section, opens the
    PR with a thoughtful body. Explicitly NOT a bulk submitter — list
    maintainers reject those on sight.
  - `record-readme-gif.mjs` — Playwright walks the live demo end-to-end
    (dashboard → reports → detail → fixes) and outputs
    `docs/screenshots/hero.{webm,gif,webp}` with palette-optimised ffmpeg
    conversion.

  **Assets shipped:**
  - `docs/mascot/` — four expressions of Mushi-chan (happy / worried /
    sleeping / waving), generated as a consistent character set with a
    README documenting palette, vibe, and regeneration prompt.
  - `docs/social-preview/og-card.png` — 1280×640 dark-themed OG card with
    Mushi-chan + the _"Sentry sees what your code throws / Mushi sees what
    your users feel"_ tagline, ready to drop into Settings → Social preview.

  **Content seeded:**
  - `docs/marketing/posts/01-auto-fix-loop.md` — first dev.to post, **already
    uploaded as a draft** to the kensaurus dev.to account (article #3539918,
    ready for human review + publish).
  - `docs/marketing/social/queue.json` — first batch of 5 Bluesky posts in
    Mushi-chan's voice, ready to drain once `BLUESKY_HANDLE` is set.

  **Deliberately NOT automated** (with rationale documented in
  `scripts/marketing/README.md`): Hacker News / Reddit / Product Hunt /
  LinkedIn / X / Discord posts, comment replies, and the actual launch.
  Automating those would either trigger anti-spam stacks (HN, Reddit), violate
  ToS (LinkedIn), require paid API access (X), or — most importantly —
  destroy the authentic-presence value that makes those channels worth
  posting on.

- Updated dependencies [d4d6933]
  - @mushi-mushi/cli@0.5.2

## 0.6.0

### Minor Changes

- 71b2fe8: Full-PDCA dogfood hardening wave (2026-04-22).

  Web SDK:
  - New `@mushi-mushi/web/test-utils` entry-point exposing `triggerBug()`,
    `openReport()`, and `waitForQueueDrain()` for deterministic Playwright
    round-trips. Import from `@mushi-mushi/web/test-utils` — zero cost at
    runtime for production bundles.
  - Tightened size-limit budget to 15 KB gzipped (previously 30 KB
    uncompressed). No API changes.

  Core SDK:
  - No code changes; bumped for consistency with the `web` SDK so
    downstream frameworks pick up the new test-utils exports transitively.

  Framework SDKs (react / vue / svelte / angular / react-native /
  capacitor / node):
  - No code changes. Coupled minor bump so the workspace stays on a single
    MAJOR.MINOR track; patch-only drift across adapters has historically
    caused dependency-resolution confusion for customers.

  Launcher:
  - Rewired the Claude Code agent adapter behind the new
    `MUSHI_ENABLE_CLAUDE_CODE_AGENT=1` flag and wired it up to the local
    `claude` CLI (binary path overridable via `MUSHI_CLAUDE_CODE_BIN`).
    The README "Status" column now reflects "working — opt-in".

## 0.5.2

### Patch Changes

- 23a8cb5: Rewrite the `mushi-mushi` npm README so the package page tells a story in the first scroll instead of dropping visitors into wizard mechanics. Inspired by `vite`, `prisma`, and `@trpc/server` on npmjs.com:
  - **Hero image up top.** `docs/screenshots/report-detail-dark.png` is now embedded (via absolute `raw.githubusercontent.com` URL so npmjs.com renders it), linking to the live admin demo.
  - **15-word tagline.** "Ship a shake-to-report button. Get AI-classified, deduped, ready-to-fix bug reports." Frameworks listed directly under.
  - **"What you get"** — 6 benefit bullets with emoji, each tied to a capability, not a wizard step.
  - **"Who it's for"** — 4 personas (solo dev, PM/designer, AI-native team, enterprise) so visitors self-identify in 10 seconds.
  - **"Mushi vs your existing stack"** — 9-row comparison table showing what Sentry/Datadog miss. Makes the companion-not-replacement positioning concrete.
  - **"Integrates with"** — 10-cell grid covering GitHub, Sentry, Slack, Jira, Linear, PagerDuty, Langfuse, Cursor, Claude Code, Zapier. Plus a line for Datadog/New Relic/Honeycomb/Grafana via `@mushi-mushi/adapters`.
  - **Pipeline diagram** — ASCII flow showing widget → fast-filter → deep classify → dedup → judge → dispatch-fix. Points at the root README for the full architecture.
  - **Flags, troubleshooting, security** — collapsed into `<details>` so they stop occupying the hero viewport but stay searchable.

  Also updates `package.json` `description` from wizard-mechanics ("launcher auto-detects your framework…") to use-case-first ("Ship a shake-to-report button and get AI-classified, deduped, ready-to-fix bug reports…"), with every integration named so the npm search index picks up on them.

  No behaviour changes to the launcher binary.

## 0.5.1

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/cli@0.5.1

## 0.5.0

### Minor Changes

- 18572f7: **Security + UX hardening sweep for the installer trio.**

  Security:
  - `~/.mushirc` is now written with mode `0o600` on Unix. On load, existing files written with looser permissions are proactively chmod'd down so upgrading users are not exposed to other local users on a shared box.
  - Package-manager install no longer uses `shell: true`. We resolve the platform-specific executable (`npm.cmd` on Windows, `npm` elsewhere) and spawn with `shell: false`, closing the door on future shell-metacharacter injection if arbitrary arg forwarding is ever added.
  - Credentials pasted into the wizard are sanitized (stripped of surrounding quotes, whitespace, and CR/LF/NUL) and validated against `^proj_[A-Za-z0-9_-]{10,}$` / `^mushi_[A-Za-z0-9_-]{10,}$` before they're written to disk. Prevents `.env` injection via newlines in a pasted secret.
  - `--endpoint` URLs now require `https://` except for localhost / `.local` / link-local addresses. Typo'd `http://` endpoints are rejected instead of silently exfiltrating the API key.
  - All three published packages now declare `publishConfig.provenance: true` (belt-and-suspenders with the existing `NPM_CONFIG_PROVENANCE=true` in CI) so the npm page shows the verified-publisher badge on every release.
  - New `.github/workflows/security.yml` runs CodeQL (security-extended) + `pnpm audit --prod --audit-level=high` on every PR and weekly via cron.

  UX:
  - `mushi --version` now reports the real package version instead of the stale hardcoded `0.3.0`.
  - Launcher & create-mushi-mushi gained `--version`, `--cwd`, `--endpoint`, `--skip-test-report`, and a non-TTY bail-out that errors clearly instead of hanging on `@clack/prompts` in CI.
  - End-of-wizard "Send a test report now?" prompt closes the loop: the user sees their first classified bug in the console without leaving the terminal.
  - `.gitignore` detection now covers the common patterns (`.env*.local`, `.env.*.local`, `*.local`, `*.env*`) so the "not gitignored" warning stops crying wolf.
  - Monorepo / sub-package support via `--cwd <path>` forwarded from the shims.
  - Error handler on the shims now hints at `DEBUG=mushi` for stack traces and links to the issue tracker.
  - Dead `writeFileSync(readFileSync(...))` round-trip in `writeEnvFile` removed.

  Housekeeping:
  - `funding` field (`https://github.com/sponsors/kensaurus`) added to all three packages.
  - New `./version` subpath export on `@mushi-mushi/cli`.
  - Shared `FRAMEWORK_IDS` / `isFrameworkId` exported from `@mushi-mushi/cli/detect` so the three-file duplicate of the framework list no longer has to be kept in sync.
  - Integration tests for the shims (`--help`, `--version`, unknown framework, unknown flag, non-TTY bail-out) and permission-mode tests for `~/.mushirc`.

### Patch Changes

- Updated dependencies [18572f7]
  - @mushi-mushi/cli@0.5.0

## 0.4.0

### Minor Changes

- fc5c58e: **One-command setup wizard + npm discoverability sweep.**
  - **`@mushi-mushi/cli` `0.3.0`**: New `mushi init` command — interactive wizard built on `@clack/prompts` that auto-detects framework (Next, Nuxt, SvelteKit, Angular, Expo, Capacitor, plain React/Vue/Svelte, vanilla), package manager (npm/pnpm/yarn/bun), installs the right SDK, writes env vars with the right prefix (`NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`), warns when `.env.local` isn't gitignored, and prints the framework-specific snippet. Idempotent: never overwrites existing `MUSHI_*` env vars. Exposes new `./init` and `./detect` subpath exports for downstream packages.
  - **`mushi-mushi` `0.3.0` (NEW, unscoped)**: One-command launcher — `npx mushi-mushi` runs the wizard. Gives the SDK a single brand entry point on npm so users don't have to know to look under `@mushi-mushi/*` first.
  - **`create-mushi-mushi` `0.3.0` (NEW)**: `npm create mushi-mushi` — same wizard via the standard npm-create convention.
  - **All 16 published packages**: keyword sweep — every package now ships `mushi-mushi` plus its framework-specific terms (`react`, `next.js`, `vue`, `nuxt`, `svelte`, `sveltekit`, `angular`, `react-native`, `expo`, `capacitor`, `ionic`, etc.) plus product terms (`session-replay`, `screenshot`, `shake-to-report`, `sentry-companion`, `error-tracking`, `ai-triage`) for npm search ranking.
  - **All SDK READMEs**: discoverability cross-link header at the top — points users to the wizard and to every other framework SDK so people who land on `@mushi-mushi/react` can find `@mushi-mushi/vue` and vice-versa.
  - **Root README**: quick-start now leads with `npx mushi-mushi`, with the manual install path documented as the fallback. Packages table gains a row for the launcher.

### Patch Changes

- Updated dependencies [fc5c58e]
  - @mushi-mushi/cli@0.4.0
