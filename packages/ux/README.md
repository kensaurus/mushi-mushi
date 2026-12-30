# @mushi-mushi/ux

> **The bug button for apps built with AI.**

## In short

- **What it is:** a free tool that runs on your computer. It opens your web app, looks at one screen at a time on a phone and a desktop size, and lets the coding agent you already have (Claude Code or Cursor) repair it. It measures every change and keeps only the ones that made nothing worse.
- **What you get:** a git branch with one commit per kept change, and before and after pictures of each. Nothing is merged for you.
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
5. It measures again. Worse: the change is undone. Not worse: it becomes a commit.

<img src="https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/docs/media/ux-sample-run.png" alt="The page of a finished run. One screen, four attempts: three were kept, and one was undone because the page then scrolled sideways on a phone. The last change is shown before and after.">

*The result page for a small sample app. For this picture, a script made the edits instead of an agent; the measuring, keeping and undoing are real.*

## Your first run

**Before you start:** Node 20.19 or newer, your app in a git repository with at least one commit, and one agent signed in: [Claude Code](https://claude.com/claude-code) (`claude`) or the [Cursor CLI](https://cursor.com/cli) (`agent login`). Commit your work first: changes you have not committed are not part of the run.

1. **Type** `npx @mushi-mushi/ux ui` in your app's folder. The terminal prints `Studio: http://127.0.0.1:…` and your browser opens that page. It is only reachable from your computer.
2. **Fill in the form.** Most of it is filled in already. For a first try, keep it small:
   - *What to improve*: choose **Pages I pick** and give one page, such as `/`.
   - *Who does the work*: your agent. Leave the model on its default. Set **Checker** to **None** to use less of your plan.
   - *How much*: 1 screen.
   - *Your app*: the command that starts your app, with `{port}` where the port goes, such as `npx vite --port {port}`. The page suggests one.
3. **Press Start run.** You see each stage by name: the agent is checked, the copy is made, packages are installed, your app starts, screens are mapped, work begins. The first run also downloads a browser once (about 130 MB).
4. **Watch.** Each attempt shows its picture next to the one before, what changed, and why it was kept or undone. **Stop** ends the run and **Resume** carries on later.
5. **At the end** you have a branch called `mushi-ux/<run>`. Press **Open draft PR** (this needs the [GitHub CLI](https://cli.github.com), signed in), or look at it yourself:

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

- **It does not change your app's data while it looks around.** Requests that write are blocked, forms are not sent, and buttons such as Delete, Pay and Send are not pressed. (One exception: `fresh-eyes` with a test account signs in and uses your app for real.)
- **Your files stay as they are.** The agent works in the copy.
- **Secrets:** your `.env` files that git ignores are copied into that copy so your app can start, and the agent can read files there. Use test keys. Keys, tokens and passwords in your terminal's environment (names such as `*_KEY` and `*_TOKEN`) are taken out before the agent starts, except the agent's own.
- **Claude Code runs without a shell**, inside the copy only. **Cursor may run commands without asking.**
- **Nothing is sent to Mushi Mushi** unless you ask for it (`--sync`, `--file`, scoring on the server, or the **Mirror to the Mushi console** box). Your agent sends the pictures and code it works on to its own provider, as always.

## What it costs

The tool is free. What costs is the AI model, on the plan or key you already have.

| Command | Who pays for the model |
| --- | --- |
| `ui`, `run` | Your agent's plan, for every attempt. The checker uses your Claude plan. The review at the end needs an `ANTHROPIC_API_KEY`. |
| `fresh-eyes`, `explore` | Your Cursor plan |
| `audit` | No model, unless you add `--review` |
| `scorecard`, `upload` | Your Mushi Mushi app's AI budget. `scorecard --score-via claude-code` uses your Claude plan instead. |
| `discover`, `clips`, `login`, `models`, `skills`, `open` | No model |

Before a run starts, the page shows how many attempts it may make and the longest it can take. No agent tells the tool how much of your plan is left.

## Problems and answers

**"The agent is not signed in."** Run `claude` once, or `agent login` for Cursor, in the same terminal. Then start again.

**My app does not start in the run.** The command must take the port it is given: write `{port}` in it. In a repository with several apps, name the app: `pnpm --filter web dev --port {port}`. The run log under the page shows what your app printed.

**My pages are behind a sign-in.** Run `npx @mushi-mushi/ux login --url http://localhost:3000`, sign in, and close the window. Then start with `npx @mushi-mushi/ux ui --login-url http://localhost:3000`. This works when your app keeps its session in a cookie. It does not work when the session is in the browser's local storage (the default of Supabase in a browser-only app), because the copy runs on another port.

**My newest changes are missing.** Commit them, and choose your branch under **Branch from**.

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
