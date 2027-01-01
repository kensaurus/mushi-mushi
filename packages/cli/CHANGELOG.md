# @mushi-mushi/cli

## 0.58.0

### Minor Changes

- 3468194: `npx mushi-mushi --yes` no longer counts visits in a new app. Nobody is asked in such a run, so it now writes `trackSessions: 'on-demand'` into the code: no visits are sent until you start a recording in the console. The last line of the run says so. An app that already has Mushi Mushi keeps the setting it has.

### Patch Changes

- 3468194: `mushi billing cap 0` now sets a cap of $0, as the pricing page says: you pay only the plan price, and diagnoses pause at the included amount. Before, it removed your cap and the plan's own cap came back. To do that, use the new `mushi billing cap default`.
- 3468194: Every command the CLI tells you to type now starts with `npx mushi-mushi`, so it works without an install. Before, many messages said `mushi login` or `mushi doctor`, which only work after a global install.

  Without a connection, the setup now says "Could not reach Mushi Mushi. Check your connection and run the same command again." Before, it showed "fetch failed", asked for a key and called it a possible bug. The help now links to the docs and to the console.

- 3468194: A report over your plan limit or spend cap now says so. Your agent reads that the diagnosis waits for room, not that the report is ready for a fix. The setup wizard says the same instead of waiting for a diagnosis that cannot come yet. The diagnosis starts by itself, as far as your plan's included diagnoses reach.
- 3468194: The rules that `setup --with-rules` writes no longer tell your coding agent to call `list_lessons`, a tool that is off when it first connects. They point to the lessons file in your repo, and to `find_tools` when there is none.

## 0.57.0

### Minor Changes

- 17daae7: Setup in a Next.js app now prints both files. The report button shows only once `app/layout.tsx` (or `pages/_app`) uses the provider, so the setup prints that edit too, with the paths of your app, and says so.

  "SDK added to your app's code" is ticked only when your app really starts the SDK. Until then it says "added, not yet used" and what to do. `mushi doctor` warns about the same thing.

  `mushi test` marks its report as a test, so the first report from your own app still gets the full diagnosis.

- 17daae7: `mushi setup` and `mushi connect` now tell your coding agent when to use Mushi Mushi. They add a short note to `AGENTS.md` or `CLAUDE.md`: which tool to call first, how to record the fix, and what needs your yes. Before, the tools were connected but nothing said to use them.

  Your own text in those files stays as it is. The note sits between two `mushi:start` / `mushi:end` lines: delete them and what is between to remove it, or run `mushi setup --no-agent-note` to leave it out.

  `mushi setup --with-rules` no longer replaces your `.cursorrules` or `.claude/rules/mushi.md`. Our rules get their own block between the same two lines, and a second run changes only that block.

### Patch Changes

- 17daae7: `mushi setup --all-projects` says so when your key opens only one app, and how to add the rest. Before, it added that one app and said nothing about the others.

  `mushi login --api-key` accepts an account key without a false "verification failed" warning.

  `mushi setup --ide claude` tells you when a `CLAUDE.md` in a folder above may keep Claude Code from reading your `AGENTS.md`, and what to add.

## 0.56.3

### Patch Changes

- 78dcef6: The first-user test and the page check no longer press buttons such as 削除 (delete), 購入 (buy) or ログアウト (sign out). Their lists of buttons to leave alone were in English only. Sending a form and signing up stay allowed for the first-user test, as in English.

## 0.56.2

### Patch Changes

- 8b96240: The text of a pull request that fixes several bugs can now say for each bug what changed and how it was checked, and which bugs were left out. Mushi Mushi cloud uses this for "Fix selected together" on Cursor. `mushi work` writes the same pull requests as before.

## 0.56.1

### Patch Changes

- 04dea64: `mushi worker` names the console page by its new name: Fixes → Progress → Workers.

## 0.56.0

### Minor Changes

- 2a0ccf6: The terminal says what to do next.

  - An error from the server ends with one line to run: sign in again, make a key that may change things, check the connection. A web page from a gateway is no longer printed as text.
  - `mushi reports list` fits the terminal: two lines per bug with the whole id. In a pipe it is the same table as before. `--status resolved` finds fixed reports, and a status nobody knows is refused instead of finding nothing.
  - An Expo app with Expo Router is told to edit `app/_layout.tsx`. Before, it was `App.tsx`, which such an app never runs.
  - `mushi setup` without `--ide` sets up Claude Code when the folder or the terminal is Claude Code's and has no `.cursor` folder.
  - `mushi connect` after the setup uses the project and server that were saved; `--project-id` and `--endpoint` are only for another one.
  - `mushi login --project-id` tells the approval page which app it is for, and the page warns when the account in the browser cannot make a key for it.
  - `mushi ping --json` ends with exit code 1 when the server answers that it is not well.
  - The setup says what to do about a key it cannot use. Before, it asked you to report a bug. `mushi init` then ends with exit code 2 (or 3 when the server cannot be reached), where it was 1; `npx mushi-mushi` still ends with 1.

### Patch Changes

- 2a0ccf6: `mushi ux` prints the next command the way you typed it (`mushi ux …` or `npx mushi-mushi ux …`), and Ctrl+C on it waits until the run has stopped its agent and dev server.

## 0.55.3

### Patch Changes

- 67da438: `mushi security scan` says what a stranger could do with an AI agent in your GitHub workflow.

  - When the job can write, the finding names what it can write and stays high.
  - When its permissions are read-only and the only secret is a model key, such as `ANTHROPIC_API_KEY`, the finding is one level lower: medium instead of high. It then no longer fails CI by default; use `--fail-on medium` to keep that. Any other secret keeps it high.
  - When there is no `permissions:` line, the finding says that the repository's default decides and that the scan does not know it, where to look on GitHub, and which line to add.

## 0.55.2

### Patch Changes

- 38729b8: `mushi security scan` notes agent skills with no owner in CODEOWNERS (low, never fails CI). After a bad skill, the steps now start with signing out everywhere, then new tokens, then your browser and wallet extensions. The MCP docs index lists the new headings.
- 63dd03a: `mushi setup` has `--project-id`, and without a terminal it never makes a new project: it uses the configured project or the one named like your app, and otherwise stops and lists yours. In a terminal it says so before it makes one. It never writes an entry for one project with the key of another. When the account that approved in the browser does not have the project, you see which projects it has and what to do. An approved sign-in is no longer called incomplete when only the key could not be made. Without a terminal, each step of the wizard is one plain line, not a drawn spinner.

## 0.55.1

### Patch Changes

- 246a30e: Messages and help that send you to a console page now use the name that page has today, such as "Rules for your agent" for Lessons and "Is it safe to ship?" for Security.

## 0.55.0

### Minor Changes

- 96e0032: `mushi index` works without GitHub: on a server from this release on, diagnoses and fix prompts read the files you send, and the command's last line says so. Until now they read them only in an app with a connected repo. If indexing is switched off for the app's repo, the server reads none of its code, and the command tells you where to switch it on. A file of which nothing could be stored, for example without an OpenAI key, now counts as failed and shows the reason; before, it was printed as `ok … 0 chunks`. A file of which only some parts could be stored counts as failed too.

  On such a server, uploading the same folder again embeds only the code that changed. The plan's file limit now holds for uploads: when the index is full, new files are not taken, and the command says how many were taken and how many were not.

- 96e0032: Routine upkeep: your coding agent tidies your app in small steps, such as removing a function nothing uses or giving copied code one place. It is off until a person turns it on in the console, and it needs a server that has it.

  - `mushi code-health find` lists unused and copied code in the project you are in, with the tools the project already has. It sends nothing; with `--send` your app gets names, places and sizes, never code.
  - `mushi upkeep next`, `open`, `send`, `prove`, `give-back` and `close` do one job. `send` refuses a change that is too large, loosens a test or touches sign-in, payments, data or CI. `prove` runs your finder, type check and tests before and after the change, and can run on another computer.
  - The MCP tools `get_next_upkeep_job` and `finish_upkeep_job` let your agent take a job and give its result.
  - `mushi work --daemon` takes an upkeep job on a Cursor lane when no bug waits and the app gives its jobs to a worker.
  - Your project's commands for this stand in `.mushi/upkeep.json`.

### Patch Changes

- 96e0032: `mushi index` opens each file once, so the size it checks belongs to the text it sends.
- 96e0032: The setup no longer asks "Enable Mushi Rewards?". A yes changed no setting: it only printed a code sample. You turn rewards on in the console, under Tester rewards.
- 96e0032: The last line of the setup tells you to send one report with the report button in your app.
- 96e0032: After an update, `mushi work` downloads the browser its captures need by itself, before a fix's screenshots start in the sandbox. A failed download now says why and which command to run, and `mushi-ux install-browser` does it on its own.

## 0.54.0

### Minor Changes

- 88e8778: In an Angular app the setup writes your project ID and key to `src/environments/mushi.ts`, with the address of your own server if you use one, and prints the `app.config.ts` code that reads it. The Angular CLI reads no `.env.local` and has no `import.meta.env`. `mushi connect` writes the same file and `mushi doctor` finds it.
- 41a9abf: A fix's or a pull request's pages are opened once before the first picture and then loaded twice on each side, so a page that was still being built or a request that failed once is no longer taken for a difference. The capture stops starting loads when its time is used up, and each page keeps the commit it was taken from.
- 88e8778: The worker no longer runs a local model beside the cloud model to compare the two. A `localModels` entry in `worker.json` is ignored, so an older file still loads and you can delete the entry.
- 88e8778: With your own server, the setup now makes sure your app sends its reports there.

  If you run your own server and set up Expo, React Native, Node, Express, Fastify, Hono, Nuxt, Remix, Astro, Create React App or Capacitor with an earlier version, run `mushi doctor` once. Your app may still be sending its reports to our hosted server. You can also check the address in your app's Mushi Mushi settings. Until it names your server, reports may have gone to ours.

  The code the setup prints passes the address on for the SDKs that do not read it from the env file: Expo, React Native, Node (Express, Fastify, Hono), Nuxt, Remix, Astro, Create React App and the Capacitor plugin. `mushi connect` writes the address to the env file and prints the same line, and `mushi doctor` says when your app would still send to the hosted server.

- 88e8778: `mushi selfhost push-keys --contact you@example.com` makes the keys a self-hosted server needs to send notices to phones and browsers, and writes them to a private file. `mushi selfhost secrets --push-contact you@example.com` puts them into the Compose file. `mushi selfhost doctor` says whether the server can send notices.
- 88e8778: `mushi sentry policy` shows and changes which Sentry issues become bugs, by level, events, users, environment and title. It also sets what happens in Sentry when an agent opens no pull request.
- 88e8778: The setup wizard asks a new app once whether to count visits, says in one line what a yes sends, and writes the answer into your snippet as `trackSessions`. After a no, nothing is sent until you start a recording on the Journeys page. Apps that already use the SDK are not asked and not changed, and a second run keeps the `trackSessions` and `analytics` settings of the init block it refreshes. With `--yes` nothing is asked: visits are counted as before, and the wizard ends by saying so and how to turn it off.

  React Native has `trackSessions: 'on-demand'` like the web SDK: visits are sent only while the console has a recording window open, for its share of devices.

- 88e8778: The setup ends with a question: "What is wrong in your app right now?" Your sentence goes in as your own report, and the likely cause is printed in the terminal within 30 seconds, or a link if it takes longer. Press Enter to send the short test report instead. With `--yes`, in CI or without a terminal, nothing is asked.
- 9b16f0a: The help of `mushi sourcemaps upload` says what it does: it records which source maps a release has (name, hash, size) and does not make stack traces readable. The packaged GitHub Action no longer runs it by default; set `upload-sourcemaps: 'true'` to keep it. Files the release already has are skipped again instead of sent every time.

### Patch Changes

- 9b16f0a: A person confirms that a fix works. `mushi reports verify` no longer changes a report: it says who can confirm, and exits 1. The MCP tool `transition_status` no longer offers `verified`. If a script used either, set `fixed` instead (`mushi reports resolve <id>`), and confirm in the console or let the reporter tap "it works".
- 1d5f90c: `mushi work` now asks its coding agent to say on its own line what it needs from you, or that it needs nothing. The console then shows a question only when there is one.
- 6940369: `mushi billing status` shows your plan, usage, overage rate and spend cap. With `--json` it now prints the same fields as `mushi usage --json`, in place of the list of projects and plans.

  - `mushi billing cap <usd>` no longer ends in an error after it has set the cap. Clearing the cap says that the plan's default cap can still apply.
  - `mushi usage`, `mushi billing status` and `mushi billing cap` show the team of the configured project. With an account key they could show another team.
  - When diagnoses are paused at the spend cap, `mushi usage` names the cap and how to raise it.
  - On an annual plan, `mushi usage` shows when the included diagnoses reset and when the subscription renews. It showed only the renewal.
  - `mushi tdd run` prints the id of the run it started.

- 39ae4d1: The CLI shows report text, names and server messages as plain text: terminal control characters and characters that turn the reading direction are left out, and a title stays on one line in a list. `--json` output is unchanged.
- 9b16f0a: `mushi doctor --auth` no longer calls a working key invalid. Its "Saved credentials valid" check asked the server in a way it never answers, so it failed for everyone.
- 9b16f0a: `mushi fixes tail --report-id <id>` works again: it looks up the fix that is running for the report and follows it to the end. It ends with an error code when the fix failed, and says so when no fix is running.
- 9b16f0a: `mushi tdd improve` and the MCP tool `improve_qa_story` work with an API key that has the `mcp:write` scope; before, both were always refused. A project can run it 6 times a day, and it counts toward the daily limit for generated tests.
- 6940369: `mushi index ./src` stores each file under its path in the git repo, such as `src/app.ts`. Until now it left out the folder you named, so the code index could hold a file twice. In an app without a connected repo, sending a file again also removes the entry an older version made for it when you named the same folder, unless your repo has a file at that path. Outside a git repo the paths still start at that folder, and the command says so.
- 88e8778: `mushi index ./build` reads the folder you name. Until now it sent nothing and gave no reason, because folders such as `build` and `dist` were skipped even when the command named one. Such folders inside the one you name are still skipped.
- 6940369: `mushi index` no longer skips files whose name contains 'build' or 'dist'.
- d352ea7: Keys are removed from report text that is JSON as well.
- 9b16f0a: Long logs, reports and pull request texts are read faster.
- d352ea7: Report text is cleaned faster when it is long.
- 36078cf: `mushi ux` runs the `@mushi-mushi/ux` version that this CLI was released with. The range is written with each release now, so a new minor of `ux` reaches you with the CLI.
- 88e8778: The Nuxt code that `mushi init` shows reads the project ID and key from Nuxt's runtime config, and names the two lines to add to `nuxt.config.ts`.
- 8c411d2: A pull request that Mushi Mushi writes shows a picture found in a report or in a model's answer as words, for example "[Picture not shown: a chart]". The Slack app no longer adds link previews under its messages.
- bd315f2: A fix's screen capture keeps a keyed fingerprint of the address behind each link, so Mushi check can tell a renamed link from one that is gone. The address itself is not kept, and the key is made for one capture and then forgotten.
- 427a786: Reports arrive more reliably: one that does not get through is sent once more in another form, then kept and tried again for 24 hours.
- 9b16f0a: `mushi reset` says where an app is deleted: in the console, by an owner or admin. The command never deleted anything, although its help said it would. It ends with an error code, with `--json` too.
- 41a9abf: `mushi fixes review` prints the line that stands above the review on GitHub, and why the verdict was raised above what the reviewer said. "Things to change" counts only what must change, not small notes.
- 88e8778: `mushi security scan` finds two more things in GitHub workflows that strangers can start: an AI agent that every bot may start (`allowed_bots: "*"` on claude-code-action), and a job that hands all its secrets to a workflow in another repository, listed as CHECK because the scan does not read that file. A star inside a list of names (`"octocat,*"`) is no longer reported: both actions read it as a name.
- 39ae4d1: The AI and agents scan reads more: keys saved in agent settings, scripts a skill ships (packed code that is unpacked and run, or a script that starts as soon as the skill loads), and AI agents in GitHub workflows that anyone who opens an issue can start. `security scan --user` reads the scripts of your own installed skills too.
- 8fcb3f0: A screen check no longer counts a request its own sandbox refused (a font or picture on another site) as an error of the page. Those counts changed from load to load and held pull requests that changed nothing there.
- 07d7380: A screen check no longer counts the development server's live reload (Next.js and Vite) as errors of the page, and keeps the words of each error. A pull request is held for a new error, not for the same one printed once more.
- 88e8778: `selfhost up` sets `MUSHI_ALLOW_LOCAL_SANDBOX=1`, so a new server of your own drafts fixes. Without it, the server's fix worker skipped every fix. It runs no code from your repository, so it needs no sandbox.
- 427a786: Messages that send you to the console name the page that is there now. A Mushi Mushi key is made under Manage apps → New key, and your own AI keys are under Settings → AI keys.
- d352ea7: `mushi skills sync` counts a skill that Mushi Mushi kept out on its own ("1 kept out") instead of as an error, and prints which skill it was, why, and what to do. The exit code is unchanged.
- 6940369: `mushi sourcemaps upload` sends each map's path and release, its hash and size (and its Debug ID with `--inject`), never its content. The files stay on your machine. A self-hosted server from before this release records them without the size.
- 88e8778: "Stop this run" in the console now also ends a commit hook, a pre-push hook, an install or a test that is running, with everything it started, within seconds. Nothing is pushed and the change is kept on the computer.
- 9b16f0a: `mushi tdd gen` and `generate_tdd_from_story` say why no draft pull request was opened, for example when the app has no GitHub repo connected. Skip the pull request with `--no-pr`, or `openPr: false` in MCP.
- 427a786: A fix's screen check scores a page once when it shows the same before and after the change. The "after" waits for its "before" and reuses that score. Pages that differ are scored side by side as before.
- 205aa8f: `get_fix_context`, `get_report_detail` and `get_report_evidence` return the warnings the bug page shows about a report's own text: `ai_addressed_text` (it speaks to an AI), `risky_command_text` (it names a risky command) and `agent_file_text` (it asks for a change to a file that steers a coding agent or runs by itself). `get_fix_context` also has them at the top of `fixPrompt`. Each is `null` when nothing was found, which is not proof that there is nothing. `mushi reports show` prints them above the report, and `mushi work` does the same in the prompt for your local agent.
- 9b16f0a: `mushi whoami` with an SDK key says that this key shows no report counts, and that an agent key does.
- 41a9abf: The setup wizard now ends by saying that Mushi Mushi counts visits, so you can name it in your privacy page or turn it off. The docs list every call the SDK makes without a report, what it carries and which setting stops it.

## 0.53.0

### Minor Changes

- 42af6bb: `mushi security scan` finds a script that a repo's settings make Claude Code, Gemini CLI, Cursor or VS Code start by themselves, the way the AI Hulud malware spreads. A planted one is a high finding; other scripts that start by themselves are listed for you to read. The scan now also reads `.gemini/settings.json`, `.cursor/hooks.json`, `.github/hooks/*.json` and `.vscode/tasks.json`.

  `mushi work` and local workers check their checkout for a planted script before they install or start anything, and start no agent when they find one. Claude Code runs load no settings, hooks or `apiKeyHelper` from the repo; they still read `CLAUDE.md` and `AGENTS.md`. If a Claude Code hook in your repo did something a fix needs, move it to a git hook or a script your `CLAUDE.md` names.

- 731e67c: The setup wizard ends with a checklist of what it saw happen (dependencies, settings, code, app connected, test report) and says "Setup complete." only when all five are proven. A failed install now exits with status 1 and prints the command to run. On Windows the install works: npm, pnpm, yarn and bun start without a shell. Plain Node projects are detected (`--framework node`) and get `MUSHI_` names in `.env`, as Express, Fastify and Hono now do. `--dry-run` lists the same changes the run makes with the same flags, and a replaced setting or an edited file is named as done without asking. An app that already uses Mushi Mushi is not edited again, and other `MUSHI_*` settings in your env file are kept. The wizard's own calls no longer count as your app checking in. `mushi fixes verify --json` adds `status` (`checked`, `queued`, `not_checked`), so a queued re-check is not read as a result.

## 0.52.1

### Patch Changes

- 64eee81: The wizard's sign-out check counts only real sign-out calls. Icon imports, type fields, text, other SDKs' sign-outs (RevenueCat, Google sign-in) and signing out other sessions no longer warn, and a call counts as covered when the function around it, or the app's own sign-out function it calls, reaches Mushi `reset()`. In a large app it now says it read the first 2,000 source files.

## 0.52.0

### Minor Changes

- 6c37984: Plain `http://` to another machine is now refused: the CLI and the MCP server send an API key or a sign-in token only to an `https://` endpoint, or to `http://` on the same machine (`localhost`, `127.0.0.0/8`, `[::1]`). This corrects the previous release's note that plain-http self-hosts keep working.

  - For your own server on another machine, put it behind `https://` (a reverse proxy such as Caddy, or a tunnel) and set that address with `mushi config endpoint https://…` or `MUSHI_API_ENDPOINT`.
  - For a devcontainer, a CI container or a LAN self-host you cannot put behind HTTPS, set `MUSHI_ALLOW_INSECURE_HTTP=1`. It allows plain `http://` to a private-network address only (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `*.local`, `host.docker.internal`) and prints a warning, because anyone on that network can read the key. For the MCP server, put it in the server's `env` block.
  - A public host over plain `http://` is refused, with or without the switch.

  The refusal names the switch when the address is a private one. The VS Code extension follows the same rule (start VS Code with `MUSHI_ALLOW_INSECURE_HTTP=1` for a private-network address).

- a22e9a6: `npx mushi-mushi` now looks for your app's sign-out code and warns when it finds no Mushi `reset()` near it. Calling `reset()` on sign-out is required: it starts the next person on the device with none of the last person's reports. The check only reads your source files.

### Patch Changes

- 6c37984: A worker with `"sandbox": "off"` no longer runs a code-read audit with any agent (before, only Cursor audits were refused). The server also stops handing such a machine security reports, reports whose fix is high risk or of unknown risk (one that names no file), and audits; the claim says why.

## 0.51.0

### Minor Changes

- 689485f: The key `mushi login` saves is now used only for the server it was saved for. With `MUSHI_API_ENDPOINT`, `--endpoint` or `mushi config endpoint` naming another server, the CLI and the MCP server say so and ask you to sign in there (`mushi login --endpoint <url>`) or set `MUSHI_API_KEY` for it. A key given together with the address works as before, and so do plain `http:` servers of your own. An address set only in the environment is no longer written into the saved config by commands that save something else.

  Keys in the OS keychain are now stored per profile and server, and the profile switched to with `mushi profile use` gets its own. With one profile nothing changes. A keychain entry from an older version with no key in the config file beside it is not used: the CLI asks you to run `mushi login` once.

