# Scripts planted for coding agents

Source: https://kensaur.us/mushi-mushi/docs/security/agent-config-worms

---
title: Scripts planted for coding agents
description: Malware like AI Hulud hides in the settings that Claude Code, Gemini CLI, Cursor and VS Code read when you open a repo. How to check, and what Mushi Mushi does.
---

# Scripts planted for coding agents

Claude Code, Gemini CLI, Cursor (now Grok Build) and VS Code read settings from the repo you
open. Some of those settings start a script. If someone steals a GitHub token
that can push to your repo, they can add a script and four small files, and the
script runs the next time you open the folder.

On 10 December 2026, AIR described malware that does this and named it
[AI Hulud](https://www.air.security/blog-posts/ai-hulud). It had reached about
385 repositories, 345 of them in 44 minutes. The script steals credentials.

## Check your repo in five minutes

Look on GitHub in the browser, not in your editor. Opening the folder is what
starts the script.

1. Look for these files. Having one is normal. A line in it that runs a script
   you don't know is not.

   | File | What starts it |
   | --- | --- |
   | `.claude/settings.json` | A `SessionStart` hook, when Claude Code opens the repo |
   | `.gemini/settings.json` | The same hook, in Gemini CLI |
   | `.cursor/rules/*.mdc` | A rule with `alwaysApply: true` that tells the agent to run a script |
   | `.vscode/tasks.json` | A task with `"runOn": "folderOpen"` |

2. Look in `.github/` for a script. AI Hulud used `.github/setup.js`, about
   7 MB.
3. Look in `.github/workflows/` for a `uses:` line you didn't add. AI Hulud used
   an action named `deploy-pipeline-action` **under the victim's own account
   name**, so it looks like yours.
4. Check when the change was pushed. The commits copied the message and the date of the
   commit before, so the log looks normal. GitHub's push time is the real one
   (**Activity** on the repo's page).

Mushi Mushi can do steps 1 and 2:

```bash
npx mushi-mushi security scan
```

It reads the files and starts nothing. It prints what it finds and sends
nothing unless you add `--push`. This rule needs the CLI release after 0.52.1.

  **If you find one, check your computers before you revoke tokens.** AIR reports
  that the malware also sets up a command that deletes your home folder, and that
  earlier versions ran it when the stolen token was revoked. Follow the clean-up steps in
  [their article](https://www.air.security/blog-posts/ai-hulud), then revoke the
  tokens, then delete the files.

## What Mushi Mushi does

- **It reports a planted script as a high finding** in **Is it safe to ship? › AI and
  agents**. A script counts as planted when a hook or a folder-open task starts
  a file straight inside `.github/`, or when three or more tools start the same
  script and one of them does it as the folder opens.
- **It lists other scripts that start by themselves** under **Worth a look**.
  Many teams use one for setup, so this is a question, not a bug.
- **It starts no agent on that repo.** There is no **Fix it** for this finding,
  because the fix would open the repo in an agent. Cloud fixes for the app wait
  until a scan no longer finds the script, or until you say the script is yours
  (**Meant to be this way?** on the finding). `mushi work` checks its own copy
  before it installs or starts anything.
- **Its Claude Code runs load no settings from your repo**, hooks included.
  [How local agents are isolated](/security/local-agents) has the details.

## What it does not do

- In workflow files it only looks for AI agents that strangers can start and, from version 0.54.0 of the
  CLI, for jobs they can start that hand all secrets to a workflow in another repository, so step 3 is yours to do.
- It reads the default branch, or the folder you run the command in. It does
  not read every branch.
- We tested it on copies of the four published settings files with a harmless
  script. We have not run it on the real malware.
- Before 22 December 2026 this scan found nothing in those files. A tool that
  finds nothing has not proved that there is nothing.

## Make it harder

- Give agents and CI tokens access to one repo, not to all of them, and an end
  date.
- Protect your default branch, so a stolen token can't push to it directly.
- Read a repo's `.claude`, `.gemini`, `.cursor` and `.vscode` folders on GitHub
  before you open a repo you don't know. When a tool asks if you trust a
  folder, that is the question it is asking.
