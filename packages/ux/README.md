# @mushi-mushi/ux

> **The bug button for apps built with AI.**

## In short

- **What it is:** a free tool that runs on your computer. It opens your web app, looks at one screen at a time on a phone and a desktop size, and lets the coding agent you already have (Claude Code or Cursor) repair it. It measures every change and keeps only the ones that made nothing worse.
- **What you get:** a git branch with one commit per kept change, and before and after pictures of each. Nothing is merged for you, and your own files stay as they are.
- **What it costs:** the tool is free. The work uses the plan of your coding agent.
- **Start here:** in your app's folder, run

  ```bash
  npx @mushi-mushi/ux ui
  ```

- **Not for you if** you have no coding agent signed in on this computer, your app's code is not in a git repository on this computer, your app is not a web app, or you want a new design. It makes small repairs, not redesigns.

It is part of [Mushi Mushi](https://github.com/kensaurus/mushi-mushi). You need no Mushi Mushi account to use it.

Full guide: [Repair your app's screens](https://kensaur.us/mushi-mushi/docs/sdks/ux)

## How it works

1. It makes a copy of your last commit in a separate folder, on a new branch, and starts your app there. Your own files stay as they are.
2. It opens your pages and the tabs, dialogs and menus on them, and takes pictures.
3. For each screen it measures what is wrong: hard-to-read text and other accessibility faults, a page that scrolls sideways, buttons too small to tap, boxes that overlap, errors in the console, content that jumps while loading.
4. Your agent gets the pictures and that list, and changes the code.
5. It measures again. Worse: the change is undone. Not worse: it becomes a commit. If a button or a link is gone afterwards, the change is kept but marked for your review.

<img src="https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/docs/media/ux-sample-run.png" alt="A screen in the studio after a run, before and after. Measured on a phone: faint text went from 4 places to 0, buttons too small to tap from 4 to 0, and the page no longer scrolls sideways.">

*One screen of a small sample app after a run. For this picture a script made the edits instead of an agent. The measuring is real.*

## Your first run

**Before you start:** Node 20.19 or newer, your app in a git repository with at least one commit, and one agent signed in: [Claude Code](https://claude.com/claude-code) (`claude`) or the [Cursor CLI](https://cursor.com/cli) (`agent login`). Commit your work first: changes you have not committed are not part of the run.

1. **Type** `npx @mushi-mushi/ux ui` in your app's folder. Your browser opens a page called the studio. Only your computer can reach it.
2. **Check two fields.** Your agent and the command that starts your app are filled in when they were found. Under *Screens to work on*, choose **Pages I pick** and type `/` for the smallest first try. Otherwise a first run works on 3 screens.
3. **Read the lines above the button.** They say whose plan pays, how many changes it may try and the most time your agent can work. Setting up, taking pictures and the second look come on top. With Claude Code signed in, a second look by Claude is on and uses more of your plan. Switch it off under **More choices**.
4. **Press Start.** You see each stage: your agent is checked, your project is copied, its packages are installed, your app starts. The very first run also downloads a browser (about 130 MB). You can keep working in the meantime.
5. **Look at the result.** Each screen shows before and after, what was measured, and every attempt with the reason it was kept or taken back. **Stop** ends a run early and **Resume** carries on later.
6. **Take the changes.** They wait on a branch called `mushi-ux/<run>`. Press **Open draft pull request** (this needs the [GitHub CLI](https://cli.github.com), signed in), or use git:

   ```bash
   git log -p HEAD..mushi-ux/<run>   # read each kept change
   git merge mushi-ux/<run>          # take them all
   ```

## Which command for which question

Put `npx @mushi-mushi/ux` in front of each. If you have the Mushi Mushi CLI, `mushi ux` works too.

| You want to know | Command | Changes your code |
| --- | --- | --- |
| "My app looks broken on a phone. Can it be repaired?" | `ui` | on a branch |
| "What is wrong on my screens? Only list it." | `audit --url http://localhost:3000` | no |
| "Did my last change make a screen worse?" | `audit` before and after the change, then compare the two lists | no |
| "Can a stranger understand my sign-up?" | `fresh-eyes --url https://your-app.com --goal "sign up" --dry-run` | no |
| "Which of my pages is the weakest?" | `scorecard --url https://your-app.com --score-via claude-code` | no |
| "Does it break when somebody clicks around carelessly?" | `explore --url https://your-app.com` | no |
| "Which screens would it find?" | `discover --url http://localhost:3000` | no |

`fresh-eyes` and `explore` need the Cursor CLI. `fresh-eyes` goes as far as your sign-up form and creates no account, unless you give it a test account. The guide [Check your running app](https://kensaur.us/mushi-mushi/docs/sdks/ux-checks) shows each one, also for pages behind a sign-in. All options are in the [command reference](https://kensaur.us/mushi-mushi/docs/sdks/ux-reference).

## Is it safe

- **It does not change your app's data while it looks around.** Requests that write are blocked and forms are not sent. Buttons such as Delete, Pay and Send are not pressed either, when their label is in English. (One exception: `fresh-eyes` with a test account signs in and uses your app for real.)
- **Your files stay as they are.** The agent works in the copy.
- **Secrets:** your `.env` files that git ignores are copied into that copy so your app can start, and the agent can read files there. Use test keys. Keys, tokens and passwords in your terminal's environment (names such as `*_KEY` and `*_TOKEN`) are taken out before the agent starts, except the agent's own.
- **Claude Code gets file tools only** (no shell, no web), inside the copy. **Cursor may run commands without asking.**
- **Nothing is sent to Mushi Mushi** unless you ask for it (`--sync`, `--file`, scoring on the server, or the **Show the run in the Mushi Mushi console too** box). Your agent sends the pictures and code it works on to its own provider, as always.

## What it costs

The tool is free. What costs is the AI model, on the plan or key you already have.

| Command | Who pays for the model |
| --- | --- |
| `ui`, `run` | Your agent's plan, for every attempt. The second look uses your Claude plan. The written review at the end needs an `ANTHROPIC_API_KEY`. |
| `fresh-eyes`, `explore` | Your Cursor plan |
| `audit` | No model, unless you add `--review` |
| `scorecard`, `upload` | Your Mushi Mushi app's AI budget. `scorecard --score-via claude-code` uses your Claude plan instead. |
| `discover`, `clips`, `login`, `models`, `skills`, `open` | No model |

No agent tells the tool how much of your plan is left. When it runs out, the run stops and says so. Press **Resume** when you have usage again.

## Problems and answers

**"The agent is not signed in."** Run `claude` once, or `agent login` for Cursor, in the same terminal. Then start again.

**My plan has no usage left.** The run stops and says so. Every change kept so far is safe on its branch. When you have usage again, press **Resume** in the studio, or type `npx @mushi-mushi/ux run --resume <run>`. It carries on with the same agent and settings. To use another agent, start a new run.

**My app does not start in the run.** Try the command in a terminal first. Write `{port}` where the port number goes, such as `npx vite --port {port}`. In a repository with several apps, name the app: `pnpm --filter web dev --port {port}`. **Everything the run printed**, at the bottom of the page, shows what your app said. Correct the command with **Change and start again**.

**My pages are behind a sign-in.** Sign in once with `npx @mushi-mushi/ux login --url http://localhost:3000`, then close the window. `audit` and `discover` use that sign-in for the same address by themselves. `scorecard`, `explore` and `audit --review` send what they see to a model, so they need `--signed-in`. For repairs, start with `npx @mushi-mushi/ux ui --login-url http://localhost:3000`. That works when your app keeps its session in a cookie, not in the browser's local storage (the default of Supabase in a browser-only app), because the copy runs on another port.

**My newest changes are missing.** Commit them, and choose your branch under **More choices**, **Start from**.

**Pages stay empty.** Your app may read data with POST. Allow those reads: `--allow "POST /rest/v1/rpc/*"`.

**Every file read is refused in Cursor on Windows.** Start from PowerShell or cmd, not from Git Bash.

**How do I remove a run?**

```bash
git worktree remove .worktrees/mushi-ux-<run>
git branch -D mushi-ux/<run>
```

More answers: [Repair your app's screens](https://kensaur.us/mushi-mushi/docs/sdks/ux#problems-and-answers).

## License

MIT
