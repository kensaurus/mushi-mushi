# Code clean-up

Source: https://kensaur.us/mushi-mushi/docs/admin/upkeep

---
title: Code clean-up
description: Let a coding agent tidy your app in small steps. Each step keeps the behaviour, is checked by your own tests, and goes out in one pull request.
---

# Code clean-up

**Routes:** `/health?view=upkeep` (sidebar: **Improve › Your code › Code clean-up**) and `/health?view=checks`
(**Improve › Your code › Wasted check time**)

A coding agent does one small job at a time: it removes a function nothing uses, or gives copied code one place.
Your tests, and your type check if you have one, run before and after each job. The jobs of a run go out in one pull
request, and you merge it.

Clean-up is off until you turn it on. The commands and the tools call it upkeep. It works with any coding agent that can use the
[MCP server](/quickstart/mcp), or by hand with the CLI. Mushi Mushi needs no AI key for it.

## What you need

- A test command. Without tests there are no jobs.
- Something that finds unused or copied code: [Knip](https://knip.dev) or
  [jscpd](https://jscpd.dev) in the project, or a command of your own for any other language.
- The [CLI](/sdks/cli): it needs `mushi` 0.55 or later. `mushi --version` says which one you have.
- A key with `mcp:write`. The SDK key inside your app is refused here.
- Optional: a GitHub connection. Without one, Mushi Mushi names the branch and you merge it yourself.

## Set it up

1. Save the project's commands in `.mushi/upkeep.json`, and push the file to your default branch. A job reads it from
   the commit it starts from:

   ```json filename=".mushi/upkeep.json"
   {
     "typecheck": ["npm", "run", "typecheck"],
     "test": ["npm", "test"],
     "neverTouch": ["src/legacy/**"],
     "neverTouchWords": ["patient"]
   }
   ```

   Each command is a list of words. npm, pnpm and yarn projects install from their lock file, so they need no `install`.

2. In the console, open **Code clean-up** and press **Set it up**. Pick who does the jobs, which kinds,
   and how many a day. Later you find this under **Clean-up settings**.
3. In the project, send the list the jobs come from. It holds names, places and sizes, never code:

   ```bash
   npx mushi-mushi code-health find --send
   ```

| Setting in `.mushi/upkeep.json` | What it is for |
|---|---|
| `test` | Your test command. Needed. |
| `typecheck` | Your type check, if you have one. |
| `install` | How to install, when npm, pnpm or yarn with a lock file does not fit. |
| `find` | Your own finder. It prints `{"items": [{"kind": "unused", "names": ["old"], "files": ["src/a.py"], "size": 12}]}`. |
| `readers` | Extra words for the built-in tools, such as `{"knip": ["--production"]}`. |
| `neverTouch` | Paths clean-up leaves alone. |
| `neverTouchWords` | A file that imports or exports a name with such a word is left to a person. |

## Who does the jobs

**Your own agent, when you ask it.** Tell it: "Do the next upkeep job." It takes the job with the MCP tool
`get_next_upkeep_job` and gives the result with `finish_upkeep_job`. A job is yours for 45 minutes.

**A worker on your machine, by itself.** A [worker lane](/sdks/cli#mushi-worker) that runs Cursor in the sandbox takes an upkeep job
when no bug waits for it. Because it works by itself, Mushi Mushi asks you to verify it's you when you choose a worker, turn
clean-up on with one, or raise its number of jobs.

Clean-up does not close the rows of a backlog yet: that needs a list that shows for each row that everything it asks for
is done.

**You, with the CLI:**

```bash
npx mushi-mushi upkeep next              # take a job; prints its number
npx mushi-mushi upkeep open 12           # a folder with the right commit, and the task
npx mushi-mushi upkeep send 12           # checks the limits, makes the commit, pushes its branch
npx mushi-mushi upkeep prove 12          # finder, tests and any type check, before and after
npx mushi-mushi upkeep give-back 12 --reason still_used
```

If you have a Claude subscription, use this way: your own Claude Code does the job in that folder, and worker lanes run upkeep with Cursor only.

`prove` can run on another computer or in CI. It needs the repository and a key of the app, and no AI sign-in.
Your commands run without your Mushi Mushi, GitHub or AI keys. If an install needs a variable, name it with `--pass-env`.

## The limits of a job

| Limit | |
|---|---|
| Size | 100 changed lines, 100 more in tests, 8 files |
| Jobs in 24 hours | 3; you can set 1 to 50 |
| At a time | one, because each job builds on the one before |
| Left to a person | sign-in, payments, stored data, migrations, CI and agent settings, and your own list |
| Tests | none skipped or loosened. Only a test of the removed code may go with it |
| After three failed jobs in a row | no more until you have looked and closed the run |

To keep one entry out of every job, open its line in the console, press **Leave this one alone** and say why. **Put it back** undoes that.

Each job uses your agent's plan. Mushi Mushi cannot see how much of it is left.

## What "checked" means

- **Accepted**: the server read the commit on GitHub and checked the limits, and your machine proved it.
- **Checked on your machine**: the server cannot read the repository, so this is only what your machine says.

The page draws the jobs of a run in a row, the oldest first. What the run holds stands on the line: a full dot for an
accepted job, a ring for one checked on your machine. A job that did not get in stands below the line.

Neither replaces your CI. The pull request goes through your CI and the usual Mushi Mushi check like any other.

## How a run ends

A run closes when it is full, when its first change is a week old, or when you close it. It is full at 5 jobs or
400 changed lines, or at 15 jobs when the app sends its fixes in releases. When you close it, you choose how:

| | What happens |
|---|---|
| **As a pull request** | It opens within about 10 minutes. You read it and merge it like any other. |
| **With the next release** | The same, and it waits in the merge queue. |
| **I merge the branch myself** | Mushi Mushi opens nothing and names the branch. |
| **Drop it** | Nothing goes out. |

Only a person sends a run on. An AI agent's own console account can close a run, drop it or open its pull request,
but not queue it or merge it.

Your press counts for the commit you saw: **Take along** names it. If there was another one since you opened the page,
Mushi Mushi sends nothing on and asks you to look again. If a job came in while you closed the run with the next
release, the run stays closed with its own pull request until you choose again. If the branch gets another commit later, also when the queue
merges your base branch in, or if CI fails in a release with this upkeep in it, the row in the merge queue says so
and waits. Send it on again with **Take along**.

If the pull request cannot open, the page says why. A merged run never counts as a fixed bug.

## Checks that waste time

This has a page of its own, **Wasted check time** (`/health?view=checks`), and works while clean-up is off. Press
**Check now**, and Mushi Mushi goes through the GitHub Actions jobs of the last two weeks and lists:

| It lists | When |
|---|---|
| Checks that run twice | a job runs again after the merge, 3 times a week or more, on files that were green in the pull request |
| Checks that are often red | half of 20 or more runs were red and nothing waits for the check, or a scheduled job was red every time |
| Jobs stopped at their time limit | 3 times or more in two weeks. When GitHub did not say so and the runs only stopped after the same time, the line says "probably". It leaves the list after enough green runs since the last stop |
| Very short jobs | the job is done in 45 seconds, but often waits for a machine of its own |

The one that uses the most machine hours a week is first. Each line has one number and a small drawing of the last runs,
at most 60: which ones were red, which ones ran on files that were already green, how long they took beside the time
limit, or how long a short job waited. Open a line for the facts, the advice, how to read its drawing and the runs that
show it.

A check usually takes about a minute. The page shows that it runs, and then what it found, or why it could not finish and
what to do. You can leave the page meanwhile. After a check, the next one can start two minutes later. Press **Look every
day** if you want the list to stay fresh by itself: the first look starts at once.

With more than one app in your team, **All your apps** has one line for each app and one button for all that are ticked.
Three run at a time. Keep the page open until all have started. The app with sample data is not ticked.

**Copy the fix prompt** gives you one text for any coding agent. It has the numbers and the runs, what is not proven, what
has to stay true, how to prove the change, how to undo it, and how to tell two weeks later whether it helped. It asks for
a pull request that you merge yourself.

It counts the runs of branches in your own repository, and says how many jobs did not count.

It only reads. It changes no workflow, files no bug and sends no message. It needs a GitHub connection, and no AI key.
If your connection may not read the workflow files or the required checks, the page names the jobs that could not be judged.

Say **Useful** or **Not useful** for a line. When more than 10 % of at least 20 answers in your organization are "Not
useful", that kind switches itself off. The page says so, and you can switch it on again.

## API

The six routes for keys are in the [REST API reference](/reference/rest-api), from
`GET /v1/admin/projects/{id}/upkeep`. Settings and closing a run are for a person in the console.

## Related pages

- [CI runners](/operating/ci-runners): where your jobs run and what they wait for
- [App weight](/admin/code-health): files that got too large
- [MCP tools](/sdks/mcp-tools): what your agent can call