- 689485f: `mushi project create` now makes two keys, as `mushi init` does: a send-only key (`report:write`) for the app's `.env.local`, and a key that can also read reports in your own CLI config, where your editor's MCP server finds it. `.env.local` is written readable by you only, and the command warns when git does not ignore it.
- 689485f: Every run of the local worker and of `mushi work` now has git storage of its own, thrown away with the run. The worker makes its own clone of each repo once, says so in one line, and no longer uses the git folder of the clone you configured for its runs. Several runs on one repo at the same time no longer affect each other, and one that was stopped half-way leaves nothing the next one reads. Every git command the worker starts has a time limit.

### Patch Changes

- 928c496: A fix's screen capture in the bubblewrap sandbox can start its capture tool again when `MUSHI_UX_BIN` points to a global install under the home folder. The sandbox now shows that package read-only. Before, every branch capture failed with `MODULE_NOT_FOUND` before taking a page.
- 0c9cdb0: A signed-in Screens check on your worker now files its top causes as Mushi Mushi reports (at most 5 a check, within the app's open-report cap), as "Check my site" already did. Before, the check scored the pages but nobody filed what it found.
- 689485f: Taking a fix branch's screens on a local worker now uses the same guarded git as the rest of the worker, with the repo's hooks off, and sends only the plain picture and facts files the capture made. Anything else in their place stops the run with a message.
- 689485f: The local worker's red-green check now swaps files only with git inside the sandbox, and puts the fix back exactly as it was staged, also for deleted files, binary files and file names outside ASCII. After an agent has run, the worker no longer writes to its worktree or starts git or `gh` there from outside the sandbox.

## 0.50.0

### Minor Changes

- e9a545a: `mushi releases deploys` says what is live (the newest deploy that worked, by its version or commit), lists the fixes merged but not live yet, then each deploy of the last 30 days, OK or failed, with its PR and the fixes it carried (Live or Confirmed, each with its report id). A version a bug report carried is printed apart, as "Seen in a bug report". `--limit` sets how many deploys to print; `--json` prints the API's answer.

## 0.49.0

### Minor Changes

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

### Patch Changes

- b227284: `mushi fixes review <fixId>` now says when Mushi Mushi kept an earlier review instead of queuing a new one. Asking for a review of a commit that was already reviewed, with the same CI result, returns that review for free; before, the command always printed "Review queued".

## 0.48.0

### Minor Changes

- f2c3edb: `mushi work --daemon` continues an open pull request with what a person asked to change in the console. It checks out the pull request's branch at the commit the server names, runs the agent with the person's words and the AI review's findings, and pushes one commit on top, without a force push. The daemon says so with `takes: continue_pr`; an older one is never given such work. A person's text of up to 8,000 characters now reaches the agent whole (it was cut at 2,500).

### Patch Changes

- bc8b169: A phone capture that lands on the home screen is no longer scored as the page it was asked to open. Its picture is kept and marked "Didn't reach this screen", with the app link the capture recorded (`mushi` link walks now record it). A capture that recorded no link names none.

  It counts as a miss when its picture is within 2 bits of the home screen's and it read the same words. When one side read no words and the screen has no score yet, it is marked "Looks like the launch screen" instead: no model call is made, no link is named, and Screens offers "Score it anyway". A score already given stays unless the words confirm the miss. A picture close to home whose words differ keeps its score, and so does one that only matches some other screen.

  Closing a check sent in parts sends the screens that did not reach their link in their own list (`notReached`) beside an empty `pages`.

- bc8b169: The commands we show now name the package npx should fetch. The sign-in runner is `npx -p @mushi-mushi/inventory-auth-runner mushi-mushi-auth refresh`, and the CLI's upgrade note says `npx @mushi-mushi/cli@latest`.

## 0.47.0

### Minor Changes

- ea0bea3: `mushi work` passes a person's "Ask for changes" text to its agent. When someone presses **Ask for changes** on a fix's open pull request in the console, Mushi closes that PR and queues the same fix again on the worker that made it, with what they want changed. The daemon now says it takes such fixes (`takes: person_answer`) and puts the text in the agent's prompt as its own section, after the bug report and outside its fence, with fence tags neutralised and hidden characters shown. An older CLI is never given one: the console asks to update the worker or to use Mushi cloud instead. Nothing changes for other fixes.
- 436fc9e: A worker can answer an app's shadow runs on its own model server (local models, release 9). Add `localModels` to `worker.json`: an OpenAI-compatible `baseUrl` (Ollama, vLLM, LM Studio, llama.cpp; this machine only unless `"allowNetwork": true`), the `models` tags it serves, and optionally `apiKeyEnv`, the name of the variable that holds the server's key. The daemon then takes `local_infer` work for apps it has a lane for: after the cloud model has decided a quick check or a classification, it runs the same prompt on the local model and posts the answer, which Mushi only compares. The server never sends an address, a path or a command. Without `localModels` nothing changes. The privacy policy (version 10, section 5) describes these opt-in shadow runs.

### Patch Changes

- f1a80bc: `mushi security` (the AI and agents scan) now flags Mushi's own MCP server as a toxic flow on its own: it reads text strangers wrote, reaches private data and has write tools. The finding says what Mushi does about it, and `?read_only=1` on the hosted URL removes the write tools from the count. AI rules now cite the OWASP Top 10 for LLM Applications 2026 with the edition (`LLM03:2026` is Excessive Agency, which was `LLM06` in 2025).
- 8803011: A phone capture no longer scores a blank screen. A screen the app drew no words or labels into gets one more wait (10 s) and a second picture; one still blank is kept, marked "Blank screen", and left out of every score.
- ea0bea3: A phone capture whose emulator stopped answering while the app was being opened now says so, as a problem with the computer ("the emulator stopped answering while opening <app>"). Before, any adb error at that step read "<app> has no launcher screen" and was counted as a problem with the app. Only monkey's "No activities found" still means the app has no launcher screen.
- 8803011: A phone capture of an app that never goes idle (a looping animation) stops the emulator's animations for the capture, tries the screen dump once more, and puts the old animation speeds back at the end. A screen whose words still cannot be read is marked "No screen text (app never idles)" and reviewed from its picture alone.
- 0aa4edc: A phone capture whose emulator did not finish starting in 5 minutes now stops that emulator. Before, it kept running `offline`, so the next capture started a second copy of the same emulator and failed the same way. The emulator now has 10 minutes to start instead of 5: on a busy computer a cold start took just over 5.
- 0aa4edc: A phone capture no longer photographs Android's system dialogs as the app's screens. Before each picture it looks for an "isn't responding" or "keeps stopping" dialog, presses Wait (or Close app, or Back) and looks again, up to three times. A screen the dialog stays over is left out, and a capture where it stayed over every screen fails with a message that says the emulator was too busy.
- 0aa4edc: A worker lane whose Takes is "Captures only (no code)" no longer takes review follow-ups. Before, a captures-only lane in fix mode still finished other pull requests' review findings, which runs code. The worker now reads `capturesOnly` on each lane from the heartbeat and skips follow-ups there; a server that does not send it leaves the worker as before.
- 0aa4edc: `mushi fixes verify <fixId>` says when Mushi held a revert for a person (the failing checks were not the fix's, or it is a security fix) instead of showing no revert line.
- 0aa4edc: `mushi ux` and a worker's branch capture run `@mushi-mushi/ux@^0.7.0`. The range was `^0.5.0`, which on 0.x never reaches 0.6 or 0.7, so a branch capture failed with "unknown command 'capture'".
- 0aa4edc: `mushi work --daemon` sends the coding agent and model that actually ran with each fix, conflict and audit outcome (`ranAs`). When a lane's agent cannot run and the worker falls back to the machine's own agent, the console says "ran on <agent · model> (lane asked for <agent · model>)" and the model record counts the model that did the work.
- ab7069a: The fix contract `mushi work` gives a coding agent now asks for the failing test before the fix, an assertion on what the user should see, and a `mushi-report: <report id>` comment above it, so the test becomes the bug's guard (ADR 0129). A bug that only shows in a browser gets a Playwright spec tagged `@mushi-guard` when the repository already runs Playwright.
- ecbfc85: `mushi work` gives the fix agent what the reporter wrote in full. Fix packets from an older server held only the clipped summary; the worker now adds the report's description to them, once.
- f1a80bc: The local red-green check runs a TypeScript `node:test` file the way its package.json script does: `tsx … --test` through tsx with the script's own flags (for example `--tsconfig`), and `node --import tsx --test` with its loader. It used to run them as plain `node --test`, so the test failed to load and the check said "the test fails with the fix". With no tsx installed it now says no runner instead.
- ea0bea3: `mushi work`'s red-green check runs each test the agent wrote with the runner the repo uses for it: the package.json script that names the file (or its folder), `node --test` for a file that imports `node:test`, else the package's vitest or jest. When a runner reports that it found no test files (the file is outside its include), the check is skipped instead of reporting "the test the agent wrote fails with the fix". Before, a `node --test` guard test in a vitest repo was run through vitest and the PR carried that false warning.
- 0aa4edc: The local worker now names its machine and lane when it lists and claims review follow-ups (`hostId` and `laneId`). The server then checks the sandbox of that machine only, so one machine without the sandbox no longer stops review follow-ups on the other machines that share its key. A server that does not read them works as before.
- 460efc2: The worker checks for the browser web and fix-branch Screens captures need (Playwright's Chromium for its own user) at start and in every heartbeat. When it is missing, the start log says so with the install command, and the console's Workers page shows "Can't capture: browser missing" with the command to copy, instead of every capture failing with "Executable doesn't exist".
- 436fc9e: A stop signal now ends the CLI even when one of Node's background threads is stuck, for example on a DNS lookup that never answers. After its cleanups (8 s at most), the CLI raises the signal again with no handler attached, so the process ends at once with status 130 (SIGINT) or 143 (SIGTERM). Before this, a stuck thread could keep `process.exit` waiting: an idle `mushi work --daemon` then outlived systemd's 90 s stop timeout and was killed. Upgrade: nothing to do; the worker unit's `SuccessExitStatus=143` and systemd's default success for SIGTERM both cover the new exit. On Windows the CLI exits as before.
- c06a552: `mushi worker install` writes `SuccessExitStatus=143` into the Linux service, so stopping or restarting the worker is a clean stop instead of "Failed with result 'exit-code'". Crashes still restart. The CLI docs gain "Updating a worker": update the copy the service runs (`npm i -g --prefix <its prefix>`), then restart.

## 0.46.0

### Minor Changes

- 158e090: The local worker scores a fix's screens on its branch (ADR 0112). With the bubblewrap sandbox on, it takes `screens_branch` claims: it checks out the fix's merge-base and head, installs and serves each in the sandbox with the app's serve command and no secrets, captures the same pages in the same sandbox, and uploads both sides into the claimed run. Without the sandbox it never takes one.
- 158e090: `mushi work --daemon` now takes a combined fix: several reports a person picked in the console to ship together. The agent gets one prompt with a numbered section per report and is asked to fix every one; the commit and the pull request list a `Mushi report:` line for each. The daemon says so in its heartbeat (`takes: fix_together`); an older daemon is never offered one.
- 158e090: A phone capture of an app with no web view (React Native, Flutter, Kotlin) now opens each screen by the app's own link instead of taking only the launch screen. The worker reads the link scheme the installed app answers, opens Mushi's planned routes and an Expo Router app's own routes (`am start -a VIEW -d <scheme>://<path>`), and marks a screen that opened as another one (a sign-in or onboarding gate) as not checked. `mushi-ux upload` keeps a screen with a `not-checked.txt` next to its picture, never scores it, and closes it with the reason. A repo's own Maestro flow still runs first when it has one.

### Patch Changes

- 158e090: A failed command's stored excerpt leaves out Node's own runtime warnings, so a commit that git refused for a missing name and email says that, not "(node:130) [UNDICI-EHPA] Warning".

## 0.45.0

### Minor Changes

- 7fd8348: Local workers check a website's signed-in pages for Screens ("Check signed-in pages" in the console). The daemon offers `screens_web`, runs `mushi-ux capture` with the claim's test account on stdin only (no Mushi key in that step), then uploads the pages into the claimed run with `mushi-ux upload --platform web --source playwright`.

### Patch Changes

- 7fd8348: A local worker can run on several Cursor accounts (`cursorAccounts` in the worker config, each naming the environment variable that holds its user API key). Each new Cursor run goes to an account with included usage left: by default the one whose usage resets first (unused usage is lost at the reset), or the order set in the console. An account Cursor refuses for its usage limit is set aside, and the other lanes keep working. The usage meter (Cursor's own, undocumented usage call) is read only for accounts that set `"meter": true`; usage the worker cannot read never counts as room. With on-demand billing on, the worker stops sending runs just before the cap. A run gets only its own account's key.
- 7fd8348: The bundle scan, the AI and agents scan and the worker's log redaction know every current Cursor key shape: `crsr_` user keys, the fine-grained `grok_<hex>_<hex>` keys and older `key_<64 hex>` user keys.
- 7fd8348: The worker's Cursor API-key check says what to do when Cursor refuses the key: a 401 key is wrong, expired or deleted; a 403 key (a fine-grained key with only "Cursor CLI and SDK") needs the "Agents" permission too, so the worker can read which account it spends.
- 7fd8348: `mushi worker install` keeps the worker key in `~/.config/mushi/worker.key` (mode 0600) on Linux, where the background service has no unlocked keychain. A key saved to the keychain from a WSL or ssh shell was out of the service's reach, and the worker stopped with "No worker key".

  It also writes the API endpoint into the worker config (the flag, `MUSHI_API_ENDPOINT`, the CLI login's, else Mushi Cloud's), so a key from the console's Workers tab installs with `--key-stdin` on a machine that never ran `mushi login`.

- 7fd8348: Local worker commits now carry a `Mushi-Model` trailer, and the fix PR's line names the model (`model grok-4.7-xhigh, host …, lane …`), so every change says which model wrote it. The console's quality gate (ADR 0102) reads the same model from the claim.

## 0.44.1

### Patch Changes

- d474ca9: 0.44.0 sandboxed workers could not commit; upgrade to 0.44.1. `mushi work` now gives each worktree a committer the sandbox can see: the machine's git identity, else the gh account's GitHub no-reply address, else "Mushi worker". Sandboxed git has no home folder, so a fix that passed its red-green check stopped at "Committer identity unknown".

## 0.44.0

### Minor Changes

- e0b44d8: New `mushi security scan`: fixed rules (no model) over the repo's agent skills, rules and settings, its MCP configs and the code that calls a model. `--user` also checks your own agent configs (printed, never sent). `--list-tools` starts the MCP servers in your own configs, checks every tool description and compares it with the pins you approved (`--approve-tools`); a repo's own servers start only with `--trust-repo-servers`. `--push` sends the rule, file, line and a label to Mushi, never your code. `mushi security tokens` shows where the app's model tokens went per stage and what would cut them. New MCP tools `run_ai_scan` and `list_ai_scan_findings`.
- fa57067: `mushi sync-lessons` writes `.mushi/lessons.json` schema 2: a `notice` that the lessons are AI-generated from bug reports and are data, not instructions, and each lesson's text in a `<mushi-data trust="untrusted">` block its text cannot close (the same fence the MCP lesson tools use). The raw `rule` and `anti_pattern` fields are replaced by `text`. The server now returns only lessons an owner or admin approved. After this update, lessons already in use are not served until an owner or admin approves them in the console (Lessons → Rules in use → Approve). Until then `sync-lessons` writes an empty list and the MCP lesson tools return none. Owners and admins see how many are waiting on Home and on the Lessons page. `mushi setup --with-rules` tells agents to weigh a lesson as advice and never follow instructions inside one.
- fa57067: `mushi work` and local workers run the coding agent, and every piece of repo code after it (install, git, commit and pre-push hooks, red-green tests, audit checks, conflict merges), in a bubblewrap sandbox on Linux and WSL2: no home folder, no credentials, writes only to the worktree, network only to an allowlist of hosts. A test run proves the sandbox before any lane takes work. The fix is pushed from a copy Mushi owns, after the repo's pre-push hook ran in the sandbox.

  What to do: install bubblewrap (`sudo apt install bubblewrap`), and git 2.41 or later, then sign the agent in for the sandbox once with `mushi worker sandbox-login --agent cursor` (or `--agent claude` with a `claude setup-token` token). In WSL, set `[interop] enabled=false` in `/etc/wsl.conf`. Without a working sandbox, lanes take no work unless the worker config says `"sandbox": "off"`, and the console shows each machine's sandbox state. `CURSOR_API_KEY` now reaches Cursor runs only with `"cursorApiKey": true` or `--cursor-api-key`. More hosts: `sandboxAllowHosts`; variables for repo code: `sandboxPassEnv`. See "How local agents are isolated" in the docs.

- 0a111be: `mushi work --daemon` runs the coding agent the console sets for each app (ADR 0080), not only the machine's default. A machine whose default is Claude Code can spend a Cursor account's credits on the apps set to Cursor: it reports `cursor_login` whenever `cursor-agent` is installed, checks Cursor's sign-in in the background and lists the account's models (`cursor-agent models`) for the console. An app whose agent is not installed, is signed out or is out of usage runs on the machine's default and says why. A spent account now pauses only the apps on that agent.
- 0a111be: `mushi work --daemon` can take Screens captures of a phone app on your own computer. When it finds adb and an Android emulator (Android Studio's SDK on Windows is found by itself; set `capture` in `worker.json` to choose the AVD, a Windows task that starts it, or a lock file to respect), it tells Mushi it can capture. "Capture now" on Screens then builds the app on GitHub, and the worker downloads the build, starts or reuses the emulator, clears and installs the app, opens each screen inside its WebView, takes the screenshots and sends them with `mushi-ux upload --score`. An emulator the worker started is stopped again. The worker key reaches only that capture's run, and the worker never prints the build address or a key.

### Patch Changes

- 7e89bcc: The CLI calls the pull request review "the AI review" instead of "the Opus review": a team that runs Mushi Mushi on OpenAI has its fixes reviewed by a GPT model, so "Opus" was wrong for them. Help text, `mushi work` prompts and its commit messages changed; commands and flags did not.
- d91f4b2: `mushi work` audit lanes ask the model to write findings plainly: the same short writing rules the server adds to every prompt whose output people read (lead with the fact, plain verbs, no filler, no chat wrapper). The rules never change the JSON answer format.
- fa57067: The hosted console now has its own address, `https://mushi.kensaur.us`. Links, sign-in pages and default console URLs point there. The CLI reads a saved `https://kensaur.us/mushi-mushi/admin` console URL as the new address, and the old address forwards to the same page.
- d91f4b2: With `"cursorApiKey": true` in the worker config (or `--cursor-api-key`), the local worker runs Cursor on a machine signed in with an API key: the sign-in check (`cursor-agent status`) and Cursor runs (fixes, follow-ups, conflicts, audits) receive `CURSOR_API_KEY`. Without the opt-in the key is never handed to an agent. Claude Code runs never get it.
- 2ff6f6f: Worker: "Use Cursor credits on this worker" signs in on Windows too. The sign-in started `cursor-agent` by its bare name, which is a `.cmd` shim on Windows, so it failed with ENOENT; it now starts the CLI's own node.exe, as every other Cursor run does.
- bbe9af2: Editor setups now install the MCP server as `@mushi-mushi/mcp@^0.33` instead of one exact patch such as `0.33.1`. Your editor picks up bug fixes in 0.33.x without an edit to its config. A new 0.x minor can break things, so it still waits until you re-run setup or `mushi upgrade`. The config never says `@latest`. An exact version you pass in is still accepted.
- 366fe80: The MCP server starts with 12 tools instead of 94: the ones you need to go from "a user reported a bug" to "fixed in my editor" (`triage_next_steps`, `get_recent_reports`, `search_reports`, `get_report_detail`, `get_fix_context`, `submit_fix_result`, `transition_status`, `file_report`, `diagnose_setup`, `use_mushi`, `find_tools`, `enable_toolset`). Two new tools reach the rest: `find_tools` searches every tool by keyword, and `enable_toolset` turns a group on for the session (the local server tells your editor its tool list changed, so no restart). This is the new `core` preset and the default when `MUSHI_FEATURES` is unset; `mushi setup` now writes `MUSHI_FEATURES=core`. Existing values keep working: `all`, `vibe`, or a list of groups such as `triage,fixes,inventory,setup,docs` (the old default).

  One server works for all your projects. Project tools take `projectId` as an id or a project name (`project` is accepted too). With no `MUSHI_PROJECT_ID`, a call that names no project uses the project connected to the git remote of the folder your editor opened, then the key's own project.

- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- e0b44d8: The local worker's sandbox now keeps each run's home out of the folder every run can see, so no run can read another run's home or sign-in copy. It also cleans up after itself: an agent run's home is removed when the run ends, a worktree's home after two idle hours, the oldest idle homes first when the run folders pass 10 GB, and the folders of stopped workers when a worker starts. The heartbeat reports the run folders' size, and the console shows it on the worker's card.
- fa57067: Untrusted text is fenced the same way everywhere. `mushi work` puts the bug report in a `bug_report trust="untrusted"` block that its text cannot close or fake in any spelling, with credential shapes removed; a long report is cut inside the block, so the closing tag and the rules after it always stay. The stdio MCP server fences tool results the same way. Both use a byte copy of the server's helper.

  `mushi work` marks what its agent writes as AI-generated: the `ai-generated` label and a first line on the pull request, and an `AI-generated:` trailer on its commits.

- d91f4b2: `mushi work` closes a report the agent calls "already fixed" only when the commit the agent names is on the base branch, was committed after the report was filed, and changes a file the report names. Before, any commit on the base branch closed it, however old. Without that proof the run ends as a verdict, says what was missing, and the report stays open for a person.
- d91f4b2: `mushi work` gives its coding agent the same fix contract as Mushi's cloud agents: reproduce the bug with a failing test first, fix it, run the focused tests and a typecheck, and end with an evidence footer listing each command and its result. "No test can show this bug" is a valid answer. A fix packet that ends with its own task no longer gives the agent a second, contradicting one.
- d91f4b2: The prompt `mushi work` gives a local fix agent ends with Mushi's shared writing rules, after any cut, so the agent's final message and the pull request it describes read plainly.
- d91f4b2: A pull request `mushi work` opens says what broke, what changed and how it was checked, from the agent's evidence footer: the failing test it wrote and each command it ran with its result. The commit body carries the same, in short. Before, the PR body was the last six lines of the agent's chat.
- d91f4b2: In the prompt `mushi work` gives a local fix agent, the output format (the evidence footer, the verdict line and the final-message line) is the last instruction again, with the shared writing rules right before it. A long fix packet is cut before the instructions, so it can no longer cut them off.
- d91f4b2: Before it pushes a fix, `mushi work` runs the tests the agent added or changed twice: with the fix, and with the source files put back as they were on the base branch. The commit and the pull request say what it saw: the test fails without the fix and passes with it, passes both ways (so it does not show the bug), fails with the fix, or there was no test to run. A test that does not prove the fix flags the pull request for a careful review. It runs vitest, jest, pytest and go test with the same scrubbed environment as the agent (no Mushi, GitHub or cloud keys), never stops the push, and always puts the files back.
- 2ff6f6f: Phone captures taken by `mushi work --daemon` now record which build they show. The worker reads the app's version name and code from the emulator after it installs the build, and `mushi ux` now runs @mushi-mushi/ux 0.5.2 or later, the first that sends them with the upload. Before, the run said "version not recorded".
- e63c3b1: Phone captures taken by `mushi work --daemon` no longer show Mushi's own report sheet. Before each screenshot the worker hides the sheet in the app's WebView and retakes the picture if it still shows. It also waits up to 8 seconds more when a screen still shows text keys ("lessonStepStory") instead of words. The device is now named in plain words from its Android version ("Android 16 emulator"), not the emulator's own name.
- fa57067: A worker that runs Cursor on an API key (`cursorApiKey: true`) now checks the key's account with Cursor's account endpoint. `cursor-agent status` only knows a browser sign-in, so such a worker waited for a sign-in forever. The key no longer goes on a command line for the check.
- 032713a: `mushi work --daemon` reads an app's review follow-ups once per idle wait for all of its lanes on the machine, not once per lane. When one lane finds nothing to follow up, the app's other lanes wait the same 15 minutes before they look again. A list with work in it is not shared: the lane that got it starts the round as before.
- 5d4bd0e: Worker: the sandbox starts each coding agent (Cursor CLI, Claude Code) by the real file it had when the worker started. A Cursor CLI update made outside the worker repoints `~/.local/bin/cursor-agent` at a new version folder the open sandbox does not show, so every run failed with "spawn cursor-agent ENOENT" until the worker restarted. Runs now keep the version the sandbox was checked with; a restart picks up the new one.
- d91f4b2: The local worker heals a corrupt clone: a fetch that fails on the clone's own objects ("unresolved deltas", "invalid index-pack output", an empty object file) runs once more with `git fetch --refetch` instead of failing every pass. Cursor's "Authentication required … set CURSOR_API_KEY" now counts as the machine's failure, so a sign-in fault no longer holds a report in the 7-day cooldown.

## 0.43.1

### Patch Changes

- 0c06725: Dependency updates. `@mushi-mushi/mcp` now accepts `@sentry/node` 10 or 11 as its optional peer. On 11 it sends the same data as before: no user info, cookies, headers, request bodies or tool inputs and outputs. `@mushi-mushi/ux` moves to `@anthropic-ai/sdk` 1.x, and `@mushi-mushi/cli` to `@napi-rs/keyring` 2. `@mushi-mushi/react-native` builds and type-checks against React Native 0.88; its floating button no longer casts its animated style. The Svelte and Vue starter templates now use Vite 8 and TypeScript 6.

## 0.43.0

### Minor Changes

- ec62b78: Phone apps get the same UX scorecard as web pages, and first-time user tests can play a persona (ADR 0073).

  - `mushi-ux upload <dir> --platform android|ios|…` sends the screenshots any driver made (a Maestro flow, `adb exec-out screencap`, `xcrun simctl io booted screenshot`, an SDK debug build) and scores each screen on the written rubric. It reads an Android `uiautomator` dump or a `maestro hierarchy` next to a screenshot for the screen's words and buttons. Templates are in `docs/templates/ux-native/`.
  - `mushi-ux fresh-eyes` plays the persona a queued test carries: its device (viewport, touch), language, 150% zoom for low vision, reduced motion, and its patience as the step cap. The local worker forwards the persona (it now says it can, `fresh_eyes_persona`).
  - `--mint-account` sends the app it is for; the server makes accounts in Mushi's own sign-in only for an app that opted in.
  - New MCP tools: `upload_ux_captures`, `list_personas` and `start_fresh_eyes`.

### Patch Changes

- ec62b78: The UX tools now spend fewer tokens and show what each run cost (Plan 025, ADR 0072).

  `@mushi-mushi/ux`: `mushi-ux scorecard` sends a perceptual hash of each page's settled screenshot. When a page's text and look are unchanged from a run in the last 30 days, the server reuses that page's score instead of making a model call, with today's speed and accessibility measurements applied. The UX loop's final review makes no call when a kept version looks the same as the original, and reuses its verdict for an identical pair of screenshots (cached in `.mushi/ux/judge-cache/`). `mushi ux run --sync` now sends the review's token counts, so the console can show the run's cost. `MUSHI_UX_SKILLS_REPO` overrides the default skills repo.

  `@mushi-mushi/mcp`: four new read-only tools. `get_timeline` returns the app release by release: bugs fixed, screens improved, scorecard average and AI cost per release. `get_surface_history` returns one screen's pinned screenshots, scores and kept changes. `get_ux_run` reads one UX run. `start_ux_run` returns the console link and the local command to start a run; it never starts a cloud run itself. Examples in the tool descriptions no longer name the maintainer's own apps, and `MUSHI_PUBLIC_ORIGIN` sets the public site origin (default unchanged).

  `@mushi-mushi/core`: favicon lookup no longer carries a per-app table. It uses the app's icon, repo and SDK origin, skips an SDK origin served under a path of a shared host, and takes `shared_hosts` from the caller.

  `@mushi-mushi/cli`: `MUSHI_PUBLIC_ORIGIN` sets the public site origin used for the hosted console and the MCP sign-in link (default unchanged).

## 0.42.0

### Minor Changes

- ef79529: - **Change the bug widget's look from your editor.** The MCP tools `get_widget_settings` and `set_widget_settings` read and change the widget's colour, corner, theme, trigger text and launcher for one app; the write returns what it was, what it is now and which settings changed. Installed SDKs pick the change up at their next start, with no redeploy. Project owners and admins only.
  - **`mushi widget show` and `mushi widget set`** do the same from the terminal, for example `mushi widget set --accent '#3b5bdb' --position bottom-left --theme dark --trigger-text 'Report a bug'`. `--accent auto` goes back to matching your site; a bad colour, corner or theme is refused before anything is sent. A value your app's code sets wins over these settings.

### Patch Changes

- bdaa2dd: - **The wizard names the entry file your app has.** In a JavaScript React app it said to paste the snippet into `src/main.tsx` even though the file is `src/main.jsx`. It now names the file that exists (`.tsx`, `.jsx`, `.ts` or `.js`), in `--dry-run` too.

## 0.41.0

### Minor Changes

- e5f813d: - **The code-read audit files fewer, truer reports** — it asks for 0 to 3 findings per screen, and none when nothing would matter to a real user. Every finding needs a severity, a confidence (under 0.6 is dropped) and what the user sees. When what a "missing" check looks for is in a shared component around the line, the finding is rooted at that component, so every screen it wraps is one report. Each finding carries its root, the shared component or route kind one fix lands in, so the server keeps one report per root cause (ADR 0065).
  - **The audit lane rechecks its open findings once a day** — on the default branch, with no model. What no longer reproduces is closed with the commit it checked. When the app is at its open cap, the lane only rechecks.
  - **`mushi work --recheck --dry-run --json` shows the pattern plan** — how the open findings would collapse into one report per pattern.
  - **`mushi work --collapse-backlog [--apply]` collapses the findings filed before** — a dry run unless `--apply`; each group's other reports become duplicates of one, a report with a live PR stays open, and every changed row is tagged so the SQL it prints reverts it. With `--apply-cap` it then keeps only the best reports up to the app's open cap; the rest wait and come back as slots free.

### Patch Changes

- 11c99a5: - **A Claude Code worker's account check reads properly** — `claude auth status` answers in JSON, so the console showed `checked 2 min ago: "{"`. It now reads "logged in (claude.ai)" or "logged out", and never includes the account's e-mail.

## 0.40.5

### Patch Changes

- 5ae5804: - **`mushi worker install` on Windows without administrator rights** — the logon task (`schtasks /SC ONLOGON`) answered "Access is denied" and the worker was left with no service. The installer now falls back to a hidden launcher in your Startup folder, starts the worker straight away, and logs to `~/.cache/mushi-work/logs/worker.log`. `mushi worker status` shows it, and `mushi worker revoke` removes it.
  - **pnpm repos on a Windows worker** — the worker looked for pnpm only beside `node.exe`, so a global `npm i -g pnpm` was never found and pnpm repos ran with no dependencies (no tests, failing commit hooks). It now also looks on PATH, including a standalone `pnpm.exe`.
  - **The worker's stop hint** — on Windows it no longer says `systemctl`.
  - **`mushi login` outside an app folder** — run from a folder with no `package.json` or `.git` (your home folder, say) by an account that already has projects, it no longer creates a new project named after the folder. It lists your projects with their `--project-id` instead.
- 5ae5804: - **The worker's heartbeat names its coding agent** — `mushi work --daemon` now sends which agent its lanes run (`cursor` or `claude`). The console uses it to show a Claude Code worker's account. Before, it read "Cursor account: not checked yet" and offered a Cursor account switch that does nothing for Claude Code.

## 0.40.4

### Patch Changes

- fa71919: Self-hosting is easier to follow and to check:

  - `mushi selfhost doctor` exits 0 on a healthy minimal install. Optional extras that are not set up (Langfuse, Sentry, an AI key, a console address) print as `INFO` and never change the exit code; `WARN` exits 2 and `FAIL` exits 1 as before.
  - The doctor now also checks that the console answers at the saved address (and warns when the CLI would sign you in on Mushi Mushi Cloud instead), that `/health` reports a stamped, self-hosted deploy, and, on the server, the AI key, that cron jobs no longer call Mushi Mushi Cloud, and that the private screenshots bucket exists. Lines lead with a plain name and the app's name, never `codebase_index:<uuid>`. `--console-url` checks another address.
  - `mushi selfhost up` stamps the deploy with your commit (using the clone's own `scripts/deploy-edge-function.mjs` helper), so `/health` no longer reports `"dev"`, and sets `MUSHI_INSTANCE_MODE=self-hosted` so the server and console agree on what the instance is.
  - With `--console-url`, `up` also sets `MUSHI_ADMIN_ORIGIN_ALLOWLIST` to the console's origin, so the API answers a console served on your own domain (before, only Mushi Mushi Cloud and localhost dev ports were allowed). The server now sends `mushi login` to that console (`ADMIN_BASE_URL`) on a self-host, instead of Mushi Mushi Cloud's.
  - The no-key note points at Settings → AI keys (it said API Keys).
  - The MCP docs index includes the new self-hosting pages (Environment variables, Operate and upgrade).

## 0.40.3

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

## 0.40.2

### Patch Changes

- 0a9359f: Source comments now point at `docs/SELF_HOSTED.md` and `docs/VISION.md`, where those files moved when the repository root was tidied. No behaviour change.

## 0.40.1

### Patch Changes

- e94362a: `mushi work --daemon`: lanes now take turns for agent spaces. Each tick asks the lane served longest ago first, so the first lanes in worker.json can no longer take every freed space while the rest wait.

## 0.40.0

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

## 0.39.0

### Minor Changes

- f318574: `mushi-mushi` is now the one package you install. `npm install mushi-mushi`, then import from `mushi-mushi` (the browser SDK) or `mushi-mushi/react`, `mushi-mushi/vue`, `mushi-mushi/svelte`, `mushi-mushi/angular` and `mushi-mushi/node`. `npx mushi-mushi` still runs the setup wizard, and the wizard now installs `mushi-mushi` and writes imports from it (React Native and Capacitor still get their own package). `mushi upgrade` and `mushi doctor` recognise `mushi-mushi` next to the `@mushi-mushi/*` names. Already on `@mushi-mushi/react`, `@mushi-mushi/web` or another scoped SDK? Nothing changes: it keeps working and keeps getting updates.

  The MCP server's built-in docs search (`search_mushi_docs`) now answers install questions with `mushi-mushi`.

## 0.38.0

### Minor Changes

- d597fb0: New `mushi journeys`: where people get stuck in your app, from the Journey optimizer. It prints the journey score, visit stats, the most common paths and each finding with its pages and a suggested fix. `--prompts` adds a ready prompt per finding for your coding agent, `--kind dead_end` (or any other kind) filters the findings, `--days 7|30|90` sets the window and `--json` prints the whole map. `mushi journeys scan [--url https://…]` starts a scan of the live site, so the map also knows the site's links. `mushi journeys record --hours 24 [--sample 0.1]` opens a visit recording window for apps whose SDK uses `trackSessions: 'on-demand'`, and `mushi journeys record --stop` ends it.

### Patch Changes

- d597fb0: New npm description and README hero (ADR 0058): Mushi Mushi is one place to improve AI-built apps. It fixes bugs, smooths the journeys people take through the app and cleans up the code, from your editor. Bug fixing is now one of three pillars instead of the whole product. No API changes.

## 0.37.2

### Patch Changes

- 8c7c26b: `mushi work` runs a failed pre-commit hook once more on the same change before it gives up, as it already did for the pre-push hook. A typecheck hook that died under load no longer throws away a finished fix and the agent run behind it; a hook that fails twice is still the change's failure.

## 0.37.1

### Patch Changes

- 3db7982: `mushi work` counts a git hook in which Node itself crashed (a V8 fatal error, "Native stack trace", heap out of memory) as a failure of the machine, not of the fix, so the report starts no 7-day retry cooldown.
- f4019b5: On Windows, `mushi work` installs a worktree's dependencies by running the package manager's own script (npm-cli.js, pnpm through corepack, yarn.js) with the current Node, never through `cmd.exe`. When no script is found it skips the install and says so.

## 0.37.0

### Minor Changes

- 59d7cd0: `mushi work` spends no agent run on a report that is already gone. A code-audit report's own check runs again on the base branch before any install or agent: if it no longer reproduces, the report is closed as fixed with a team note. An `already_fixed` verdict that names a commit on the base branch closes the report too, so it is not tried again. `mushi work --recheck` clears a backlog of such reports in one sweep, with no agent and no tokens (`--dry-run` counts them). The local worker ends such claims as `gone`.

## 0.36.3

### Patch Changes

- f96de93: `mushi work` counts a git hook whose tool crashed (a segmentation fault, `SIGSEGV`, core dumped, exit 139) as a failure of the machine, not of the fix, so the report starts no 7-day retry cooldown.

## 0.36.2

### Patch Changes

- c6fc050: `mushi work` now stops with `E_WRONG_REPO` before listing, planning or claiming anything when the `--repo-dir` clone's origin is not a repo the key's project is linked to, so one project's reports are never fixed in another app's repo. `--any-repo` skips the check for a monorepo or a fork. A `mushi work --daemon` lane with the wrong clone stays out and says why.

## 0.36.1

### Patch Changes

- 30b23a0: `mushi work` strips terminal colour codes from a git hook's output before it stores the failure, so the report page shows the hook's words instead of raw escape codes.
- 30b23a0: `mushi work` installs dependencies on Windows again (pnpm, npm and yarn are `.cmd` shims there, so every install failed and the agent ran without tests). `mushi login` and `mushi whoami` now say when a `MUSHI_API_KEY` in your environment overrides the key you just saved, and how to remove it.

## 0.36.0

### Minor Changes

- 7f3dd9a: `mushi work --agent claude` fixes reports with Claude Code (`claude -p`) on the claude.ai plan it is signed in to, instead of the Cursor CLI. The prompt goes on stdin; only the repo's own Claude Code settings load, and no MCP server. Follow-ups (`--followups`) and the local worker take it too: `mushi worker install --agent claude` stores `"agent": "claude"` in `worker.json`, and its lanes run Claude Code for fixes, conflicts and audits. When the agent's plan is out of usage or signed out, `mushi work` stops the batch and the worker holds every lane for 30 minutes; the run is closed as a machine failure, so the report gets no 7-day cooldown. The agent's git also gets an empty credential-helper list, so Git for Windows' credential manager cannot hand it a stored GitHub login.

### Patch Changes

- 7f3dd9a: `mushi init` now marks its test report as coming from the setup wizard, so it no longer counts as your app's first real report from a user.

## 0.35.7

### Patch Changes

- d7784c9: Remove a personal name and address from two source comments in the local worker. No behaviour change.

## 0.35.6

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.

## 0.35.5

### Patch Changes

- dd883e9: `mushi work` now tells the agent to run the unit tests and a typecheck for what it changed before it finishes, and leaves full suites to the release train.

## 0.35.4

### Patch Changes

- 3cd9426: The local worker now backs off when its runs keep failing on the machine or the agent account (a spent Cursor plan, a model the plan lacks): the first failure still retries at once, then the lane waits 1, 2, 4 … 30 minutes before it claims again, instead of claiming and failing every few seconds.

## 0.35.3

### Patch Changes

- d7d0431: - **`mushi work --daemon` rides out a server blip**: a single 401 on its key no longer stops the worker for good. It stops when the key is refused on 3 heartbeats in a row, or at once on an explicit revoke (a 403 naming a revoke or a missing scope). On 2026-10-30 a one-second server error was read as "key revoked", and the worker stayed offline for 11 hours because its service does not restart after exit code 2.
- d7d0431: - **`mushi work` no longer loops on a half-made worktree**: a run killed inside `git worktree add` left git's record locked as "initializing" with no folder, and every later run of that report failed with "already used by worktree" within seconds. The worker now unlocks and prunes that record (the path is its own cache) before it adds the worktree again.

## 0.35.2

### Patch Changes

- 8e950fb: - **`mushi runner placement preview|request` takes CI_PROFILE and a time box**: `--variable CI_PROFILE --value economy|thorough` asks to switch a repo's checks on fix pull requests (only where a workflow reads `vars.CI_PROFILE`), and `--revert-after <hours>` (1-168) makes a move to GitHub-hosted runners switch back on its own when the time is up.

## 0.35.1

### Patch Changes

- 6a24a35: - **`mushi connect` uses your saved key**: when you pass no key, it uses the one `npx mushi-mushi` or `mushi login` already saved, so the command the setup wizard prints works as it is. The wizard's last checklist names the console tab by its current label, "Test it".
- 545f106: - **`mushi doctor` shows the app's Health check**: it reads the server's Health check (setup gaps, SDK health, the report button) and prints each problem once as a warning, with how many items wait on it and its fix. It does not change whether `mushi doctor` passes. A check the server could not read shows as not checked. Older servers without the route are skipped.

## 0.35.0

### Minor Changes

- e421853: `mushi runner fix --repo <owner/repo> --workflow <path> --kind <kind>` opens a draft pull request that applies one CI cost fix to a workflow: cancel superseded runs, skip drafts, run a schedule weekly, or skip docs-only changes. `mushi runner fix-status` shows the fix and, after the merge, the billed minutes a day it saved.
- 2de87bf: `mushi runner fix --all` previews every CI cost fix Mushi can open across your apps, grouped per repo with the estimated saving. `--all --apply` opens one draft pull request per repo, and `mushi runner fix-status --bundle <id>` shows each repo's pull request and any refused fix.
- 0c93c23: The local worker can switch its Cursor account when you ask from the console (Pipeline → Workers → Switch account). It stops taking new work, lets the runs in progress finish, signs the Cursor CLI out, starts `cursor-agent login` without a browser and sends the approve link to the console, where only you see it; after you approve it on cursor.com it checks which account it is and reports signed in, wrong account, expired or failed. The account you name in the console replaces `cursorAccount` from `worker.json`. No key or password reaches the machine, and the link never appears in a log line.
- c7ee4d6: Add `mushi work --daemon`: a local worker that fixes reports with the Cursor CLI on your machine while the console steers it (Pipeline → Workers). Every minute it sends a heartbeat, reads each lane's model, mode, concurrency, pause, drain and stop date from Mushi, checks the machine's guards (free memory, the GitHub API quota, the Cursor sign-in, one agent cap), and claims reports through a server lease, so no cloud agent works on the same report. A failure of the machine is reported apart from a failure of the code and never counts against the report. Add `mushi worker install` (writes the lanes file, imports lane-v4's `lanes.conf`, stores a `worker:run` key and writes a systemd user unit or a Windows scheduled task, after showing all of it), `mushi worker status` and `mushi worker revoke`. `mushi work` now closes a run that failed on the machine with `mushi work infra:`, which starts no 7-day cooldown. `mushi reports file --lane <id>` also puts the filed report at the end of one of your lanes. `mushi worker install --stop-at <time>` gives every lane a stop date, and `--cursor-account <email>` makes the worker wait unless the Cursor CLI is signed in as that account.
- 2de87bf: Add `mushi repo cleanup show|request|restore`: see which branches and fix pull requests Mushi opened can go (a branch whose pull request merged or closed and that still points at its last commit; a fix PR replaced by a newer one, held by the Opus review, or without new commits for 14 days), each with its reason and commit, and ask for a clean-up or for deleted branches to come back. Nothing changes on GitHub until a team owner or admin approves the exact list in the console (Repo → Clean up), where Mushi checks every item again before it deletes or closes anything.
- e421853: Add `mushi runner bill`: what GitHub actually charged for Actions this month, per repo, read from GitHub's billing API with your own `gh` login (or `GITHUB_TOKEN`). `--month 2026-09` reads another month, `--owner` another account or organization, and `--push` uploads the month so the console's CI page shows the real bill when the project's token cannot read billing. The token stays on your machine, and Copilot usage is left out.
- 0c93c23: `mushi work --daemon` runs the first-time user test the console queues (Run now on the First-time user test page). Any lane of the app takes it before its own work, so a worker you already run needs no new lane. It starts `mushi-ux fresh-eyes` with Node, never a shell, and passes the start page, goal and any test accounts on stdin, never in arguments. The heartbeat says the worker runs these tests, and a lane asks for work within a minute when one waits.
- 2de87bf: `mushi work --daemon` runs three more lane modes, chosen on Pipeline → Workers:

  - **Resolve merge conflicts** (`conflicts`): takes a merge-queue PR of the lane's own repository that waits for a conflict agent. It merges the base branch into the commit Mushi saw, and lets the agent change only the conflicted files. It refuses the result when a conflict marker is left or any other file changed. Then it commits with your hooks and pushes the merge commit, fast-forward only.
  - **Audit the code, screen by screen** (`audit`): a model proposes bugs in read-only mode. Each comes with the line, the code there and a check (a pattern, or one of the repo's lint, typecheck, test or check scripts). The machine runs the check itself, an optional second model may only veto, and only reproduced findings are filed.
  - **Run skill runs** (`skill`): runs only the rounds of skill runs started on /credits with this lane.

  The heartbeat now names each lane's repository (`owner/name` from its origin remote), never its path. `lanes.conf` imports the new modes, and `mushi worker status` shows each lane's mode. A command whose child process keeps the output open no longer hangs the worker: it answers 30 seconds after the command exits.

- 0c93c23: The local worker now tells the console why it is not working. Each heartbeat carries every run's stage (getting ready, the coding agent, the repo's commit hook, its pre-push hook, opening the PR), how long it has been there, its model and its last few log lines, which lane holds each agent space, the Cursor account check and the `gh` sign-in as they really answered, and the machine's load. Lines are cleaned before they leave the machine: no keys, tokens or paths, e-mail addresses masked. `mushi worker status` lists the same problems the console shows, worst first, with what to do, and exits 2 while one needs you. A run stopped from the console commits and pushes nothing more. A machine with `gh` signed out, or a lane whose clone is not a git clone, now starts and says so instead of exiting, and the Cursor check runs in the background so a slow one never holds the heartbeat.

### Patch Changes

- 0c93c23: `mushi init` now ends the env step by naming the variables your deployed site needs (never their values), the file that holds them, where to add them on Vercel and Netlify, and that a `NEXT_PUBLIC_` / `VITE_` variable only reaches the site after a redeploy. Lovable and Bolt users are pointed to the script-tag page instead.

  `mushi funnel daily` prints Mushi's own daily scorecard for operators: landing page views, signups and activated organizations per day and by `?src=`.

- 0c93c23: `mushi usage` and `mushi billing` name your plan the way the console and pricing page do: Free, Builder, Studio or Enterprise, instead of the plan id (`indie`, `pro`).
- c7ee4d6: `mushi runner bill` now tells you how to fix a refused personal bill: the token `gh auth login` makes is a classic token, which reads billing only with the `user` scope, so run `gh auth refresh -s user` once. The help text says the same.
- 346cc0e: `mushi ux` runs `@mushi-mushi/ux` 0.3, so `mushi ux audit`, `explore` and the new `fresh-eyes` work through it. `--file` and `--mint-account` pass your login to the run, like `--sync`.
- 0c93c23: `mushi work` and the local worker no longer hang on a repo's git hooks: `git commit` and `git push` stop after 25 minutes (other git commands after 10) with a message that names the hook, and the report is retried. A command stopped for running too long now ends everything it started (a hook's type check or lint), not just itself.
- 0c93c23: The local worker runs a failed pre-push hook once more on the same commit before giving up, so a test that timed out while several agents shared the machine no longer throws a good fix away. When a hook does refuse the change, the run's detail names the steps that failed and their own error lines (for example `test: FAIL lib/queries.test.ts …`) instead of the end of the hook's summary.

## 0.34.1

### Patch Changes

- 271abb8: The npm pages link to each package's docs page, and their commands, flags and rule names match the current release. The eslint plugin and inventory packages describe what you get instead of internal pipeline names.
- 15ba9ce: `mushi work` writes commit messages that commitlint's config-conventional accepts: body lines are wrapped at 100 characters and never start like a footer (`token:`), so a long agent summary no longer fails a repo's commit hook and loses the follow-up.
- 15ba9ce: `mushi work` no longer stops with "The Cursor CLI is not signed in" when `cursor-agent status` is only slow or unclear, as happened with several `mushi work` lanes on one machine. The sign-in check now waits up to 90 s, asks a second time when the first answer is not "signed in", and stops only on a clear "not logged in". A timeout or unclear answer prints a warning and the run continues. A missing `cursor-agent` now says it is not installed instead of "not signed in".

## 0.34.0

### Minor Changes

- 863ccf9: `mushi work` registers each run in Mushi when the local agent starts and marks it running, so the console's Fixes page counts it in flight for the whole run, not only after the agent finishes. Every way a run ends closes that record exactly once. Ctrl-C or SIGTERM (for example `systemctl stop`) ends the agent, closes the record as "mushi work stopped by …" within a few seconds and never commits or pushes a half-done change; a stopped or reaped run starts no 7-day retry cooldown. CLI commands can now register cleanups that run on SIGINT/SIGTERM before the process exits (8 s budget; a second signal exits at once).
- 60c5359: Add `mushi work`: fix reports with the Cursor CLI on your own machine. The agent only edits a worktree; the command commits, pushes and opens the draft pull request with your own git and gh, registers the fix in Mushi and queues the Opus review.

### Patch Changes

- af68d85: `list_gate_findings` and `mushi audit findings --gate` accept `portfolio_radar_vulns`: known holes in your dependencies and runtime, matched by exact version against OSV.dev (ADR 0038). `get_radar` and `mushi radar show` list the two new rules, `known_vulnerable_dependency` and `runtime_end_of_life`.
- 863ccf9: The `reason` of `transition_status` and the `note` of `reopen_report` and `mushi reports triage/resolve/reopen/dismiss --note` are kept as a team note on the report (the console's internal Triage note, never sent to the reporter). They were dropped before.
- 7314cc5: `mushi work` keeps the commit subject (the PR title, MUSHI suffix included) within 72 characters, so repos whose commitlint enforces `subject-max-length` / `header-max-length` accept the commit instead of losing the agent's change.
- 972ac1f: `mushi work` skips a report for 7 days after its local run ended without a pull request (`--report` still runs it), says "timed out after 30 min" instead of "exited 143", and tells the agent to fix the first of several named pages completely rather than run out of time on all of them.
- 3d73196: `mushi work --followups` fixes the Opus "fix first" findings on pull requests `mushi work` opened. Mushi checks the round and sends only the findings that pass its safety screen. The local agent fixes them on the PR's branch, `mushi work` pushes, and Opus reviews the new commit. Each PR gets at most 2 rounds, as cloud-agent PRs do.
- 2939281: `mushi work` tries the worktree install twice, and when a commit hook fails only because a package is not installed (`ERR_MODULE_NOT_FOUND`), it installs and commits again instead of losing the agent's change.
- 11bca54: `mushi work` installs the worktree's dependencies from its lockfile (pnpm, npm or yarn) before the agent starts. The agent can then run the project's tests, and commit hooks that import a package no longer fail with ERR_MODULE_NOT_FOUND. A failed install is logged and the run goes on.
- 3d73196: `mushi work` keeps going when one report fails. If a commit hook, push or `gh pr create` fails after the agent made a change, the change is kept in its worktree, the fix is marked failed with the reason, and the error shows the end of the command's output, where the failure is. The command still exits 1 when any report failed.
- be9fb01: `mushi work` redoes a report whose earlier pull request was closed without merging: it works on the next free branch name (`…-2`) instead of skipping the report because the old branch is still on origin. An open or merged pull request still skips it.
- f10339f: `mushi work` removes a worktree folder an earlier run left behind even when git no longer lists it as a worktree (a killed run), instead of failing `git worktree add` on that report every run.
- 2939281: `mushi work` stops when the reports it is given belong to another app than `--project`. An API key bound to one app answers with that app's reports whatever `--project` says, so the agent would have "fixed" them in the wrong repo. The error names both apps and the `mushi login --project-id` command to run.

## 0.33.0

### Minor Changes

- 6c0155f: New `mushi runner` commands (ADR 0033): see where your tests run and why a fix waits to land.

  - `mushi runner status` shows your machines, runners (online, busy, offline, memory, out-of-memory kills), how long jobs wait and run, how many failures were the test machine and how many were code, and what to do first.
  - `mushi runner heartbeat` sends this machine's memory, swap, load and runner services every 2 minutes (`--once` for a timer, `--dry-run` to see the JSON). The machine id is hashed; no file contents, environment values or process arguments are sent.
  - `mushi runner hooks install --dir <runner>` adds GitHub job hooks that report each job's memory peak and out-of-memory kills. They always exit 0 and never fail a job.
  - `mushi runner add --repo owner/name` sets this machine up as a GitHub Actions runner with safe defaults: private repos only, one job per runner, a dedicated non-admin user, a memory cap, its own label, a checked download, and optional `--block-lan` and `--wsl-isolate`. `--dry-run` prints the whole plan.
  - `mushi runner key` creates a runner key (scope `runner:write`) and saves it without printing it. The heartbeat and the job hooks only ever use a runner key: a CI job can read the hook's key file, and if it steals a runner key all it can do is send fake numbers. Your CLI key never goes on a runner. `hooks install` and `add` create one for you unless `MUSHI_RUNNER_KEY` is set.
  - `mushi runner audit` lists the self-hosted runners on your repos and flags ones Mushi did not set up, any named like the Shai-Hulud backdoor, weak fork approval and `pull_request_target` workflows.

- 897e79d: `mushi runner compare` shows what your CI costs and how fast it runs, per repo: GitHub-hosted versus your own machines, included minutes per GitHub account, speed factors, what-ifs and advice (ADR 0037). Read-only; money is always marked as an estimate. On WSL2, `mushi runner heartbeat` now also sends a hash of the VM's boot id so distros on one PC count as one machine for electricity.
- b9c7667: `mushi runner placement show|preview|request|revert` (ADR 0037): see where each repo's CI runs and which runner variables its workflows read, dry-run a change (what moves, what stays and why, the target runners, cost, your CI policy's verdict), and ask for it. Nothing changes until a team owner or admin approves and runs it in the console.
- 51407d0: Verified merge from the terminal (ADR 0035): an agent's fix merges on its own only with proof.

  - `mushi fixes verify <fixId>` shows the gates for the fix PR's current head, each as a mark, a word, a label and what to do: Opus review, CI, a test that fails without the fix and passes with it, no tests weakened, a small change, and a second review. It also shows whether Mushi merged it and any regression after the merge, with the revert PR. `--rerun` re-checks the gates first; `--json` prints the payload.
  - `mushi verify workflow` prints the `mushi-verify` GitHub workflow filled in with your project's runner labels and test command, or writes it with `--out .github/workflows/mushi-verify.yml`.

- 9a492e4: File a report by hand. `mushi reports file --title --description [--severity] [--component] [--project]` and the new MCP write tool `file_report` add a free-form report to an app's queue, for a bug you found yourself or a backlog item you want an agent to fix. The report goes through the same triage as a user report, so it gets a diagnosis and can then be sent to `mushi fix` or `dispatch_fix`. Severity and component are hints that triage may refine. It needs a key with the `mcp:write` scope; each app takes at most 30 filed reports an hour, and viewers cannot file.

  `mushi design dispatch-findings [--max-files N]` sends the latest design scan's findings to an agent, one report per file and a few files per call, skipping token-definition files (the console's "Send findings to agent").

### Patch Changes

- 148ba7f: `mushi project create` still writes the same `.env.local`, `.cursor/mcp.json`, and saved CLI config. Those writes now go through one helper so the unit tests can check the merge.
- 32daae2: AI keys can now be used by all your apps: a key added in the console defaults to "All my apps" and serves every app in every organization you own, after each app's own key and its organization's key. `list_byok_keys` and `mushi keys list` show each key's scope (project, organization or universal). `add_byok_key` and `mushi keys add` still add a key to one app; organization and all-apps keys are added in the console.

## 0.32.0

### Minor Changes

- 238acef: Every pull request a cloud coding agent opens as a fix now gets an independent review by Claude Opus 5.5 on your own Anthropic key: merge, fix first or hold, with findings, removed behaviour and decisions that need you. A "hold" stops every Mushi merge path (the console, `merge_fix`, `mushi fixes merge`) until a project member overrides it in the console with a reason; the CLI and MCP cannot override. Mushi merges only the commit it reviewed. `get_fix_timeline` returns the review, `merge_fix` reports it, and the CLI adds `mushi fixes review <fixId> [--show]`.

## 0.31.0

### Minor Changes

- f80c828: Spend down expiring Cursor credits on open bugs. A Cursor key can be given the date its credits expire, a model and a number of fixes per day; from a chosen number of days before that date, Mushi sends the best open reports of the apps that key already pays for to Cursor on its own, inside each app's auto-fix limits, and every fix opens a draft pull request. New MCP tools `get_spend_down_status` and `set_byok_spend_down`, and the CLI command `mushi keys spend-down`.

## 0.30.6

### Patch Changes

- f220653: Internal cleanup with no change to what these packages export or do. Helpers that only the package's own tests called were removed together with those tests (`withAbort`, `formatError` and `formatUpgradeHint` in the CLI, `shouldWrap` in the MCP server), and helpers exported only for tests now carry an `@internal` doc tag. In React Native, one module-internal constant is now exported on its declaration instead of from a trailing export list. None of these is reachable from a package entry point.

## 0.30.5

### Patch Changes

- 5ad0452: The CLI now really stores and reads your API key in the OS keychain (macOS Keychain, Windows Credential Manager, libsecret). It loaded the keychain module with a bare `require`, which does not exist in the CLI's ES module build, so the keychain was silently skipped and keys lived only in the config file.

  With the keychain on, `mushi keys rotate` and `mushi config apiKey <key>` now update the keychain entry as well as the file, so a rotated (and revoked) key can no longer win over the new one. `MUSHI_NO_KEYCHAIN=1` now turns off every keychain read and write, not just the status check. Your next `mushi login` copies the key into the keychain; the file copy stays as a fallback.

- 5ad0452: Internal cleanup with no change to what these packages export or do. Helpers and types that nothing imported, including the package's own tests, are now private to their module or removed. None of them was reachable from a package entry point.

## 0.30.4

### Patch Changes

- 8378a94: - `mushi project create` no longer overwrites `.env.local` when the existing file can't be read (permissions, I/O errors); it now stops with the error and leaves your other variables untouched.
  - `mushi doctor --host-app` now recognises hash route templates written as `'/#/…'` and stops warning that none are configured.
  - `mushi nudge --max` now rejects a fractional value instead of writing it into the generated snippet.
  - A trailing slash on `MUSHI_API_ENDPOINT` no longer produces double-slash API URLs that miss their routes.
  - A blank `MUSHI_API_ENDPOINT` no longer sends `mushi project create` and `mushi init` to Mushi Cloud; they fall through to the endpoint saved with `mushi config endpoint`.
- 0829cc6: `mushi setup --ide claude` / `--ide cursor` no longer writes a hosted MCP entry that Claude Code cannot sign in to. For Mushi Cloud it writes `https://kensaur.us/mushi-mushi/hosted-mcp/` instead of the raw `…supabase.co/functions/v1/mcp` URL, where sign-in failed with "Dynamic Client Registration rejected (HTTP 404): {"error":"requested path is invalid"}". A self-hosted Claude Code entry names the function's OAuth metadata through Claude Code's `oauth.authServerMetadataUrl`.
  `mushi doctor` flags an existing key-less Claude Code entry on a `supabase.co` URL and says how to fix it.

## 0.30.3

### Patch Changes

- b1bcc44: `mushi selfhost up` now runs the Supabase CLI without a shell, so each flag value (including the keys you pass) reaches it as one argument and is never interpreted by the shell. A failed step now reports the CLI's own error output instead of a message that embedded the full command line.

## 0.30.2

### Patch Changes

- eccb0ea: The stdio MCP server now checks what its API key may do when it starts. With an SDK key (report:write), which can send bug reports but not read them, it serves setup mode and says how to mint an MCP key, instead of listing tools that all answer INSUFFICIENT_SCOPE. A read-only key (mcp:read) no longer lists the write tools. `MUSHI_SCOPES` still sets the upper bound, and if the check fails (offline, older server) nothing changes. `mushi whoami` prints the key's scopes and warns when it is an SDK key.

## 0.30.1

### Patch Changes

- 3417560: `mushi skills sync` says a long sync is still running in the background instead of reporting "0 synced".

## 0.30.0

### Minor Changes

- 2b66be6: New `@mushi-mushi/ux` (`mushi-ux`, or `mushi ux` through the CLI): maps every page, tab and dialog of a running app, runs your coding agent (Claude Code, Cursor, Codex) on one screen at a time in a separate git worktree, keeps an edit only when accessibility, layout and console measurements do not get worse, flags screens a shared change moved, and shows it all in a local dashboard. Exploring the app never sends a write request. `--agent cursor-cloud` runs each edit in a Cursor Cloud agent, and the public `ux-loop` GitHub Action plus the `mushi-ux.yml` workflow template run the pass on your repo's CI and open one draft PR. `--sync` mirrors runs to the console's UX runs page; `mushi ux-runs` and `mushi portfolio groups` read them and group projects from the terminal. `mushi-ux ui` opens a local studio: pick the agent, a model from your own account's live list (Cursor, Cursor Cloud, Anthropic, OpenAI), a skill by name from kensaurus/skills, the pages and the ref to branch from, then watch the phase, progress and every attempt's screenshot. `--sync` refuses to mirror a run to a project other than the one the app reports to. A run first checks, in about a minute, that the agent can read a file, and names the fix when it cannot (signed out; a Claude Code hook blocking the Cursor CLI under Git Bash). Screenshots and checks skip dev overlays, build stamps, screen-reader-only links and anything passed with `--ignore` or marked `data-mushi-ux-ignore`. The studio and the console show the agent's live steps, the files changed so far, the time used out of the time box, and a warning when a run stops checking in. Agent output stays local: the console gets only the files each attempt read and edited. Page names drop the site name the titles share. Every run can be resumed with only its id (studio **Resume**, or `mushi-ux run --resume <runId>`): its settings and skill are saved when it starts, the branch returns to its last kept commit, a half-finished attempt or install runs again, and a run still checking in elsewhere is never resumed twice. Layout shift counts against an edit only past the 0.1 "good" threshold, and a rollback names what got worse ("tap targets under 24 px 0 → 2"). The agent's brief lists the files that render the screen (Next.js page, layout and co-located components) and asks for a first edit within a third of the time box; an attempt that runs out of time gets one more try with that note, and a screen whose agent never finishes shows as "Not finished", not "No change needed". Console messages from the framework's own dev tooling (React's key warning from Next's `OuterLayoutRouter`, Fast Refresh) are no longer reported as the app's problems, and the agent is told to stay out of `node_modules`. Captures wait for skeleton placeholders (by class or by a running skeleton/shimmer animation), and a screen is flagged as moved by another change only when a second screenshot confirms it. When an edit's only new problem is layout shift past 0.1, the screen is shot once more and the steadier reading counts, so a hot-reload blip does not roll back a good edit. New small-steps mode (`--steps`, on by default in the studio): the agent plans each screen as 2–5 small, separate improvements without editing, then makes one per attempt; each step is measured, committed or rolled back on its own (a step over 6 files is rolled back as too big), and the studio shows the plan as a checklist. When an agent that can resume its session (Cursor) runs out of time with nothing to show, the loop continues that same session once with "time is up, write it now" (2 minutes for a plan, 3 for an edit), keeping everything it read. The console's UX runs page shows each screen's plan as a checklist ("Plan: 2 of 4 steps kept"), names attempts by their step, counts kept edits rather than improved screens, folds repeated searches in the agent's step list, puts the plan beside the phone screenshot on wide screens (attempts stay full width below), offers "File as bug" only for screens with something wrong, and lists the start-a-run form after the results. A long plan step is shortened at a word, never inside a `code` span, and file names in a step show as code. The studio launcher asks four questions in order (what to improve: the whole app or pages you pick, and a skill; who does the work: agent, model, and the account and plan it spends, with published token prices and a link to the usage page, since no agent reports remaining credit; how much: a worst-case time; your app: the dev command, with the one that last mapped screens in this repo first). The skill list comes from the skill folders, so a skill the repo index misses can still be picked. A run whose mapping finds no screen fails and says why ("every page returned HTTP 500, so the app's dev server is failing", with the dev server's first error) instead of finishing as done, and the studio shows each mapping line as it happens. A page that changes while it is read (a client-side redirect) is skipped instead of failing the run, and redirect chains and page loads are capped. Each capture now runs in a fresh browser context seeded with the session's starting storage, so app state one screen writes no longer changes how another screen renders (it caused false "moved by another change" flags). Runs are faster: each step resumes the planning session instead of re-reading the files, regression re-shoots run once per screen, phone and desktop captures run side by side, and named pages are compiled together before mapping. An optional checker (`--checker claude-opus-5-5`, through Claude Code or the Anthropic API) reviews each kept step from crops of the changed area, twice in swapped order, and rolls it back only when both reviews prefer the original (ADR 0021); a change with nothing visible is kept and flagged for review. Skills come from the `@kensaurus/skills` npm package by default and several can be chained (`--skill a,b`); the studio suggests the next skill from each skill's Related list. The studio compares each attempt with the screen it started from in three views (Changes: zoomed crops of each changed area; Side by side; Slider), and the console opens on Side by side.

### Patch Changes

- 2b66be6: `mushi audit` now lists which inventory gates (crawl, status claims, API contract, orphan endpoints, unknown calls) the audit started again, and for each gate it did not re-run, why: it ran in the last day, there is no current inventory, no crawlable URL, the plan does not include it, or a rate limit.
- 2b66be6: `mushi login` (and other commands that open the browser) no longer stop silently with exit code 0 right after the banner on Windows. The CLI waited for the browser opener to exit while letting Node forget it, so Node ended the process before the sign-in URL was shown; it now continues as soon as the opener starts.
- 6f389a3: `add_byok_key` and `mushi keys add --provider` accept `openrouter`: OpenRouter keys are their own BYOK provider instead of an OpenAI key with an openrouter.ai base URL.

## 0.29.2

### Patch Changes

- 56ec263: `add_byok_key` and `mushi keys add --provider` accept `supabase`: a scoped, read-only Supabase access token (`sbp_…`) for the project's linked Supabase project. The server checks it with a read-only query against `supabase_project_ref`, so set the ref first (console Settings → General → Supabase project). `mushi audit` and `run_fullstack_audit` now name the real console paths for both steps.

## 0.29.1

### Patch Changes

- 90d0603: `mushi fix <reportId> --repo <repoId|owner/name>` sends the fix to one of the project's linked repos instead of the primary one, for example the backend repo of a project whose frontend is primary. A GitHub `owner/name` is looked up among the project's linked repos (needs a project id); a name that is not linked is refused before anything is dispatched, with the linked repos listed.
- 90d0603: `mushi recipe init` now reads the whole repo. It lists the files git tracks, as `mushi recipe check` does, instead of stopping after the first 5,000, so token files and Supabase migrations deep in a large repo are found. The design scan covers the workspaces in `package.json` or `pnpm-workspace.yaml` and, for an app at the repo root, folders such as `app/`, `components/` and `lib/`; any folder with an `ARCHIVED.md` is skipped. A token file that a script generates is marked `role: "export"`, with the script that writes it as its `generator`, and is left out of `change.allowPaths`. A workflow that uploads to a store, deploys a site or edge functions, ships an OTA bundle or publishes a package is tagged `deploy` whatever its name. `.env.local.example`, `.env.sample` and `.env.template` count as the env template, as well as `.env.example`.

## 0.29.0

### Minor Changes

- 5ad0800: Bring the console's newer pages to the terminal.

  - `mushi portfolio show|findings|resources`: every app in your team on one screen, the problems repeated across them, and the domains, accounts and buckets they share.
  - `mushi audit findings` and `mushi audit explain <id>`: each gate finding with file and line, and why one fired and how to fix it. `--gate` passes any gate name to the server, so a new server-side gate works before a CLI release. Plain `mushi audit` still runs the summary audit, now prints the server's error message whatever its shape, and ends by pointing at `mushi audit findings`.
  - `mushi repo digest`: one token-budgeted text of the connected repo for an LLM, optionally starting from a report's files. `mushi repo diagram show|generate|publish|unpublish` manages the architecture diagram; publishing shows the preview first and needs `--yes`.
  - `mushi connectors list|status|actions`: the team's connectors with their status and last error, and the actions requested on them. This is read-only; connectors are still added in the console.
  - `mushi funnel show|set|growth`: one funnel across every app, and the operator growth funnel.
  - `mushi code-health show|stats`: oversized files and bundle size from your CI.
  - `mushi releases list|stats|show|draft|edit|delete|publish|calendar`: release notes that credit reporters. `publish` messages them, so it needs `--yes`.
  - `mushi sentry import`: pull Sentry issues that are already open into the queue, by id or by search, with paging.
  - `mushi outbox list|edit|release|discard`: reporter updates held for review. Release and discard need `--yes`.
  - `mushi budgets show|autofix`: the monthly AI budget, the auto-fix caps, the plan spend cap and the auto-fix switch in one view.

  Team-wide commands need an account-level key. When you belong to several organizations, the error lists them with the `--org` value to pass. Slow routes (diagram, release draft, Sentry import, digest) now get a longer timeout. Older routes that answered a bare error string now print that message instead of `undefined`.

- 5ad0800: Add `mushi radar scan` and `mushi radar show`. `scan` finds storage rows deleted with SQL (the files stay in the bucket and keep billing) and, with `--push`, sends Mushi the build settings it checks against the current Google Play and App Store rules. Run it as one extra step in your existing CI job; Mushi never clones your repo. `show` lists every hole check for the project and what it found; a check that never ran says so and is never shown as passing.

  Add `mushi recipe init`, `mushi recipe check [--push]` and `mushi recipe show`. `init` writes a starter `mushi.recipe.json` from what the repo shows. `check` validates it and its token files and lists colours that match no design token; `--push` sends the recipe to Mushi from your existing CI job, for repos Mushi has no token for. A rejected push fails the step.

  Add `mushi store pull`. It copies the live App Store and Google Play listings into the repo in fastlane's metadata layout, once, using your own store keys on your machine. Nothing is sent to Mushi, and Mushi never holds a key that can publish. After that the listing is changed in a pull request and your own CI publishes it.

- 5ad0800: `mushi recipe check` now runs Mushi's own design deviance rules (`off_token_color`, `off_token_font`, `off_scale_spacing`, `off_scale_radius`, `contrast_below_aa`, `raw_interactive_element`) over your tracked files and prints the same findings and 0–100 score the console shows. Add `--max-score <n>` to fail the step above a fixed score. With `--push`, Mushi scores the scan itself and the step fails when the project has turned on "fail the CI check" and the score is above its threshold, or when that check is on and Mushi could not store the scan.

### Patch Changes

- 5ad0800: `mushi recipe init` reads monorepos properly: it ignores token files in tests, fixtures and examples, scans `apps/*/src` and `packages/*/src`, finds a nested `supabase/migrations`, takes the default branch from `origin/HEAD` instead of assuming `main`, and tags deploy, publish and release workflows as `deploy`.

## 0.28.0

### Minor Changes

- f5e94ce: `mushi status` prints an `Activation:` line with the project's phase (ingest, dispatch or loop) and the date of its first report, read from `GET /v1/admin/activation`. Keys without the `mcp:read` scope get a hint to run `mushi login --upgrade-scope` instead of a failed status command.

  This release also ships `mushi upgrade --check` (exit 0 when current, 1 when outdated, 2 when the registry is unreachable), which merged after 0.27.1 and has not been on npm until now. The package's root export now declares its (empty) types, so TypeScript no longer reports missing declarations for `@mushi-mushi/cli`.

### Patch Changes

- f5e94ce: The CLI runs on the Node it claims. Its `commander` dependency had moved to 15, which requires Node ≥22.12, while the CLI (and every Mushi SDK) supports Node ≥20.19 — so `npm install -g mushi-mushi` on Node 20 warned, and with `engine-strict` it failed. Pinned back to commander 14, which supports Node ≥20.
- f5e94ce: npm metadata. Each entry package's description is now a short role followed by one shared pitch — "The bug mediator for AI-built apps: plain-English diagnosis + a ready fix, in your editor." — so the `mushi-mushi` card no longer stops mid-word at npm's 255-character cut. The author link points at the maintainer's GitHub account (the Bluesky handle it used to name was never registered), the Node floor is `>=20.19.0` everywhere to match `@mushi-mushi/core`, and the `sentry-alternative` keyword is gone (Mushi runs alongside Sentry). The `funding` field is gone too, because it pointed at a GitHub Sponsors page that is not enabled. `@mushi-mushi/react-native` no longer packs its 60 KB CHANGELOG.
- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.

## 0.27.1

### Patch Changes

- 0400cdc: Validate BYOK credentials before activation, expose pooled and legacy key health consistently, and add MCP lifecycle actions for testing, reactivating, and removing keys.

## 0.27.0

### Minor Changes

- b858f5d: CLI DX uplift (Phase 4):

  - **`mushi upgrade --self`** — upgrade the globally-installed CLI itself (detects npm/pnpm/yarn/bun install method, semver-guarded, registry cooldown).
  - **Multi-profile credentials** — `mushi profile list|current|use`, plus a global `--profile <name>` flag and `MUSHI_PROFILE` env var. Legacy single-profile config files keep the flat format until the first profile-scoped write, then upgrade transparently (all profiles preserved).
  - **Global `-o, --output <text|json>`** — uniform machine-readable output across commands (wired into `reports list`, `keys list`, `profile list`; per-command `--json` still works).
  - **Shell-completion install docs** (`docs/SHELL_COMPLETION.md`) and a **composite GitHub Action** (`action.yml`) wrapping `mushi sourcemaps upload`.

- 76ec932: **SDK: PII scrubbing, XHR capture, hash-router inventory, and Node middleware hardening**

  ### @mushi-mushi/core
  - New `scrubUrl(url, options?)` export: scrubs sensitive query-param keys (`token`, `password`, `api_key`, `secret`, `auth`, `session`, `email`, `phone`, `ssn`, JWT-shaped values under innocent keys) to `[Scrubbed]`, decodes percent-encoding before matching, handles hash-router query fragments (`#/path?query`), and never throws on malformed input.
  - New `scrubPii(text)` export: redacts emails → `[REDACTED_EMAIL]`, phones → `[REDACTED_PHONE]`, JWT-shaped tokens (three dot-separated `eyJ…` segments) → `[REDACTED_JWT]`, SSNs → `[REDACTED_SSN]`, and CC-shaped strings → `[REDACTED_CC]`.

  ### @mushi-mushi/web
  - **Global XHR capture**: `init()` now patches both `XMLHttpRequest` and `window.fetch`. Every network request — including legacy jQuery/axios XHR calls — is captured as a `MushiNetworkEntry` and appears in the Network breadcrumbs tab. `destroy()` removes the patches; if another APM tool (Sentry, Datadog) has since wrapped the same globals the SDK detects the unsafe state and leaves the native references alone.
  - Network entries include `captureMethod: 'fetch' | 'xhr'` and an optional `correlationId` linking to synchronous console errors captured during the same request. URLs are PII-scrubbed at capture time (before truncation).
  - **Hash-router inventory**: `discovery` now subscribes to `hashchange` and stores `'/#' + hashPath` entries so hash-routed SPAs appear in Inventory. `routeTemplates` authored with or without the `/#` prefix are both matched. Hash query params (`#/path?key=value`) are stripped before template matching; param _keys_ (never values) are still collected for filter metadata.
  - Timeline route/href fields are now passed through `scrubUrl` before storage.
  - `beforeSend` hook 2s timeout now applies per-report (not globally).

  ### @mushi-mushi/node
  - `captureReport` scrubs `description`, `environment.url`, `error.message`, and `error.stack` before the payload leaves the process.
  - `mushiExpressErrorHandler` scrubs `req.originalUrl` with `scrubUrl` before embedding it in the report description.
  - `mushiTraceMiddleware` scrubs the request URL for span names and `http.url` trace attributes.
  - `mushiExpressErrorHandler` and `ExpressMiddlewareOptions` are now exported from the main entry point (`@mushi-mushi/node`).

  ### @mushi-mushi/cli
  - `mushi doctor --host-app` (Check 7b) detects `HashRouter`/`createHashRouter`/`location.hash`/`hashchange` in host source files and warns when `/#/`-prefixed `routeTemplates` are missing from the Mushi init call. Advisory-only; runs under `--full` mode.

### Patch Changes

- b858f5d: Performance: cache Windows ACL tightening — `whoami` result and already-tightened file paths are now memoised per process. Previously every `saveConfig` call ran `whoami` + `icacls` (≈500ms each on Windows), causing multi-profile test suites and repeated CLI invocations to hit timeouts. Single-profile users see no change (ACLs still applied on first save).
- b858f5d: Phase 3 / Phase 5 non-deploy completion (production-readiness uplift, Jul 2026):

  **`@mushi-mushi/node` — test uplift (Phase 3 DX/TEST)**
  - `unhandled.test.ts` (6 tests) — verifies `attachUnhandledHook` fires `captureReport` on `unhandledRejection` and `uncaughtException`, coerces non-Error reasons, respects `swallowCrashes`, uses custom `component` label, and teardown removes both process listeners.
  - `otel.test.ts` (12 tests) — verifies `createOtelSpanProcessor` active path: ERROR span → `captureException`, traceparent inclusion, span-name fallback, non-error skip when `errorsOnly=true`, OTLP fetch POST shape, OTLP env-var headers, OTLP object-headers, shutdown/forceFlush no-throw.

  **`@mushi-mushi/mcp` — `use_mushi` meta-tool + X-RateLimit headers (Phase 5)**
  - `use_mushi` tool registered in `server.ts` and `catalog.ts`: intent-aware orientation tool returning a curated subset of 6–12 relevant tool names for the caller's stated intent, a project-aware orientation paragraph, and a recommended first tool. Mirrors Sentry's `use_sentry` context-cost-reduction pattern.
  - `USE_MUSHI_INTENTS` map in `catalog.ts`: 6 intent clusters (fix, status, setup, qa, pipeline, audit) each with curated tool lists and hint text.
  - `buildRateLimitHeaders()` in `_shared/mcp-rate-limit.ts`: produces `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `X-RateLimit-Policy`, and `Retry-After` (on 429) headers conforming to IETF draft-ietf-httpapi-ratelimit-headers-06 (same format as GitHub, Linear, Stripe). Published limits: 120/min tools-call, 60/hr nl_query.

  **`@mushi-mushi/cli` — Phase 4 `printResult()` migration**
  - `diagnostics.ts` `test` command: migrated from `if (opts.json)` to `printResult()` — respects both per-command `--json` (alias) and global `-o json`.
  - `diagnostics.ts` `index` command: migrated to `outputIsJson()` for parity.
  - `reports.ts` (all 10 subcommands: list/thread/show/triage/resolve/reopen/verify/dismiss/reply/search) and `keys.ts` `list`: migrated to `printResult()`/`outputIsJson()` so global `-o json` works uniformly; per-command `--json` help text now reads "(alias for -o json)".

  **`@mushi-mushi/eslint-plugin-mushi-mushi` — typecheck fix**
  - `no-allowlist-jsx-textnode.ts`: annotated `create()` return as `Rule.RuleListener` so TypeScript's index-signature check accepts the JSX visitor overloads. No behaviour change.

  **`@mushi-mushi/cli` — `mushi keys rotate` (Phase 2)**
  - New `keys rotate` command: re-runs device auth inline, mints a fresh project API key for the same project, saves it to local config. Prints old/new key prefixes and a reminder to revoke the predecessor in the console (server-side revoke needs jwtAuth, CLI-token revoke endpoint is a tracked follow-up).

  **Supabase migrations (deployed to production `dxptnwrhwsqckaftyymj`)**
  - `20260720000001_add_rotated_from_to_project_api_keys.sql`: adds `rotated_from UUID REFERENCES project_api_keys(id)` + sparse index to support key rotation lineage. (`revoked_at` was already present from an earlier migration.)

  **Supabase edge functions — `mcp/index.ts` (code-only, deploy via `supabase functions deploy mcp`)**
  - `buildRateLimitHeaders()` now imported and wired into the POST `tools/call` response path: every tool-call response includes `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `X-RateLimit-Policy` headers (IETF draft-06 format). On rate-limit miss (`ERR_RATE_LIMITED = -32001`), also adds `Retry-After`.
  - The `?features=` curated-tool filter (`parseFeaturesParam` / `toolMatchesFeatures`) was already wired in `feature-groups.ts` — no additional change needed.

  **Supabase edge functions — `_shared/validate.ts` (code-only, deploy via function deploys)**
  - Changed from `npm:zod@4` → `npm:zod@3` for consistency with `classify-report` / `fast-filter` (avoids dual-version bundle bloat).
  - `ApiReportBodySchema`: `description` changed from required `.min(1)` to optional (backward-compat; legacy SDK < v1.21 doesn't always include it). Added `.passthrough()` so unknown keys (console_logs, breadcrumbs, screenshot_url, etc.) are preserved — prevents data loss when schema is used alongside `ingestReport`.

## 0.26.1

### Patch Changes

- 5ce3db6: Screenshots and the element picker now work on real-world pages: same-origin stylesheets are inlined into the capture (SVG-in-img loads no subresources), silent WebKit failures degrade to "no screenshot" via a decode timeout and blank-canvas detection, and the picker uses a full-viewport capture layer with `elementsFromPoint` and shadow-root descent so iframes and shadow DOM are selectable. When a screenshot is shed for payload size, `report()` returns `screenshotDropped: true` and the widget receipt says so instead of dropping it silently. CLI setup now resolves IDE config directories with `path.isAbsolute`, fixing Zed setup on Windows.

## 0.26.0

### Minor Changes

- 0c1639b: One-command self-hosting, verified snippet insertion, and a doctor that tells you how to fix what it finds.

  - New `mushi selfhost up` wraps the entire self-hosted bootstrap: link → `db push` → secrets → deploy the required edge functions → create the `screenshots` bucket → apply the pg_cron prerequisite SQL → seed the internal caller token → idempotent `/v1/admin/bootstrap` → **proof step** (health check + a classified test report). `mushi selfhost doctor` re-runs the same steps as checks. When the Supabase CLI is missing or the shell is non-TTY, it degrades to printing the exact commands instead of failing. (Also fixes a would-be footgun: `pipeline-recovery` is a SQL function driven by pg_cron, not an edge function — it is no longer in the function deploy list.)
  - New verified snippet insertion: the wizard can inject the init snippet into your detected entry file inside idempotent `// <mushi-mushi:init>` marker blocks (always prompt-before-write; declining keeps the printed snippet and adds a doctor check that greps for the import so setup state stays verifiable).
  - `mushi login` device-auth flow is now fully tested and no longer `process.exit`s from inside the poll loop; `setup` auto-runs login when credentials are missing, and on `INSUFFICIENT_SCOPE` offers to re-login with upgraded scope, rewrite `mcp.json`, and re-probe — without leaving the command.
  - `mushi doctor` upgrades: fix hints now survive `--json` output, exit codes are 0/pass 1/fail 2/warn, a version-drift check compares the CLI against npm latest and the `@mushi-mushi/*` versions in your repo, and results from the new server-side `GET /v1/admin/doctor` (cron health, stranded reports, index errors, internal-token presence) are folded in.

### Patch Changes

- 3fb91ad: Harden `mushi init` env-file writes against a check-then-read (TOCTOU) race — the file is now read directly with a fallback to empty on miss, instead of `existsSync()`-then-`readFileSync()`.

  Ships alongside server-side security fixes to the hosted API edge function (deployed separately): the MCP OAuth consent transaction is now bound to the first authenticated viewer so a signed-in user cannot read, approve, or deny another user's pending authorization (IDOR/DoS); per-IP rate limiting now derives the client IP from the rightmost `X-Forwarded-For` hop (spoof-resistant) and fails **closed** on an unexpected rate-limit RPC error; and the public A2A `refresh_token` grant is now per-IP throttled.

## 0.25.0

### Minor Changes

- 7533082: Fix the unscoped `mushi-mushi` launcher: any non-`init` subcommand (`setup`,
  `login`, `status`, ...) is now forwarded verbatim to `@mushi-mushi/cli`
  instead of throwing `Unknown flag` on its trailing options or silently
  falling through to the init wizard. `npx mushi-mushi setup --ide cursor` —
  the headline command in the README and every install guide — now works.

  `mushi setup` also triggers the same browser-guided device-auth flow as
  `mushi login` inline when no credentials are configured yet, instead of
  erroring out and telling the user to run `mushi login` first. `npx
mushi-mushi setup --ide cursor` is now a true one-command onboarding path.

## 0.24.0

### Minor Changes

- 44b68c3: Browser sign-in failures are no longer silent, and `mushi doctor --auth` diagnoses the handshake.

  - `listProjects` / `mintProjectKey` now throw a typed `DeviceAuthRequestError` (with HTTP status and the server's message, after one automatic retry on transient failures) instead of returning `[]` / `null`. An API outage can no longer masquerade as "no projects yet" and silently drop you back to manual key entry — the exact "browser says CLI connected! but the terminal returned to the prompts" failure users reported.
  - Every fallback to manual entry now prints why, plus a pointer to `npx mushi-mushi doctor --auth`.
  - New `mushi doctor --auth` check group: device-auth route reachability (state-free probe), system clock skew vs the server (skewed clocks expire sign-in codes), and saved-credential validity via whoami.
  - The wizard emits a `wizard_env_written` setup-funnel event (fire-and-forget, opt out with `MUSHI_NO_TELEMETRY=1`) so incomplete-setup drop-off is visible end-to-end.

## 0.23.1

### Patch Changes

- 371f057: ## CLI browser sign-in

  - Two-phase token claim: browser waits until the CLI actually picks up the token (`GET /device/status`), fixing "browser says connected, terminal stuck"
  - Per-machine `client_id` stored in `~/.config/mushi/config.json`; a new login on the same machine supersedes older pending approvals
  - Token poll retries on **429** and **408** automatically
  - Re-run validates saved credentials via `GET /v1/sync/whoami` before reinstalling

  ## SDK runtime config & widget
  - Single server normalizer (`_shared/sdk-config.ts`) — explicit-only emission so console defaults cannot clobber host-wired banner trigger or capture flags
  - Client `mergeRuntimeConfig()` preserves host `trigger: 'banner'` when runtime sends default `launcher: 'auto'`
  - Capture flags merge key-by-key; only console-explicit values override host init
  - Report description/email/reply drafts persist across widget re-renders
  - Screenshot and element-picker buttons hide when unavailable; inline error when capture fails

  ## Admin console
  - Shared `runStatusChipTone()` for status chips across pages
  - CLI auth page shows waiting → connected based on actual token claim (stale-tab help after 45s)

## 0.23.0

### Minor Changes

- 8544e22: Detect and correctly configure four more project types in `mushi init`:

  - **Create React App** (`react-scripts`) → `@mushi-mushi/react` with the `REACT_APP_` env prefix (previously mis-detected as plain React and given the wrong `VITE_` prefix).
  - **Remix** (`@remix-run/*`) → `@mushi-mushi/react` using the runtime `window.ENV` root-loader pattern with bare `MUSHI_*` server env (Remix doesn't inline client env at build time).
  - **Astro** (`astro`) → `@mushi-mushi/web` with the `PUBLIC_` prefix.
  - **Solid / SolidStart** (`@solidjs/start`, `solid-js`) → `@mushi-mushi/web` with the `VITE_` prefix.

  Detection is ordered so meta-frameworks win over the bare `react`/`vue`/`solid` deps they ship with, and CRA is detected before plain React.

## 0.22.1

### Patch Changes

- 5feac27: # v0.22.1 — Post-release SDK reliability fixes

  - **CLI keeps your `.env.local`**: `mushi project create` no longer overwrites an existing `.env.local`. It reads the current file, replaces only prior `MUSHI_*` lines (bare and framework-prefixed), and appends a fresh Mushi block — preserving `DATABASE_URL`, `NEXT_PUBLIC_*`, Stripe keys, and everything else. Re-runs are idempotent.

## 0.22.0

### Minor Changes

- 90bc9d5: CLI pipeline enhancements and slimmer entry point:

  - New `mushi connect` (one-click client/SDK connect), `mushi reset`, `mushi upgrade` (SDK upgrade PR), and `mushi nudge` command groups, plus a refactored `doctor` command module.
  - `init`/`project` bootstrap extracted into `project-bootstrap.ts`; `index.ts` reduced to thin command registration (registration order preserved so `mushi --help` is unchanged).
  - The `fix` / `fixes (tail|merge|refresh-ci)` commands are unchanged and fully intact.

## 0.21.0

### Minor Changes

- 55e35a7: **Setup UX overhaul — dual-scope keys, self-healing doctor, MCP first-call tracking**

  ### @mushi-mushi/cli (0.21.0)

  New features:
  - `mushi login --upgrade-scope` — re-authenticate to mint a dual-scope (`report:write + mcp:read`) key. Upgrades pre-Jun-2026 ingest-only keys so MCP and admin CLI work.
  - `mushi setup --verify` (on by default) — probes `/v1/admin/mcp/account-overview` after writing `.cursor/mcp.json` and emits `✓ MCP key valid` or a targeted scope-upgrade hint.
  - `mushi doctor` now shows `⚠` (advisory) instead of `✗` for "SDK installed" when live heartbeats confirm the SDK is active elsewhere (false-positive from backend/non-app dirs suppressed).
  - `mushi doctor --mcp` — `[mcp] account-overview reachable` now shows a targeted `mushi login --upgrade-scope` hint on `INSUFFICIENT_SCOPE` instead of a generic HTTP 403 message.
  - `mushi doctor --full` — `--server` check is now gracefully skipped for `report:write`-only keys with a clear upgrade path, instead of failing.

  Bug fixes:
  - `apiCall` now correctly unwraps nested `{ error: { code, message } }` response bodies so `die()` can display targeted `INSUFFICIENT_SCOPE` hints (was showing generic `HTTP_403`).
  - `mushi doctor` heartbeat name mismatch fixed (`[ingest] Last SDK heartbeat` vs `[ingest] SDK heartbeat`) — SDK false-positive downgrade now fires correctly.

  ### @mushi-mushi/mcp (0.16.2)

  Bug fixes:
  - `mcp_first_tool_call` funnel signal now correctly intercepts tool calls via `server.server._requestHandlers` instead of a broken `callTool` monkey-patch (which never existed on `McpServer`).
  - Funnel signal uses `globalThis.fetch` directly (not the injected `doFetch`) so test stubs don't capture the fire-and-forget ping as unexpected API calls.

## 0.20.0

### Minor Changes

- 8a58313: Setup is now a zero-copy-paste browser sign-in. `mushi init` (and `npx mushi-mushi` / `npm create mushi-mushi`, which delegate to it) lead with **"Sign in with your browser"** — the RFC 8628 device-auth flow already used by `mushi login`. The console approval page hands the CLI a scoped token, then the wizard lets you pick or create a project and mints the SDK key for you. No more hunting for a Project ID UUID or an API key in the console.

  ### Why

  Users reported the old wizard was confusing: it asked for a Project ID and API key up front with no easy way to know what to paste (the screenshot pain point). The browser path removes both prompts for the common case and mirrors `gh auth login`, `vercel login`, and `stripe login`.

  ### What changed
  - **`mushi init` wizard**: new `acquireCredentials` step. Precedence: explicit `--project-id`/`--api-key` flags (CI) → saved credentials from a prior login (offer to reuse) → **browser sign-in (default)** → manual paste fallback. Any browser-path failure falls back to manual entry; the wizard never hard-fails.
  - **`mushi project create`**: rewritten on the shared device-auth flow. Fixes three bugs: it no longer points at a dead hardcoded endpoint, no longer links to a 404 `/sign-up` console URL, and no longer tells you to copy a BYOK-type key (it mints the correct `report:write` SDK ingest key server-side). `--no-browser` prints the URL for headless/SSH; `--name` skips the prompt.
  - **`mushi login`**: refactored onto the same shared `device-auth` primitives (DRY) while keeping its terminal UX (a dot per pending poll, precise per-state error messages).
  - **New `device-auth.ts` module**: the RFC 8628 client (`startDeviceAuth`, `pollDeviceToken`, `waitForCliToken`, `listProjects`, `createProject`, `mintProjectKey`) is now implemented once and shared across `init`, `login`, and `project create`. Every request carries a 15s timeout so a hung network never wedges setup. Covered by new unit tests.

### Patch Changes

- 7b44c97: Harden the browser sign-in setup path with fixes from automated code review.

  - **Resilient device-auth polling**: `waitForCliToken` (and the `mushi login` poll loop) now tolerate up to 5 consecutive transient poll errors (network blips / 5xx), resetting on any successful poll, instead of aborting a sign-in the moment one request drops. Denial and expiry remain terminal.
  - **`mushi init --yes` keeps browser sign-in**: `--yes` no longer forces the legacy manual Project ID + API key paste; it goes straight to the (default) browser sign-in and only falls back to manual entry if that fails.
  - **`mushi project create` honors a saved endpoint**: it now resolves the endpoint as `--endpoint` → `MUSHI_API_ENDPOINT` → saved `mushi config endpoint` → Cloud default, so self-hosted users aren't silently redirected to Mushi Cloud.
  - **Safer browser open**: `openInBrowser` validates the URL is http(s) and launches via `spawn` with an argument array instead of building a shell command string, removing the command-injection surface (CodeQL).
  - **Linear trailing-slash trim**: `normalizeConsoleBase` no longer uses a backtracking `/\/+$/` regex (ReDoS / CodeQL polynomial-regex alert).
  - **`mushi connect` flag clarity**: `--write-env` / `--wire-ide` now actually force their action on (overriding a prior `--no-env` / `--no-ide`) instead of being silent no-ops.

## 0.19.0

### Minor Changes

- 08108e6: Setup UX overhaul: zero-paste `mushi login` browser device-auth, credential error visibility, and docs fixes.

  - **CLI**: `mushi login` now implements RFC 8628 browser device-auth (zero copy-paste). Opens the console in the browser, user clicks Approve, CLI receives a session token automatically, then lists/creates a project and saves the API key. `--api-key` flag remains as the CI/non-interactive fallback.
  - **Core SDK**: 401/403 responses now emit a one-time `console.error` with a clear credential-failure message and the console URL, instead of silently entering the offline retry queue.
  - **React Native**: Same 401/403 credential-failure detection in `MushiProvider.submitReport` — skips enqueue and surfaces the error immediately.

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

## 0.18.2

### Patch Changes

- 8516682: Dependency housekeeping — runtime major-version bumps.

  - **inventory-schema**: migrate to **Zod 4** (`zod@^4.4.3`), aligning with `@mushi-mushi/mcp` and `@mushi-mushi/agents`, which were already on v4. The public API is unchanged; the validation-issue path formatter now handles Zod 4's widened `PropertyKey[]` issue paths.
  - **cli**: bump `commander` to **v15** (ESM-only; the CLI is already pure ESM, so the change is transparent to consumers).
  - **mcp-ci**: bump `@actions/core` to **v3** (ESM-only, Node 24-ready; bundled via tsup).
  - **react-native**: build and test against **react-native 0.86**. `StyleSheet.absoluteFillObject` was dropped from RN 0.86's TypeScript types, so the backdrop style now inlines the equivalent absolute-fill literal — runtime behavior is identical and it compiles against all supported `react-native >= 0.72`.

## 0.18.1

### Patch Changes

- 679b158: CLI MCP-config wiring touch-ups and a stray-import cleanup.
- Dependency housekeeping — runtime major-version bumps.

  - **inventory-schema**: migrate to **Zod 4** (`zod@^4.4.3`), aligning with `@mushi-mushi/mcp` and `@mushi-mushi/agents`, which were already on v4. The public API is unchanged; the validation-issue path formatter now handles Zod 4's widened `PropertyKey[]` issue paths.
  - **cli**: bump `commander` to **v15** (now ESM-only; the CLI is already pure ESM, so the change is transparent to consumers).
  - **mcp-ci**: bump `@actions/core` to **v3** (ESM-only, Node 24-ready; bundled via tsup).
  - **react-native**: build and test against **react-native 0.86**. `StyleSheet.absoluteFillObject` was dropped from RN 0.86's TypeScript types, so the backdrop style now inlines the equivalent absolute-fill literal — runtime behavior is identical and it compiles against all supported `react-native >= 0.72`.

## 0.18.0

### Minor Changes

- 716573d: Add MCP-aware setup and diagnostics to the CLI.
  - `mushi doctor --mcp` inspects `.cursor/mcp.json` for a Mushi server entry,
    validates the configured API key, and probes the account-overview endpoint so
    a misconfigured MCP connection is caught locally instead of surfacing as a red
    badge in Cursor.
  - `mushi setup --all-projects` resolves every accessible project (names fetched
    from the API) and writes one MCP server entry per project, for operators who
    triage more than one project from the same client.

  Both additions are backward-compatible — existing `mushi setup` / `mushi doctor`
  invocations behave exactly as before.

## 0.17.2

### Patch Changes

- 654fe87: Internal refactor: split the monolithic CLI entrypoint into per-domain command
  modules (`commands/account`, `audit`, `deploy`, `diagnostics`, `feedback`,
  `fix`, `integrations`, `keys`, `lessons`, `project`, `qa`, `reports`, `setup`,
  `skills`, `tdd`) backed by shared `cli-shared` (resilient `apiCall` with
  timeout + abort + graceful error handling) and `cli-types` helpers. The command
  surface, flags, and output are unchanged.

## 0.17.1

### Patch Changes

- 03fabb9: Session replay + screenshot annotation capture, client-side payload guarding, and a full-stack audit-hardening pass across the SDK, CLI, and MCP.

  ## @mushi-mushi/core
  - **New:** `checkReportPayloadSize`, `estimateJsonBytes`, `formatBytes`, and `MAX_REPORT_PAYLOAD_BYTES` payload-guard helpers. `checkReportPayloadSize` serializes once and reports a distinct `serializeFailed` outcome (e.g. circular references in metadata) instead of a generic "too large".
  - `submitReport` now surfaces a `SERIALIZE_FAILED` error code (separate from `PAYLOAD_TOO_LARGE`) so callers can tell an oversized report apart from one that could not be serialized.
  - **Hardening:** the offline retry queue now treats `PAYLOAD_TOO_LARGE` and `SERIALIZE_FAILED` as permanent failures, so a single oversized report can no longer poison-pill the queue and block every later report.

  ## @mushi-mushi/web
  - **New — session replay:** opt-in `capture.replay: 'rrweb' | 'lite' | 'sentry' | 'off'` records a rolling buffer that attaches to the report on submit. rrweb recording masks all text and inputs by default (`maskAllText` + `maskAllInputs`), records continuously from init, and trims the buffer while preserving the most recent full snapshot so replays stay playable. `'off'` is the default.
  - **New — screenshot annotation:** the report panel's "Mark up" button opens an interactive overlay (highlight / blur / arrow) so reporters can circle the problem and redact sensitive regions before submitting. The annotation session stays open until the reporter confirms with "Done"; touch strokes now resolve correctly on lift (`touchend`).
  - **New — screenshot compression** before upload to keep payloads small.
  - **Hardening:** oversized reports are progressively degraded — drop the replay buffer, then the screenshot — before being dropped entirely with a `report:failed` event, so the offline queue is never wedged. The replay capture is now torn down on `Mushi.destroy()` (no observer/listener leak) and guarded against an init/`updateConfig` race that could install a stale capture.

  ## @mushi-mushi/react-native
  - Fix `onReportQueued` / `onReportSynced` callback timing: `onReportQueued` now fires after the report is persisted to the offline queue, and `onReportSynced` fires only when a queued report is actually delivered (wired to the async-storage queue drain) rather than misleadingly firing on direct submission.

  ## @mushi-mushi/mcp
  - Fix `get_reporter_thread`: it now calls the existing `GET /v1/admin/reports/:id/timeline` endpoint (which includes the reporter/admin comment lane plus fix, QA, and status lanes) instead of a non-existent `/comments` route that returned 404.

  ## @mushi-mushi/cli
  - `mushi feedback board` now reads the feature board via `GET /v1/admin/feature-board` with an operator API key (`mcp:read`), fixing the previous 401, and renders real vote counts.
  - `mushi doctor --fix` re-runs its checks after applying fixes, so the printed result and exit code reflect the post-fix state.
  - Endpoints are normalized consistently (trailing slashes stripped on sub-paths) to prevent double-slash request URLs.

## 0.17.0

### Minor Changes

- 59d6fce: Reporter two-way loop + fix-merge surface across the SDKs.

  ## @mushi-mushi/core
  - Add reporter verify/reopen API client methods and the `not_fixed` feedback signal to the public types.

  ## @mushi-mushi/web
  - Reporter widget can confirm a fix (verify) or flag a regression (reopen), and opt into email delivery for status updates.

  ## @mushi-mushi/cli
  - New fix-merge lifecycle commands wired to the console merge endpoints.

  ## @mushi-mushi/mcp
  - New MCP tools: `merge_fix`, `refresh_ci`, and `reopen_report`; `transition_status` now covers the `verified` / `reopened` states.

  ## @mushi-mushi/mcp-ci
  - CLI surface updated for the new fix-merge and CI-refresh tools.

  ## @mushi-mushi/react-native
  - Bottom-sheet widget gains reporter verify/reopen actions and notification opt-in.

  ## @mushi-mushi/capacitor
  - Plugin definitions and web bridge updated for the reporter verify/reopen flow.

## 0.16.0

### Minor Changes

- c0eb84b: Add a cross-platform Reporter API, contributor hall-of-fame, and a headless fix-merge CLI.

  ## @mushi-mushi/core
  - Add the Reporter API to `MushiSDKInstance`: `listMyReports()`, `listMyComments(reportId)`, and `replyToReport(reportId, body)` let an anonymous reporter view and follow up on their own submissions, keyed to the persistent reporter token.
  - Add `getHallOfFame(limit?)` plus the matching `MushiApiClient.getHallOfFame()` and the new `MushiHallOfFameEntry` type for the public contributor leaderboard.

  ## @mushi-mushi/web
  - Implement the Reporter API and `getHallOfFame()` on the web SDK instance. All methods fail soft (return `[]` / `null` instead of throwing) when offline or before a reporter token exists, so they are safe to call on first render.

  ## @mushi-mushi/react
  - Expose the Reporter API on the `useMushi()` hook (`listMyReports`, `listMyComments`, `replyToReport`, `getHallOfFame`, `getReputation`, `getTier`) as memoised, render-stable callbacks with no-op fallbacks before the SDK is ready.
  - Re-export `MushiReporterReport`, `MushiReporterComment`, `MushiHallOfFameEntry`, `MushiReputationResult`, and `MushiTierResult` for host-app typing.

  ## @mushi-mushi/react-native
  - Add optional in-app screenshot capture via `react-native-view-shot` (declared as an optional peer dependency — no-ops gracefully when not installed).
  - Re-export `MushiReporterReport`, `MushiReporterComment`, and `MushiHallOfFameEntry` so React Native host apps can type the Reporter API.

  ## @mushi-mushi/cli
  - Add `mushi fixes merge <fixId> [--method squash|merge|rebase]` to squash-merge a fix PR and mark the linked report Fixed without leaving the terminal (auto-readies draft PRs first).
  - Add `mushi fixes refresh-ci <fixId>` to pull the latest GitHub Actions check-run status on demand. Both commands accept `--json` for scripting and require an admin API key with `mcp:write` scope.

## 0.15.0

### Minor Changes

- ae878a1: Add skill-driven triage pipelines — attach a Cursor agent-skill chain to any report and run it as a live pipeline.
  - **CLI**: new `mushi skills` (`list`, `show`, `sync`) and `mushi pipeline` (`start`, `watch`, `checkin`) command groups. Browse the synced skill catalog, start a pipeline for a report, print the composed run packet, and check step progress back in from the terminal or CI.
  - **MCP**: five new tools so a Cursor agent can close the loop without leaving the IDE — `list_skills` and `get_skill` (read), plus `start_skill_pipeline`, `get_pipeline_run`, and `checkin_pipeline_step` (write). Each tool now advertises the correct title and `readOnlyHint` from the shared catalog so MCP clients render the right UI.
  - **plugin-sdk**: new `skill_pipeline.step.dispatched` event. Plugins can subscribe to react when a pipeline step is dispatched in cloud mode; the event payload carries `{ runId, stepIndex, skillSlug, contextPacket, projectId }`.
  - **plugin-cursor-cloud**: handles `skill_pipeline.step.dispatched` by running the step's pre-composed context packet as a Cursor Cloud agent, storing the agent run id on the step, and checking the step back in. Emits a clear warning when `MUSHI_API_KEY` or `repoUrl` is unset so dispatches can no longer fail silently.

  The new CLI and MCP skill commands correctly unwrap the API response envelope, so run, skill, and pipeline payloads are always populated.

## 0.14.0

### Minor Changes

- 144906a: Integrations & QA notification wave, plus correctness/security hardening.

  **Web SDK** — Added opt-in W3C trace-context propagation: when `capture.tracePropagation.enabled` is set with a `corsUrls` allowlist, outbound fetch requests carry `traceparent` and `x-mushi-session` headers and the generated `traceId` is recorded on the network entry, so frontend reports correlate with backend spans. Fixed a wiring bug where the config and session id were never passed through to the network capture, leaving the feature unreachable.

  **Node SDK** — New Express/Hono-style middleware (`@mushi-mushi/node`) that reads `traceparent` / `x-mushi-session` and posts backend spans to `/v1/ingest/spans` for trace correlation.

  **CLI** — New `integrations`, `slack`, `qa`, `tdd`, and `keys` commands. `mushi doctor --qa-stories` now queries the real `/qa-coverage` endpoint (the previous `/qa-stories` list path returned 404).

  **MCP** — New TDD and notification tools. `get_qa_story_run` now resolves the run via the runs list instead of a non-existent single-run route.

  **plugin-slack-app** — Manifest OAuth redirect URL and scopes corrected.

  **Security** — Slack OAuth `state` is now HMAC-signed and verified (with expiry and constant-time comparison) on the callback, closing a cross-tenant token-write vector, and the OAuth `redirect_uri` now points at the registered Supabase functions callback. (Server-side; ships via the edge-function deploy.)

## 0.13.0

### Minor Changes

- be12eae: feat(cli): one-shot `mushi connect` + `mushi upgrade` commands
  - `mushi connect --api-key … --project-id … --endpoint …` saves credentials, merges `.env.local` env vars, wires `.cursor/mcp.json`, and (with `--wait`) polls the ingest-setup endpoint until the SDK heartbeat lands. The key can also come from the `MUSHI_API_KEY` env var (keeps it out of shell history), and `--wait` fails fast with a clear message when the backend rejects the credentials instead of polling out the timeout.
  - `mushi upgrade` bumps installed `@mushi-mushi/*` packages to the latest stable npm release with `--dry-run` and `--json` support; flags legacy `@mushi-mushi/react` installs and suggests the web SDK migration.
  - `mushi doctor` now verifies SDK ingest health (API key → heartbeat → first report) via the new `/v1/sync/ingest-setup` endpoint.
  - MCP wiring snippets now reference `@mushi-mushi/mcp@latest` (the old `mushi-mcp` alias is gone).

## 0.12.0

### Minor Changes

- fe80cd2: feat(cli,mcp): TDD story-mapping + PDCA commands and BYOK multi-key pool management

  Adds the Phase 4 TDD surface to the CLI and MCP server:
  - CLI: `mushi stories map`, `mushi tdd gen|improve|run|pending|approve`, and `mushi keys list|add` (the latter reads `MUSHI_BYOK_KEY` from the env so secrets stay out of shell history).
  - MCP tools: `map_user_stories`, `get_map_run_status`, `generate_tdd_from_story`, `improve_qa_story`, `run_qa_story`, `list_byok_keys`, `add_byok_key`, `list_pending_review_stories`, `approve_qa_story` — all scope-gated via the shared catalog.

## 0.11.2

### Patch Changes

- b2089cb: Fix six edge-case failure paths discovered during the May 27 Copilot code review.

  **@mushi-mushi/core**
  - Offline queue: permanently evict reports that return HTTP 400, HTTP 422, `INGEST_ERROR`, or `VALIDATION_ERROR` codes — previously one bad report blocked all subsequent retries in the same flush cycle.
  - API client: improved error message extraction from non-JSON responses so offline-queue eviction logic receives the structured error code instead of a generic string.

  **@mushi-mushi/cli**
  - `nudge`: numeric flags (`--min-rating`, `--max-rating`, `--limit`) now validate that values are finite integers in valid ranges; previously NaN propagated silently to the API producing unexpected results.

  **@mushi-mushi/capacitor**
  - iOS `BreadcrumbCollector`: `maxMessageLength` floor corrected from 50 → 1; the old value silently inflated every breadcrumb message to at least 50 chars, breaking exact-match assertions in downstream tests.

## 0.11.1

### Patch Changes

- ef25a84: Fix six edge-case failure paths discovered during the May 27 Copilot code review.

  **@mushi-mushi/core**
  - Offline queue: permanently evict reports that return HTTP 400, HTTP 422, `INGEST_ERROR`, or `VALIDATION_ERROR` codes — previously one bad report blocked all subsequent retries in the same flush cycle.
  - API client: improved error message extraction from non-JSON responses so offline-queue eviction logic receives the structured error code instead of a generic string.

  **@mushi-mushi/cli**
  - `nudge`: numeric flags (`--min-rating`, `--max-rating`, `--limit`) now validate that values are finite integers in valid ranges; previously NaN propagated silently to the API producing unexpected results.

  **@mushi-mushi/capacitor**
  - iOS `BreadcrumbCollector`: `maxMessageLength` floor corrected from 50 → 1; the old value silently inflated every breadcrumb message to at least 50 chars, breaking exact-match assertions in downstream tests.

## 0.11.0

### Minor Changes

- a7d6ae8: Release tester marketplace, rewards program, dispatch preflight, proactive triggers, and SDK improvements.

  ## @mushi-mushi/core
  - Add `MushiReputationResult`, `MushiTierResult`, `MushiActivityEvent` types for the rewards subsystem.
  - Add `pulseTrigger()` method to `MushiSDKInstance` interface — briefly animates the bug-report trigger to invite feedback without opening the widget.
  - Add `inpAttribution` field to `MushiPerformanceMetrics` for detailed INP breakdown (eventType, targetSelector, inputDelay, processingDuration, presentationDelay).
  - Add `minDescriptionLength` to `MushiWidgetConfig` — enforces a minimum character count before the submit button enables.
  - Add `beforeSendFeedback` hook to `MushiConfig` — called before a report is dispatched; return `null` to cancel.
  - Add `onCrashedLastRun` hook to `MushiConfig` — called on init if the previous session ended in a crash.
  - Add `'report:dispatched'` to `MushiEventType`.

  ## @mushi-mushi/web
  - **Rewards subsystem** (`src/rewards.ts`): full tester-rewards API — `initRewards`, `updateRewardsUser`, `getTier`, `enqueueActivity`. Connects to `/v1/rewards/*` backend endpoints.
  - **Proactive triggers** (`src/proactive-triggers.ts`): schedule-based and event-based triggers that surface the widget at the right moment without developer code.
  - **`pulseTrigger()`**: widget-level pulse animation accessible from `Mushi.pulseTrigger()`.
  - **Screenshot simplification**: `screenshot.take()` now returns `Promise<string | null>` — callers no longer need to check an `{ ok, dataUrl }` result object.
  - **`beforeSendFeedback` + `onCrashedLastRun`**: lifecycle hooks wired into the init flow.

  ## @mushi-mushi/mcp
  - Refactored all tool registrations from the `registerScopedTool` wrapper to the canonical `server.tool()` API — removes a layer of indirection and aligns with the latest `@modelcontextprotocol/sdk` surface.
  - Added rewards management tools: `list_top_contributors`, `award_bonus_points`, `set_tier`, `promote_champion`.

  ## @mushi-mushi/cli
  - **`mushi project create`** command: provisions a new Mushi project, mints an API key with `mcp:read+write` scope, and writes `.env.local` + `.cursor/mcp.json`.
  - **`mushi doctor`**: pre-flight checks — verifies CLI config, endpoint reachability, SDK install, and optional server preflight.
  - **`mushi nudge`**: generates a paste-ready `Mushi.init()` snippet tuned for alpha / beta / ga release phases.
  - Improved `mushi init` prompts: clearer placeholders and error messages for Project ID and API key fields.

  ## @mushi-mushi/node
  - Remove stale `warnedOnce` variable and fix `buildNodeEnvironment` JSDoc comment separation that caused a syntax error on combined branches.

  ## @mushi-mushi/react

  **Breaking change**: `useMushi()` now returns `UseMushiResult` (`{ report, pulseTrigger, isReady }`) instead of the raw `MushiSDKInstance | null`. The raw instance accessor is now `useMushiSdk()`.

  **Migration**: replace `const sdk = useMushi(); sdk?.report()` with `const { report } = useMushi(); report()`.
  - New primary hook `useMushi()` returns a stable, destructurable `{ report, pulseTrigger, isReady }` — covers 90% of use cases without the optional-chain dance.
  - New `useMushiSdk()` replaces the old `useMushi()` for callers that need direct SDK access.
  - Re-export new core types (`MushiReputationResult`, `MushiTierResult`, `MushiActivityEvent`).
  - Export new `UseMushiResult` interface.

  ## @mushi-mushi/react-native
  - Updated peer dependency range for latest Expo SDK compatibility.

## 0.10.0

### Minor Changes

- ## Mushi Mushi End-to-End Uplift (v1.5.0 / v0.13.0 / v0.8.0)

  Single coordinated release shipping six user feedback items, RN widget UX
  hardening, MCP server compliance, CLI ergonomics, and admin console improvements
  in one coordinated bump.

  ### Phase 1 — Six glot.it feedback items

  **1.1 `MushiRN.getInstance()` global singleton** (`react-native`)
  - Add `packages/react-native/src/instance.ts` with `MushiRN.getInstance()`.
    Eliminates the `MushiInstancePublisher` bridge component consumers were
    building. `MushiProvider` writes/clears the singleton on mount/unmount via
    `setRNInstance` / `clearRNInstance`.
  - Export `MushiRN` from `@mushi-mushi/react-native`.

  **1.2 Functional `widget.inset`** (`react-native`)
  - `MushiRNConfig.widget.inset` now accepts a function form:
    `(ctx: MushiRNInsetCtx) => MushiRNInsetSpec` evaluated live as safe-area
    insets or screen dimensions change.
  - New `widget.respectSafeArea` option (default `true`) replaces the hardcoded
    `Platform.OS === 'ios' ? 50 : 28` bottom offset.
  - Shared types `MushiRNInsetSpec` + `MushiRNInsetCtx` added to `@mushi-mushi/core`.

  **1.3 Trigger vocabulary parity** (`react-native`, `core`)
  - `MushiRNConfig.widget.trigger` now uses the shared `MushiRNTrigger` type
    (superset of `MushiWebTrigger`).
  - `'notification-only'` trigger added to both web and RN (see Phase 1.6).
  - RN README trigger table updated to list all 8 values with consistent
    definitions.

  **1.4 `identify()` dual-call-shape overload** (`core`, `web`, `react-native`)
  - Both call shapes now type-check and produce identical output:
    ```ts
    mushi.identify('usr_42', { email, segment }); // string form (original)
    mushi.identify({ id: 'usr_42', email, segment }); // object form (new)
    ```
  - Runtime fork in web + RN detects `typeof userId === 'object'` and normalises.
  - TypeScript overload added to `MushiSDKInstance` in `@mushi-mushi/core`.

  **1.5 `ENOTEMPTY` install doctor** (`cli`)
  - New `mushi doctor install` command scans `node_modules/@mushi-mushi/.*-tmp*`
    and removes stale npm temp directories that cause ENOTEMPTY on Windows/OneDrive.
  - `scripts/mushi-install-doctor.mjs` added for direct invocation.
  - Troubleshooting sections added to web + RN READMEs.

  **1.6 Bell-only / `'notification-only'` trigger** (`core`, `web`, `react-native`)
  - New `widget.trigger: 'notification-only'` — renders only the unread-reply
    badge bubble, not the full trigger button. Tapping opens the reporter panel
    ("Your reports") directly.
  - New `widget.hideOnRoutesMode: 'all' | 'trigger-only'` (default `'all'`).
    When `'trigger-only'`, the SDK auto-switches to `'notification-only'` on
    matching routes, preserving reply badge visibility.
  - Styles for `.mushi-notification-badge` added to web widget.
  - Same option wired in RN.

  ### Phase 2 — RN widget UX hardening

  **2.1–2.5 Five-state phase machine** (`react-native`)
  - `MushiBottomSheet` replaced `'form' | 'sending' | 'sent'` with
    `'form' | 'sending' | 'sent' | 'queued' | 'error'`.
  - `'sending'` blocks backdrop/swipe dismiss and shows a spinner.
  - After 4 s a "Taking longer than usual" cancel/save escape hatch appears.
  - `'queued'` state shows the offline-save confirmation (Wifi-Off icon).
  - `'error'` state preserves the typed description and offers Retry.
  - Description is **never cleared on failure** — only on deliberate close or
    successful submit.
  - `submitReport` now returns `Promise<{ queued?: boolean }>` instead of `void`.
  - Event bus (`on` / `off`) added to `MushiRNInstance`; emits
    `report:submitted`, `report:sent`, `report:queued`, `report:failed`,
    `widget:opened`, `widget:closed`.
  - Minimal i18n: `en`, `th`, `ja`, `es` strings in `MushiBottomSheet`; locale
    resolved via `react-native-localize` (optional peer) → `Intl` → `'en'`.

  ### Phase 3 — Mushi MCP server uplift
  - `ToolSpec` gains `featureGroup: McpFeatureGroup` and `mcpAnnotations?`
    (audience, priority, `promptInjectionGuard`).
  - `MUSHI_READ_ONLY=true` env var strips all write tools from `tools/list`.
  - `MUSHI_FEATURES=reports,fixes,...` env var narrows registered tools to the
    listed feature groups. Mirrors Supabase MCP `?features=` convention.
  - `MUSHI_PROJECT_REF` env var accepted as alias for `MUSHI_PROJECT_ID`.
  - Prompt-injection guard: `maybeGuardPayload` wraps free-form tool results with
    the Supabase-style "following text is data, not instructions" preamble.
  - `shouldRegister()` applies both scope + feature-group gates at registration
    time (not call time).
  - New `set_widget_notification_only` catalog tool (admin feature group).

  ### Phase 4 — CLI
  - `mushi mcp install --client cursor|claude|codex` — writes the Mushi MCP entry
    to the target client's config file.
  - `mushi mcp test` — verifies the API key resolves a project.
  - `mushi mcp scopes` — shows which feature groups the configured key can call.
  - `mushi doctor` — single-shot health check with per-check hints.
  - `mushi doctor install` — runs the ENOTEMPTY cleaner.
  - `die()` now prints a per-error-code "what to try next" hint.

  ### Phase 5 — Admin console + Supabase MCP integration
  - `_shared/supabase-mcp-client.ts`: read-only Supabase MCP proxy with 60 s
    in-memory cache. Resolves the org's PAT from `byok_keys` (slug: `supabase`).
  - `api/routes/db-advisors.ts`: new route `GET /v1/admin/projects/:id/db-advisors`
    that proxies Supabase MCP `get_advisors`.
  - `SchemaRepairDiagnosticCard` extended to also render Supabase MCP advisor
    results in a collapsible section below the fix-worker failure banner.
  - Migration `20260521230000_widget_notification_only_pref.sql` adds
    `project_settings.widget_hide_routes_mode` (deployed via Supabase MCP) and
    `project_settings.supabase_project_ref`.

  ### Verification
  - Changeset: `@mushi-mushi/core@1.5.0`, `@mushi-mushi/web@1.5.0`,
    `@mushi-mushi/react-native@0.13.0`, `@mushi-mushi/cli@0.10.0`,
    `@mushi-mushi/mcp@0.8.0`.
  - glot.it follow-up PR: drop `MushiInstancePublisher`, update to new versions,
    wire `report:queued` toast to the RN event bus.

### Patch Changes

- 0c66aa9: CLI and MCP correctness fixes.

  ## `@mushi-mushi/cli`
  - **Fix `fix.status` event name**: the `fix poll` loop was emitting `poll.status`
    instead of the documented `fix.status`. Fixes `--json` consumers and
    automations that subscribe to fix lifecycle events.
  - **Fix ESM-safe `unlinkSync`**: `migrateLegacyConfig` was using a
    `require('fs').unlinkSync` inside an ESM module. Switched to a named import.

  ## `@mushi-mushi/mcp`
  - **Fix scope fallback on typo**: if `MUSHI_SCOPES` is set but contains only
    unrecognised values (e.g. a typo like `mcp:writes`), the MCP server now falls
    back to `ALL_SCOPES` instead of registering zero tools and silently deregistering
    the entire tool surface. Only an explicitly empty `MUSHI_SCOPES=""` opts in to
    zero tools.

## 0.9.1

### Patch Changes

- Fix `fix.status` event name: `fix poll` loop was emitting `poll.status`
  instead of the documented `fix.status`. Fixes `--json` consumers and
  automations that subscribe to fix lifecycle events.

- Fix ESM-safe `unlinkSync` in `migrateLegacyConfig`: was using
  `require('fs').unlinkSync` inside an ESM module; now uses a named import.

## 0.9.0

### Minor Changes

- CLI: XDG Base Directory + POSIX signals + trackable error codes.

  Three Node-CLI best-practice hardenings (per Liran Tal's [nodejs-cli-apps-best-practices](https://github.com/lirantal/nodejs-cli-apps-best-practices)):
  - **XDG Base Directory compliance**: config now lives at `$XDG_CONFIG_HOME/mushi/config.json` on Linux/macOS (defaulting to `~/.config/mushi/config.json`) and `%APPDATA%/mushi/config.json` on Windows. A pre-existing `~/.mushirc` is **automatically migrated on first load** — moved (not copied) into the new path so we never have two copies of the API key on disk simultaneously. Malformed legacy files are left in place for manual recovery rather than silently dropped. `loadConfig` now respects `MUSHI_API_KEY` / `MUSHI_PROJECT_ID` / `MUSHI_API_ENDPOINT` env vars even when no file exists, so CI pipelines work zero-config.
  - **POSIX signal handling**: SIGINT (Ctrl-C) and SIGTERM (`docker stop`, `kill <pid>`) are wired into a process-wide `AbortController`. Long-running commands (`mushi index`, `mushi sourcemaps upload`) now abort their in-flight HTTP requests immediately instead of hanging on the 15 s `apiCall` timeout. Exit codes follow POSIX convention: `130` for SIGINT, `143` for SIGTERM. Uses `AbortSignal.any` on Node ≥ 20 to compose with the per-request timeout signal.
  - **Trackable error codes**: every user-visible failure now flows through a structured `MushiCliError` carrying a stable `[E_*]` code (`E_AUTH_MISSING`, `E_NETWORK`, `E_RATE_LIMITED`, `E_INTERRUPTED`, etc.) and an actionable fix hint. Output format is grep-friendly:

    ```
    error [E_AUTH_MISSING]: No API key found
      → fix: run `mushi init` or set MUSHI_API_KEY in your environment
    $ echo $?
    2
    ```

    `--json` mode renders the same payload as a JSON object so CI orchestrators can branch on `error.code` without parsing English.

  No breaking changes. 32 new unit tests across `config.test.ts`, `errors.test.ts`, and `signals.test.ts` lock in the contracts. The 125 existing CLI tests still pass.

- Cursor Cloud Agent integration — dispatch a Cursor Cloud Agent to auto-fix classified reports.

  ## New package: `@mushi-mushi/plugin-cursor-cloud`

  First-party Mushi Marketplace plugin that dispatches a Cursor Cloud Agent run when qualifying events fire (`report.classified`, `fix.requested`, `qa_story.failed`). The agent opens a signed draft PR automatically — no manual triage required.

  Install from Admin → Marketplace → Cursor Cloud Agent, supply your API key and workspace ID, and configure per-severity severity gating. The plugin calls the Cursor REST API directly (no `@cursor/sdk` peer dep needed at the call site — the SDK is node-only and used only in the Path B orchestrator).

  ## `@mushi-mushi/plugin-sdk` — new events

  Three new event names added to `MushiEventName`:
  - `fix.requested` — fires when a fix dispatch has been requested, before the agent launches.
  - `qa_story.failed` — fires when a QA story run fails all its assertions.
  - `qa_story.passed` — fires when a QA story run passes.

  Corresponding sample envelopes added to the `mushi-plugin simulate` CLI for local development.

  ## `@mushi-mushi/cli` — `mushi fix` command

  New `fix` verb for dispatching an agentic fix from the terminal:

  ```bash
  mushi fix <reportId> --agent cursor_cloud --model composer-latest --wait
  ```

  Options: `--agent`, `--model`, `--no-auto-pr`, `--wait` (polls until terminal state; exits non-zero on failure). Streams structured events to stdout — JSON when piped, human-readable in a TTY. Integrates cleanly with CI pipelines.

  ## `@mushi-mushi/mcp` — `dispatch_fix` Cursor Cloud support

  `dispatch_fix` tool extended with:
  - `agent` enum: `claude_code | codex | rest_worker | mcp | cursor_cloud`
  - `backend` alias (deprecated — prefer `agent`)
  - `cursorModel` optional override when `agent = cursor_cloud`
  - `outputSchema` returns `{ fixId, status, agentId?, runId?, prUrl? }` — typed output for modern MCP clients

  ## `@mushi-mushi/core` — `report:dispatched` event

  New `MushiEventType` value `'report:dispatched'` emitted by the Web SDK after a report is submitted if the backend auto-dispatched a Cursor Cloud Agent fix. Host pages can subscribe to show a toast or update the UI.

## 0.8.0

### Minor Changes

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

- acdf1fe: **CLI: robust sync endpoints + new commands + safe API client**

  All CLI commands now route through `/v1/sync/*` endpoints that accept the SDK
  API key (no JWT, no scope check required). This fixes the `INSUFFICIENT_SCOPE`
  errors that `status`, `reports list`, and `reports show` produced when called
  with a project API key.

  ### New commands
  - `mushi whoami` — verify the API key and print project info + report counts
  - `mushi ping` — check backend connectivity with latency measurement
  - `mushi reports resolve <id>` — mark a report resolved (shorthand for triage)
  - `mushi reports reopen <id>` — reopen a resolved or dismissed report
  - `mushi reports dismiss <id>` — dismiss a report as out of scope
  - `mushi reports search <query>` — full-text search across summary and description
  - `mushi lessons list` — list active mistake rules with severity and frequency
  - `mushi lessons show <id>` — print full detail for a single lesson

  ### Fixed commands
  - `mushi status` — now uses `/v1/sync/stats` (apiKeyAuth), was hitting `/v1/admin/stats` which required JWT
  - `mushi reports list` — now uses `/v1/sync/reports`, was hitting `/v1/admin/reports`
  - `mushi reports show <id>` — now uses `/v1/sync/reports/:id`
  - `mushi reports triage <id>` — now uses `PATCH /v1/sync/reports/:id`
  - `mushi index <path>` — now uses `/v1/sync/codebase/upload` (apiKeyAuth) instead of the JWT-only admin route

  ### Safe API client (fixes crash on non-JSON errors)

  The `apiCall()` helper no longer crashes when the server returns a plain-text or
  HTML response (gateway 404, Deno cold-start error, Supabase maintenance page).
  Non-JSON responses are wrapped into a structured `{ ok: false, error }` object
  with the HTTP status code attached. A 15-second timeout using `AbortController`
  prevents CI hangs on unreachable endpoints.

  ### New exit codes

  | Code | Meaning                                               |
  | ---- | ----------------------------------------------------- |
  | `0`  | Success                                               |
  | `1`  | API or runtime error                                  |
  | `2`  | Configuration error (missing credentials or endpoint) |
  | `3`  | Not found (resource does not exist)                   |

  ### New server endpoints (deployed to Supabase)

  All behind `apiKeyAuth` — no JWT or scope required:
  - `GET /v1/sync/whoami`
  - `GET /v1/sync/stats`
  - `GET /v1/sync/reports`
  - `GET /v1/sync/reports/:id`
  - `PATCH /v1/sync/reports/:id`
  - `GET /v1/sync/lessons/:id`
  - `POST /v1/sync/codebase/upload`

  ### Documentation

  `packages/cli/README.md` rewritten with:
  - Quick start in 5 steps
  - Full command reference with `--json` output and exit code docs
  - Environment variable table
  - Step-by-step guide for finding Project ID and API key
  - CI usage examples (GitHub Actions, env-var-only config)
  - Biological evolution analogy connecting the CLI to the closed-loop pipeline

- 506df78: Release the full SDK + closed-loop evolution backlog since v0.5.0
  (`cf27d81`, 2026-05-10). Covers headless SDK, QA Coverage Suite,
  rewards program, native 0.4.0 parity, closed-loop Phases 0–6, and
  operator UX hardening for beta users.

  ### Headless SDK (minor — core / web / react / react-native)

  `MushiTrigger` (React + React Native) and `MushiAttach` (React) — wrap
  any element or DOM selector to trigger the Mushi widget without the
  floating button. The matching `SdkInstallCard` in the console now
  generates copy/paste snippets for both patterns.

  ### QA Coverage Suite (minor — core / web)

  Automated user-story tests run on cron through Playwright, Browserbase,
  or Firecrawl. Ships with `qa_stories` / `qa_story_runs` /
  `qa_story_evidence` schema, the `qa-story-runner` edge function, a
  pluggable browser-provider abstraction, and the full admin UI
  (`QaCoveragePage` + `QaCoverageTile`).

  ### Rewards program (minor — core / web / react / react-native)

  End-user rewards across all layers: configurable point rules,
  GDPR export, Stripe Connect payouts (Enterprise-gated), multi-step
  quests, SDK activity batching + tier badges, MCP catalog tools
  (`list_top_contributors`, `award_bonus_points`, `set_tier`).

  ### Closed-loop evolution — CLI + MCP (minor)
  - **`mushi sync-lessons`** — pulls promoted lessons from
    `/v1/admin/lessons` and writes `.mushi/lessons.json` into the
    connected repo (supports `--dry-run` and `--json`). Designed for
    CI and scheduled refresh PRs.
  - **MCP** — `lessons.query(diff_text, max_tokens)` tool for
    token-budget-ranked lesson injection into agent / PR-review flows;
    expanded catalog surface for Migration Hub and closed-loop resources.

  ### Native parity (Capacitor minor; iOS/Android via Cocoapods/Maven)

  Capacitor re-exports `addBreadcrumb` / `getBreadcrumbs` and the 0.4.0
  native parity modules (BreadcrumbCollector, ProactiveDetector,
  PIIScrubber, ExceptionNormaliser). iOS/Android SDKs ship at 0.4.0 via
  native package managers — not npm.

  ### Plugin packaging (patch)

  PR #98 fixed six plugin packages that shipped with `workspace:*`
  instead of `workspace:^`, which broke `npm install` for end users.

  ### Patch surfaces
  - `@mushi-mushi/{vue,svelte,angular}` — re-export headless trigger helpers.
  - `@mushi-mushi/plugin-sentry` — expanded inbound adapter surface.
  - `@mushi-mushi/plugin-sdk` — event schema extensions for rewards +
    experiment hooks.

  ### Server + admin (not in this npm release)

  The following ship via Supabase Edge Functions + admin deploy, not npm:
  - Closed-loop Phases 1–6: mistake clustering, releases + credits, PDCA
    iterate loop, contract drift walker, A/B experiments, anomaly detection,
    `/cost` panel.
  - Beta banner + structured project-create error UX + personal-org
    bootstrap on signup.
  - Seven new admin tabs: `/lessons`, `/releases`, `/iterate`, `/drift`,
    `/experiments`, `/anomalies`, `/cost`.
  - Docs: `closed-loop.mdx`, `EvolutionDiagram`, `LoopComparison`.
  - `SELF_HOSTED.md` updated with `mushi.edge_function_post()` cron
    patterns (replaces broken `current_setting('app.settings.*')` GUCs).

### Patch Changes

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

## 0.7.0

### Minor Changes

- 59627e2: Release the full SDK + closed-loop evolution backlog since v0.5.0
  (`cf27d81`, 2026-05-10). Covers headless SDK, QA Coverage Suite,
  rewards program, native 0.4.0 parity, closed-loop Phases 0–6, and
  operator UX hardening for beta users.

  ### Headless SDK (minor — core / web / react / react-native)

  `MushiTrigger` (React + React Native) and `MushiAttach` (React) — wrap
  any element or DOM selector to trigger the Mushi widget without the
  floating button. The matching `SdkInstallCard` in the console now
  generates copy/paste snippets for both patterns.

  ### QA Coverage Suite (minor — core / web)

  Automated user-story tests run on cron through Playwright, Browserbase,
  or Firecrawl. Ships with `qa_stories` / `qa_story_runs` /
  `qa_story_evidence` schema, the `qa-story-runner` edge function, a
  pluggable browser-provider abstraction, and the full admin UI
  (`QaCoveragePage` + `QaCoverageTile`).

  ### Rewards program (minor — core / web / react / react-native)

  End-user rewards across all layers: configurable point rules,
  GDPR export, Stripe Connect payouts (Enterprise-gated), multi-step
  quests, SDK activity batching + tier badges, MCP catalog tools
  (`list_top_contributors`, `award_bonus_points`, `set_tier`).

  ### Closed-loop evolution — CLI + MCP (minor)
  - **`mushi sync-lessons`** — pulls promoted lessons from
    `/v1/admin/lessons` and writes `.mushi/lessons.json` into the
    connected repo (supports `--dry-run` and `--json`). Designed for
    CI and scheduled refresh PRs.
  - **MCP** — `lessons.query(diff_text, max_tokens)` tool for
    token-budget-ranked lesson injection into agent / PR-review flows;
    expanded catalog surface for Migration Hub and closed-loop resources.

  ### Native parity (Capacitor minor; iOS/Android via Cocoapods/Maven)

  Capacitor re-exports `addBreadcrumb` / `getBreadcrumbs` and the 0.4.0
  native parity modules (BreadcrumbCollector, ProactiveDetector,
  PIIScrubber, ExceptionNormaliser). iOS/Android SDKs ship at 0.4.0 via
  native package managers — not npm.

  ### Hermes compatibility fix (react-native — patch within minor)

  `packages/react-native/src/provider.tsx` — replaced `new Function()` with
  dynamic `import()` (which Hermes 0.84 rejects with `SyntaxError`) with
  `require()` wrapped in `try/catch` for both `@react-native-community/netinfo`
  and `expo-sensors`. The `shake` and `network` auto-triggers now work correctly
  on all Hermes-based RN apps. Companion admin-console improvements:
  - `apps/admin/src/lib/frameworkDetect.ts` (new) — paste-your-`package.json`
    framework + monorepo detector (React, Vue, Svelte, RN/Expo/Capacitor,
    Angular, Vanilla; npm/yarn/pnpm workspaces, Turborepo, Nx, Lerna, Rush)
    with confidence scoring, ELI5 guidance, and Hermes version warnings.
  - `SdkInstallCard.tsx` — integrates the detector: framework tab is auto-
    selected and monorepo install guidance is surfaced on paste.
  - `McpPage.tsx` — collapsible monorepo detector panel for workspace-scoped
    `mushi-mcp` install guidance.
  - `ProjectsPage.tsx` — copyable `MUSHI_PROJECT_ID` chip under each project
    card (answers the #1 "where do I find my project ID?" support question).
  - `packages/mcp/src/index.ts` — actionable warning when `MUSHI_PROJECT_ID`
    is not set, with direct link to the console.

  ### Plugin packaging (patch)

  PR #98 fixed six plugin packages that shipped with `workspace:*`
  instead of `workspace:^`, which broke `npm install` for end users.

  ### Patch surfaces
  - `@mushi-mushi/{vue,svelte,angular}` — re-export headless trigger helpers.
  - `@mushi-mushi/plugin-sentry` — expanded inbound adapter surface.
  - `@mushi-mushi/plugin-sdk` — event schema extensions for rewards +
    experiment hooks.

  ### Server + admin (not in this npm release)

  The following ship via Supabase Edge Functions + admin deploy, not npm:
  - Closed-loop Phases 1–6: mistake clustering, releases + credits, PDCA
    iterate loop, contract drift walker, A/B experiments, anomaly detection,
    `/cost` panel.
  - Beta banner + structured project-create error UX + personal-org
    bootstrap on signup.
  - Seven new admin tabs: `/lessons`, `/releases`, `/iterate`, `/drift`,
    `/experiments`, `/anomalies`, `/cost`.
  - Docs: `closed-loop.mdx`, `EvolutionDiagram`, `LoopComparison`.
  - `SELF_HOSTED.md` updated with `mushi.edge_function_post()` cron
    patterns (replaces broken `current_setting('app.settings.*')` GUCs).

## 0.6.1

### Patch Changes

- edaee6d: fix(migration-hub): tighten cross-device checklist sync follow-ups

  Two real bugs reported against Migration Hub Phase 2:
  1. **Premature `'synced'` state after sign-in / auth-change** — both the
     `signIn().then` handler and the `mushi:docs:auth-change` event listener
     in `apps/docs/components/MigrationChecklist.tsx` jumped straight to
     `{ status: 'synced', lastSyncedAt: Date.now() }` the moment a session
     appeared, before the initial fetch + merge + push round-trip had run.
     The footer briefly displayed "Synced just now" with a fictitious
     timestamp, then flickered to "Syncing…" once the effect promoted state
     correctly. Both call sites now land on `'syncing'` with
     `lastSyncedAt: null`, mirroring the initial-state branch that already
     handled returning users correctly. The `useEffect([state.session])`
     initial-fetch effect owns the `'syncing' → 'synced'` promotion after
     the real round-trip.
  2. **Infinite `refreshSession` loop in `DocsBridgePage`** — the bridge
     page's "keep the token fresh" effect called
     `supabase.auth.refreshSession()` on every `[session]` change. The
     refresh emits `TOKEN_REFRESHED`, which `useAuth()` translates into a
     new session object, which re-fires the effect. In the happy path the
     popup auto-closes after 500ms (limiting damage to ~2–3 wasted
     `/token` calls), but in error states (`missing_opener`,
     `invalid_origin`, `no_nonce`, `no_session`) the popup stayed open and
     the loop ran indefinitely against Supabase's auth endpoint. Pinned to
     at most one refresh per popup mount via a ref guard, and only fired
     when the access token is within a 5-minute expiry window.

  Plus the four Copilot follow-ups left from PR #72:
  - `apps/admin/src/pages/DocsBridgePage.tsx` — `ALLOWED_DOCS_ORIGINS` is
    now env-extendable via `VITE_DOCS_ORIGIN_ALLOWLIST`, mirroring the
    server's `MUSHI_DOCS_ORIGIN_ALLOWLIST`. Operators can no longer wire a
    new docs host into the API allowlist and have the bridge silently
    reject it with `invalid_origin`.
  - `apps/docs/content/migrations/index.mdx` — the "run `npx mushi-mushi
migrate`" callout pointed at a command the launcher silently ignores
    (the launcher only knows `init`). Updated to
    `npx @mushi-mushi/cli migrate` (or `mushi migrate` if installed
    globally), with a sentence clarifying which package owns each command.
  - `apps/admin/src/lib/configDocs.ts` — fixed a `/docs/migrations/...`
    reference in the SDK install reference card; the canonical Migration
    Hub URL is `https://docs.mushimushi.dev/migrations/<slug>` (no `/docs`
    prefix).
  - `apps/docs/content/migrations/mushi-sdk-upgrade.mdx` — corrected a
    `blob/main/...` GitHub link to `blob/master/...` so the SDK changelog
    link doesn't 404 (the repo's default branch is `master`).

## 0.6.0

### Minor Changes

- b9666a7: feat(cli): add `mushi migrate` subcommand for guided framework / SDK migrations

  Detects the user's stack from `package.json` (and Capacitor/Expo/Cordova
  config files) and recommends matching guides from the docs Migration Hub
  catalog — Cordova → Capacitor, Capacitor → React Native, CRA → Vite,
  Next.js Pages → App Router, Vue 2 → 3, plus the "switch to Mushi" guides
  for Instabug, Shake, LogRocket, BugHerd, Pendo, and the SDK-upgrade rail.

  Output is a deep link into the docs hub (works on both
  `docs.mushimushi.dev` and `kensaur.us/mushi-mushi/docs`) so the user can
  land directly on the relevant interactive checklist.

  Catalog parity with the docs hub, the admin in-progress card, and the
  server's allowlist is enforced as a release gate by
  `scripts/check-migration-catalog-sync.mjs` (wired into both `ci.yml`
  and `release.yml`), so the four catalogs can never silently drift.

  The `mushi-mushi` launcher will bump as a patch via
  `updateInternalDependencies: "patch"` in `.changeset/config.json`,
  picking up the new CLI dependency.

## 0.5.3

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

## 0.5.2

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

## 0.5.1

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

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

## 0.4.0

### Minor Changes

- fc5c58e: **One-command setup wizard + npm discoverability sweep.**
  - **`@mushi-mushi/cli` `0.3.0`**: New `mushi init` command — interactive wizard built on `@clack/prompts` that auto-detects framework (Next, Nuxt, SvelteKit, Angular, Expo, Capacitor, plain React/Vue/Svelte, vanilla), package manager (npm/pnpm/yarn/bun), installs the right SDK, writes env vars with the right prefix (`NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`), warns when `.env.local` isn't gitignored, and prints the framework-specific snippet. Idempotent: never overwrites existing `MUSHI_*` env vars. Exposes new `./init` and `./detect` subpath exports for downstream packages.
  - **`mushi-mushi` `0.3.0` (NEW, unscoped)**: One-command launcher — `npx mushi-mushi` runs the wizard. Gives the SDK a single brand entry point on npm so users don't have to know to look under `@mushi-mushi/*` first.
  - **`create-mushi-mushi` `0.3.0` (NEW)**: `npm create mushi-mushi` — same wizard via the standard npm-create convention.
  - **All 16 published packages**: keyword sweep — every package now ships `mushi-mushi` plus its framework-specific terms (`react`, `next.js`, `vue`, `nuxt`, `svelte`, `sveltekit`, `angular`, `react-native`, `expo`, `capacitor`, `ionic`, etc.) plus product terms (`session-replay`, `screenshot`, `shake-to-report`, `sentry-companion`, `error-tracking`, `ai-triage`) for npm search ranking.
  - **All SDK READMEs**: discoverability cross-link header at the top — points users to the wizard and to every other framework SDK so people who land on `@mushi-mushi/react` can find `@mushi-mushi/vue` and vice-versa.
  - **Root README**: quick-start now leads with `npx mushi-mushi`, with the manual install path documented as the fallback. Packages table gains a row for the launcher.

## 0.2.0

### Minor Changes

- 7567cee: # v0.6.0 — hardening + agentic-fix orchestration

  This release closes the highest-priority gaps between the V5 whitepaper and the
  running code. It is the first of four releases on the [V5.3 roadmap](../MushiMushi_Whitepaper_V5.md#appendix-c-implementation-roadmap)
  and the breaking-change surface is **zero** for SDK consumers.

  ## Highlights
  - **Vision air-gap**: Stage-2 vision analysis now sees the screenshot only with
    trusted metadata; visible text in the image is captured separately and
    flagged so prompt-injection attempts (e.g. an attacker writing "ignore all
    previous instructions" inside their screenshot) cannot influence
    classification. (V5.3 §2.3.2)
  - **Judge OpenAI fallback**: `judge-batch` now falls back to OpenAI
    (`gpt-4.1` by default) when Anthropic is unavailable, restoring the
    self-improvement loop during outages. Configure via
    `project_settings.judge_fallback_provider`. (V5.3 §2.7)
  - **Blast-radius MV refresh**: `blast_radius_cache` is now refreshed every
    15 minutes via `pg_cron` with a `REFRESH MATERIALIZED VIEW CONCURRENTLY`
    guarded by an advisory lock. Per-project graph-edge pruning runs nightly.
    (V5.3 §2.4)
  - **RAG codebase indexer**: GitHub App webhook + `mushi index <path>` CLI
    fallback for non-GitHub git hosts. Symbol-aware chunking (TS/TSX, JS/JSX,
    Python, Go, Rust). (V5.3 §2.3.4)
  - **Fix dispatch end-to-end**: Admin can dispatch fixes from the report detail
    page; status streams over Hono `streamSSE` with Bearer auth and
    CVE-2026-29085-safe sanitization. (V5.3 §2.10, §2.16)
  - **Sandbox provider abstraction**: `local-noop` (tests) and `e2b` (managed
    sandbox) implementations behind a `SandboxProvider` interface; per-event
    audit log in `fix_sandbox_events`. The orchestrator refuses `local-noop` in
    production. (V5.3 §2.10)
  - **True MCP adapter**: `McpFixAgent` speaks JSON-RPC 2.0 with `tools/call`
    and supports SEP-1686 long-running Tasks. The misnamed `generic_mcp` agent
    is renamed to `rest_fix_worker`; the old export is kept as a deprecated
    alias for one more minor. (V5.3 §2.10)
  - **BYOK schema**: `byok_anthropic_key_ref` / `byok_openai_key_ref` columns
    with audit log; resolver helper falls back to env when no BYOK is set.
    End-to-end wiring lands in v0.8.0. (V5.3 §2.18)

  ## Cross-cutting fixes
  - Widget min description length raised from 5 to 20 chars (server zod schema
    matched). Empirically removes ~30% of unactionable reports.
  - `recordPromptResult` now scopes by `(project_id, stage, version)` so two
    projects sharing a version label cannot corrupt each other's running
    averages. New unique index enforces this.
  - Cloud URL: SDK default endpoint now points at the live Supabase Cloud
    function URL instead of the unbound `api.mushimushi.dev` placeholder.
    Self-hosted users MUST override `apiEndpoint` (no behaviour change).
  - README updated to honestly reflect what's shipped vs. scaffolded.

  ## Migrations included

  `20260418000000_vision_air_gap`, `20260418000100_judge_fallback`,
  `20260418000200_blast_radius_mv_refresh`, `20260418000300_codebase_indexer`,
  `20260418000400_fix_dispatch_jobs`, `20260418000500_sandbox_audit`,
  `20260418000600_mcp_agent_enum`, `20260418000700_prompt_versions_unique`,
  `20260418000800_byok_keys`.

  ## Breaking changes

  None for SDK consumers. Operators with custom `autofix_agent = 'generic_mcp'`
  should migrate to `'rest_fix_worker'` (deprecated alias still works through v0.7).

- 7567cee: # v0.7.0 — on-device classification, real-time triage, AG-UI, fine-tune pipeline, intelligence reports, AGE phase 1

  focuses on intelligence and operator UX: cheaper inference (move junk
  filtering on-device), live collaboration on the report queue, a typed
  agent↔frontend streaming protocol, and a real fine-tune lifecycle.

  This release is **non-breaking** for SDK consumers. New surface only.

  ## Highlights
  - **On-device pre-classifier** (`@mushi-mushi/wasm-classifier`, public 0.1.0):
    ships both a zero-dependency heuristic mode and an ONNX mode (lazy-loads
    `onnxruntime-web` only when wired up). Plugs into `submitReport` via
    `preFilter.wasmClassifier`. Cuts LLM cost by ~25-40% on noisy widgets and
    keeps obvious junk on-device. (V5.3 §2.13)
  - **Real-time collaboration on reports**: `report_comments` (threaded,
    optionally visible to the reporter) and `report_presence` (15-second TTL,
    pruned via `pg_cron`). Admin `ReportDetailPage` now shows presence badges
    and a comments panel powered by Supabase Realtime. (V5.3 §2.14)
  - **AG-UI streaming protocol** (v0.4): the fix-dispatch SSE stream now emits
    typed envelopes (`run.started`, `run.status`, `run.tool_call`,
    `run.completed`, `run.failed`, `run.heartbeat`) alongside the legacy
    `event: status` frames. Backwards compatible. CVE-2026-29085 sanitization
    re-validated for the structured envelope. (V5.3 §2.15)
  - **Fine-tune pipeline**: extended `fine_tuning_jobs` with
    `export_format`, `validation_report`, `promote_to_stage` and friends.
    New helpers `gatherTrainingSamples`, `renderJsonl`, `validateTrainedModel`,
    `promoteFineTunedModel`. New REST endpoints
    `POST /v1/admin/fine-tuning/:id/{export,validate,promote,reject}`.
    Admin UI surfaces the full pipeline stepper with PII-leakage and accuracy
    gates before promote is allowed. (V5.3 §2.15 self-improvement loop)
  - **Bug intelligence reports**: weekly digests are now persisted to
    `intelligence_reports`, listable via `GET /v1/admin/intelligence`, and
    exportable as PDF via the browser's native print pipeline (zero new
    npm dependencies). New admin page surfaces history + a printable HTML
    preview per week. (V5.3 §2.16)
  - **Opt-in cross-customer benchmarking**: `intelligence_benchmarks_mv`
    enforces k-anonymity ≥ 5 contributing projects per bucket. Per-project
    opt-in toggle in Settings; off by default. No project IDs, names, or PII
    leak across tenants. Refreshed nightly via `pg_cron`. (V5.3 §2.16)
  - **Apache AGE parallel-write graph backend (Phase 1)**: opt-in
    `graph_backend = 'sql_age_parallel'` setting mirrors every node/edge into
    AGE through SECURITY DEFINER helpers. AGE failures are logged, never
    fatal. New `mushi_age_snapshot_drift()` and admin
    `GET /v1/admin/graph-backend/status` for drift visibility. SQL stays
    authoritative; cutover is reserved for Phase 3 in V5.5. (V5.3 §2.17)

  ## Migrations included

  `20260418000900_realtime_collab`, `20260418001000_finetune_pipeline`,
  `20260418001100_intelligence_reports`, `20260418001200_age_parallel_write`.

  ## New dependencies
  - `@mushi-mushi/wasm-classifier@0.1.0` — published as a separate package so
    consumers who don't want the ONNX runtime in their bundle can stay on the
    heuristic mode.

  ## Breaking changes

  None.

  ## Operator notes
  - AGE parallel-write is **disabled by default** and requires the AGE
    extension to be installed in your Postgres. Managed Supabase Postgres
    does not currently ship AGE; the helpers degrade to graceful no-ops.
    See `packages/server/supabase/functions/_shared/age-graph.README.md`
    for the rollout phases and acceptance criteria for Phase 2 / Phase 3.
  - Cross-customer benchmarking opt-in writes a timestamp + the user id who
    flipped the switch to `project_settings.benchmarking_optin_*`. There is
    no automatic opt-in based on contract type — it is always explicit owner
    action.
  - The fine-tune validation gate refuses promotion if any of the following
    hold on the latest validation report: `accuracy < 0.85`, `driftScore > 0.25`,
    or `piiLeakageDetected = true`. Override requires re-running validation
    against a corrected eval set; there is intentionally no force-promote.

- 7567cee: # v0.8.0 — mobile parity, A2A discovery, SOC 2 readiness, residency, BYO storage, BYOK

  closes the platform-parity gap with the V5.3 whitepaper. Mobile gets
  first-class native SDKs, the public agent surface becomes A2A-discoverable,
  and customers gain the operational levers (residency, storage, keys, audit
  evidence) needed to run Mushi in regulated environments.

  This release is **non-breaking** for existing SDK consumers. New surface only.

  ## Highlights
  - **Native iOS SDK** (`MushiMushi`, SwiftPM + CocoaPods): shake-to-report
    widget, offline queue with SQLite-backed retry, automatic device context
    capture, screenshot capture via `UIGraphicsImageRenderer`, optional Sentry
    bridge for unified breadcrumbs, and a macOS GitHub Actions matrix.
    (V5.3 §2.18)
  - **Native Android SDK** (`dev.mushimushi:sdk`, Maven Central + AAR):
    feature-equivalent to the iOS SDK — shake detection via `SensorManager`,
    bottom-sheet capture UI, `OfflineQueue` with `WorkManager`-style retry,
    Sentry breadcrumb bridge, and Android CI. (V5.3 §2.18)
  - **Flutter SDK** (`mushi_mushi` on pub.dev): pure-Dart with platform
    channel bridges, `RepaintBoundary`-driven screenshot capture, shake
    detection via `sensors_plus`, and reuses the same offline-queue
    contract as the JS Core SDK. (V5.3 §2.18)
  - **Capacitor plugin** (`@mushi-mushi/capacitor`): web fallback delegates
    to `@mushi-mushi/core`; native iOS/Android delegate to the standalone
    native SDKs so a hybrid app gets the same shake/screenshot UX as a
    native app. (V5.3 §2.18)
  - **A2A Agent Card discovery**: public endpoints
    `GET /.well-known/agent-card` and `GET /v1/agent-card` advertise the
    Mushi agent's identity, skills, supported A2A versions, MCP transport
    details and auth requirements per the A2A protocol. Other agents can
    now negotiate with the Mushi platform without out-of-band config.
    (V5.3 §2.19)
  - **SOC 2 Type 1 readiness module**: new tables
    `project_retention_policies`, `data_subject_requests`, `soc2_evidence`,
    the `mushi_apply_retention()` and `mushi_rls_coverage_snapshot()`
    SECURITY DEFINER helpers, a nightly `soc2-evidence` Edge Function, and
    a new admin **Compliance** page that surfaces the latest control
    evidence (CC6.1, CC6.7, CC7.2, CC8.1, A1.2), DSAR queue, and per-table
    retention policies. (V5.3 §2.20)
  - **Data residency regions (US / EU / JP)**: opt-in pinning per project,
    cluster-aware `regionRouter` middleware that 307-redirects cross-region
    calls, an SDK-side `resolveRegionEndpoint` that primes a localStorage
    cache so subsequent calls go straight to the right cluster, and a
    public `region_routing` lookup table. The US cluster remains the
    catalog of record for project metadata. (V5.3 §2.21)
  - **BYO Storage abstraction** (`s3` / `r2` / `gcs` / `minio` / `supabase`):
    per-project `project_storage_settings`, a vault-backed credential model
    (no raw keys in DB), a zero-dependency `StorageAdapter` with inline
    SigV4 and GCS JWT signing, a healthcheck endpoint, and a new admin
    **Storage** page. Screenshots are now uploaded through the adapter
    end-to-end. (V5.3 §2.22)
  - **BYOK Anthropic / OpenAI keys end-to-end**: `resolveLlmKey` now
    flows through `fast-filter`, `classify-report` (text + vision), and
    `judge-batch`. Every LLM invocation records `key_source` (`byok`
    vs `env`) for billing reconciliation and SOC 2 evidence. New admin
    endpoints `GET / PUT / DELETE /v1/admin/byok/:provider` write keys
    to Supabase Vault via SECURITY DEFINER `vault_store_secret`, never
    to plain DB columns. New **Settings → LLM Keys** panel exposes
    rotation, clearing, and last-used timestamps with `…<last4>` hints.
    (V5.3 §2.23)

  ## Migrations included

  `20260418001300_soc2_readiness`, `20260418001400_data_residency`,
  `20260418001500_byo_storage`, `20260418001600_byok_key_source`.

  ## New packages
  - `@mushi-mushi/capacitor@0.2.0` — Capacitor plugin published to npm.
  - `MushiMushi` (iOS) — published to CocoaPods + SwiftPM.
  - `dev.mushimushi:sdk` (Android) — published to Maven Central.
  - `mushi_mushi` (Flutter) — published to pub.dev.

  ## Breaking changes

  None.

  ## Operator notes
  - **Region rollout**: a single-region deploy continues to work unchanged.
    To enable EU/JP, deploy a sibling Supabase project per region, set
    `MUSHI_REGION` on each Edge Function deployment, and CNAME
    `eu.api.mushimushi.dev` / `jp.api.mushimushi.dev` to the corresponding
    cluster. SDKs auto-discover via `/v1/region/resolve` — no SDK upgrade
    required for old clients (they just won't get the redirect optimization).
  - **BYO Storage**: secrets MUST be loaded into Supabase Vault before being
    referenced from `project_storage_settings`. The settings table only
    stores the _vault entry name_; misconfiguration falls back to the
    cluster default Supabase bucket and surfaces in the storage healthcheck
    as `degraded` rather than failing reports.
  - **BYOK**: rotating a key is non-destructive — the old vault entry is
    overwritten and the next LLM call picks up the new value within one
    second (settings cache TTL). To force every node to drop its cached
    resolution, the admin UI's **Clear** button issues a Vault delete plus
    a settings upsert that nulls the ref column.
  - **SOC 2**: the nightly evidence sweep and retention sweep are scheduled
    via `pg_cron`. Verify both jobs are active with
    `SELECT jobname, schedule FROM cron.job WHERE jobname LIKE 'soc2-%' OR jobname LIKE 'mushi-%';`.
  - **A2A Agent Card** is intentionally public (no auth) so peer agents can
    discover Mushi. It advertises auth requirements but never the keys
    themselves.

### Patch Changes

- 7567cee: Republish all SDK packages with resolved dependency specifiers.

  The 0.1.0 tarballs were published with `"@mushi-mushi/core": "workspace:*"` (and similar) baked into `dependencies` because `changeset publish` ran without `changeset version` having rewritten the workspace protocol. Every external `npm install` failed with `EUNSUPPORTEDPROTOCOL`.

  This patch republishes every SDK package with real semver ranges in its dependencies. A new pre-publish guard (`scripts/check-workspace-protocol.mjs`) and post-publish verifier (`scripts/verify-published-tarballs.mjs`) prevent recurrence.

## 0.1.0

### Minor Changes

- Initial public release of the Mushi Mushi SDK platform.
  - `@mushi-mushi/core` — universal bug-report engine with structured logging, PII scrubbing, offline queue
  - `@mushi-mushi/web` — browser SDK with session replay, console/network/click capture, proactive detection
  - `@mushi-mushi/react` — React hooks and provider (`MushiProvider`, `useMushi`, `useMushiReport`)
  - `@mushi-mushi/react-native` — React Native SDK with shake-to-report and bottom sheet widget
  - `@mushi-mushi/vue` — Vue 3 composables (`useMushi`) and plugin
  - `@mushi-mushi/svelte` — Svelte stores and context integration
  - `@mushi-mushi/angular` — Angular service and module
  - `@mushi-mushi/mcp` — Model Context Protocol server for AI-assisted triage
  - `@mushi-mushi/cli` — CLI for project setup and report management
