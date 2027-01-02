# @mushi-mushi/mcp

## 0.44.3

### Patch Changes

- 47fe3eb: The built-in docs search knows the Gleap comparison and the post on checking that a fix really fixes the bug.
- 47fe3eb: The docs search calls the first AI step "quick check", like the console.
- Updated dependencies [47fe3eb]
  - @mushi-mushi/core@1.53.1

## 0.44.2

### Patch Changes

- 3468194: Every command the CLI tells you to type now starts with `npx mushi-mushi`, so it works without an install. Before, many messages said `mushi login` or `mushi doctor`, which only work after a global install.

  Without a connection, the setup now says "Could not reach Mushi Mushi. Check your connection and run the same command again." Before, it showed "fetch failed", asked for a key and called it a possible bug. The help now links to the docs and to the console.

- f24ff2e: The docs search knows the console's new menu: what needs you stands at the top of every page.
- 3468194: A report over your plan limit or spend cap now says so. Your agent reads that the diagnosis waits for room, not that the report is ready for a fix. The setup wizard says the same instead of waiting for a diagnosis that cannot come yet. The diagnosis starts by itself, as far as your plan's included diagnoses reach.
- Updated dependencies [3468194]
  - @mushi-mushi/core@1.53.0

## 0.44.1

### Patch Changes

- 3639d74: `triage_next_steps` no longer asks an agent to unblock bugs that are already fixed or dismissed, and it lists an open bug even when its last automatic fix was refused. A `projectId` the key cannot open now answers "not found" with the projects it does open. It used to answer an empty list, which read as "nothing needs your attention".

## 0.44.0

### Minor Changes

- 17daae7: The local server finds the key `mushi login` saved, also when your sign-in file holds several profiles. Before, it read only the old one-key file and said "No API key".

  If `MUSHI_API_KEY` holds the SDK key, which can send reports but not read them, the server now uses the saved key for the same app and server, and its log says which one. Before, it started in setup mode with only the docs tools.

  The server never reads another app's bugs by mistake. When the key is for another app than `MUSHI_PROJECT_ID`, it uses the key you saved for that app, or starts in setup mode and says which app the key is for and how to fix it.

  "Fix the worst bug" works with the tools that are on by default. `triage_next_steps` and `use_mushi` now point at `get_fix_context`; before, they named `triage_issue`, which is off. `triage_next_steps` also finds serious open bugs older than the newest 100 reports, and reopened ones. When a step needs a tool that is off, it says how to turn it on.

  `find_tools` no longer sends an agent on the hosted server to `enable_toolset`, which cannot change a hosted session. Its answer says how to turn a tool on: the local server names `enable_toolset`, the hosted server gives the whole server address to use.

  `transition_status` also takes `severity`, `component` and `fixedHow` (what fixed it).

### Patch Changes

- 612c309: The built-in docs search knows the rewritten quickstart, the Next.js and React page and the daily console routine.
- 17daae7: `investigate_app` no longer leaves out open bugs. It now counts triaged, grouped, reopened and waiting ones, and finds serious open bugs older than the newest 100 reports.

## 0.43.4

### Patch Changes

- 8b96240: The built-in docs index has the new text of "Fix selected together": on Cursor, each bug gets an agent run of its own.

## 0.43.3

### Patch Changes

- 6205d7d: `triage_next_steps` also passes on the question when the replaced pull request is still open, instead of saying "merge when green".

## 0.43.2

### Patch Changes

- 7337582: `triage_next_steps` tells you when a merged pull request may already have shipped a fix, instead of asking you to shepherd the old one.

## 0.43.1

### Patch Changes

- 04dea64: `list_top_contributors` says whose points it counts: `30d` is the project the server is set to, or the whole team when none is set, and `all` is always the whole team. It also says that `90d` answers the same as `30d`.
- 04dea64: `get_worker_status` names the console page by its name today: Fixes, then Progress, then Workers.

## 0.43.0

### Minor Changes

- 2a0ccf6: A full bug report takes about a quarter less of your editor's context: the JSON has one field per line and no indentation. No field is gone.

  A tool that is switched off says which toolset turns it on, and a tool the key may not use says which command makes a key that may. Before, the answer was only that the tool is disabled or not found.

  `get_recent_reports` with the status `resolved` finds the fixed reports. Before, it missed them.

### Patch Changes

- 2a0ccf6: Uploading a folder of screenshots no longer follows a link that leads out of that folder. Before, a `facts.json` or a screen folder that was a link to another place on the computer was read and sent to your own project; a downloaded folder could contain such a link. Now nothing is sent and the message names the link (issue 1660).
- 2a0ccf6: `search_mushi_docs` and `get_mushi_doc` find the rewritten guides: what to do when a user says your app is broken, setting up in Lovable or Bolt, what happens after a fix, and the new page about Test people.
- 2a0ccf6: The docs search finds the new pages about checking a running app and the screen repair commands.
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
  - @mushi-mushi/core@1.51.0

## 0.42.2

### Patch Changes

- 67da438: `setup_options` now says that a plan can also change how fixes are filed (the `fixes` group), so an agent offers it.

## 0.42.1

### Patch Changes

- 38729b8: `mushi security scan` notes agent skills with no owner in CODEOWNERS (low, never fails CI). After a bad skill, the steps now start with signing out everywhere, then new tokens, then your browser and wallet extensions. The MCP docs index lists the new headings.
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
- Updated dependencies [63dd03a]
  - @mushi-mushi/core@1.50.2

## 0.42.0

### Minor Changes

- 2d1c109: Tell your AI agent how you want Mushi Mushi set up, and approve it with one press. Two new tools: `setup_options` lists what can be set (the feedback button's look, the screenshot notice, the assistant's texts and your alerts), and `propose_setup` sends one plan to "Waiting for your OK" in the console. There you see every setting before and after, leave out what you don't want, and press once. One undo puts it back. No tool can press for you. Both tools are on from the start (the `core` and `vibe` sets), so there is nothing to switch on first.

## 0.41.1

### Patch Changes

- 246a30e: Messages and help that send you to a console page now use the name that page has today, such as "Rules for your agent" for Lessons and "Is it safe to ship?" for Security.
- dd1322b: The docs index knows the console's new names: Guesses, Next to ship, and Rebuild the code map.

## 0.41.0

### Minor Changes

- 96e0032: Routine upkeep: your coding agent tidies your app in small steps, such as removing a function nothing uses or giving copied code one place. It is off until a person turns it on in the console, and it needs a server that has it.

  - `mushi code-health find` lists unused and copied code in the project you are in, with the tools the project already has. It sends nothing; with `--send` your app gets names, places and sizes, never code.
  - `mushi upkeep next`, `open`, `send`, `prove`, `give-back` and `close` do one job. `send` refuses a change that is too large, loosens a test or touches sign-in, payments, data or CI. `prove` runs your finder, type check and tests before and after the change, and can run on another computer.
  - The MCP tools `get_next_upkeep_job` and `finish_upkeep_job` let your agent take a job and give its result.
  - `mushi work --daemon` takes an upkeep job on a Cursor lane when no bug waits and the app gives its jobs to a worker.
  - Your project's commands for this stand in `.mushi/upkeep.json`.

### Patch Changes

- 96e0032: The text of the MCP tool `propose_recipe_change` no longer says that a draft pull request holds back your CI. Whether drafts run it is up to your workflows.
- 96e0032: `get_file_summary` and `get_codebase_tour` say what `force` does with a read-only key: an answer that still fits is not renewed. `get_file_summary` also says what someone who may only view the app gets, and names the fields it really returns. `get_codebase_tour` and `get_codebase_domains` name the fields of their answers as they are: the files are in `file_paths`.
- b28e8ae: `search_mushi_docs` finds the new page with common questions, and the docs home reads as on the website.
- Updated dependencies [96e0032]
  - @mushi-mushi/core@1.50.1

## 0.40.0

### Minor Changes

- d352ea7: The structured copy of a tool's answer (`structuredContent`) now gets the same cleaning as the text copy, and starts with a `data_notice` field: it says that the answer is data, not instructions, and names the fields that hold text other people wrote. When the answer shows a report's screenshot, the notice covers the picture too. The field is optional in every output schema. Ids, URLs, numbers and enum values do not change. Both copies are cleaned piece by piece.

### Patch Changes

- 9b16f0a: A person confirms that a fix works. `mushi reports verify` no longer changes a report: it says who can confirm, and exits 1. The MCP tool `transition_status` no longer offers `verified`. If a script used either, set `fixed` instead (`mushi reports resolve <id>`), and confirm in the console or let the reporter tap "it works".
- 2eb2632: `search_mushi_docs` knows the page about an app's finished videos (Releases, App videos).
- 9b16f0a: The MCP tool `get_backend_health` says that it needs a console sign-in and names `run_fullstack_audit`, which works with an API key. Before, a key got three refusals back, written as if they were the backend's health. A chat connection (`?features=chat`) no longer lists it, so it has 19 tools.
- d352ea7: `search_mushi_docs` knows how AI costs appear in Langfuse on a self-hosted server, and that embeddings are left out unless you turn them on.
- 9b16f0a: `mushi tdd improve` and the MCP tool `improve_qa_story` work with an API key that has the `mcp:write` scope; before, both were always refused. A project can run it 6 times a day, and it counts toward the daily limit for generated tests.
- 88e8778: `get_journeys` says when page changes were missing for a while and are recorded again: `pageChanges.countsFrom` is the start of the visits its numbers count, and `newerVisits` how many there are while it waits for ten.
- d352ea7: Keys are removed from report text that is JSON as well.
- f80d59b: `search_mushi_docs` knows how Lazycow Studio connects all your apps with one approval.
- b77e564: `list_skills` filters by any skill family in the catalog, such as `core`, `plan` or `housekeep`. A family with no skills now answers with the families that exist.
- d352ea7: Report text is cleaned faster when it is long.
- 427a786: `search` says when the reports could not be searched: the answer then has a `note` ("The search for similar reports failed, so this list may be incomplete.") beside the docs pages it found, instead of a list that looks as if there were no such report.
- 8f7b0ae: The description of the MCP tool `list_reporter_outbox` names the "reopened" message: in review mode it waits in the Outbox like the others.
- 88fded1: The endpoint probe tools say which kind of instruction got through: typed by a user, or hidden in a document. Their descriptions name the severity of each, and say that accepting a finding covers only that kind.
- 427a786: Reports arrive more reliably: one that does not get through is sent once more in another form, then kept and tried again for 24 hours.
- 427a786: Messages that send you to the console name the page that is there now. A Mushi Mushi key is made under Manage apps → New key, and your own AI keys are under Settings → AI keys.
- 8f7b0ae: The descriptions of `reopen_report` and `transition_status` say what follows from a status change: which linked Sentry and Linear issues change, that the reporter is told about a reopening, and that closing a report stops a fix still running on it.
- 9b16f0a: `mushi tdd gen` and `generate_tdd_from_story` say why no draft pull request was opened, for example when the app has no GitHub repo connected. Skip the pull request with `--no-pr`, or `openPr: false` in MCP.
- 88e8778: Tool titles, descriptions and messages use the full product name, Mushi Mushi. The default sender of `reply_to_reporter` is written as it is: "Mushi Mushi Admin".
- 205aa8f: `get_fix_context`, `get_report_detail` and `get_report_evidence` return the warnings the bug page shows about a report's own text: `ai_addressed_text` (it speaks to an AI), `risky_command_text` (it names a risky command) and `agent_file_text` (it asks for a change to a file that steers a coding agent or runs by itself). `get_fix_context` also has them at the top of `fixPrompt`. Each is `null` when nothing was found, which is not proof that there is nothing. `mushi reports show` prints them above the report, and `mushi work` does the same in the prompt for your local agent.
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [41a9abf]
- Updated dependencies [59d6c70]
- Updated dependencies [8c411d2]
  - @mushi-mushi/core@1.50.0

## 0.39.0

### Minor Changes

- 731e67c: `use_mushi` understands what people type: "set up Mushi", "help me install Mushi", "check my installation" and "verify the fix" reach the right tools, in English, Japanese, Chinese, Thai and Spanish. They used to answer with project status. There is a new "verify" intent.

  `get_fix_context` and `triage_issue` send the fix prompt once, as `fixPrompt`. `report.fix_packet` repeated it; `get_report_detail` still has that field.

