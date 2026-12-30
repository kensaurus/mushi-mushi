# 0101. AI security scans for vibe-coded apps: agent setups, MCP servers and model calls

Status: Accepted (2026-12-04). The owner asked for Mushi to scan for AI security
("promptfoo ... skills janitor ... skillspector ... token optimizer ... claude code
router ... squeeze ... snyk agent scan ... take all the good parts of each ... and
dont implement the pain points"), through the lead of the 2026-12-04 run (item N4).
Date: 2026-12-04

Extends ADR [0095](0095-security-check-for-supabase-apps.md): the Security page gains a
second section, "AI and agents", with the same rules (findings are reports, "closed"
needs proof, overrides are a person's, "secure" is never said). Applies ADR
[0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §7 to guesses.

## Context

An app built with AI tools ships three new kinds of risk that no scanner Mushi runs
looks at:

- **The agent setup in the repo.** Skills, rules and instruction files (`.claude/skills`,
  `.cursor/rules`, `AGENTS.md`, `CLAUDE.md`) and agent settings
  (`.claude/settings.json`). A skill can hide orders in invisible Unicode, pipe a
  download into a shell, or read SSH keys and send them out. SkillSpector found
  vulnerabilities in 26.1% of 31,132 public skills.
- **MCP servers.** Configs carry literal tokens, run `npx -y pkg@latest` (a new release
  can change the tools after you trusted them), reach the whole disk, or combine
  untrusted input, private data and a way out (the "lethal trifecta"). Tool
  descriptions can carry orders only the model reads.
- **The app's own model calls.** A model key in a `NEXT_PUBLIC_`/`VITE_` variable or
  in browser code, request text in the system prompt, model output rendered as HTML or
  run as code, model tools that run shell commands.

The tools that look at these each hurt somewhere (research: the run's
`research/ai-security-2026-12-04.md`). snyk agent-scan sends server configs to its API,
needs a token and starts stdio servers. SkillSpector needs Python 3.13 and an LLM key,
and its answer is a score. promptfoo generates and grades through hosted inference by
default, with telemetry on. skills-janitor is shell scripts on one machine.

## Decision

1. **One scanner, fixed rules, no model.** `_shared/ai-scan/core.ts` holds three
   scanners (agent_rules, mcp_config, llm_calls) and the rule table: title, why, fix,
   OWASP ids (LLM Top 10 2025, Agentic Top 10 2026), whether the rule is a guess.
   It has no imports and is byte-identical in `packages/cli/src/ai-scan/core.ts`
   (asserted by a test), the radar's pattern. Static rules are never critical: critical
   needs proof (ADR 0095 §4), and a static scan proves nothing live.
2. **Code stays where it is.** The CLI (`mushi security scan`) reads the repo on the
   developer's machine or in CI. `--push` sends only the rule, file, line, a fixed label
   and a sentence built from them; never file text, never a tool description. The
   server rebuilds severity, scanner and key from its own rule table and ignores the
   caller's. "Scan now" reads the connected GitHub repo at one pinned commit through
   the app's own GitHub App token (Mushi is already trusted with the repo); file text
   is scanned in memory and dropped. No third party sees customer code.
3. **Your own configs stay on your machine.** `--user` scans `~/.claude.json`,
   `~/.cursor/mcp.json`, `~/.claude/skills` and the rest, and prints the result. It is
   never pushed: they describe a person's machine, not the app.
4. **Starting MCP servers is a choice, and a repo's servers are someone else's
   command.** `--list-tools` starts the servers in your own configs only, lists their
   tools over stdio or HTTP (literal headers only; a `${VAR}` header is left out), and
   checks the descriptions. A repo's MCP config is started only with
   `--trust-repo-servers`. Unpinned packages are flagged statically, with no need to
   start anything.
5. **Pins cover the whole tool, and a person approves them.** A pin is sha256 of the
   tool's name, description and input schema (agent-scan's pin hashes only the
   description, its issue #482). Locally: `--approve-tools` writes
   `~/.mushi/mcp-pins.json`. For the team: the latest CLI run's hashes of the repo's
   own servers become the pins when a person clicks Approve in a console session
   (`jwtAuth`, audited). A listed tool whose hash differs is `mcp_tool_changed`, high.
6. **Facts are bugs; guesses are listed.** A fact at medium or above becomes an
   `ai_scan` report (one open report per rule, file and label; `classified`, so "Fix it"
   works). Guesses (injection wording, toxic flow, request text in the system prompt,
   output into a sink, tools that run commands, no output limit) and low or info
   findings are listed on the page under "Worth a look" and never filed (ADR 0075 §7).
7. **Closed means a full re-scan no longer finds it.** A report closes as verified
   (`custom_metadata.resolution.kind = 'ai_rescan'`) only when the scanner that found
   it read everything this run: the CLI at the git root with no file limit hit, or the
   GitHub read with the tree complete and every file read. A run in a sub-folder, a
   truncated run, or the GitHub read's capped source pass (300 files) closes nothing it
   may not have read, and the page says so. A tool-pin finding closes only on a run
   that listed tools. An agent's "already fixed" never closes one (agent-verdict.ts),
   and a merged fix re-scans the repo at once (fix-merge.ts). A dismissed key is never
   filed again; a proven-closed one that comes back reopens.
8. **Who may push.** `POST /v1/ingest/ai-scan` needs a key with `mcp:write` (or a console
   session). An agent-scope key is refused from a browser, so the public SDK key, which
   ships in every app bundle, can never push a clean run that closes findings.
9. **Overrides are a person's.** Per app, in a console session only: turn a rule off
   (stops new reports, never closes one) or accept one finding as meant to be this way
   (by key, with a reason and a date). Both are audited and listed.
10. **One Security area.** The page keeps one status line per section and one main
    action (Scan now). MCP: `run_ai_scan` (write) and `list_ai_scan_findings` (read,
    untrusted-wrapped). Routes live in `api-loop` (api size budget); the GitHub scan
    runs in the existing `security-check` function (`kind: 'ai_scan'`), no new function.

11. **Token use, from Mushi's own metering** (claude-code-router and squeeze's good
    parts, without a proxy in the request path). `_shared/ai-scan/token-report.ts`
    reads `llm_invocations` for the app (30 days, newest 10,000 calls) and reports per
    stage: calls, share of spend, input median and p95, cache read rate, models,
    failures. Suggestions fire only past named thresholds (`TOKEN_RULES`): prompt
    caching, trimming oversized context, trying a smaller model on the stage's golden
    set (ADR 0089; never switched automatically), fixing failing calls first.
    `GET /v1/admin/projects/:id/ai-scan/tokens`, `mushi security tokens`, and a
    "Token use" panel opened on request.

## Not built now (designed here, phase 2)

- **Probes against the app's own model endpoint** (promptfoo's good part): opt-in per
  app, only against the app's verified site origin (the hosts ADR 0095 already trusts),
  a fixed corpus per OWASP id in the shape of the S8 injection corpus, canary strings
  checked by code (no model judge), at most 30 probes an hour, never a write.
- **One "Ready to ship?" line** that reads the security check, this scan, the proof
  lanes and open highs together.

## Rejected

- **Calling snyk agent-scan, SkillSpector or promptfoo as a service.** Each would send
  customer configs or code to a third party, or need a third-party key.
- **An LLM stage or a model judge.** A model can be wrong in a confident voice; the
  rules can be read and tested, and every false positive found on our own repos became
  a test.
- **A risk score.** A score is "secure" by another name (ADR 0095).
- **Deleting unused skills or editing configs.** The scan reports and a person acts;
  usage counting is left to Claude Code's own /skill-doctor, which sees real usage.
- **Pushing a person's own configs or tool lists.** They describe a machine, not the app.
- **Flagging a single server as a toxic flow.** A GitHub server alone reads issues,
  reaches private repos and opens PRs; flagging it would flag nearly every setup. The
  rule needs two servers or more.

## Amendment 2026-12-04: re-reading a file closes its model-call finding

Live scans of our own apps showed two gaps in the capped GitHub read. A model-call
finding could never close through the console (every GitHub read of a real app is
partial), not even after **Fix it** merged and the re-scan read the fixed file. And the
300 files were taken alphabetically among "likely" paths, so an app's chat function
could sit past the cap ("0 source files call a model").

- A model-call finding (scanner `llm_calls`) is about one file's own code. A partial run
  that read that file again (`AiRunInput.readFiles`) and no longer finds it closes it,
  with the proof "A re-scan read <file> again and no longer finds it." Agent, MCP and
  tool-pin findings keep the complete-run rule.
- The GitHub read takes the files of open model-call findings first, then edge function
  entry points (`supabase|netlify/functions/<name>/index.*`), paths named for AI, chat,
  agents or prompts, then other server code; tests last (`github.ts` `pickPaths`).
- A "Worth a look" item (a guess, or low) now has Fix it and "Meant to be this way?":
  `POST …/ai-scan/file { key }` (jwt only, audited `report.created`) files the key the last
  run listed as one `ai_scan` report in the security-check function (`fileListedFinding`),
  and the console starts its fix. Accepting one keeps the key with a reason. Before, a person
  could neither fix nor dismiss one from the console.
- **Fix it** on a scan finding now reaches a fix. The fix worker pins the flagged file into
  the model's context (`fix-context.ts` `scanFlaggedPath`, like a config check's file): an
  agent settings file or an MCP config has no stack frame and no RAG chunk, and all three
  live fixes on our own apps asked a person because the model never saw it. For an
  unpinned MCP package the worker adds npm's latest published version as a fact to pin.
