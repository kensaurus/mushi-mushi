# 0087. Local coding agents, and the code they write, run in a sandbox

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's approval of
the 2026-12-02 security release ("please proceed ... complete everything
thoroughly").
Date: 2026-12-02

Related: ADR [0048](0048-local-workers.md) (local workers and lanes), ADR
[0049](0049-local-conflict-lane.md) (the local conflict lane), ADR
[0050](0050-code-read-audit.md) (the code-read audit lane), ADR
[0080](0080-each-app-on-a-worker-picks-its-coding-agent.md) (each app picks its
agent). Code: `packages/cli/src/worker/sandbox.ts`,
`packages/cli/src/worker/egress-proxy.ts`,
`packages/cli/src/commands/work-push.ts`, and the callers in
`commands/work.ts`, `worker/conflicts.ts`, `worker/audit.ts`,
`worker/daemon.ts`; the heartbeat field in `_shared/work-telemetry.ts`; the
console line in `apps/admin/src/components/pipeline/WorkersPanel.tsx`. Tests:
`worker/sandbox.test.ts`, `worker/egress-proxy.test.ts`,
`commands/work-sandbox-routing.test.ts`, `work-sandbox-telemetry.test.ts`,
`WorkersPanel.test.tsx`.

## Context

`mushi work` and the worker daemon fix reports on the customer's own machine
with a local coding agent (Cursor CLI or Claude Code). The agent must edit and
run code without stopping for approval, so it runs with its permission prompts
off (`--force` for Cursor, `bypassPermissions` for Claude Code). Its prompt
holds report text that someone outside the team wrote.

Before this ADR, everything ran as the machine's user, with that user's
environment and files:

- the agent could read the home folder (SSH keys, cloud and GitHub CLI
  credentials, other projects) and reach any host;
- after the agent edited the worktree, Mushi ran that worktree's code (the
  package install, the repo's git hooks on commit and push, the red-green
  tests) with the full process environment, including the GitHub token used
  to push;
- `CURSOR_API_KEY` reached every Cursor run whenever it was set.

A worker that fixes reports for strangers' input has to assume the agent and
the code it writes may try to read secrets or send data out. The control has
to hold in code, for every customer, without relying on the agent's own
judgement.

## Decision