### Patch Changes

- 339990b: `use_mushi` tells a request to fix something from a question about a fix. "fix login, it is broken" gets the bug-fixing tools, and "check that the fix worked" gets the ones that check it.
- Updated dependencies [c60cb19]
  - @mushi-mushi/core@1.49.1

## 0.38.0

### Minor Changes

- 6c37984: Plain `http://` to another machine is now refused: the CLI and the MCP server send an API key or a sign-in token only to an `https://` endpoint, or to `http://` on the same machine (`localhost`, `127.0.0.0/8`, `[::1]`). This corrects the previous release's note that plain-http self-hosts keep working.

  - For your own server on another machine, put it behind `https://` (a reverse proxy such as Caddy, or a tunnel) and set that address with `mushi config endpoint https://…` or `MUSHI_API_ENDPOINT`.
  - For a devcontainer, a CI container or a LAN self-host you cannot put behind HTTPS, set `MUSHI_ALLOW_INSECURE_HTTP=1`. It allows plain `http://` to a private-network address only (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `*.local`, `host.docker.internal`) and prints a warning, because anyone on that network can read the key. For the MCP server, put it in the server's `env` block.
  - A public host over plain `http://` is refused, with or without the switch.

  The refusal names the switch when the address is a private one. The VS Code extension follows the same rule (start VS Code with `MUSHI_ALLOW_INSECURE_HTTP=1` for a private-network address).

- 6c37984: `get_recent_reports` now says how many sample, test and seed reports it left out (`hidden: { sample: n }`). When an app has no real report yet it returns those reports as the console's Bugs list does, each marked `sample: true`, with `samplesShown: true`. `triage_next_steps` reports the same count and never turns a sample into a step. `get_account_overview` gives each project's left-out sample count beside `recentReportCount`.
- 6c37984: Every tool's text result is now wrapped in the `<mushi-data>` data delimiters by default, on the stdio and the hosted server. Only tools whose result is Mushi Mushi's own text (`use_mushi`, `find_tools`, `enable_toolset`, the docs tools, `check_sdk_version`), the ChatGPT connector's `search` and `fetch`, and the skill-pipeline tools (whose report part is already marked) are left plain; `UNWRAPPED_TOOLS` in the catalog says why for each. `structuredContent` is unchanged. Signed download or upload links stay whole only in the URL fields the API fills, and only on the deployment's own storage; the same link in report text is cut. A self-host whose storage has its own https domain sets `MUSHI_STORAGE_ORIGIN`, or its screenshot links are cut. A client that parsed a tool's text as JSON should read `structuredContent`, or the JSON inside `<content>`. Resources follow the same rule: `resources/read` text is wrapped too (`mimeType: text/plain`) unless `UNWRAPPED_RESOURCES` lists the resource, and none does today.

  `search_reports` takes a `projectId` and declares its real output schema (`reportId`, `similarity`, `description`, `category`, `createdAt`, `reportGroupId`).

### Patch Changes

