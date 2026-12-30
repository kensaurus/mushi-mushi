# Screen repair command reference

Source: https://kensaur.us/mushi-mushi/docs/sdks/ux-reference

---
title: Screen repair command reference
description: Every command and option of @mushi-mushi/ux, with defaults, exit codes, files, agents, skills, GitHub Actions and the commands a local worker runs.
---

# Command reference for @mushi-mushi/ux

New here? Start with [Repair your app's screens](/sdks/ux) or
[Check your running app](/sdks/ux-checks). This page is for looking things up.

Run every command as `npx @mushi-mushi/ux <command>`, or as `mushi ux <command>`
with the [Mushi Mushi CLI](/sdks/cli). Add `--help` to see all options of a
command.

## Commands

| Command | What it does |
| --- | --- |
| [`ui`](#ui) | Opens the studio: start a run and watch it |
| [`run`](#run) | The same from the terminal |
| [`audit`](/sdks/ux-checks#audit) | Lists the faults of a running app |
| [`fresh-eyes`](/sdks/ux-checks#fresh-eyes) | An AI tries one goal as a first-time visitor |
| [`scorecard`](/sdks/ux-checks#scorecard) | Marks every page from 1 to 10 |
| [`explore`](/sdks/ux-checks#explore) | An AI uses the app carelessly and reports what breaks |
| `discover --url <url>` | Lists the screens a run would find |
| `login --url <url>` | Opens a window to sign in to your app once. `audit` and `discover` reuse it for the same address; `scorecard`, `explore` and `audit --review` with `--signed-in`; `ui` and `run` with `--login-url` |
| `models --agent <name>` | Lists the models your account can use (default agent: `cursor`) |
| `skills` | Lists the names `--skill` accepts |
| `open [run]` | Shows an old run again. Without a name, the newest |
| [`clips`](#clips) | Records short videos of your app for a release |
| `install-browser` | Installs the browser, about 130 MB. The other commands do it when it is missing |
| [`upload`, `capture`](#commands-for-a-local-worker) | For phone captures and local workers |

## Options many commands share

| Option | What it does |
| --- | --- |
| `--path <path>` | Start from this page, or work on it. Can be repeated |
| `--allow <rule>` | Let through a request that is not a GET but only reads, such as `"POST /rest/v1/rpc/*"`. Can be repeated |
| `--ignore <selector>` | An element that is not part of your app, such as a badge from a browser tool. It is hidden in pictures and skipped by the checks. `data-mushi-ux-ignore` on the element does the same |
| `--profile-dir <dir>` | Another signed-in browser profile than the one `login` saved. See [Pages behind a sign-in](/sdks/ux-checks#pages-behind-a-sign-in) |
| `--no-profile` | For `audit` and `discover`: look at your app signed out, without the sign-in saved by `login` |
| `--signed-in` | For `scorecard`, `explore` and `audit --review`: use the sign-in saved by `login`. Pictures and words of those pages then go to a model |
| `--channel <name>` | The browser that profile was made with: `chrome` (default) or `chromium` |
| `--file` | File what was found as Mushi Mushi reports |
| `--dry-run` | With `--file`: show what would be filed and file nothing |
| `--sync` | Show the run in the console |

## ui

| Option | Default | What it does |
| --- | --- | --- |
| `--port <n>` | any free port | Port on 127.0.0.1 |
| `--login-url <url>` | none | Use the sign-in saved by `login --url <url>` |
| `--allow <rule>` | none | See above |
| `--skills-repo <repo>` | `npm:@kensaurus/skills` | Where skill names come from |
| `--no-open` | off | Do not open the browser |

## run

The studio and the terminal start with different values:

| Setting | Studio | `run` |
| --- | --- | --- |
| Agent | One that is signed in: Cursor, then Claude Code | `claude-code` |
| Screens | 3 on a first run, then 8 | `--max-surfaces 10` |
| Changes to try on each screen | 3 on a first run, then 4 | `--iterations 2` |
| Minutes for each change | 8 | `--timeout 10` |
| Small steps | On | Off. `--steps` turns it on |
| Second look | On when Claude Code is signed in | Off. `--checker <model>` turns it on |
| Starts from | Your last commit, or the newest state on GitHub when you have uncommitted changes or are on another branch | `--base HEAD` |

After the first run, the studio starts with the choices you made last.

| Option | What it does |
| --- | --- |
| `--dev <command>` | The command that starts your app. `{port}` is replaced, and `PORT` is set too. Without `{port}`, the run follows the address your app prints. Needed unless you use `--resume` |
| `--agent <name>` | See [Agents](#agents-models-and-skills) |
| `--model <id>` | The agent's model. Leave it out for the agent's own default |
| `--path <path>` | Work only on this page and the tabs and dialogs it opens |
| `--crawl` | With `--path`: also follow links from those pages |
| `--skill <name>` | A skill, several with commas between them, or a path to a skill folder |
| `--skills-repo <repo>` | `npm:@scope/pkg[@version]`, or `owner/repo[@ref]` on GitHub |
| `--install <command>` | How to install packages in the copy. Default: chosen from your lockfile, or from `package.json` when there is none. `none` skips it |
| `--checker <model>` | A second model that can take a kept change back, such as `claude-opus-5-5` |
| `--checker-via <how>` | `claude-code` (default), `anthropic-api` or `cursor` |
| `--judge-model <id>` | The model for the review at the end. Default: `claude-opus-5-5`, with your `ANTHROPIC_API_KEY` |
| `--no-judge` | No review at the end |
| `--no-keep-invisible` | Undo changes that no picture can show, instead of keeping them for you to read |
| `--login-url <url>` | Use the sign-in saved by `login --url <url>` |
| `--resume <run>` | Carry on a stopped run with the settings it started with. Other options are ignored |
| `--no-preflight` | Skip the check that the agent works |
| `--no-dashboard` | Do not serve the results page. The command then ends by itself |

`--sync` refuses a run when your app reports to another Mushi Mushi app than the
one you are signed in to.

**Exit codes.** `0`: it finished, also when nothing was kept or nothing was wrong.
`1`: it failed, could look at nothing, or the folder has no git commit yet.
`2`: a mistyped command, option or value, a `run` without `--dev`, or `--sync` without a
sign-in. `130`: you stopped it with Ctrl+C twice.

## Limits of the checks

| Command | Option | Default |
| --- | --- | --- |
| `discover` | `--max-pages` | 40 |
| | `--src <dir>` | The current folder. Pages are also read from your source code |
| `audit` | `--max-pages` | 15 |
| | `--max-screens` | 30, pages first, then tabs and dialogs |
| | `--states` | 0 tabs, dialogs and menus on each page |
| | `--viewports` | `desktop,phone` |
| | `--review` | `none` |
| | `--review-model` | `grok-4.7-high-fast` with `cursor`, otherwise `claude-opus-5-5` |
| `fresh-eyes` | `--sessions` | 3 visitors, at most 10 |
| | `--steps` | 30, or 60 with a test account. At most 80 |
| | `--model` | `grok-4.7-high-fast`, through the Cursor CLI |
| `explore` | `--steps` | 35, at most 60 |
| | `--charter` | All: `forms`, `navigation`, `stress`, `filters` |
| | `--api-host <host>` | None. A host whose server errors count as your app's |
| `scorecard` | `--max-pages` | 60 |
| | `--viewport` | `1440x900` |
| | `--routes-from <dir>` | None. Reads the page list from your React Router or Next.js code |
| | `--paths-file <file>` | None. A file with one page on each line |

## Agents, models and skills

| `--agent` | Needs | Tested |
| --- | --- | --- |
| `claude-code` | Claude Code (`claude`), signed in | Yes, on Windows |
| `cursor` | The Cursor CLI (`agent`), signed in with `agent login` | Yes, on Windows |
| `codex` | The Codex CLI (`codex`), signed in with `codex login` | Not yet |
| `cursor-cloud` | `CURSOR_API_KEY`, and your repository on GitHub | Not yet |

A skill is a written guide for the agent. Without one, the agent gets built-in
advice. Skills come from [`@kensaurus/skills`](/sdks/skills) unless you name
another place.

## Files a run writes

| Where | What |
| --- | --- |
| `.mushi/ux/<run>/` | State, log and pictures of a run, and what the agent said and did |
| `.worktrees/mushi-ux-<run>/` | The copy of your code |
| `.mushi-ux/clips/` | Videos from `clips` |
| `%LOCALAPPDATA%\mushi\ux-audits\` on Windows, `~/.cache/mushi/ux-audits/` elsewhere | Results of `audit`, `explore` and `scorecard` |
| `%LOCALAPPDATA%\mushi\fresh-eyes\`, or `~/.cache/mushi/fresh-eyes/` | Results of `fresh-eyes` |
| `%LOCALAPPDATA%\mushi\ux-profiles\`, or `~/.cache/mushi/ux-profiles/` | Sign-ins saved by `login`. Keep them private |

The first three are inside your repository. The run adds them to
`.git/info/exclude`, so `git status` stays clean.

## Variables

| Variable | Used for |
| --- | --- |
| `ANTHROPIC_API_KEY` | The review at the end of a run, and every option called `anthropic-api` |
| `CURSOR_API_KEY` | `cursor-cloud` |
| `MUSHI_API_KEY`, `MUSHI_PROJECT_ID` | `--sync`, `--file`, `upload`, `clips --release`, and `scorecard` on the server. `mushi ux` fills them in from your login for `ui` and for every command with `--sync` or `--file`. For the rest, make a key in the console and set both |
| `MUSHI_FRESH_EYES_EMAIL`, `MUSHI_FRESH_EYES_PASSWORD` | The test account for `fresh-eyes` |
| `MUSHI_UX_SKILLS_REPO` | Another default for `--skills-repo` |

## clips

```bash
npx @mushi-mushi/ux clips --url http://localhost:3000 --flow "first visit:/,/pricing" --no-upload
```

It records the pages of each flow in order, without changing data. At most 5
flows with 6 screens each, 30 seconds a clip (`--max-seconds`, 5 to 60), 25 MB a
clip (`--max-mb`, at most 100), at phone size (`--viewport 390x844`). With
`--release <id>` instead of `--no-upload`, the clips go into that release's kit. That needs `MUSHI_API_KEY` and
`MUSHI_PROJECT_ID`. To record signed in, name a browser profile with
`--profile-dir`: `clips` does not use the sign-in saved by `login`.

## On GitHub Actions

1. Copy
   [`docs/templates/mushi-ux.yml`](https://github.com/kensaurus/mushi-mushi/blob/master/docs/templates/mushi-ux.yml)
   to `.github/workflows/mushi-ux.yml` in your repository.
2. Set `dev-command` in it to the command that starts your app.
3. Add the secrets and the variable that the top of the file names.
4. Start it from the Actions tab, or with **Start a cloud run** on
   [Screen repairs](/admin/ux-runs).

It uses `cursor-cloud`, sees your app signed out, and opens one draft pull
request. It pushes to branches called `mushi-ux/**`. If your tests run on every
push, add `branches-ignore: ['mushi-ux/**']` to them.

## Commands for a local worker

You do not type these yourself in normal use. A
[local worker](/sdks/cli) (`mushi work --daemon`) runs them.

`capture --request-stdin --out <dir>` runs when someone presses **Check
signed-in pages** on [Screen scores](/admin/screens). It reads one JSON request
on stdin: the address, the screen size, up to 25 pages and, with test accounts
on, one account. The account is never an argument, never logged and never
written to the page facts. It ends with `0` when pages were taken, `2` when the
sign-in failed and `1` otherwise.

`upload <dir> --platform <name>` sends such a folder, or pictures from a phone,
to Screen scores: up to 200 screens, 8 MB for each picture. The pages are scored
unless you add `--no-score`. Set `MUSHI_API_KEY` and `MUSHI_PROJECT_ID` first; only
with `--file` does `mushi ux upload` take them from your login.

On [the operator's own apps](/admin/safety-stops#features-that-stay-with-the-operator),
`"mode": "explore"` explores the app as a persona instead:

- 150 states, 3 clicks deep and 12 minutes by default (at most 200, 4 and 18).
- Each page, then the tabs, dialogs, menus and sections it opens, named by
  click path ("Settings › Billing tab › Change plan dialog").
- It never clicks delete, pay, upgrade, send, publish, invite, save or sign
  out, and refuses any GraphQL mutation.
- `sourceDir` is the worker's clone: the app's routes are read there and never
  leave the computer.
- It writes `coverage.json`, which `upload` sends to
  `POST /v1/ux/captures/:runId/coverage` (at most 512 KB) for the coverage map
  on Screen scores.
