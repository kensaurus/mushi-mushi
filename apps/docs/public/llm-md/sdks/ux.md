# Repair your app's screens

Source: https://kensaur.us/mushi-mushi/docs/sdks/ux

---
title: Repair your app's screens
description: Let your coding agent repair your app's screens one at a time. Each change is measured, and only ones that make nothing worse are kept, on a branch for you.
---

# Repair your app's screens

`@mushi-mushi/ux` runs on your computer. It opens your web app, looks at one
screen at a time on a phone and a desktop size, and lets the coding agent you
already have repair it. Every change is measured. A change that makes
something worse is undone. The others become commits on a branch, and nothing
is merged for you. The tool is free and needs no Mushi Mushi account; the work
uses the plan of your coding agent.

In your app's folder, run:

```bash
npx @mushi-mushi/ux ui
```

| You want to | Read |
| --- | --- |
| Repair screens | [Your first run](#quick-start), below |
| Only find out what is wrong, or test sign-up with a stranger's eyes | [Check your running app](/sdks/ux-checks) |
| Work on pages behind a sign-in | [My pages are behind a sign-in](#signed-in-pages) |
| Know what it costs, or whether it is safe | [What it costs](#what-it-costs), [Safety](#safety) |
| Solve a problem | [Problems and answers](#problems-and-answers) |
| Remove a run | [From studio to merge](#from-studio-to-merge) |
| Look up an option, an agent or a file | [Command reference](/sdks/ux-reference) |
| Run it on GitHub instead of your computer | [On GitHub Actions](/sdks/ux-reference#on-github-actions) |

It is not for you if you have no coding agent signed in on this computer, your
app is not a web app in a git repository here, or you want a new design. It
makes small repairs, not redesigns.

## Your first run [#quick-start]

You need:

- Node 20.19 or newer.
- Your app in a git repository with at least one commit. Commit your work
  first: **changes you have not committed are not part of the run.**
- One agent, signed in: Claude Code (`claude`) or the Cursor CLI (`agent login`).

1. **Type** `npx @mushi-mushi/ux ui` in your app's folder. Your browser opens a
   page called the studio. Only your computer can reach it.
2. **Check two fields.** Your agent and the command that starts your app are
   filled in when they were found. Under *Screens to work on*, choose **Pages I
   pick** and type `/` for the smallest first try. Otherwise a first run works
   on 3 screens.
3. **Read the lines above the button.** They say whose plan pays, how many
   changes it may try and the most time your agent can work. Setting up, taking
   pictures and the second look come on top. With Claude Code signed in, a
   [second look](#second-look) by Claude is on and uses more of your plan. Switch
   it off under **More choices**.
4. **Press Start.** You see each stage: your agent is checked, your project is
   copied, its packages are installed, your app starts, and the screens are
   found. The very first run also downloads a browser (about 130 MB). You can
   keep working: your own files are not touched.
5. **Look at the result.** Each screen shows before and after, what was measured,
   and every attempt with the reason it was kept or taken back. **Stop** ends a
   run early. **Resume** carries on with the first unfinished screen, also after
   a crash or a closed laptop.
6. **Take the changes.** They wait on a branch called `mushi-ux/<run>`, one commit
   for each kept change. See [From studio to merge](#from-studio-to-merge).

The studio remembers your choices for the next run.

The same from the terminal, without the form:

```bash
npx @mushi-mushi/ux run --dev "npx vite --port {port}" --path / --no-judge
```

It uses Claude Code unless you add `--agent cursor`. The page with the results
stays open until you press Ctrl+C. `--no-judge` skips the
[written review](#second-look); without an Anthropic key that review only reports
that it failed, and the run still counts.

## What the results mean

| Result | What happened | What to do |
| --- | --- | --- |
| Kept | At least one change passed the check | Compare the pictures and read the commits |
| Taken back | Every attempt made something worse, was too big for one step, or lost the second look | Read the reason. Try another model, or repair it yourself |
| No change | The agent found nothing to change | Nothing |
| Look at this | A change kept on another screen also moved this one, often through a shared file | Compare the two pictures. If the later one is wrong, undo that change before you merge |
| Not finished | No picture could be taken, or the agent never finished an attempt | Read the note on the screen. Often the page needs a sign-in |

Some kept changes are marked for your review: the ones no picture can show, and
the ones after which a button or a link is gone. The tool cannot know whether you
still need that button. Read those before you merge.

## From studio to merge

**Open draft pull request** in the studio pushes the branch and opens a draft pull
request. It needs the [GitHub CLI](https://cli.github.com), signed in. Without
it:

```bash
git log -p HEAD..mushi-ux/<run>   # read each kept change
git merge mushi-ux/<run>          # take them all
```

**With a Mushi Mushi account** you can also watch and review a run in the
console. Install the [Mushi Mushi CLI](/sdks/cli), run `mushi login`, start with
`mushi ux ui`, and tick **Show the run in the Mushi Mushi console too** under **More choices**. **Review in console**
then opens the run on [Screen repairs](/admin/ux-runs), where you can also
merge its pull request after a confirmation.

When you no longer need a run:

```bash
git worktree remove .worktrees/mushi-ux-<run>
git branch -D mushi-ux/<run>
```

## What a run does

1. **Checks** that your repository has a commit and that the agent can start and
   read a file. This takes under a minute and saves you from finding out later.
2. **Makes a copy** of your last commit: a git worktree in `.worktrees/`, on the
   new branch `mushi-ux/<run>`. It installs your packages and starts your app
   there on a spare port. It lists the files you have not committed, because they
   are not part of the run.
3. **Finds the screens**: your pages, and the tabs, dialogs and menus each one
   opens.
4. **Measures each screen** at 1440×900 and 390×844: accessibility (axe),
   sideways scrolling, tap targets under 24×24 px, boxes that overlap or stick
   out, console errors, and content that jumps while loading.
5. **Asks the agent for a change.** It gets the pictures, the problems and your
   design files. In small steps (on in the studio) it first plans a few small
   changes for the screen, at most one for each change you allow and never more
   than five, then makes one at a time.
6. **Measures again and decides.** Something got worse, the page went blank or
   the page answers an error: the change is taken back and the agent hears why.
   Otherwise it is kept. If a button or a link is gone afterwards, the change is
   kept but marked for your review. When the first look speaks against a change, it looks a
   second time, in case your app was still rebuilding.
7. **Goes to the next screen** when the planned steps are done. Without small
   steps: when nothing measured is left to repair, the agent finds nothing to
   change, or the attempts are used up.
8. **Looks again at the screens finished before**, the last five of them, on
   desktop, and marks any that moved. Places that show something else on every
   load, such as a clock, do not count.

### The second look and the written review [#second-look]

- **The second look** is another model that compares each kept change before and
  after, twice. It takes the change back when it prefers the old version both
  times. It never saves a change the measurements refused. The studio turns it on
  when Claude Code is signed in. In the terminal it is `--checker <model>`.
- **The written review** at the end compares each changed screen before and
  after. It is advice only and undoes nothing. It needs an `ANTHROPIC_API_KEY`.

## Safety

- **Looking around does not change your app's data.** Every request that is not
  a read is blocked, and forms are never sent, in any language. Buttons such as Delete,
  Pay, Send and Log out are not pressed either, when their label is in English.
- **Your own files stay as they are.** The run adds three lines to
  `.git/info/exclude`, so its folders do not show in `git status`.
- **Your `.env` files:** the ones git ignores are copied into the run's folder,
  because your app needs them to start. The agent can read files there. Use test
  keys and a test account.
- **Your terminal's keys:** variables with names such as `*_KEY`, `*_TOKEN`,
  `*_SECRET` and `*PASSWORD*` are taken out before the agent starts, except the
  agent's own key. A saved browser sign-in is never shown to the agent.
- **What the agent may do:** Claude Code gets file tools only (no shell, no web),
  inside the run's folder. The Cursor CLI may run commands without asking.
- **What leaves your computer:** your agent sends code and pictures to its own
  provider, as it always does. Mushi Mushi gets nothing unless you mirror a run.
  Then it gets the run's settings and branch name, the screens, scores, problem
  counts and pictures, why each change was kept or taken back, what the second look
  objected to, the written review, the link of the pull request, and the names of files the
  agent read or changed. With small steps, it also gets the plan for each screen.
  Everything else the agent says or does stays on your computer, in
  `.mushi/ux/<run>/`.

## What it costs

The tool is free. The AI model runs on the plan or key you already have.

| Command | Who pays for the model |
| --- | --- |
| `ui`, `run` | Your agent's plan, for every attempt. The second look: your Claude plan (or an `ANTHROPIC_API_KEY`, or Cursor). The written review: your `ANTHROPIC_API_KEY` |
| `fresh-eyes`, `explore` | Your Cursor plan |
| `audit` | No model, unless you add `--review` |
| `scorecard`, `upload` | Your Mushi Mushi app's AI budget. `scorecard --score-via claude-code` (or `cursor`, `anthropic-api`) uses your own instead. `upload --no-score` uses none |
| `discover`, `clips`, `login`, `models`, `skills`, `open` | No model |

Before a run starts, the studio shows how many changes it may try and the most
time your agent can work. No agent tells the tool how much of your plan is left. When it runs
out, the run stops, says so, and [can be continued](#no-usage-left).

## Problems and answers

### "The agent is not signed in"

Run `claude` once, or `agent login` for Cursor, in the same terminal. Then start
again.

### My plan has no usage left [#no-usage-left]

The run stops and says so. Every change kept so far is safe on its branch. When you
have usage again, press **Resume** in the studio, or type:

```bash
npx @mushi-mushi/ux run --resume <run>
```

The run carries on with the first unfinished screen, with the same agent and
settings. To use another agent or model, start a new run.

### My agent cannot be chosen, or "could not start"

The tool cannot find it. Install the agent, open a new terminal, and start the
studio again.

### My app does not start in the run [#dev-server]

Try the command in a terminal first, with a number such as 3100 in place of
`{port}`. Write `{port}` where the port number goes. Without it, the run follows
the address your app prints, which can fail. In a repository with several apps,
name the app, for example `pnpm --filter web dev --port {port}`. **Everything the
run printed**, at the bottom of the page, shows what your app said. Correct the
command with **Change and start again**.

### "Install failed in the worktree"

The tool picks the install command from your lockfile. In a repository with
several packages you may have to build some first: `--install "pnpm install
--frozen-lockfile && pnpm turbo run build --filter=web^..."`. This option exists
on `run`, not in the studio.

### My pages are behind a sign-in [#signed-in-pages]

Sign in once, by hand, then name the address when you start the studio:

```bash
npx @mushi-mushi/ux login --url http://localhost:3000
npx @mushi-mushi/ux ui --login-url http://localhost:3000
```

This works when your app keeps its session in a cookie. It does not work when the
session is in the browser's local storage, which is the default of Supabase in a
browser-only app: the run's copy of your app has another port, and a browser
keeps local storage apart for each port. You can still
[check such pages](/sdks/ux-checks#pages-behind-a-sign-in) without changing them.

### My newest changes are missing

A run starts from a commit. Commit your changes, and check **Start from** under **More choices**: the
studio may have chosen the newest state on GitHub instead of your branch.

### Pages stay empty or say "failed to load"

Your app reads data with POST, and the tool blocks that. Allow the reads: `npx
@mushi-mushi/ux ui --allow "POST /rest/v1/rpc/*"`.

### It keeps repairing something that is not my app

That can be a badge from a browser tool. Add its selector under **More choices**, or
mark the element with `data-mushi-ux-ignore`.

### Every file read is refused in Cursor on Windows

The Cursor CLI also runs your Claude Code hooks, which can fail in Git Bash.
Start from PowerShell or cmd.

### The terminal does not come back after `run`

The page with the results stays open until you press Ctrl+C. Add
`--no-dashboard` in a script.

## Moved to other pages

### Agents

See [Agents, models and skills](/sdks/ux-reference#agents-models-and-skills).

### Commands

See the [command reference](/sdks/ux-reference).

### Audit and explore signed-in screens

See [Check your running app](/sdks/ux-checks).

### Screens captures from a local worker

See [Commands for a local worker](/sdks/ux-reference#commands-for-a-local-worker).

### On GitHub Actions

See [On GitHub Actions](/sdks/ux-reference#on-github-actions).