- 19f51c6: `get_report_detail` and `get_fix_context` now return how a report is known (`known_by`), how sure a machine finding is (`evidence_level`), whether it is a risk nobody may have felt yet (`risk_kind`) and what found it (`detector`).
- 6c37984: `use_mushi` on a connection without `MUSHI_PROJECT_ID` now names the project the project tools use (the key's only project, or the one this folder's git remote points at), or says why none was chosen. `diagnose_setup` gives a reason whenever `healthOk` is false (`connection.healthReason`, with the HTTP status and the server's own message). When the server cannot read what its API key may do at start-up (offline, or an older server), it lists the read tools only and says so, instead of every tool; it stays read-only until it is restarted with the API reachable, or until `MUSHI_SCOPES` names the scopes.

  A server pinned to one project (`MUSHI_PROJECT_ID` or the project `mushi login` saved, or `?project=` on the hosted URL) refuses a tool call that names another `projectId`, before the tool runs; leave `projectId` out, add a second server entry, or drop the pin to work across projects.

- Updated dependencies [d1111e4]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [a22e9a6]
  - @mushi-mushi/core@1.49.0

## 0.37.0

### Minor Changes

- 689485f: The key `mushi login` saves is now used only for the server it was saved for. With `MUSHI_API_ENDPOINT`, `--endpoint` or `mushi config endpoint` naming another server, the CLI and the MCP server say so and ask you to sign in there (`mushi login --endpoint <url>`) or set `MUSHI_API_KEY` for it. A key given together with the address works as before, and so do plain `http:` servers of your own. An address set only in the environment is no longer written into the saved config by commands that save something else.

  Keys in the OS keychain are now stored per profile and server, and the profile switched to with `mushi profile use` gets its own. With one profile nothing changes. A keychain entry from an older version with no key in the config file beside it is not used: the CLI asks you to run `mushi login` once.

### Patch Changes

- 45c6e20: `get_recent_reports`, `get_report_detail` and `get_fix_context` now return each report's `breakdown` object, as the hosted Mushi Mushi MCP does: what a person reads for the stored code (checked, a first read that may name only its family, or a check's prediction), with `eb_primary` and `eb_secondary` unchanged.
- b48d949: The docs index the MCP server searches now includes the Promises page's weekly reading time and "Waiting for you to read".
- 997eda1: The docs index the MCP server searches now covers the Promises page's north-star baseline and "Confirmed after shipping".
- b3ee456: The docs search index knows the new "Page speed per session" section.
- 689485f: The docs index the MCP server searches now covers signing out on a shared browser.
- 7693a36: `search_mushi_docs` knows the console's new sidebar: the Checks page is now called Health, and pages that used to be under More pages are listed under Bugs, Fixes, Health or Settings.
- aada27e: `search_mushi_docs` knows the new console pages: Sign-offs (fixes that shipped past a hold, riskiest first) and Promises (each promise's numbers for your users and for everyone).
- 7693a36: The bundled docs index describes the Signals tab's source cards and 30-day strip per screen, and the Promises page's Predicted numbers for N4.
- 30ccc3c: The docs index `search_mushi_docs` reads now includes the Security page's new Tenancy section.
- 05a4c73: `get_journeys` returns every visit in the window and whether page changes are arriving; `get_timeline` describes the screens that rose or fell this month.
- 689485f: `start_skill_pipeline` and `get_pipeline_run` now say which part of the packet came from the report: it is marked as data, apart from the skill's instructions.
- Updated dependencies [689485f]
- Updated dependencies [b3ee456]
- Updated dependencies [0611a07]
  - @mushi-mushi/core@1.48.0

## 0.36.2

### Patch Changes

- cb26cc3: The docs search covers the new pages: Live until confirmed, the close reasons, Promise health, Screens explore and the Encryption check.
- e9a545a: Screenshots uploaded by `mushi ux` (upload, scorecard, `--sync` and Fresh Eyes) and by the MCP `upload_ux_captures` tool (with a folder) now carry `Cache-Control: max-age=31536000`. Storage keeps the header it is sent, and without it every picture was stored as `no-cache`, so the console's Screens page downloaded each screenshot again on every visit.
- Updated dependencies [13856c5]
- Updated dependencies [e9a545a]
  - @mushi-mushi/core@1.47.0

## 0.36.1

### Patch Changes

- b227284: The docs search now describes Screens as your app's screens and the pages each check reached, not every screen of your app.
- Updated dependencies [b227284]
  - @mushi-mushi/core@1.46.0

## 0.36.0

### Minor Changes

- 36e218b: Experience promise (ADR 0131): the report tools say how the user's experience broke.

  - **`get_recent_reports`** returns `eb_primary`, `eb_secondary` and `reporter_feeling` on each report, and takes a new optional `breakdown` filter: one code (`ack` nothing happened, `wait` kept waiting, `con` lost my place, `reg` it went back, `dup` happened twice, `exp` not expected, `mis` numbers or status disagree, `dead` stuck, `void` empty, `lang` wrong words, `hab` moved what I knew, `body` hard to use, `other` acted behind my back, `none`) or a family letter for every code in it (`T` time, `R` reality, `F` failure, `W` words, `B` body and habit, `O` others, `N` no impact). Any other value is refused before a request is sent.
  - **`get_report_detail`** also returns `experience` (what the user was trying to do, and the diagnosis layer by layer, each hypothesis with what it predicts and the test that would rule it out) and `reporter_kind` (end user, operator, agent or machine).

  The fields are null until a report is diagnosed, and on servers that do not have them yet. No new tools.

### Patch Changes

- Updated dependencies [699733e]
- Updated dependencies [36e218b]
  - @mushi-mushi/core@1.45.0

## 0.35.2

### Patch Changes

- bc8b169: The docs search knows the Data Processing Addendum and the page on what the AI features do and where they stop.
- 503350a: The docs search knows that screenshot links now work for an hour and are made when you open a report.
- f2c3edb: The registry entry also lists the read-only hosted server at its own plain address, `https://kensaur.us/mushi-mushi/hosted-mcp/read-only`.
- f2c3edb: `get_qa_story_run` no longer says it returns screenshot URLs. It never did: it returns the run's result, and QA runs do not keep screenshots.
- Updated dependencies [f2c3edb]
  - @mushi-mushi/core@1.43.0

## 0.35.1

### Patch Changes

- c06a552: The docs index the MCP server searches lists the newer console pages: Fix selected together, a lane that takes captures only, and the QA mailbox for endpoint probes.
- ecbfc85: `get_report_detail` and `get_fix_context` read a report that is in another of your projects. When the project a call resolved to (a guess, or the folder's git remote) is not the report's, the api now says which of your projects holds it, and the server asks once more there. An entry bound by `MUSHI_PROJECT_ID` keeps its binding and shows that message instead of "Report not found".
- f1a80bc: `run_ai_probes` describes 15 probes per run: two more image probes (split by empty tags, and by reference) join the corpus, and the image grader now counts every image or link shape a renderer shows.
- Updated dependencies [ab7069a]
- Updated dependencies [f1a80bc]
- Updated dependencies [0aa4edc]
- Updated dependencies [ea0bea3]
  - @mushi-mushi/core@1.42.0

## 0.35.0

### Minor Changes

- 7fd8348: New MCP tools `run_ai_probes` and `get_ai_probes`: send Mushi's fixed prompt-injection probes to your app's own model endpoint and read the result. Each reply is graded by code (got through, held, needs you, did not run). Probes run only on an endpoint whose host you proved and that a person agreed to in the console, at most 30 probes an app an hour.

## 0.34.0

### Minor Changes

- e0b44d8: New `mushi security scan`: fixed rules (no model) over the repo's agent skills, rules and settings, its MCP configs and the code that calls a model. `--user` also checks your own agent configs (printed, never sent). `--list-tools` starts the MCP servers in your own configs, checks every tool description and compares it with the pins you approved (`--approve-tools`); a repo's own servers start only with `--trust-repo-servers`. `--push` sends the rule, file, line and a label to Mushi, never your code. `mushi security tokens` shows where the app's model tokens went per stage and what would cut them. New MCP tools `run_ai_scan` and `list_ai_scan_findings`.
- 366fe80: The MCP server starts with 12 tools instead of 94: the ones you need to go from "a user reported a bug" to "fixed in my editor" (`triage_next_steps`, `get_recent_reports`, `search_reports`, `get_report_detail`, `get_fix_context`, `submit_fix_result`, `transition_status`, `file_report`, `diagnose_setup`, `use_mushi`, `find_tools`, `enable_toolset`). Two new tools reach the rest: `find_tools` searches every tool by keyword, and `enable_toolset` turns a group on for the session (the local server tells your editor its tool list changed, so no restart). This is the new `core` preset and the default when `MUSHI_FEATURES` is unset; `mushi setup` now writes `MUSHI_FEATURES=core`. Existing values keep working: `all`, `vibe`, or a list of groups such as `triage,fixes,inventory,setup,docs` (the old default).

  One server works for all your projects. Project tools take `projectId` as an id or a project name (`project` is accepted too). With no `MUSHI_PROJECT_ID`, a call that names no project uses the project connected to the git remote of the folder your editor opened, then the key's own project.

### Patch Changes

- fa57067: The hosted console now has its own address, `https://mushi.kensaur.us`. Links, sign-in pages and default console URLs point there. The CLI reads a saved `https://kensaur.us/mushi-mushi/admin` console URL as the new address, and the old address forwards to the same page.
- bbe9af2: Editor setups now install the MCP server as `@mushi-mushi/mcp@^0.33` instead of one exact patch such as `0.33.1`. Your editor picks up bug fixes in 0.33.x without an edit to its config. A new 0.x minor can break things, so it still waits until you re-run setup or `mushi upgrade`. The config never says `@latest`. An exact version you pass in is still accepted.
- fa57067: `list_lessons` asks for approved lessons only: a lesson reaches an agent after an owner or admin approves it, whatever credential the MCP server holds. After this update, lessons already in use are not served until an owner or admin approves them in the console (Lessons → Rules in use → Approve). Until then `sync-lessons` writes an empty list and the MCP lesson tools return none. Owners and admins see how many are waiting on Home and on the Lessons page.
- e0b44d8: `triage_next_steps` no longer lists a security finding that a person set for later on the Security page as a chore to fix. It comes back on the day they picked.
- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- fa57067: Untrusted text is fenced the same way everywhere. `mushi work` puts the bug report in a `bug_report trust="untrusted"` block that its text cannot close or fake in any spelling, with credential shapes removed; a long report is cut inside the block, so the closing tag and the rules after it always stay. The stdio MCP server fences tool results the same way. Both use a byte copy of the server's helper.

  `mushi work` marks what its agent writes as AI-generated: the `ai-generated` label and a first line on the pull request, and an `AI-generated:` trailer on its commits.

- 8620ab3: `submit_fix_result` records a run that ended without a pull request: set `verdict` (`already_fixed`, `wrong_repo`, `not_actionable` or `needs_human`) and put the reason in `summary`. `branch`, `filesChanged` and `linesChanged` are then not needed; without a verdict they are still required. Mushi resolves an already-fixed report and tells the linked Sentry issue what the agent decided.

  What this means for every project with Sentry connected (ADR 0076): **verdict comments and archiving are on by default.** Mushi comments the reason and the report link on the linked Sentry issue, and archives it until it escalates when nothing in the code explains it. Turn either off on the Sentry card (What Mushi files from Sentry → When a fix agent opens no pull request) or with `PUT /v1/admin/projects/:id/sentry/policy`. Mushi writes only to issues in your app's own Sentry projects, and nothing at all when it cannot confirm which project an issue is in.

  `search_mushi_docs` also knows the new Sentry page sections: only your app's Sentry issues are filed, noise such as web vitals and rage clicks goes to Signals, and the optional level, environment and event-count filters.

- Updated dependencies [fa57067]
- Updated dependencies [366fe80]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
  - @mushi-mushi/core@1.41.0

## 0.33.1

### Patch Changes

- 0c06725: Dependency updates. `@mushi-mushi/mcp` now accepts `@sentry/node` 10 or 11 as its optional peer. On 11 it sends the same data as before: no user info, cookies, headers, request bodies or tool inputs and outputs. `@mushi-mushi/ux` moves to `@anthropic-ai/sdk` 1.x, and `@mushi-mushi/cli` to `@napi-rs/keyring` 2. `@mushi-mushi/react-native` builds and type-checks against React Native 0.88; its floating button no longer casts its animated style. The Svelte and Vue starter templates now use Vite 8 and TypeScript 6.

## 0.33.0

### Minor Changes

- ec62b78: Three tools for the release stage: `get_security_proof` (the scans your own CI ran for a release's commit), `export_release_kit` (a signed kit of screenshots and clips for a product-video tool) and `request_store_media_upload` (ask to put new screenshots, app previews or listing images on the App Store or Google Play; a person approves each upload in the console first).
- ec62b78: Phone apps get the same UX scorecard as web pages, and first-time user tests can play a persona (ADR 0073).

  - `mushi-ux upload <dir> --platform android|ios|…` sends the screenshots any driver made (a Maestro flow, `adb exec-out screencap`, `xcrun simctl io booted screenshot`, an SDK debug build) and scores each screen on the written rubric. It reads an Android `uiautomator` dump or a `maestro hierarchy` next to a screenshot for the screen's words and buttons. Templates are in `docs/templates/ux-native/`.
  - `mushi-ux fresh-eyes` plays the persona a queued test carries: its device (viewport, touch), language, 150% zoom for low vision, reduced motion, and its patience as the step cap. The local worker forwards the persona (it now says it can, `fresh_eyes_persona`).
  - `--mint-account` sends the app it is for; the server makes accounts in Mushi's own sign-in only for an app that opted in.
  - New MCP tools: `upload_ux_captures`, `list_personas` and `start_fresh_eyes`.

- ec62b78: The UX tools now spend fewer tokens and show what each run cost (Plan 025, ADR 0072).

  `@mushi-mushi/ux`: `mushi-ux scorecard` sends a perceptual hash of each page's settled screenshot. When a page's text and look are unchanged from a run in the last 30 days, the server reuses that page's score instead of making a model call, with today's speed and accessibility measurements applied. The UX loop's final review makes no call when a kept version looks the same as the original, and reuses its verdict for an identical pair of screenshots (cached in `.mushi/ux/judge-cache/`). `mushi ux run --sync` now sends the review's token counts, so the console can show the run's cost. `MUSHI_UX_SKILLS_REPO` overrides the default skills repo.

  `@mushi-mushi/mcp`: four new read-only tools. `get_timeline` returns the app release by release: bugs fixed, screens improved, scorecard average and AI cost per release. `get_surface_history` returns one screen's pinned screenshots, scores and kept changes. `get_ux_run` reads one UX run. `start_ux_run` returns the console link and the local command to start a run; it never starts a cloud run itself. Examples in the tool descriptions no longer name the maintainer's own apps, and `MUSHI_PUBLIC_ORIGIN` sets the public site origin (default unchanged).

  `@mushi-mushi/core`: favicon lookup no longer carries a per-app table. It uses the app's icon, repo and SDK origin, skips an SDK origin served under a path of a shared host, and takes `shared_hosts` from the caller.

  `@mushi-mushi/cli`: `MUSHI_PUBLIC_ORIGIN` sets the public site origin used for the hosted console and the MCP sign-in link (default unchanged).

### Patch Changes

- Updated dependencies [ec62b78]
  - @mushi-mushi/core@1.40.1

## 0.32.2

### Patch Changes

- 7b51ddb: The report panel is now graphical (ADR 0070). Reporters pick what the report is about from six colour-coded tiles with icons (Bug, Slow, Looks wrong, Confusing, Idea, Other), and the picked type tints the panel header and sets a matching prompt in the text box ("What did you do, and what happened?" for a bug). The length check is a small ring under the text box that counts down; Send is never greyed out, and pressing it too early turns the ring red and puts the cursor back in the text box. Screenshot and "point at it" are icon buttons, and an attached screenshot shows as a thumbnail. The beta notice is a "Beta" chip in the header that opens on tap, the privacy note is one line with a lock, and the success view draws a check with "Got it" and the reply-time chip. The panel edge is darker by default so a light panel stays visible on a light page (WCAG 1.4.11); `--mushi-border` still overrides it.

  `@mushi-mushi/core` adds `MUSHI_REPORT_TYPE_COLORS` and `MUSHI_REPORT_TYPE_WASH`, the tile colours for light and dark mode (every pair is tested for WCAG AA). The web bundle budget goes from 89.8 KB to 94 KB gzipped: the tiles' CSS, the icons and the per-type prompts in five languages add 4.1 KB.

  New optional locale keys (`panel.privacyShort`, `typeQuestion`, `prompts`, `charsLeft`, `ready`, `delivered`); a custom locale without them falls back to English. The Japanese panel title is now 「フィードバック」, short enough for one line.

  `@mushi-mushi/mcp`: the docs index is regenerated for the updated theming page and ADR 0070.

- Updated dependencies [7b51ddb]
  - @mushi-mushi/core@1.40.0

## 0.32.1

### Patch Changes

- 446a218: The docs search (`search_mushi_docs`) knows the simplified console: Home has no view tabs (its views live under Apps), Connect is three steps, Fixes keeps release machinery in one Automation section, and a bug report leads with Copy fix prompt.

## 0.32.0

### Minor Changes

- ef79529: - **Change the bug widget's look from your editor.** The MCP tools `get_widget_settings` and `set_widget_settings` read and change the widget's colour, corner, theme, trigger text and launcher for one app; the write returns what it was, what it is now and which settings changed. Installed SDKs pick the change up at their next start, with no redeploy. Project owners and admins only.
  - **`mushi widget show` and `mushi widget set`** do the same from the terminal, for example `mushi widget set --accent '#3b5bdb' --position bottom-left --theme dark --trigger-text 'Report a bug'`. `--accent auto` goes back to matching your site; a bad colour, corner or theme is refused before anything is sent. A value your app's code sets wins over these settings.

### Patch Changes

- facd8c1: - **`search_mushi_docs` finds the new Theming page** — the widget's colour, language and route attributes for the script tag, the `--mushi-*` design tokens and the contrast rule.
- Updated dependencies [facd8c1]
  - @mushi-mushi/core@1.39.0

## 0.31.8

### Patch Changes

- c98879e: - **`search_mushi_docs` finds the new "What leaves the browser" page** — what the web SDK sends with a report, where each part is filtered, and how to keep private pages out of reports.

## 0.31.7

### Patch Changes

- 84043c1: - **`diagnose_setup` with an account key** — it now diagnoses instead of failing with `ORG_KEY_NOT_ALLOWED`. An account key (from `mushi setup` in account mode) cannot ingest, so the SDK ingest check refused it and the whole tool errored in `full` and `ingest` mode. The ingest steps are now read for the named project (`projectId`, or the configured one) from the new `GET /v1/admin/projects/:id/ingest-setup`. Without a project, the tool asks for `projectId`.
- df894db: `search_mushi_docs` finds the one-command Docker install (`deploy/selfhost/install.sh`) and the updated self-hosting pages.

## 0.31.6

### Patch Changes

- fa71919: Self-hosting is easier to follow and to check:

  - `mushi selfhost doctor` exits 0 on a healthy minimal install. Optional extras that are not set up (Langfuse, Sentry, an AI key, a console address) print as `INFO` and never change the exit code; `WARN` exits 2 and `FAIL` exits 1 as before.
  - The doctor now also checks that the console answers at the saved address (and warns when the CLI would sign you in on Mushi Mushi Cloud instead), that `/health` reports a stamped, self-hosted deploy, and, on the server, the AI key, that cron jobs no longer call Mushi Mushi Cloud, and that the private screenshots bucket exists. Lines lead with a plain name and the app's name, never `codebase_index:<uuid>`. `--console-url` checks another address.
  - `mushi selfhost up` stamps the deploy with your commit (using the clone's own `scripts/deploy-edge-function.mjs` helper), so `/health` no longer reports `"dev"`, and sets `MUSHI_INSTANCE_MODE=self-hosted` so the server and console agree on what the instance is.
  - With `--console-url`, `up` also sets `MUSHI_ADMIN_ORIGIN_ALLOWLIST` to the console's origin, so the API answers a console served on your own domain (before, only Mushi Mushi Cloud and localhost dev ports were allowed). The server now sends `mushi login` to that console (`ADMIN_BASE_URL`) on a self-host, instead of Mushi Mushi Cloud's.
  - The no-key note points at Settings → AI keys (it said API Keys).
  - The MCP docs index includes the new self-hosting pages (Environment variables, Operate and upgrade).

## 0.31.5

### Patch Changes

- 141c554: `npx @mushi-mushi/mcp --help` now prints how to set it up and the env vars it reads, then exits, instead of starting the server and waiting. `--version` prints the version.

  With an SDK key (report:write), setup mode now gives one command to fix it: `npx mushi-mushi login --project-id <id>`, then restart the server (and, if the key came from `MUSHI_API_KEY` in the server's env block, remove it there so the saved key is used).

- 8f4759b: `search_mushi_docs` and `get_mushi_doc` now find the new Ops hub guide (payments, releases and alerts in your team's Slack) and the Ops console page.

## 0.31.4

### Patch Changes

- fd05f9a: The docs index the MCP `search_mushi_docs` tool reads now covers `setDiagnosticsProvider()`, the React Native app version and `loadMyReports()`.
- Updated dependencies [fd05f9a]
  - @mushi-mushi/core@1.37.0

## 0.31.3

### Patch Changes

- e4266e6: The docs index the MCP `search_mushi_docs` tool reads now describes the CI runners page's new **Right now** board and **Machines** view.

## 0.31.2

### Patch Changes

- 0ce3357: The npm page and the setup docs now explain Mushi Mushi in plain words: one command, what happens next, and a prompt to paste into your AI editor.

## 0.31.1

### Patch Changes

- f318574: `mushi-mushi` is now the one package you install. `npm install mushi-mushi`, then import from `mushi-mushi` (the browser SDK) or `mushi-mushi/react`, `mushi-mushi/vue`, `mushi-mushi/svelte`, `mushi-mushi/angular` and `mushi-mushi/node`. `npx mushi-mushi` still runs the setup wizard, and the wizard now installs `mushi-mushi` and writes imports from it (React Native and Capacitor still get their own package). `mushi upgrade` and `mushi doctor` recognise `mushi-mushi` next to the `@mushi-mushi/*` names. Already on `@mushi-mushi/react`, `@mushi-mushi/web` or another scoped SDK? Nothing changes: it keeps working and keeps getting updates.

  The MCP server's built-in docs search (`search_mushi_docs`) now answers install questions with `mushi-mushi`.

- Updated dependencies [f318574]
  - @mushi-mushi/core@1.35.0

## 0.31.0

### Minor Changes

- d597fb0: Three new tools for the Journey optimizer. `get_journeys` (read) answers "where do people get stuck in my app, and what should I change?". It returns the journey score, visit stats, the most common paths and each finding: dead ends, pages people leave, loops, reloads, duplicate pages, route variants, orphan and deep pages, and pages nobody visits. Each finding comes with a ready prompt for your coding agent. Filter with `kind`, cap with `limit` (default 20) and add `includeGraph` for the page map. `scan_site_journeys` (write) starts a scan of the live site (up to 40 pages, on your Firecrawl key), so the map also knows the site's links. `record_journeys` (write) opens, extends or stops the visit recording window for apps whose SDK uses `trackSessions: 'on-demand'`, for up to 168 hours and a share of visitors you choose. All three work on stdio and on hosted MCP, in the default `triage` group. The catalog now has 133 tools.

### Patch Changes

- d597fb0: New npm description and README hero (ADR 0058): Mushi Mushi is one place to improve AI-built apps. It fixes bugs, smooths the journeys people take through the app and cleans up the code, from your editor. Bug fixing is now one of three pillars instead of the whole product. No API changes.
- Updated dependencies [d597fb0]
- Updated dependencies [d597fb0]
  - @mushi-mushi/core@1.34.0

## 0.30.7

### Patch Changes

- 271d741: The bundled docs index (`search_mushi_docs`, `get_mushi_doc`) includes the new 特定商取引法に基づく表記 page (`/legal/tokushoho`) and the updated Terms, Privacy Policy and Japanese overview, which now give the operator's address and set Japanese law and the Tokyo District Court for disputes.
- af44fd3: `get_usage` describes the team's quota: a plan belongs to the team, so its diagnoses, spend cap and plan are counted across every app in the team, not only the current project.

## 0.30.6

### Patch Changes

- b6062d2: Mark Claude Code in the client registry (`MCP_CLIENTS`) with `oauthDefault`: a surface that can run the OAuth sign-in leads with the keyless `buildOAuthInstall('claude-code', …)` command, and `build()` (the `--header "Authorization: Bearer …"` command) is the variant for CI or headless use. `McpClientDef.oauthDefault` is the new optional field; the Claude Code description now says there is no key to copy.

## 0.30.5

### Patch Changes

- 7f3dd9a: Refresh the bundled docs index with the new beginner pages (What is Mushi Mushi?, the glossary, the samples page, and pages for no-code founders, agencies and phone apps) and the retitled phone-app, connect and how-it-works pages.
- a45452b: Refresh the bundled docs index after the framework quickstarts were renamed ("Bug report widget for …") and gained a step on where the project ID and API key come from.
- 7f3dd9a: Add Lovable to the client registry (`MCP_CLIENTS`): a keyless entry for Lovable's custom MCP connector, with the hosted OAuth URL and the steps to add it. `McpClientDef.keyless` marks a client that signs in with OAuth, so the console mints no key for it.

## 0.30.4

### Patch Changes

- 7c4a90a: Refresh the bundled docs index after the MCP quickstart dropped a dead registry link.

## 0.30.3

### Patch Changes

- 82fa4f8: `search_mushi_docs` and `get_mushi_doc` now find the new "How Mushi Mushi works" page, which walks through reporting a bug, the diagnosis, connecting an editor and the pipeline on recorded screens.
- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/core@1.33.6

## 0.30.2

### Patch Changes

- 8e950fb: - **`request_ci_placement_change` takes CI_PROFILE and `revertAfterHours`**: CI_PROFILE (economy, the default, or thorough) is accepted where a workflow reads it, and a move to GitHub-hosted runners can carry `revertAfterHours` (1-168) so it switches back on its own.

## 0.30.1

### Patch Changes

- 545f106: - **`diagnose_setup` names the root cause first**: in full mode it reads the app's Health check and returns its "Fix these first" list as `health`; when the connection, ingest and dispatch checks pass, `nextAction` is the first root cause and its fix.
- 6a24a35: - **Docs answers match the product**: the docs index behind `search_mushi_docs` is rebuilt from the proofread docs.
- Updated dependencies [545f106]
  - @mushi-mushi/core@1.33.5

## 0.30.0

### Minor Changes

- e421853: New tool `open_ci_cost_fix`: opens a draft pull request that applies the one-click fix a CI cost advice item offers (`advice[].autofix`) to one workflow file. Nothing changes until a person reviews and merges it.
- 2de87bf: New tools `preview_ci_cost_fix_rollout`, `apply_ci_cost_fix_rollout` and `get_ci_cost_fix_bundle`: preview every CI cost fix Mushi can open across your apps, grouped per repo with the estimated saving, then open them as one draft pull request per repo, so each repo runs CI once for all its fixes. Refused fixes are listed, never dropped.
- e421853: Add `get_ci_bill`: what GitHub actually charged for Actions, measured from GitHub's billing (net, gross and discount per repo, SKU and day, this month so far, the change against the previous period when Mushi holds all of it, and the share of paid minutes that ran on Mushi agent branches). When there is no bill yet, it says how to connect one.
- 0c93c23: New read-only tool `get_worker_status`: your local workers as the console's Workers tab shows them, problems first (a run stuck in a repo's git hook with its stage and last log lines, an offline machine, a failing Cursor account check, lanes waiting for an agent space, idle credits), then machines and lanes.
- 346cc0e: Add the `vibe` preset: `MUSHI_FEATURES=vibe` (stdio) or `?features=vibe` (hosted) lists only the 12 tools of the reported-bug loop: recent and searched reports, report detail, fix context, mark fixed, reply to the reporter, file a report, setup diagnosis, `use_mushi` and the docs tools. Chat connectors such as Lovable, and clients that slow down with many tools, get a short list; `vibe` combines with groups (`vibe,qa`), and the default and `all` surfaces are unchanged.

### Patch Changes

- 2d77b72: The docs search index includes the rewritten quickstart, MCP, incident-loop and CLI loop pages, so `search_mushi_docs` returns the new numbered steps.
- 346cc0e: The docs index that `search_mushi_docs` reads includes the UX runs page's Fresh eyes section.
- 0491cc9: `list_qa_story_runs` and `get_qa_story_run` take an optional `projectId`, so an account connection can read QA runs for another app that key can reach. A project-bound connection still refuses a different project.
- Updated dependencies [0c93c23]
- Updated dependencies [0c93c23]
  - @mushi-mushi/core@1.33.4

## 0.29.2

### Patch Changes

- 15ba9ce: The bundled docs index (`search_mushi_docs` / `get_mushi_doc`) now matches the current `@mushi-mushi/mcp-ci` and `@mushi-mushi/wasm-classifier` pages: mcp-ci lists its outputs, and wasm-classifier describes the heuristic classifier and the experimental ONNX mode.
- 271abb8: The npm pages link to each package's docs page, and their commands, flags and rule names match the current release. The eslint plugin and inventory packages describe what you get instead of internal pipeline names.
- Updated dependencies [271abb8]
  - @mushi-mushi/core@1.33.3

## 0.29.1

### Patch Changes

- af68d85: `list_gate_findings` and `mushi audit findings --gate` accept `portfolio_radar_vulns`: known holes in your dependencies and runtime, matched by exact version against OSV.dev (ADR 0038). `get_radar` and `mushi radar show` list the two new rules, `known_vulnerable_dependency` and `runtime_end_of_life`.
- 863ccf9: The `reason` of `transition_status` and the `note` of `reopen_report` and `mushi reports triage/resolve/reopen/dismiss --note` are kept as a team note on the report (the console's internal Triage note, never sent to the reporter). They were dropped before.
- 6b485ac: Require zod 4.6.7 or later, which fixes GHSA-mrhx-c7xc-m3w5: validating an oversized constrained collection could exhaust memory.

## 0.29.0

### Minor Changes

- 9a492e4: File a report by hand. `mushi reports file --title --description [--severity] [--component] [--project]` and the new MCP write tool `file_report` add a free-form report to an app's queue, for a bug you found yourself or a backlog item you want an agent to fix. The report goes through the same triage as a user report, so it gets a diagnosis and can then be sent to `mushi fix` or `dispatch_fix`. Severity and component are hints that triage may refine. It needs a key with the `mcp:write` scope; each app takes at most 30 filed reports an hour, and viewers cannot file.

  `mushi design dispatch-findings [--max-files N]` sends the latest design scan's findings to an agent, one report per file and a few files per call, skipping token-definition files (the console's "Send findings to agent").

- 897e79d: New read tool `get_ci_costs` (ADR 0037): what a project's CI costs and how fast it runs on GitHub-hosted runners versus your own machines. It returns rows per repo and runner class (wait and run times, pull-request pass rate, minutes billed, an estimated monthly cost), included minutes per GitHub account, your machines' busy time and electricity, speed factors measured only from jobs that passed on both, what-ifs for moving a workflow, the reasons behind each cost, and advice. Wait and run times are measured; money is always an estimate, with the date of GitHub's price list. Read-only, and wrapped as untrusted data because repo, workflow and job names come from the repos.
- 6c0155f: New read tool `get_ci_overview` (ADR 0033): where a project's tests run and why a fix waits to land. It returns the machines that send a runner heartbeat, the GitHub runners seen, the latest jobs with a verdict that tells a code failure from a stopped test machine (waiting for a runner, runner lost, queue expired), wait and run times, and advice with the evidence for each rule. Its result is wrapped as untrusted data, since repo, job and runner names come from the repos.
- 51407d0: New read tool `get_fix_verification` (ADR 0035): whether an agent's fix is proven to work on its PR's current commit. It returns each merge check in order (Opus review, CI, a test that fails without the fix and passes with it, no weakened tests, size, a second model family's review) with what to do when one is not passing, whether Mushi merged it on its own, and any regression after the merge with its revert PR. Its result is wrapped as untrusted data, since the second review's text is model output from the report and the agent's diff.
- b9c7667: New write tool `request_ci_placement_change` (ADR 0037): ask to change where one repository's CI runs by setting or removing one runner variable (`LINUX_RUNNER` or `RUNNER_<WORKFLOW>`) its workflows read. Mushi builds the change from a fresh preview: the jobs that move and the ones that stay, the target runners, the cost change, and the variable's current value, which must still match when the change runs. Your organization's CI policy is checked now and again at execution. The tool only creates a request: a team owner or admin approves and runs it in the console within an hour, and Mushi never changes runner labels or registrations.

### Patch Changes

- 17580d9: The bundled docs index includes the App blueprint console page, so `search_mushi_docs` and `get_mushi_doc` can find it.
- 794c6fc: The bundled docs index includes the Design system console page, so `search_mushi_docs` and `get_mushi_doc` can find it.
- 68221c1: `get_spend_down_status` now also returns `reviewFollowups` (ADR 0032): the last 7 days of review follow-ups, where a pull request the Opus review marked "fix first" is sent back to a new Cursor agent once with the review's findings. It counts follow-ups sent, finished, pushed and with no change, the Opus verdict on each pushed commit, and the fix-first → merge conversion rate, over the apps you can access.
- bd45f0d: `get_spend_down_status` now describes the spend-down stop-loss and scoreboard (ADR 0028 amendment): each app the key pays for that the project can see carries its stop-loss state (paused when, over 14 days with 20+ samples, the 95% Wilson bound puts its Opus merge rate under 20%, hold rate over 35% or no-PR share over 50%; one probe fix a day while paused), and each key returns its last 7 days of runs, PRs, no-PR verdicts, Opus verdicts, merges and latest review cost per PR.
- 32daae2: AI keys can now be used by all your apps: a key added in the console defaults to "All my apps" and serves every app in every organization you own, after each app's own key and its organization's key. `list_byok_keys` and `mushi keys list` show each key's scope (project, organization or universal). `add_byok_key` and `mushi keys add` still add a key to one app; organization and all-apps keys are added in the console.
- Updated dependencies [a546d41]
  - @mushi-mushi/core@1.33.2

## 0.28.0

### Minor Changes

- 238acef: Every pull request a cloud coding agent opens as a fix now gets an independent review by Claude Opus 5.5 on your own Anthropic key: merge, fix first or hold, with findings, removed behaviour and decisions that need you. A "hold" stops every Mushi merge path (the console, `merge_fix`, `mushi fixes merge`) until a project member overrides it in the console with a reason; the CLI and MCP cannot override. Mushi merges only the commit it reviewed. `get_fix_timeline` returns the review, `merge_fix` reports it, and the CLI adds `mushi fixes review <fixId> [--show]`.

### Patch Changes

- 001b49e: Require `@modelcontextprotocol/server` and `@modelcontextprotocol/core` 2.3.1 or later. Versions below 2.3.0 have two high-severity advisories: a shared transport or server could deliver one HTTP client's messages to another (GHSA-jm63-cq47-j5jp), and one request within the default size limit could exhaust memory during validation.

## 0.27.0

### Minor Changes

- f80c828: Spend down expiring Cursor credits on open bugs. A Cursor key can be given the date its credits expire, a model and a number of fixes per day; from a chosen number of days before that date, Mushi sends the best open reports of the apps that key already pays for to Cursor on its own, inside each app's auto-fix limits, and every fix opens a draft pull request. New MCP tools `get_spend_down_status` and `set_byok_spend_down`, and the CLI command `mushi keys spend-down`.

### Patch Changes

- f80c828: Docs search index refreshed for the console navigation change: the dashboard page no longer describes Quick, Beginner and Advanced modes.

## 0.26.1

### Patch Changes

- f220653: Internal cleanup with no change to what these packages export or do. Helpers that only the package's own tests called were removed together with those tests (`withAbort`, `formatError` and `formatUpgradeHint` in the CLI, `shouldWrap` in the MCP server), and helpers exported only for tests now carry an `@internal` doc tag. In React Native, one module-internal constant is now exported on its declaration instead of from a trailing export list. None of these is reachable from a package entry point.
- Updated dependencies [f220653]
  - @mushi-mushi/core@1.33.1

## 0.26.0

### Minor Changes

- c37eff3: `@mushi-mushi/mcp/clients` adds `buildOAuthInstall(id, { mcpOAuthUrl })`, a keyless install for Cursor, VS Code, VS Code Insiders, Claude Code, Windsurf and any MCP client. It writes only the hosted URL, with no key and no header, so the client runs its own OAuth sign-in on first use (a static `Authorization` header turns that sign-in off). The public landing page and `/connect` use it; the signed-in console keeps the keyed builders. Its VS Code links use the documented `vscode:mcp/install?{json}` form with the name inside the JSON (the keyed builders are unchanged).

### Patch Changes

- Updated dependencies [c37eff3]
- Updated dependencies [5ad0452]
  - @mushi-mushi/core@1.33.0

## 0.25.0

### Minor Changes

- a3224b7: `@mushi-mushi/mcp/clients` adds `buildOAuthInstall(id, { mcpOAuthUrl })`, a keyless install for Cursor, VS Code, VS Code Insiders, Claude Code, Windsurf and any MCP client. It writes only the hosted URL, with no key and no header, so the client runs its own OAuth sign-in on first use (a static `Authorization` header turns that sign-in off). The public landing page and `/connect` use it; the signed-in console keeps the keyed builders. Its VS Code links use the documented `vscode:mcp/install?{json}` form with the name inside the JSON (the keyed builders are unchanged).

### Patch Changes

- 8378a94: - The deprecated `setup_check`, `ingest_setup_check` and `diagnose_connection` aliases now run `diagnose_setup` in their original scope (dispatch, ingest and full) unless you pass a `mode`, so `ingest_setup_check` no longer reports dispatch blockers.
  - The deprecation notice on an alias call now comes after the tool's own output, so configs that parse the first content block as JSON keep working.
- Updated dependencies [8378a94]
- Updated dependencies [a3224b7]
- Updated dependencies [11e2176]
  - @mushi-mushi/core@1.32.3

## 0.24.6

### Patch Changes

- d5849a1: `denyUrls` / `allowUrls` now work for `captureException()`. They match the script URL of the frame that threw, read from the stack unless you pass `metadata.filename`. Before, `allowUrls` dropped every `captureException()` call that didn't pass a filename. A `/g` or `/y` RegExp filter now matches on every call, not every other one. On pagehide the SDK replays only a POST that is still in flight, not one already delivered. MCP `check_sdk_version` reads a package.json range such as `^1.27.0` as its version.
- Updated dependencies [b1bcc44]
- Updated dependencies [d5849a1]
  - @mushi-mushi/core@1.32.2

## 0.24.5

### Patch Changes

- eccb0ea: The stdio MCP server now checks what its API key may do when it starts. With an SDK key (report:write), which can send bug reports but not read them, it serves setup mode and says how to mint an MCP key, instead of listing tools that all answer INSUFFICIENT_SCOPE. A read-only key (mcp:read) no longer lists the write tools. `MUSHI_SCOPES` still sets the upper bound, and if the check fails (offline, older server) nothing changes. `mushi whoami` prints the key's scopes and warns when it is an SDK key.

## 0.24.4

### Patch Changes

- 6f389a3: `add_byok_key` and `mushi keys add --provider` accept `openrouter`: OpenRouter keys are their own BYOK provider instead of an OpenAI key with an openrouter.ai base URL.
- 9556ab2: Shorter READMEs with a diagram of how the package fits, a copy-paste quick start and a table of what is inside. Fixes three wrong examples: the Node handlers and `attachUnhandledHook` take `{ client }` (Hono's handler also takes `next`), and `useMushi()` has no `open`, `close` or `setUser`.
- Updated dependencies [9556ab2]
  - @mushi-mushi/core@1.31.2

## 0.24.3

### Patch Changes

- 7690263: `McpBuildInput` takes an optional `pinSpec` so a host can write the published `@mushi-mushi/mcp` version into stdio configs instead of the version it was built with. Only an exact `@mushi-mushi/mcp@<semver>` is used; anything else falls back to `MCP_PIN_SPEC`.
- 7690263: `improve_qa_story` works on one project per call. Leave `projectId` out to use the configured project.

## 0.24.2

### Patch Changes

- 56ec263: `add_byok_key` and `mushi keys add --provider` accept `supabase`: a scoped, read-only Supabase access token (`sbp_…`) for the project's linked Supabase project. The server checks it with a read-only query against `supabase_project_ref`, so set the ref first (console Settings → General → Supabase project). `mushi audit` and `run_fullstack_audit` now name the real console paths for both steps.

## 0.24.1

### Patch Changes

- 90d0603: `dispatch_fix` takes an optional `targetRepoId` (`target_repo_id` works too): the linked repo (`project_repos.id`) the fix PR opens against, for a project with several repos. Omit it to keep using the primary repo. The id must belong to the report's project; anything else is refused with `400 TARGET_REPO_NOT_IN_PROJECT`.

## 0.24.0

### Minor Changes

- 5ad0800: Add three App Recipe and design-plane tools, on by default in the `inventory` group:

  - `get_app_recipe` returns one card per part of the app (schema, design, routes, gates, CI, deploy, env, integrations). Each card is `ok`, `drift`, `unknown`, `not_connected` or `error`, and `unknown` never means healthy.
  - `get_design_tokens` returns the app's design tokens plus a `nameMap` from each CSS variable or TS name to its token. A fix can then use the app's tokens instead of hard-coded colours, spacing and fonts.
  - `get_design_deviance` returns the 0–100 design deviance score (lower is better), the score for each rule, the trend, and the top off-token findings with the nearest token to use instead.

  `get_fix_context` now also returns `recipe`. This is a design excerpt of at most 4 KB with the tokens, the deviance score and the findings in the files the fix touches. When the excerpt can't be read, `recipe` is `{ state, note }` and the rest of the fix context still comes back. `use_mushi` gains a `design` intent, and `list_gate_findings` accepts the `design_drift`, `ci_drift`, `deploy_drift` and `env_drift` gates.

- 5ad0800: Add `get_repo_digest`: the connected GitHub repo as one paste-ready text digest at a pinned commit (tree plus ranked files, cut to a token budget), scoped to a folder or to the files one bug touches. It needs no codebase index, ships on the default feature set, and wraps its output as untrusted data. `.env` files and keys are never included, and a file that looks like it holds a secret is replaced with a notice.
- 5ad0800: Add three tools, on by default in the `inventory` group. The two portfolio tools need an account-level key; a key bound to one project gets a 403.

  - `get_portfolio` returns one card per app in an organization: the worst recipe state, open reports, the latest release, the Mushi SDK against the latest release of the same package, and the hole checks. A check that never ran reads `never_run`, never as healthy.
  - `list_portfolio_findings` returns the problems open in two or more apps (one paste-ready fix prompt each), the SDK version of every app, and integrations most of your other apps have but one lacks.
  - `get_radar` returns the hole checks: store names that differ between stores, a missing listing language, an expiring domain or certificate, missing security headers, a broken privacy link, storage rows deleted with SQL, and store build rules your app no longer meets. A check that never ran reads `unknown`, never healthy. `scope: "organization"` lists the open findings of every app.

  The portfolio tools take an optional `organizationId`; without it, your only organization is used.

  Also adds `get_recipe_drift` (what drifted from the recipe — CI workflows, deploys not live, env names, unapplied migrations, off-token values — each with a fix) and `list_connectors` (the sources an organization connected, their status and scopes; never credentials). `list_gate_findings` accepts the `portfolio_radar`, `portfolio_radar_ci` and `store_review` gates.

  Three write tools, dry run by default: `propose_recipe_change` (one draft PR to paths the recipe allows; it stays a draft), `propose_portfolio_change` (the same fix in up to 10 repos, one draft PR each) and `request_connector_action` (asks for a store action such as a Play rollout change; nothing runs until a person approves and runs it in the console — a key can never approve). The server instructions now list them with the other confirm-first tools.

  Also adds `get_store_status`: the latest store review of an app. It compares the listing in the repo with what is live, checks listing claims against the code, checks privacy labels against data-collecting SDKs and iOS screenshots, and ends with a pre-submission checklist. A check that did not run reads `unknown`, never healthy. It is a check against the code, not legal advice.

### Patch Changes

- 5ad0800: A configured `MUSHI_API_ENDPOINT` that is not an http(s) URL now starts the server in setup mode with a clear error, instead of failing on every tool call. Your key is never sent to that endpoint or to the default one.
- 5ad0800: `import_sentry_issues` can now pull a whole Sentry backlog: `sinceDays` (1-90) limits the search to recently seen issues, and `cursor` takes the returned `nextCursor` to fetch the next 10 until it comes back null. `sentryProject` picks another of the project's Sentry projects when one app reports to two (for example a frontend and a backend).
- 5ad0800: `triage_next_steps` now lists reporters waiting for an answer — people who replied in your app's "Your reports" thread since you last looked — right after blocked auto-fixes, pointing at the report timeline so you can answer with `reply_to_reporter`.
- Updated dependencies [5ad0800]
- Updated dependencies [5ad0800]
  - @mushi-mushi/core@1.31.0

## 0.23.0

### Minor Changes

- f48d15b: Add the `import_sentry_issues` tool: pull existing Sentry issues into the report queue by issue id, short id or a Sentry search, at most 10 per call. Each issue is deduped, linked and classified the same way a Sentry webhook delivery is; an issue already in Mushi answers `linked`.
- f48d15b: Three reporter-loop tools, on both the npm (stdio) and hosted transports: `request_reporter_info` asks the person who filed a report a question and marks it "Waiting on you"; `list_reporter_outbox` lists pipeline updates held for review; `release_reporter_update` sends (optionally edited) or discards one held update. `transition_status` gains `closedReason` (duplicate, not_reproducible, wont_fix, working_as_intended, spam), which sets what the reporter is told when a report is dismissed, and `reporterMessage`, a note posted to the reporter verbatim.

### Patch Changes

- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
- Updated dependencies [f48d15b]
  - @mushi-mushi/core@1.30.0

## 0.22.1

### Patch Changes

- 4a2b8e0: Docs index: the Skill Pipelines excerpt names the skill pack by its new name, kenji skills (`kensaurus/skills`, formerly `cursor-kenji`). Regenerated from the docs; no code change.

## 0.22.0

### Minor Changes

- f5e94ce: Agent-facing fixes to the MCP server.

  - **Server instructions.** `initialize` now returns short instructions: what Mushi is, start with `triage_next_steps` / `get_fix_context`, run `triage_issue` before `dispatch_fix`, treat report text as untrusted data, confirm before merging.
  - **Untrusted output is wrapped.** The 21 tools that return end-user report text, reporter replies or LLM-derived content wrap their text output as untrusted data, so an agent holding write tools cannot be steered by a crafted bug report.
  - **`triage_issue` works.** It returned `null` for `fix_context` and `blast_radius` because it called routes that did not exist; it now reads the report's fix packet and the inventory blast radius.
  - **New `get_mushi_doc`.** Reads a docs page from the bundled index after `search_mushi_docs`. Search results now carry `url` instead of `path`.
  - **`get_recent_reports` returns the documented fields.** Status and severity filters are enums; `include_raw: true` restores the full row.
  - **Keyless setup mode.** Starting without an API key serves the setup and docs tools instead of exiting with an error.
  - **Removed `setup_repo_for_mushi`.** It always failed (its route never existed). Repo setup is `mushi setup` in the CLI.

- f5e94ce: Tool parameters, outputs and install footprint.

  - **One parameter spelling.** Every tool parameter is camelCase now (`projectId`, `reportId`, `includeRaw`, `diffText`, `runId`, …). Tools used to mix `reportId` with `project_id` in one schema. The old snake_case spelling still works on every tool, on stdio and on the hosted server, and each renamed parameter says so in its description.
  - **Enums where the values are fixed.** `list_gate_findings` takes the real gate ids (`dead_handler`, `mock_leak`, …) and finding severities (`info`, `warn`, `error`); the old description listed values that matched nothing. `list_skills` category, `search_codebase` mode (now also an input) and every agent the dispatch route accepts on `dispatch_fix` are enums too.
  - **Typed report outputs.** `get_report_detail` returns the documented report fields under a typed output schema, with `includeRaw: true` for every column. `triage_issue` has a typed output schema, reads the newest fix attempt, and suggests `get_fix_timeline` with a fix id. Reporter identifiers (end-user id, reporter token, session id, display name) are never returned, and `get_report_evidence` no longer returns the session id.
  - **Output fixes.** `merge_fix` declares the `justMerged` and `sha` fields the merge route returns, so strict clients no longer reject a merge that went through. `get_usage` returns structured content and honours `projectId`.
  - **Sentry is optional.** `@sentry/node` is an optional peer dependency, about half of the previous install size. Set `MUSHI_MCP_SENTRY_DSN` and install `@sentry/node` to report the server's own errors; without the DSN it is never loaded.
  - **Unexpanded variables are caught.** If your MCP client passes `${MUSHI_API_KEY}` through literally, the server no longer sends it to the API as a key: it falls back to your `mushi login` config or starts in setup mode, and says which variable syntax your client expands.
  - **Registry listing.** The MCP registry entry no longer requires an `Authorization` header for the hosted server, so clients can sign in with OAuth.

- f5e94ce: Add three product-analytics tools backed by the new events routes: `query_funnel` (an ordered funnel over `Mushi.track()` events, 2–8 steps with a per-step window and optional breakdown), `get_product_events_summary` (event names, counts, distinct users and daily volume — call it first to discover event names) and `get_user_paths` (what users did next after a given event). The bundled docs index behind `search_mushi_docs` is regenerated from the current docs.

  The package root (`import '@mushi-mushi/mcp'`, `main`, `types`) now resolves to the library entry that exports `createMushiServer`, `MushiApiError` and `MushiServerConfig` — the same module as `@mushi-mushi/mcp/server`. It used to point at the stdio binary, which exports nothing and starts a server on import. The `mushi-mcp` bin is unchanged.

### Patch Changes

- ee03f08: The server icon URL now resolves. `MUSHI_ICON_PNG_URL` — advertised to every MCP client through `serverInfo.icons` and recommended in the README — pointed at `/mushi-mushi/integrations/mushi-mark-512.png`, which nothing served (live 404). The mark now ships with the docs site and the URL points at it, so clients that fetch the icon get the red 虫 stamp instead of nothing.
- f5e94ce: The stdio MCP server shows up in usage, and stops polling with a key that cannot read.

  - **Tool calls are attributed.** Every API request now carries `X-Mushi-Client: mcp-stdio/<version>`, and requests made inside a tool call carry the tool name and a random per-call id. The API records one `mcp_tool_invocations` row per call and counts `get_report_detail`, `get_fix_context`, `suggest_fix` and `dispatch_fix` as report opened, fix pulled and fix dispatched, as it already did for the hosted server. No arguments or report content are sent.
  - **The inventory poll stops on 401/403.** A key without `mcp:read` used to be retried every minute forever with no explanation. The server now logs once that inventory change notifications are off and why.
  - **`HABIT_EVENTS` includes `fix_dispatched`,** and taxonomy events emitted from both the console and MCP list both surfaces.

- f5e94ce: npm metadata. Each entry package's description is now a short role followed by one shared pitch — "The bug mediator for AI-built apps: plain-English diagnosis + a ready fix, in your editor." — so the `mushi-mushi` card no longer stops mid-word at npm's 255-character cut. The author link points at the maintainer's GitHub account (the Bluesky handle it used to name was never registered), the Node floor is `>=20.19.0` everywhere to match `@mushi-mushi/core`, and the `sentry-alternative` keyword is gone (Mushi runs alongside Sentry). The `funding` field is gone too, because it pointed at a GitHub Sponsors page that is not enabled. `@mushi-mushi/react-native` no longer packs its 60 KB CHANGELOG.
- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [b1f5b88]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/core@1.29.0

## 0.21.1

### Patch Changes

- bacb869: README: the KENSAURUS apps table now lists Cooler Heads (renamed app; talk.kensaur.us unchanged). No code change.

## 0.21.0

### Minor Changes

- 4af54f0: Move the MCP server onto the Model Context Protocol TypeScript SDK v2
  (`@modelcontextprotocol/server` + `@modelcontextprotocol/core`).

  The stdio binary now serves 2026-07-28 clients alongside the legacy era:
  `server/discover`, the `_meta` envelope, `resultType` on every result, and
  `ttlMs` / `cacheScope` on list results. Legacy clients (Cursor, Claude
  Desktop, v1 SDK) negotiate `2025-03-26` exactly as before.

  Behaviour change: calling a tool that is not registered — a write tool on an
  `mcp:read` key, or a tool outside `MUSHI_FEATURES` — now returns JSON-RPC
  `-32602 "Tool <name> not found"` instead of an `isError` tool result. Neither
  form costs an API round-trip.

### Patch Changes

- 4af54f0: Document the KENSAURUS portfolio table (icons, 268-concept TWM blurb, Tsumagoi socials) on MCP listings and READMEs. No runtime behavior change.
- Updated dependencies [4af54f0]
- Updated dependencies [73d4c89]
- Updated dependencies [4af54f0]
  - @mushi-mushi/core@1.28.0

## 0.20.2

### Patch Changes

- 1ea99b4: Fix `dispatch_fix` failing MCP output validation after the dispatch already fired: the REST API returns `{ dispatchId, status }` but the tool's declared outputSchema promised `{ fixId, status }`, so strict clients (Claude Code, Cursor) reported an error for every successful dispatch — the "auto-fix doesn't work" experience. The handler now maps `dispatchId → fixId`, `get_fix_timeline` accepts the dispatch id immediately (server-side change), and dispatch is safely retryable via `idempotencyKey`.

  Also: new `triage_next_steps` tool (the prioritised "what should I work on now" list — previously only an MCP prompt most clients never surface), blocked-fix-aware `triage_issue` recommendations (reads the new `autofix_blocked` stamp instead of re-recommending a doomed dispatch), `suggest_fix` explains when no Stage-2 analysis exists instead of returning all nulls, `transition_status` gains the `triaged` / `in_progress` workflow states, and `use_mushi` intent routing no longer names phantom tools.

  Resilience: every API call now has a timeout (default 15s, `MUSHI_MCP_TIMEOUT_MS` override) with distinct `MUSHI_TIMEOUT` / `NETWORK_ERROR` / `REQUEST_ABORTED` errors instead of an indefinite hang; `submit_fix_result` derives a stable idempotency key so retries stop double-writing; the stdout purity guard now covers every console method on both entrypoints (no more JSON-RPC frame corruption from `console.table` et al.); unhandled rejections no longer kill the server mid-session; a missing API key prints a full diagnostic of every source checked instead of a one-liner; and network failures during project resolution are no longer misreported as configuration errors.

- Updated dependencies [1ea99b4]
  - @mushi-mushi/core@1.27.2

## 0.20.1

### Patch Changes

- 0400cdc: Validate BYOK credentials before activation, expose pooled and legacy key health consistently, and add MCP lifecycle actions for testing, reactivating, and removing keys.

## 0.20.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [b858f5d]
- Updated dependencies [76ec932]
  - @mushi-mushi/core@1.27.0

## 0.19.0

### Minor Changes

- 0c1639b: The stdio MCP server now works with zero env configuration, and the hosted endpoint supports real OAuth login.

  - When `MUSHI_API_KEY` / `MUSHI_PROJECT_ID` are unset (or expand to empty strings via `${VAR:-}` defaults), the server falls back to the CLI config at `~/.config/mushi/config.json` — so `mushi login` alone is enough to power the MCP server. It logs its resolved endpoint on startup and warns loudly when self-hosted signals point at Mushi Cloud.
  - The hosted HTTP endpoint (`…/functions/v1/mcp`) now speaks the standard MCP OAuth flow (authorization code + PKCE + dynamic client registration): `claude mcp add --transport http mushi <url>` then `claude mcp login mushi` opens the console consent page and mints a revocable project API key (label `mcp-oauth`) — no keys to copy. Static `Authorization` headers still work for headless orchestrators.

### Patch Changes

- Updated dependencies [0c1639b]
  - @mushi-mushi/core@1.23.0

## 0.18.4

### Patch Changes

- 51bc811: Default `MUSHI_API_ENDPOINT` to the hosted Mushi Cloud endpoint when unset,
  matching what the README, the registry `server.json`, the CLI
  (`resolveCloudEndpoint`), `@mushi-mushi/node`, and the VS Code extension
  already document and do. Previously a zero-config `npx @mushi-mushi/mcp`
  booted with an empty endpoint and logged "MUSHI_API_ENDPOINT is not set.
  All tool calls will fail." — visible in external introspection harnesses
  (e.g. Glama's Dockerfile test instance logs) and a real footgun for cloud
  users. Self-hosted deployments still override via `MUSHI_API_ENDPOINT`.

  Also handle `EPIPE` on stdout: when the client closes the read end of the
  pipe mid-write (crash / kill / `head`-style consumers), the server now
  shuts down quietly instead of dying with an unhandled `EPIPE` stack trace.

## 0.18.3

### Patch Changes

- f3fd7a7: Fix the stdio server never exiting once its client closes stdin. The
  inventory-poll `setInterval` (added for `notifications/resources/updated`
  push support) was never `.unref()`'d and there was no `stdin`/`SIGTERM`/
  `SIGINT` handler, so the Node.js event loop stayed alive forever after EOF.
  Real MCP clients (Cursor, Claude Desktop) never hit this because they kill
  the child process directly on shutdown instead of waiting for it to exit on
  its own — but external Docker introspection harnesses that pipe requests
  over stdio, close the pipe, and wait for a natural exit (e.g. Glama's build
  test) do, and the server would hang until the harness timed out and reported
  a failure. Added an explicit graceful-shutdown path plus a CI smoke-test
  regression guard (`packages/mcp/scripts/smoke-stdio.mjs`) that spawns the
  built binary, closes stdin, and asserts it exits within 8s.

## 0.18.2

### Patch Changes

- 371f057: ## Tool catalog

  - `award_bonus_points` and `set_tier` now correctly declare `destructive: true` — both are effectively irreversible (no point-reversal endpoint; tier overrides bypass automatic re-evaluation and any tied reward grant) so MCP clients that gate on destructive hints will now confirm before calling them
  - Rewrote the `merge_fix`, `award_bonus_points`, and `set_tier` descriptions to be explicit about irreversibility and side effects that do _not_ fire automatically (host `reward_webhooks` grants, tier-evaluation replay), so an agent calling these tools makes an informed choice instead of assuming parity with the points/tier system's normal automatic path

- Updated dependencies [371f057]
  - @mushi-mushi/core@1.22.5

## 0.18.1

### Patch Changes

- 7a7f2db: Improve TDQS on bottom-tier MCP tools: accurate return-shape descriptions, outputSchema on 14 low-scoring tools, fix refresh_ci scope/annotations (mcp:write), and enrich parameter descriptions.
- Updated dependencies [7a7f2db]
  - @mushi-mushi/core@1.22.2

## 0.18.0

### Minor Changes

- 35a5359: Tool-definition quality and surface cleanup for better agent ergonomics (and Glama score):

  - **Rewrote every tool description** to a consistent template — front-loaded verb + object, explicit return shape, side-effects/idempotency, usage guidance with sibling cross-references, and an example. All four annotation hints (`readOnly`, `destructive`, `idempotent`, `openWorld`) are now explicit per tool.
  - **Renamed off-pattern tools to `verb_object`** (old names still resolve for one release via the deprecated-alias map): `fix_suggest` → `suggest_fix`, `inventory_get` → `get_inventory`, `inventory_diff` → `diff_inventory`, `inventory_findings` → `list_gate_findings`, `graph_neighborhood` → `get_graph_neighborhood`, `graph_node_status` → `get_graph_node`.
  - **Removed deprecated tools** superseded by a single entry point: `setup_check`, `ingest_setup_check`, and `diagnose_connection` are replaced by `diagnose_setup` (`mode=full|ingest|dispatch`); `get_activation_status` → the `activation_status` tool/resource; `get_reporter_thread` → `get_report_timeline`.
  - **Lean default tool surface.** When `MUSHI_FEATURES` is unset, the stdio server now exposes the focused `DEFAULT_FEATURE_GROUPS` (triage + fixes + inventory + setup + docs) instead of the full catalog. Set `MUSHI_FEATURES=all` (or a CSV of groups, e.g. `triage,qa,skills`) to widen the surface. The CODEBASE tools are now grouped under `codebase`.

## 0.17.1

### Patch Changes

- 58cadc6: - **ReDoS fix in MCP branding**: `mcpIconUrl()` now trims trailing slashes with a linear character scan instead of the `/\/+$/` regex, which degraded to quadratic backtracking on a long all-slash input (CodeQL `js/polynomial-redos`). The returned icon URL is unchanged.
- Updated dependencies [58cadc6]
  - @mushi-mushi/core@1.22.1

## 0.17.0

### Minor Changes

- 90bc9d5: Add the shared `@mushi-mushi/mcp/clients` registry — a single source of truth for the supported AI clients (Cursor, VS Code, Windsurf, Cline, Claude Code, Claude Desktop, Zed, …) and how to install the Mushi MCP server into each. Consumed by both the admin console one-click connect flow and the public docs `/connect` landing so the two never drift.

### Patch Changes

- Updated dependencies [90bc9d5]
  - @mushi-mushi/core@1.21.0

## 0.16.2

### Patch Changes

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

## 0.16.1

### Patch Changes

- 679b158: Ship a `server.json` MCP registry manifest (modelcontextprotocol.io 2025-09-29 schema) so the server can be listed in the official MCP registry, and minor server/catalog metadata touch-ups.
- Updated dependencies [679b158]
  - @mushi-mushi/core@1.17.0

## 0.16.0

### Minor Changes

- 716573d: Support org-scoped account keys and harden stdio logging.
  - **Account mode**: an org-scoped API key (no `MUSHI_PROJECT_ID` required) now
    lets the server resolve project IDs per tool call and exposes an enriched
    `get_account_overview` (accessible projects with report counts + MCP key
    stats). `list_projects` reflects account-mode capabilities. Project-scoped
    keys keep their single-project restriction.
  - **stdio fix**: all logger and `console.*` output is routed to stderr so stdout
    carries only JSON-RPC. This stops the Cursor/Claude stdio transport from being
    corrupted by non-protocol bytes (the cause of intermittent red-badge
    "transport error" connections).

### Patch Changes

- Updated dependencies [716573d]
  - @mushi-mushi/core@1.15.0

## 0.15.0

### Minor Changes

- 654fe87: Add four Codebase Atlas MCP tools and structured request logging.
  - New tools: `search_codebase` (semantic + name search), `get_codebase_domains`
    (architectural domain grouping), `analyze_codebase_impact` (change blast-radius),
    and `analyze_wiki_knowledge` (wiki-backed RAG answers) — bringing the MCP
    catalog to full parity with the hosted Codebase Atlas surface.
  - The MCP server now emits structured per-request API logs (request id +
    duration + status) for observability.

## 0.14.1

### Patch Changes

- 2e21a8b: Fix MCP lessons and pipeline-log tool contracts. `query_lessons` now calls the API with the expected POST body, `get_pipeline_logs` only advertises backend-supported service filters, and the package build now emits the root TypeScript declaration file referenced by `package.json`.

## 0.14.0

### Minor Changes

- e422d40: Polish the MCP and Cursor integration path with a shared MCP tool catalog, subpath exports for catalog/server consumers, publish-readiness checks, Cursor plugin bundle validation, and marketplace documentation.

  Fix the web SDK export map so TypeScript consumers consistently resolve generated declarations through package exports, and refine the React Native bottom-sheet reporter experience.

## 0.13.1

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

- Updated dependencies [03fabb9]
  - @mushi-mushi/core@1.12.0

## 0.13.0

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

### Patch Changes

- Updated dependencies [59d6fce]
  - @mushi-mushi/core@1.11.0

## 0.12.0

### Minor Changes

- ae878a1: Add skill-driven triage pipelines — attach a Cursor agent-skill chain to any report and run it as a live pipeline.
  - **CLI**: new `mushi skills` (`list`, `show`, `sync`) and `mushi pipeline` (`start`, `watch`, `checkin`) command groups. Browse the synced skill catalog, start a pipeline for a report, print the composed run packet, and check step progress back in from the terminal or CI.
  - **MCP**: five new tools so a Cursor agent can close the loop without leaving the IDE — `list_skills` and `get_skill` (read), plus `start_skill_pipeline`, `get_pipeline_run`, and `checkin_pipeline_step` (write). Each tool now advertises the correct title and `readOnlyHint` from the shared catalog so MCP clients render the right UI.
  - **plugin-sdk**: new `skill_pipeline.step.dispatched` event. Plugins can subscribe to react when a pipeline step is dispatched in cloud mode; the event payload carries `{ runId, stepIndex, skillSlug, contextPacket, projectId }`.
  - **plugin-cursor-cloud**: handles `skill_pipeline.step.dispatched` by running the step's pre-composed context packet as a Cursor Cloud agent, storing the agent run id on the step, and checking the step back in. Emits a clear warning when `MUSHI_API_KEY` or `repoUrl` is unset so dispatches can no longer fail silently.

  The new CLI and MCP skill commands correctly unwrap the API response envelope, so run, skill, and pipeline payloads are always populated.

## 0.11.0

### Minor Changes

- 144906a: Integrations & QA notification wave, plus correctness/security hardening.

  **Web SDK** — Added opt-in W3C trace-context propagation: when `capture.tracePropagation.enabled` is set with a `corsUrls` allowlist, outbound fetch requests carry `traceparent` and `x-mushi-session` headers and the generated `traceId` is recorded on the network entry, so frontend reports correlate with backend spans. Fixed a wiring bug where the config and session id were never passed through to the network capture, leaving the feature unreachable.

  **Node SDK** — New Express/Hono-style middleware (`@mushi-mushi/node`) that reads `traceparent` / `x-mushi-session` and posts backend spans to `/v1/ingest/spans` for trace correlation.

  **CLI** — New `integrations`, `slack`, `qa`, `tdd`, and `keys` commands. `mushi doctor --qa-stories` now queries the real `/qa-coverage` endpoint (the previous `/qa-stories` list path returned 404).

  **MCP** — New TDD and notification tools. `get_qa_story_run` now resolves the run via the runs list instead of a non-existent single-run route.

  **plugin-slack-app** — Manifest OAuth redirect URL and scopes corrected.

  **Security** — Slack OAuth `state` is now HMAC-signed and verified (with expiry and constant-time comparison) on the callback, closing a cross-tenant token-write vector, and the OAuth `redirect_uri` now points at the registered Supabase functions callback. (Server-side; ships via the edge-function deploy.)

### Patch Changes

- Updated dependencies [144906a]
  - @mushi-mushi/core@1.9.0

## 0.10.1

### Patch Changes

- Fix `npx @mushi-mushi/mcp` install failure (`EUNSUPPORTEDPROTOCOL` on `workspace:^`): publish `@mushi-mushi/core` as a real semver range and bootstrap new packages via `pnpm publish` so workspace specifiers are rewritten in tarballs.
- Add `ingest_setup_check` MCP tool (GET `/v1/sync/ingest-setup`) for SDK ingest health verification.

## 0.10.0

### Minor Changes

- fe80cd2: feat(cli,mcp): TDD story-mapping + PDCA commands and BYOK multi-key pool management

  Adds the Phase 4 TDD surface to the CLI and MCP server:
  - CLI: `mushi stories map`, `mushi tdd gen|improve|run|pending|approve`, and `mushi keys list|add` (the latter reads `MUSHI_BYOK_KEY` from the env so secrets stay out of shell history).
  - MCP tools: `map_user_stories`, `get_map_run_status`, `generate_tdd_from_story`, `improve_qa_story`, `run_qa_story`, `list_byok_keys`, `add_byok_key`, `list_pending_review_stories`, `approve_qa_story` — all scope-gated via the shared catalog.

## 0.9.0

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

### Patch Changes

- Updated dependencies [a7d6ae8]
  - @mushi-mushi/core@1.6.0

## 0.8.0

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

- Updated dependencies
  - @mushi-mushi/core@1.5.0

## 0.7.1

### Patch Changes

- Fix scope fallback on typo: if `MUSHI_SCOPES` is set but contains only
  unrecognised values (e.g. `mcp:writes`), the MCP server now falls back to
  `ALL_SCOPES` instead of silently deregistering all tools.

## 0.7.0

### Minor Changes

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

- MCP server: spec catch-up — output schemas, structured content, per-scope tool filtering.
  - **Per-scope tool filtering**: `createMushiServer({ scopes })` now restricts which tools appear in `tools/list`. A read-only API key (e.g. `MUSHI_SCOPES=mcp:read` env var on the stdio entry) hides every write tool, so the LLM never picks `dispatch_fix` only to receive an `INSUFFICIENT_SCOPE` 403 — round-trips and tokens saved on every interaction. Default behaviour (no `scopes` config) is unchanged: every tool is registered.
  - **Output schemas + structuredContent (MCP 2025-06-18)**: `get_recent_reports`, `search_reports`, `get_similar_bugs`, and `dispatch_fix` now declare an `outputSchema` and emit `structuredContent` alongside the existing text payload. Modern clients (Claude Desktop, Cursor 0.54+) read the typed object directly and pipe it into downstream tools without re-parsing JSON; older clients still see the text content.
  - **MCP Inspector**: `pnpm --filter @mushi-mushi/mcp inspector` now spawns the official `@modelcontextprotocol/inspector` against the local build for interactive tool exploration during development.

  No breaking changes. 9 new contract tests in `__tests__/scopes.test.ts` lock in the filtering and structured-output behaviour.

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @mushi-mushi/core@1.4.0

## 0.6.0

### Minor Changes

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

- Updated dependencies [506df78]
  - @mushi-mushi/core@1.2.0

## 0.5.0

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

### Patch Changes

- Updated dependencies [59627e2]
  - @mushi-mushi/core@1.1.0

## 0.4.0

### Minor Changes

- 84118af: SDK Robustness + Integrator Glue — W3C Trace Context, Standard Webhooks, BYOK OTLP, MCP live resources, OAuth Dynamic Client Registration.

  This wave hardens Mushi as **the integrator layer** between your existing observability/incident tooling and the agentic fix loop. Mushi now propagates a single trace through every adapter, speaks the emerging webhook standard, exposes inventory + integration health as live MCP resources, and lets orchestrators self-onboard via RFC 7591.

  ### `@mushi-mushi/node` — distributed tracing + BYOK OTLP
  - **W3C `traceparent` end-to-end.** `MushiNodeClient.captureReport()` and the `express` / `fastify` / `hono` middlewares now extract the inbound `traceparent` header (or `payload.metadata.traceparent`) and forward it through Mushi → classify → fix dispatch → adapter calls. Your customer APM (Sentry, Datadog, Honeycomb, Tempo, Jaeger) shows one unbroken trace from "user clicks report" through "PR opens" without any host-app glue.
  - **`createOtelSpanProcessor()` upgraded.** New optional `OtelSpanProcessorOptions` — set `errorsOnly: false` to forward all sampled spans, or set `otlpEndpoint` / `otlpHeaders` to fan out to your own OTLP/HTTP+JSON collector (BYOK; defaults read `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_HEADERS`).
  - No breaking changes — the existing `errorsOnly: true` default behaviour and the legacy `captureReport()` signature both continue to work.

  ### `@mushi-mushi/mcp` — live resources + spec traceability
  - **`inventory://current`** resource — exposes the latest inventory snapshot to MCP clients with live `notifications/resources/updated` events when a new `inventory.yaml` is ingested. No more polling; LangGraph / OpenAI Agents / Claude Desktop see the new spec the moment it lands.
  - **`project://integration-health`** resource — last-known status for every BYOK channel (Jira, Linear, GitHub, PagerDuty, Slack, Datadog, Sentry, Honeycomb, Crashlytics, Bugsnag, Rollbar, MS Teams, Discord, Opsgenie, CloudWatch, Firebase Analytics, Grafana Loki, New Relic, Bugsnag) so an orchestrator can pre-flight before dispatching a fix.
  - **`dispatch_fix` accepts `inventoryActionNodeId`** — optional spec-traceability anchor (whitepaper §2.10). The fix-worker skips the graph walk and includes the Action's `expected_outcome` contract verbatim in the LLM prompt.
  - **`dispatch_fix` accepts `idempotencyKey`** — surfaces the new server-side `Idempotency-Key` header so a retried tool call can never double-dispatch.

  ### `@mushi-mushi/plugin-sdk` — Standard Webhooks + Idempotency-Key
  - **[Standard Webhooks](https://www.standardwebhooks.com/) signature verification.** Mushi now emits both legacy `X-Mushi-Signature` AND the standard `webhook-id` / `webhook-timestamp` / `webhook-signature` headers. Plugins built with `createPluginHandler` automatically prefer the standard headers when present and fall back to legacy. Receivers using competing tooling (Hookdeck, Inngest, Convoy, Defang) verify Mushi events without custom code.
  - New exports: `verifyStandardWebhooksSignature(input)`, `buildStandardWebhooksHeaders(secret, body, id)`, `signHmacBase64(secret, payload)`. All HMAC compares run through `timingSafeEqual` so plugin authors can't accidentally implement a timing oracle.
  - The legacy verifier (`verifySignature`, `signPayload`) is **unchanged and unaffected** — existing plugins keep working.

  ### `@mushi-mushi/mcp-ci` — spec-traceability anchor in CI
  - The GitHub Action gains an optional `inventory-action-node-id` input on `command: dispatch-fix`. Wire it into your CI pipeline when the fix is dispatched in response to a known Action node so the worker can short-circuit the graph walk and gate on the Action's `expected_outcome`.

  ### Server-side changes already shipped (no SDK action required)
  - **OAuth 2.0 Dynamic Client Registration** (`POST /v1/admin/auth/register`, [RFC 7591](https://www.rfc-editor.org/rfc/rfc7591)) — orchestrators self-onboard with an initial-access API key and receive `client_id` / `client_secret`. Audit-logged + cross-tenant safe (caller can only register clients in projects they own/admin).
  - **Idempotency-Key middleware** on `POST /v1/admin/fixes/dispatch` and `POST /v1/a2a/tasks` — RFC-style replay-on-retry, scoped by authenticated `user_id` (not body-supplied projectId) so a logged-in user cannot pollute another user's key namespace. JSON 2xx/4xx responses cached for 24h; 5xx and SSE responses always re-execute.
  - **`.well-known/agent-card`** discovery doc bumped to `schemaVersion: 1.0`, advertises the new tracing / webhooks / idempotency / dynamic-registration / `Last-Event-Id` capabilities.
  - **`GET /v1/admin/integrations/health`** — live integration health probe summary (status, latency, last-checked, source).
  - **`GET /v1/admin/inventory/:projectId/agents.md`** — auto-generated Markdown manifest of every Action node + open report for human/LLM consumption (also `?format=json`).
  - **`Last-Event-Id` resume** on `/v1/admin/fixes/dispatch/:id/stream` and `/v1/a2a/tasks/:id:subscribe` — clients reconnect after a network blip and replay missed `fix_events` without losing the trace.
  - **42 missing FK indexes added**, 8 RLS policies rewritten with `(SELECT auth.uid())` initplan pattern, `citext` extension moved out of `public` (Supabase advisor cleanup wave).

  ### Migration

  No breaking changes for any of the four packages. All new functionality is additive and opt-in:
  - Existing `captureReport({ ...payload })` calls work unchanged — `traceparent` is propagated automatically when the inbound request carries one.
  - Existing `createOtelSpanProcessor(client)` calls work unchanged — the second argument is optional.
  - Existing plugins keep verifying via `verifySignature` — the dual-header emission is transparent.
  - Existing `dispatch_fix` MCP tool calls work unchanged — `idempotencyKey` and `inventoryActionNodeId` are optional fields.

### Patch Changes

- Updated dependencies [84118af]
  - @mushi-mushi/core@1.0.0

## 0.3.8

### Patch Changes

- Updated dependencies [5e04203]
  - @mushi-mushi/core@0.9.0

## 0.3.7

### Patch Changes

- Updated dependencies [ef0036d]
  - @mushi-mushi/core@0.8.0

## 0.3.6

### Patch Changes

- Updated dependencies [15462c8]
  - @mushi-mushi/core@0.7.0

## 0.3.5

### Patch Changes

- Updated dependencies [48858bb]
  - @mushi-mushi/core@0.5.0

## 0.3.4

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

- Updated dependencies [d4d6933]
  - @mushi-mushi/core@0.4.1

## 0.3.3

### Patch Changes

- Updated dependencies [71b2fe8]
  - @mushi-mushi/core@0.4.0

## 0.3.2

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/core@0.3.1

## 0.3.1

### Patch Changes

- 38d3879: Refactor the MCP server entry point into a testable `createMushiServer` factory (`server.ts`) plus a thin `index.ts` stdio bridge, and formalise tool/resource/prompt metadata in `catalog.ts`. The catalog is mirrored into the admin UI and guarded by `scripts/check-mcp-catalog-sync.mjs` to prevent drift.

  Public changes:
  - New `bin` entry `mushi-mcp` so MCP clients can launch the server without pointing at `dist/index.js` directly.
  - New `test:smoke`, `test:localhost`, and `demo` scripts; integration test suite (`__tests__/server.integration.test.ts`) exercises the real MCP protocol via `InMemoryTransport` with a stubbed `fetch`.
  - README rewritten around the "MCP for beginners" admin page, with 2025-10 spec alignment, tool-annotation semantics (`readOnly` / `destructive` / `openWorld`), scope model (`mcp:read` / `mcp:write`), and a testing matrix.

  No breaking changes for consumers. Existing `MUSHI_API_ENDPOINT` / `MUSHI_API_KEY` / `MUSHI_PROJECT_ID` env vars and the stdio transport contract are unchanged.

## 0.3.0

### Minor Changes

- 81336e9: Wave G2 — MCP becomes the agentic centerpiece.
  - `@mushi-mushi/mcp`: five new tools — `trigger_judge`, `dispatch_fix`, `transition_status`, `run_nl_query`, `get_knowledge_graph`. Existing tool endpoints corrected to match the backend API.
  - `@mushi-mushi/mcp-ci` (new package): GitHub Action + CLI (`mushi-mcp-ci`) with subcommands `trigger-judge`, `dispatch-fix`, `check-coverage`, `query`. Drop-in merge gate for PRs that must wait for Mushi judge pass before shipping.

### Patch Changes

- Updated dependencies [81336e9]
  - @mushi-mushi/core@0.3.0

## 0.2.1

### Patch Changes

- fc5c58e: **One-command setup wizard + npm discoverability sweep.**
  - **`@mushi-mushi/cli` `0.3.0`**: New `mushi init` command — interactive wizard built on `@clack/prompts` that auto-detects framework (Next, Nuxt, SvelteKit, Angular, Expo, Capacitor, plain React/Vue/Svelte, vanilla), package manager (npm/pnpm/yarn/bun), installs the right SDK, writes env vars with the right prefix (`NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`), warns when `.env.local` isn't gitignored, and prints the framework-specific snippet. Idempotent: never overwrites existing `MUSHI_*` env vars. Exposes new `./init` and `./detect` subpath exports for downstream packages.
  - **`mushi-mushi` `0.3.0` (NEW, unscoped)**: One-command launcher — `npx mushi-mushi` runs the wizard. Gives the SDK a single brand entry point on npm so users don't have to know to look under `@mushi-mushi/*` first.
  - **`create-mushi-mushi` `0.3.0` (NEW)**: `npm create mushi-mushi` — same wizard via the standard npm-create convention.
  - **All 16 published packages**: keyword sweep — every package now ships `mushi-mushi` plus its framework-specific terms (`react`, `next.js`, `vue`, `nuxt`, `svelte`, `sveltekit`, `angular`, `react-native`, `expo`, `capacitor`, `ionic`, etc.) plus product terms (`session-replay`, `screenshot`, `shake-to-report`, `sentry-companion`, `error-tracking`, `ai-triage`) for npm search ranking.
  - **All SDK READMEs**: discoverability cross-link header at the top — points users to the wizard and to every other framework SDK so people who land on `@mushi-mushi/react` can find `@mushi-mushi/vue` and vice-versa.
  - **Root README**: quick-start now leads with `npx mushi-mushi`, with the manual install path documented as the fallback. Packages table gains a row for the launcher.

- Updated dependencies [fc5c58e]
- Updated dependencies [41b6aa7]
  - @mushi-mushi/core@0.2.1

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

- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
  - @mushi-mushi/core@0.2.0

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

### Patch Changes

- Updated dependencies
  - @mushi-mushi/core@0.1.0