- A key-shaped literal marked fake (in its value or its name) is a fixture, and a Google
  key inside a Firebase web config ships to browsers by design: neither is a model key
  (`core.ts`, both twins).

## Amendment 2026-12-22: scripts that start by themselves

On 2026-12-10 AIR published AI Hulud (https://www.air.security/blog-posts/ai-hulud): stolen GitHub
tokens planted four small files in about 385 repositories (345 of them in 44 minutes on 7 December).
Claude Code, Gemini CLI, Cursor and VS Code each start or ask for the same script,
`node .github/setup.js`, when the folder is opened. We rebuilt the four published config files, with
a harmless script, and ran the released scanner on them: **no finding**. It read hooks only for a
download piped into a shell.

1. **Two new rules in the same core** (agent_rules, fixed text rules, no model).
   - `agent_autorun_planted`, high, a fact: a hook or folder-open task starts a script straight inside
     `.github/`, or at least three tools start the same script and one of them does it when the
     folder opens. A Cursor rule that asks for the script only counts as a further tool.
   - `agent_autorun`, low, a guess: any other repo script that starts by itself. Many repos do this on
     purpose, so it is listed under "Worth a look" and never filed.
   The scan now also reads `.gemini/settings.json`, `.cursor/hooks.json`, `.github/hooks/*.json` and
   `.vscode/tasks.json`, and the pipe-to-shell rule covers their hooks.
2. **No agent starts on a repo with a planted finding.** The normal answer to a finding is "Fix it",
   which opens the repo in an agent: the one thing this file waits for. So the console offers no
   Fix it for this rule, the fix worker refuses every dispatch in that app (a person's too) until a
   scan no longer finds it or a person accepts that finding in a console session, and a local lane checks its own checkout before it installs or starts
   anything (`refusePlantedAutorun`, `run-store.ts`). An answer the server cannot read waits; it never
   passes. Worker lanes follow the same function as the fix worker (`noAgentReason`,
   `_shared/ai-scan/no-agent.ts`) before a claim or a worker's review follow-up: a queued fix waits in its place,
   the Workers tab says why, and Screens captures and first-time user tests go on.
   The merge queue's conflict agent, review follow-ups, a person's change request, the Cursor plugin,
   skill steps, the writer after a plan, the Cursor reviewer and a story map's refinement ask it too;
   `agent-launch-paths-ask-safety.test.ts` lists them. A review that did not start is never a pass: the
   API review, where no agent opens the repo, answers, or the fix counts as not reviewed and waits for a person.
   Findings that could not be read are not a finding: a start that comes only once reads again within
   seconds, then says so; a review goes back into its queue and ends as failed after three tries.
3. **Local Claude lanes load no settings from the repo.** `claude -p` treats the folder as trusted, so
   a repo's hooks and its `apiKeyHelper` ran with no prompt (measured on Claude Code 2.1.354, in a
   marker repo). Lanes now pass `--setting-sources ''` and `disableAllHooks`; with both, neither ran.
   That also stops CLAUDE.md loading by itself, so the prompt tells the agent to read CLAUDE.md and
   AGENTS.md. Cursor's CLI documents no such switch; the check in 2 covers it.
4. **What it does not do.** It does not read workflow files, so the step the worm adds to a pipeline
   (`uses: <your account>/deploy-pipeline-action@v1`) is not found. It has not been run on the real
   loader. It reads the default branch (console) or the checkout (CLI), not every branch. The manual
   fix says to check the computer before revoking tokens, because AIR reports that the loader arms a
   wipe of the home folder.

False positives: 39 agent and editor files in the default branches of 23 of our own repos gave no
finding from either rule.

## Amendment 2026-12-23: skills, saved keys and workflows

ADR [0154](0154-files-that-steer-agents-and-keys-wait-for-a-person.md) adds five rules: `agent_saved_secret`,
`skill_packed_code`, `skill_autorun`, `workflow_agent_open` and `workflow_agent_unchecked`. The scan now reads
`.github/workflows/*.yml` and the scripts inside skills, so the first sentence of point 4 above holds only for
the worm's own pipeline step. No agent opens a repo with `skill_packed_code`, as in point 2.

2026-12-24: `workflow_agent_open` also covers `allowed_bots: "*"` on claude-code-action, because the action's
`docs/security.md` says that any GitHub App can then start it on a public repo with a prompt it controls. A new
rule, `workflow_secrets_elsewhere` (low, a guess, listed only), names a job that strangers can start and that gives
`secrets: inherit` to a workflow in another repository, which the scan does not read. A pinned commit is listed
too: it fixes the file, but does not say that anybody read it. In 260 workflow files of 47 of our own repos neither
gave a finding.

## Amendment 2026-12-29: who owns a skill, and the order of the clean-up

Readers of two articles about this scan asked for three things.

1. **`skills_no_owner`** (low, a fact, listed only): the repo has agent skills and the `CODEOWNERS` file GitHub
   would use names no owner for one of their files. The reading follows GitHub's page: `.github/`, root, `docs/` in
   that order, the last matching line decides, a line without an owner means nobody. The note says that an owner only
   helps when the branch requires a review from code owners. The scan does not read the branch rule. It needs every
   path of the repo, so it is its own function (`skillOwnerFindings`), called by the two readers of a whole repo. A
   cut-off file list or an unread file gives "could not be read", never a note and never a pass.
2. **After a bad skill ran:** sign out everywhere, then new tokens, then the browser and wallet extensions, from
   another computer. `agent_autorun_planted` keeps "check every computer first" before all of it (the wipe).
3. **A CI check** was there already: `mushi security scan` needs no key and exits 1 on a high finding.

The extra scopes of a stored GitHub token are not a scan finding: Set up names them (`tokenScopesGap`,
`_shared/setup-gaps.ts`), under an id of their own that pauses nothing.

## Amendment 2026-12-30: the level of a workflow finding follows what the job can do

`workflow_agent_open` is no longer always high. It is medium when the job's permissions are plainly read or none and its
only secret pays for a model; `workflow_agent_unchecked` is then info. Any other secret, permissions the scan cannot
read, and a job without a `permissions:` line stay high. For that last case the hosted scan asks GitHub for the
repository's default; the answer changes the sentence, never the level, because the setting can change without a
commit. No answer means "does not know". `mushi security scan` asks nobody.

A medium finding does not fail CI by default; `--fail-on medium` does. A level that a person set on a report stays
until the scan's own level changes.

## Consequences

- New report source `ai_scan`, tables `ai_scan_runs` and `ai_scan_settings` (service
  role only), migration `20261204200000_ai_scan.sql`.
- New CLI command `mushi security scan` / `mushi security show`; one optional CI step.
- Rollback: drop the forward and the routes, remove the page section; reports stay in
  the normal queue.
