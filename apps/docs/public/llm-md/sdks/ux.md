# Repair your app's screens

Source: https://kensaur.us/mushi-mushi/docs/sdks/ux

---
title: Repair your app's screens
description: Let your coding agent repair your app's screens one at a time. Each change is measured, and only the ones that make nothing worse are kept, on a branch you review.
---

# Repair your app's screens

`@mushi-mushi/ux` runs on your computer. It opens your web app, looks at one
screen at a time on a phone and a desktop size, and lets the coding agent you
already have repair it. Every change is measured. A change that makes
something worse is undone. The others become commits on a branch, and nothing
is merged for you.

In your app's folder, run:

```bash
npx @mushi-mushi/ux ui
```

| You want to | Read |
| --- | --- |
| Repair screens | [Your first run](#quick-start), below |
| Only find out what is wrong, or test sign-up with a stranger's eyes | [Check your running app](/sdks/ux-checks) |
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

You need no Mushi Mushi account.

1. **Start the studio** with `npx @mushi-mushi/ux ui`. The terminal prints
   `Studio: http://127.0.0.1:…` and your browser opens that page. Only your
   computer can reach it.
2. **Fill in the form.** For a first try, keep it small:

   | Card | Choose |
   | --- | --- |
   | What to improve | **Pages I pick**, and one page such as `/` |
   | Who does the work | Your agent, its default model, and **Checker: None** |
   | How much | 1 screen |
   | Your app | The command that starts your app, with `{port}` where the port goes. The page suggests one, such as `npx vite --port {port}` |

3. **Press Start run.** The stages appear by name: the agent is checked, a copy
   of your code is made, packages are installed, your app starts in the copy,
   screens are mapped, and work begins. The first run also downloads a browser
   once (about 130 MB).
4. **Watch.** Each attempt shows its picture next to the one before, the areas
   that changed, and why it was kept or undone. **Stop** ends the run.
   **Resume** carries on from the first unfinished screen, also after a crash
   or a closed laptop.
5. **Take the result.** You have a branch called `mushi-ux/<run>`, with one
   commit for each kept change. See [From studio to merge](#from-studio-to-merge).

From the terminal, without the page:

```bash
npx @mushi-mushi/ux run --dev "npx vite --port {port}" --path /
```

## What the results mean

| Result | What happened | What to do |
| --- | --- | --- |
| Improved | A change was kept | Look at the picture and the commit |
| Rolled back | Every attempt made something worse, was too big for one step, or was refused by the checker | Read the reason. Try another model, or repair it yourself |
| No change needed | The agent found nothing to change | Nothing |
| Moved by another change | A change kept on another screen also moved this one, often through a shared file | Look at this one first |
| Not finished | No picture could be taken, or the agent never finished an attempt | Read the note on the screen. Often the page needs a sign-in |

## From studio to merge

**Open draft PR** in the studio pushes the branch and opens a draft pull
request. It needs the [GitHub CLI](https://cli.github.com), signed in. Without
it:

```bash
git log -p HEAD..mushi-ux/<run>   # read each kept change
git merge mushi-ux/<run>          # take them all
```

**With a Mushi Mushi account** you can also watch and review a run in the
console. Install the [Mushi Mushi CLI](/sdks/cli), run `mushi login`, start with
`mushi ux ui`, and tick **Mirror to the Mushi console**. **Review in console**
then opens the run on [Screen repairs](/admin/ux-runs), where you can also
merge its pull request after a confirmation.

When you no longer need a run:

```bash
git worktree remove .worktrees/mushi-ux-<run>
git branch -D mushi-ux/<run>
```

## What a run does

1. **Checks the agent** can start and read a file. This takes about a minute
   and saves you from finding out later.
2. **Makes a copy** of your code: a git worktree in `.worktrees/`, on the new
   branch `mushi-ux/<run>`. It installs your packages and starts your app there
   on a spare port.
3. **Maps the app**: your pages, and the tabs, dialogs and menus each one opens.
4. **Measures each screen** at 1440×900 and 390×844: accessibility (axe),
   sideways scrolling, tap targets under 24×24 px, boxes that overlap or stick
   out, console errors, and content that jumps while loading.
5. **Asks the agent for a change.** It gets the pictures, the problems and your
   design files. In small steps (on in the studio) it first plans a few small
   changes for the screen, at most one for each attempt you allow and never more
   than five, then makes one at a time.
6. **Measures again and decides.** A new accessibility fault, a new console
   error, new sideways scrolling, a higher problem score, or a page that no
   longer loads: the change is undone and the agent hears why. Otherwise it is
   kept.
7. **Looks again at the screens finished before**, the last five of them, on
   desktop, and marks any that moved.

Two more reviews are possible, and they are different:

- **The checker** looks at each kept change and can undo it. It never saves a
  change the measurements refused. The studio selects one for you when it finds
  Claude Code. Choose **None** to use less of your plan.
- **The review at the end** compares each changed screen before and after. It is
  advice only and undoes nothing. It needs an `ANTHROPIC_API_KEY`.

A change that no picture can show, such as a movement or a vibration, is kept
and marked for you to read. Turn that off in the form, or with
`--no-keep-invisible`.

## Safety

- **Looking around does not change your app's data.** Every request that is not
  a read is blocked, forms are never sent, and buttons such as Delete, Pay, Send
  and Log out are never pressed.
- **Your own files stay as they are.** The run adds three lines to
  `.git/info/exclude`, so its folders do not show in `git status`.
- **Your `.env` files:** the ones git ignores are copied into the run's folder,
  because your app needs them to start. The agent can read files there. Use test
  keys and a test account.
- **Your terminal's keys:** variables with names such as `*_KEY`, `*_TOKEN`,
  `*_SECRET` and `*PASSWORD*` are taken out before the agent starts, except the
  agent's own key. A saved browser sign-in is never shown to the agent.
- **What the agent may do:** Claude Code runs without a shell and inside the
  run's folder. The Cursor CLI may run commands without asking.
- **What leaves your computer:** your agent sends code and pictures to its own
  provider, as it always does. Mushi Mushi gets nothing unless you mirror a run.
  Then it gets the screens, scores, problem counts, pictures, and the names of
  files the agent read or changed. The agent's words and commands stay in
  `.mushi/ux/<run>/agent/`.

## What it costs

The tool is free. The AI model runs on the plan or key you already have.

| Command | Who pays for the model |
| --- | --- |
| `ui`, `run` | Your agent's plan, for every attempt. The checker: your Claude plan (or an `ANTHROPIC_API_KEY`, or Cursor). The review at the end: your `ANTHROPIC_API_KEY` |
| `fresh-eyes`, `explore` | Your Cursor plan |
| `audit` | No model, unless you add `--review` |
| `scorecard`, `upload` | Your Mushi Mushi app's AI budget. `scorecard --score-via claude-code` (or `cursor`, `anthropic-api`) uses your own instead. `upload --no-score` uses none |
| `discover`, `clips`, `login`, `models`, `skills`, `open` | No model |

Before a run starts, the studio shows how many attempts it may make and the
longest it can take. No agent tells the tool how much of your plan is left. If
it runs out in the middle, resume the run later.

## Problems and answers

### "The agent is not signed in"

Run `claude` once, or `agent login` for Cursor, in the same terminal. Then start
again.

### My agent cannot be chosen, or "could not start"

The tool cannot find it. Install the agent, open a new terminal, and start the
studio again.

### "The dev server …" or "Dev server exited with code …" [#dev-server]

The command must use the port it is given: write `{port}` in it. The tool waits
three minutes. In a repository with several apps, name the app, for example
`pnpm --filter web dev --port {port}`. The run log shows what your app printed.

### "Install failed in the worktree"

The tool picks the install command from your lockfile. In a repository with
several packages you may have to build some first: `--install "pnpm install
--frozen-lockfile && pnpm turbo run build --filter=web^..."`. This option exists
on `run`, not in the studio.

### My pages are behind a sign-in [#signed-in-pages]

Sign in once, by hand:

```bash
npx @mushi-mushi/ux login --url http://localhost:3000
npx @mushi-mushi/ux ui --login-url http://localhost:3000
```

This works when your app keeps its session in a cookie. It does not work when
the session is in the browser's local storage, which is the default of Supabase
in a browser-only app: the run's copy of your app has another port, and a
browser keeps local storage apart for each port. To look at such pages without
changing them, [check your running app](/sdks/ux-checks#pages-behind-a-sign-in)
instead.

### My newest changes are missing

A run starts from a commit. Commit your changes, and check **Branch from**: the
studio may have chosen the newest state on GitHub instead of your branch.

### Pages stay empty or say "failed to load"

Your app reads data with POST, and the tool blocks that. Allow the reads: `npx
@mushi-mushi/ux ui --allow "POST /rest/v1/rpc/*"`.

### It keeps repairing something that is not my app

That can be a badge from a browser tool. Add its selector under **Advanced**, or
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
