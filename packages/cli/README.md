# @mushi-mushi/cli

> **The bug button for apps built with AI.**

The `mushi` command for [Mushi Mushi](https://github.com/kensaurus/mushi-mushi). Install the SDK in your app, connect your editor, then read bugs, dispatch fixes and merge them without leaving the terminal.

Docs: [CLI reference](https://kensaur.us/mushi-mushi/docs/sdks/cli)

```mermaid
flowchart LR
    A["mushi init<br/>SDK in your app"] --> B["mushi setup<br/>editor reads diagnoses"] --> C["mushi reports<br/>see what broke"] --> D["mushi fix<br/>agent opens a draft PR"] --> E["mushi fixes merge"]
```

## Quick start

```bash
npx mushi-mushi                      # the SDK wizard (same as: npx @mushi-mushi/cli init)
npx mushi-mushi setup --ide cursor   # connect your editor: cursor, claude, continue or zed
npm install -g @mushi-mushi/cli      # optional: a global `mushi` command
```

The wizard detects your framework and package manager, checks your credentials, installs the right SDK, writes framework-prefixed env vars (`NEXT_PUBLIC_`, `VITE_`, `EXPO_PUBLIC_`…) to `.env.local`, prints the snippet to paste, and asks what is wrong in your app right now. Your sentence goes in as a report, and the wizard prints the likely cause. Press Enter to send a test report instead. A Node server gets plain `MUSHI_` names in `.env`.

**What it changes without asking.** In a terminal it asks before it replaces Mushi Mushi settings already in your env file, and before it adds the snippet to a plain JavaScript app. With `--yes`, and in any terminal that cannot answer questions (CI, an AI editor), it does both without asking and says so, and a new app counts no visits. It never edits a React, Vue or other framework app's code. `--dry-run` with the same flags lists every change first.

It ends with a checklist: dependencies installed, settings written, SDK in your code, app connected, report received. A line is ticked only when that was seen to happen, and "Setup complete." needs all five. If the install fails, it still writes your settings, prints the command to run and exits with status 1.

**Credentials** come from the [console](https://mushi.kensaur.us): the **project ID** is on the **Manage apps** page; the **API key** is under **Set up → Make an app key** (`report:write`), not the AI keys in Settings. No project yet? The wizard can open the console for you.

For your editor, `mushi setup` writes the hosted MCP entry by default: the editor opens a browser sign-in on first use and no key is stored on disk. Add `--stdio` for a local server instead. It also adds a short note to `AGENTS.md` or `CLAUDE.md`, so your coding agent knows when to call Mushi Mushi; your own text stays, and `--no-agent-note` leaves it out.

## Commands

| Group | Commands |
| --- | --- |
| Set up | `init`, `login`, `setup`, `connect`, `doctor`, `test` (send a test report), `upgrade`, `nudge`, `completion`, `profile` |
| Bugs | `reports list/show/search/triage`, `lessons list/show`, `sentry import/policy` |
| Fixes | `fix <reportId>`, `fixes tail/merge/refresh-ci/review/verify`, `verify workflow` |
| Local agent | `work` (the Cursor CLI or Claude Code on your own computer fixes a report; `mushi work` pushes and opens the draft PR with your `git` and `gh`), `worker install/status/revoke` (keeps it running, steered from the console) |
| Ship | `sourcemaps upload`, `deploy check`, `migrate`, `audit`, `releases` |
| Test and UX | `qa stories/runs/run`, `tdd gen/pending/approve/improve`, `stories map`, `ux` (including `ux fresh-eyes`, the first-time user test) |
| CI | `runner status/compare/bill`: where your tests run, what they cost, and whether a red check was your code or the machine |
| Security | `security scan` (the AI and agents scan on your computer; `--push` sends the result to the console page "Is it safe to ship?"), `security show`, `security tokens` (where the app's model tokens go, per stage) |
| Skills | `skills list/show/sync` (the agent skill catalog from your skill sources), `pipeline` and `console` (skill pipeline runs) |
| Account | `whoami`, `status`, `usage`, `billing`, `keys`, `integrations`, `slack` |

`npx mushi-mushi <command> --help` lists the flags of one command. After a global install you can type `mushi` instead of `npx mushi-mushi`.

## Common tasks

```bash
npx mushi-mushi doctor --fix                                  # check SDK, ingest and dispatch; fix what's safe locally
npx mushi-mushi reports list --status new --severity critical # what broke
npx mushi-mushi fix <reportId> --wait                         # the built-in fixer opens a draft PR for it
npx mushi-mushi fixes merge <fixId>                           # ask to merge it; a person approves in the console (--wait to wait)
npx mushi-mushi upgrade                                       # bump @mushi-mushi/* to the latest stable
npx mushi-mushi upgrade --check                               # CI: exit 0 current, 1 outdated, 2 registry down
npx mushi-mushi sourcemaps upload --release "$GITHUB_SHA" --dir ./dist   # records which source maps a release has; does not make stacks readable
npx mushi-mushi ux ui                                         # the local UX studio (see @mushi-mushi/ux)
```

`mushi fix` and `mushi fixes merge` sign in with an API key, so they only ask: a person on the project approves the request in the console (*Waiting for your OK*). The CLI prints the link and exits with status 4, which means "waiting, nothing ran". Add `--wait` to wait up to 30 minutes for the decision.

**In CI or scripts**, skip the prompts:

```bash
mushi init --yes --project-id <uuid> --api-key mushi_xxx --skip-test-report
MUSHI_API_KEY=mushi_xxx mushi connect --project-id <uuid> --endpoint <url> --wait   # wire a repo, wait for the first SDK heartbeat
```

Other `init` flags: `--framework next`, `--cwd apps/web` (monorepos), `--endpoint <url>` (self-hosted), `--skip-install`, `--audit` (check an existing install instead), `--dry-run` (show what it would install and write, change nothing; add `--yes` to see what `--yes` does).

**What needs your own key.** Reading reports, diagnoses and fix prompts does not. `mushi fix` hands the report to the built-in fixer by default (`--agent claude_code`): it uses your own Anthropic or OpenAI key when you have added one, and on hosted Mushi Mushi it falls back to Mushi Mushi's key when you have not. `--agent cursor_cloud` needs your own Cursor key. `mushi work` runs the Cursor CLI or Claude Code (`--agent claude`, CLI 0.36.0 or later) on your own computer instead, on the account that tool is signed in to.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `MUSHI_API_KEY` | API key. Prefer it over `--api-key`, which shows up in `ps` |
| `MUSHI_PROJECT_ID` | Project UUID |
| `MUSHI_API_ENDPOINT` | API base URL (defaults to Mushi Mushi Cloud). The key `mushi login` saved is used only for the server it was saved for; for another one, sign in there or set `MUSHI_API_KEY` too |
| `MUSHI_CONSOLE_URL` | Console base for links and browser opens |
| `MUSHI_PROFILE` | Named credential profile to use (same as `--profile`) |
| `MUSHI_BYOK_KEY` | Key for `mushi keys add`, kept out of shell history |
| `MUSHI_NO_UPDATE_CHECK=1` | Skip the "newer version" hint |
| `MUSHI_DEBUG=1` | Full stack traces on error |

Config lives in `~/.config/mushi/config.json` (`%APPDATA%\mushi\config.json` on Windows, `$XDG_CONFIG_HOME/mushi/config.json` when that is set), written with mode `0o600` on macOS and Linux and an account-only ACL on Windows (a legacy `~/.mushirc` is auto-migrated). `--endpoint` must be `https://` except on localhost.

## Programmatic use

| Import | Exports |
| --- | --- |
| `@mushi-mushi/cli/init` | `runInit`, `InitOptions` |
| `@mushi-mushi/cli/detect` | Framework and package-manager detection |
| `@mushi-mushi/cli/version` | `MUSHI_CLI_VERSION` |

## Learn more

[CLI reference](https://kensaur.us/mushi-mushi/docs/sdks/cli) · [CLI and console loop](https://kensaur.us/mushi-mushi/docs/quickstart/cli-console-loop) · [MCP setup](https://kensaur.us/mushi-mushi/docs/quickstart/mcp)

## License

MIT