1. **One sandbox for the agent and for all code from its worktree.** On
   Linux, every agent run and every command that runs repo code (install,
   git in the worktree, commit hooks, the pre-push hook, red-green tests, the
   audit's check scripts, conflict merges) runs under bubblewrap (`bwrap`):
   - a read-only view of the machine; the home folder, `/tmp`, `/run` (the
     ssh agent, keyrings, WSL's Windows bridge), `/mnt`, `/media` and the
     person's clone checkout are hidden;
   - the worktree is writable, and so is the run's own git folder (see 7);
     the clone's objects are read-only; the git config inside is a short copy
     with no remote credential, helper or program;
   - its own PID, IPC and UTS namespaces (no reading another process's
     environment);
   - no network except an HTTPS proxy on a unix socket
     (`egress-proxy.ts`): CONNECT to port 443 only, to an allowlist of host
     names (the agents' APIs, package registries, GitHub for reading), only
     when the name resolves to a public address. `sandboxAllowHosts` in the
     worker config adds names; IP addresses and `*` are refused.
   Tool installs under the home folder (nvm, the agents' own installs, pnpm)
   are shown read-only at the same path, never a folder that holds or sits
   above a key or token folder.
2. **Proved before use.** The sandbox opens only after a canary run inside it
   fails to read a secret planted in the real home, fails to write outside
   the worktree, cannot see the worker's process, cannot reach the internet
   directly, and is refused by the proxy for a host off the list. Otherwise
   the result is "no sandbox".
3. **No sandbox, no work.** With no working sandbox, coding lanes take no
   work (the claim fails at once as the machine's problem), unless the worker
   config says `"sandbox": "off"` (or `mushi work --sandbox off`). Mushi never
   falls back to "off" by itself. The heartbeat reports `status.sandbox`
   (`bwrap`, `off` or `none` with one line why), and the console's Workers
   tab says in plain words whether agents run in a sandbox, without one on
   purpose, or not at all. With "off", repo code and agents still get no
   token variables, no ssh agent and no git credential helper; files and the
   keychain stay readable, and the console says so.
4. **Credentials stay on the host.** Agents and repo code get an allowlisted
   environment; names Mushi itself uses (`GH_*`, `GITHUB_*`, `MUSHI_*`,
   `ANTHROPIC_*`, `OPENAI_*`, cloud and SSH variables) are dropped even when
   a caller passes one for a single run, and `sandboxPassEnv` cannot name
   them. `CURSOR_API_KEY` reaches Cursor runs only with the explicit opt-in
   (`cursorApiKey: true`, `--cursor-api-key`), never Claude Code. Each agent
   signs in for the sandbox once (`mushi worker sandbox-login`): Cursor in a
   home of its own, Claude Code with the token from `claude setup-token`
   (kept mode 0600 outside every folder the sandbox shows). The person's
   `~/.cursor` and `~/.claude` are never shown.
5. **Push without handing the credential to repo code, and without skipping
   hooks.** The repo's pre-push hook runs in the sandbox (`git hook run
   --to-stdin`, fed the lines git would give it, with the remote address
   stripped of any user or token). The host then takes only the commit id,
   checks its parents are the ones the run started from, and pushes that id
   from a bare mirror Mushi owns (objects borrowed from the clone, config
   written by Mushi, no hooks, no fsmonitor). The machine's credential exists
   only for that transfer. Host git in the person's clone runs with hooks and
   fsmonitor off and gets credentials only for fetch, ls-remote and push.
6. **Nothing carries between runs.** Each agent run and each worktree's repo
   code gets a fresh home; an agent's starts from a copy of its sign-in home
   and hands back only the sign-in file (a token refresh), when it is a small
   JSON file and not a link. Global git config inside is an empty read-only
   file. The worktree's `.git` file is rewritten before every run.
7. **The clone's refs are checked.** Before and after every sandboxed run on
   a worktree, the host lists the clone's refs. Branches Mushi's runs were
   made on and the stash may move; remote-tracking refs and new refs are put
   back quietly; any other ref that moved or vanished is put back and the run
   stops.
   *Amended 2026-12-17: this check is gone, because the clone is no longer
   shared.* Each run has git storage of its own, and nothing a run leaves is
   read by host git or by another run (`worker/run-store.ts`):
   - **The worker clone.** Mushi keeps its own bare clone per configured clone
     (`~/.cache/mushi/clones`), made fresh from origin the first time. Only
     host git writes it. The configured clone gives the address, the settings,
     the hooks and the ignore list; its objects and refs are not read, so one
     that ran agents before this is not trusted for anything they could write.
   - **The run's git folder.** Objects, refs, logs, index and hooks, next to the
     checkout, made by Mushi before any repo code runs and deleted with it. It
     reads the worker clone's objects through `alternates`. The sandbox shows
     those objects read-only; the run's `objects` folder is a mount of its own
     (so it cannot be renamed and replaced by a link); the run's config and the
     alternates line come read-only from Mushi's copies in a folder no sandbox
     can write. No mount's source lies under a folder a run can rename. A run
     that was killed is deleted unread by the next run on that path.
   - **A run kept for a person** gets a new git folder made from the worker
     clone at the commit the run started from: a fresh index, no hooks and
     `core.hooksPath` off. Their git starts nothing the run left in its folder.
   - **What comes back** is one commit. Git in the sandbox packs what is new
     into a bundle; the host copies it as a plain file of bounded size and
     checks that it is a git bundle (version 2 or 3, no `@filter`), and fetches
     it into the push mirror, where git names each object by the hash of its
     content and refuses a commit with anything missing. Malformed objects (a
     `.git` entry in a tree) are refused only by git 2.47 and later; the hosts
     Mushi pushes to check them again. The parents are then checked as in 5;
     the mirror forgets the run's ref after the push and is tidied in the
     foreground.
   - **The base branch** comes from GitHub (`gh`) or from origin itself
     (`ls-remote --symref`), and every branch is fetched by its full refspec,
     never through the configured clone's own fetch setting.
   - **Host git** has a time limit on every call, ignores `refs/replace`, and
     does not tidy in the background; the worker clone is tidied by a foreground
     `git gc --auto` before a run that keeps unreferenced objects for two
     weeks whatever the clone's settings say.
   - **The red-green check** (ADR 0083) swaps the base in and the fix back with
     git in the sandbox, from trees taken before the tests run; the conflict lane
     looks for markers in the index. What the host must still read in a checkout
     (a `package.json`, a branch capture's pictures, ADR 0112) goes through
     `worker/worktree-files.ts`: plain files of a bounded size, under plain
     folders, opened without following a link.
8. **Audit lanes are read-only for both agents.** The code-read audit shows
   the worktree and the repo's git folders read-only. Claude Code gets only
   Read, Grep and Glob with `dontAsk`; Cursor runs in `--mode ask`; and a
   Cursor audit does not run with the sandbox off (Cursor does not document
   ask mode as blocking shell commands). Amended 2026-12-17: no audit runs
   with the sandbox off, with either agent, and a machine with the sandbox
   off takes no security report either; the claim route and the worker both
   refuse (work-lanes.ts isSecurityWork). Mushi writes no Cursor permission
   file for these runs: one in the run's home could be rewritten by the agent
   it is meant to limit, and one in the repo is the repo's own. The read-only
   mounts are the control.
9. **Windows and macOS.** There is no native sandbox on either yet: the
   worker refuses to open lanes there unless `"sandbox": "off"`. On Windows,
   the supported setup is the worker inside a WSL2 distro. In WSL the sandbox
   opens only when `/etc/wsl.conf` has `[interop] enabled=false`, so code in
   the worktree cannot start Windows programs. (Measured 2026-12-02 on an
   Ubuntu 26.04 WSL host: inside bubblewrap's PID namespace, WSL's `/init`
   failed before contacting Windows, so the setting is a second wall, not the
   only one.)

## Alternatives rejected

- **Each agent's own sandbox** (Claude Code `--settings
  '{"sandbox":{...}}'`, Cursor `--sandbox enabled`). Claude Code's covers its
  shell tools, not Read/Edit, and fails open unless told otherwise; Cursor's
  has a different policy model. Neither covers the install, hooks and tests
  Mushi runs after the agent. One wrapper around the whole process, proved by
  one canary, covers both agents and the repo code with one policy.
- **Docker or Podman.** Host k (the owner's always-on worker) and many
  customer machines have neither; images would have to carry each repo's
  toolchain. bubblewrap is one package, starts in milliseconds and reuses the
  host's installed tools read-only. A container mode can be added later
  behind the same `Sandbox` interface.
- **`@anthropic-ai/sandbox-runtime` (`srt`).** It wraps bubblewrap and a
  proxy much as this does; calling bubblewrap directly adds no dependency and
  lets the canary test exactly the mounts Mushi asks for.
- **Pushing through the GitHub API in-process.** It would drop other git
  hosts, LFS and the repo's pre-push hook semantics. The mirror push keeps
  plain git.
- **`git push --no-verify`.** The hooks are the repo's own checks; they run,
  only in the sandbox.

## Consequences

- Linux workers need bubblewrap (`apt install bubblewrap`) and unprivileged
  user namespaces (Ubuntu 24.04+ needs the AppArmor profile for `bwrap`), and
  git 2.41+ for `git hook run --to-stdin`. The error says which is missing.
- A machine with an old CLI reports no sandbox state; the console shows "not
  reported", never "on".
- The worker keeps a second copy of each repo's git history (the size of a
  fresh clone), made once.
- Installs download packages on every run (fresh home, no shared cache).
- Repos that fetch from hosts beyond the default list need `sandboxAllowHosts`;
  the run's failure line names the hosts the proxy refused.
- If Cursor moves its sign-in file, sandboxed Cursor runs show as signed out
  in the console; `mushi worker sandbox-login --agent cursor` fixes it.

Residual risks, stated plainly:

- An allowlisted host that accepts a caller's own credential (github.com, a
  registry, a model API) can carry data the sandbox can see, which includes
  the repo's source, if code inside brings a credential of its own. A list of
  host names cannot close this; `sandboxAllowHosts` should stay short.
- (Closed 2026-12-17 by each run's own git storage: changed objects in the
  clone, and runs that share a clone at the same time.)
- `"sandbox": "off"` keeps only the environment scrub. It is visible in the
  heartbeat and the console, and should be temporary.
