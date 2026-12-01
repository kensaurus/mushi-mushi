# 0080. Each app on a worker picks its coding agent

Status: Accepted 2026-12-01 by team-lead (Claude) under the owner's explicit
delegation ("I want to use the suzu.haruka Cursor key … I still have about 50%
credits on Grok 4.7 and other models … make it one click"). Supersedes the
"Not done: choosing the agent per lane from the console" bullet of ADR
[0048](0048-local-workers.md)'s 2026-11-12 amendment. Date: 2026-12-01

Related: ADR [0048](0048-local-workers.md) (local workers, the closed lane
verbs, "Switch account"), ADR [0039](0039-better-models-make-mushi-better.md)
(the model is a setting), ADR
[0028](0028-spend-down-expiring-agent-credits.md) (spending expiring credits),
migration `20261201210000_lane_agent.sql`, `packages/cli/src/worker/lane-agent.ts`,
`apps/admin/src/components/pipeline/LaneAgentPicker.tsx`.

## Context

On 2026-12-01 the owner's Windows worker `k` ran Claude Code for all 19 of its
apps (`agent: claude` in worker.json), while a Cursor account had about half
its credits left on Grok 4.7 and other models. The worker ran one agent per
machine: its sign-in check and its out-of-usage wait were per machine, so ADR
0048 kept the agent a machine setting. The console's "Use Cursor credits on
this worker" button showed only when the machine reported `can: cursor_login`,
which a Claude Code machine never did, and even signed in, Cursor would not
have run anything there.

## Decision

- **`work_lanes.agent`**: `claude`, `cursor`, or NULL for the machine's own
  default (worker.json `agent` / `--agent`). The console sets it with the
  model in one change (`PATCH /v1/admin/work/lanes/:id { agent, model }`);
  picking Cursor saves Grok 4.7 when the machine's Cursor account lists it.
- **Never inside the closed verbs.** The heartbeat answer carries `agent`
  beside each lane's `config`, and the claim carries it at the top level. A
  daemon that predates it ignores both. Putting it in `config` would make
  every deployed daemon refuse the lane (`parseLaneVerbs` refuses unknown
  keys), as the rejected load guard would have.
- **A read that survives an early deploy.** Lane reads ask for `agent` and,
  on 42703 (the column does not exist yet), read again without it, so code
  deployed before the migration never fails a heartbeat. A PATCH of `agent`
  before the migration answers `NOT_READY`.
- **The machine decides what can run, per agent.** The daemon checks the
  agents that are not its default in the background (`createAgentWatch`) and
  waits out a spent account per agent, not per machine. A lane whose agent is
  not installed, is signed out, or ran out of usage in the last 30 minutes runs
  on the machine's default instead and says why (`status.agentFallback`:
  `missing`, `signed_out`, `unavailable`). No attempt is spent on an agent
  that cannot start. A spent Cursor account no longer idles the Claude Code
  apps, and the reverse.
- **It reports what it can do.** `host.can` gains `lane_agent`, and
  `cursor_login` whenever `cursor-agent` is installed, whatever the default, so
  the console can sign Cursor in on a Claude Code machine. `status.agentChecks`
  holds each other agent's sign-in, and `status.models.cursor` the Cursor
  account's own model list (`cursor-agent models`, checked against the model
  id pattern, at most 80). The server keeps only those words and ids.
- **The console says exactly what is left**, in order: update the Mushi Mushi
  CLI (no `lane_agent`), install the Cursor CLI (`missing`), sign Cursor in (the
  existing Switch-account dialog, opened from the app's settings), or wait out
  a spent account. Until then the app reads "Set to Cursor, running on Claude
  Code for now".
- **GitHub reach does not apply here.** A local worker runs `cursor-agent` on
  its own clone and pushes with the machine's `gh`. The Cursor account's
  GitHub reach (`byok_keys.repo_reach`, #1282) is about cloud agents only. It
  is not checked, shown or used to fall back for local workers.

## Consequences

- One machine can spend a Claude plan on some apps and a Cursor account on
  others. The agent cap (`max_agents`) still counts every run on the machine.
- A Claude Code alias (`opus`) handed to a Cursor run, or a Cursor id handed
  to Claude Code, falls back to that agent's default model (`modelFor`), so a
  fallback never fails on its model.
- Older CLIs keep running their default for every app; the console says to
  update. Nothing reaches the machine but values: the agent is one of two
  words, parsed closed on both sides.
- Windows: the Cursor CLI installs as a `cursor-agent.cmd` shim
  (%LOCALAPPDATA%\cursor-agent), which spawn() cannot start without a shell.
  `runProc` runs the newest `versions\<v>\node.exe index.js` itself instead
  (`windowsCursorAgent`), never through cmd.exe or PowerShell. The prompt
  still goes on the command line for Cursor, so a prompt longer than Windows'
  32K-character limit fails there (Claude Code reads it on stdin).

## Rejected

- **Falling back when the Cursor account cannot reach the repo on GitHub.**
  It does not apply to a local run (see above). The data to link a worker's
  CLI account to a BYOK key does not exist either: matching key labels to
  account e-mails would be a guess.
- **`agent` as an eighth lane verb.** Every deployed daemon would drop every
  lane at its next heartbeat.
- **A Cursor key sent to the machine.** ADR 0048's rule stands: a worker never
  reads keys; it signs in.
