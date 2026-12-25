# What Mushi Mushi does in your repo

Source: https://kensaur.us/mushi-mushi/docs/concepts/what-mushi-does-in-your-repo

---
title: What Mushi Mushi does in your repo
description: What Mushi Mushi can and cannot do to your code, the defaults for a new app, the brakes on automatic fixes, and how to undo a change.
---

# What Mushi Mushi does in your repo

Mushi Mushi reads bug reports and explains them. It can also ask a coding agent to
draft a fix as a pull request. This page lists what it may do in your repository,
what it never does, and how to stop or undo it. Every number below is read from
the server code by a test, so the page and the product cannot drift apart.

## A new app starts on "Diagnose only"

| Setting | Default for a new app | What it means |
| --- | --- | --- |
| Fixes | **Diagnose only** | Mushi Mushi explains each bug and writes a fix prompt for your editor. It does not start a coding agent and opens no pull request. |
| Decide for me | **Off** | Nothing is merged or closed unless a person clicks. |

You change both in the console: Fixes under **Settings → General**, and Decide for
me on the **Fixes** page's merge queue panel. The other Fixes choices are
**Draft a fix when I ask** (one click per bug) and
**Draft fixes for confident diagnoses** (Mushi Mushi starts a draft on its own,
within the brakes below, only for kinds of report whose fixes have usually shipped, and never for a
report from your app's widget or SDK: a member starts those).

## What it can push

- Mushi Mushi works only in repositories you connect, through the Mushi Mushi GitHub
  App or a token you give it, and only with the permissions you granted.
- A fix goes to a new branch and opens as a **draft** pull request. Changes reach
  your default branch only by merging a pull request.
- Your branch protection and required checks apply to its pull requests like any
  other.

## Merging is a person's decision

- Mushi Mushi never approves its own pull request.
- It merges only when a project member asks it to (**Merge** in the console, the
  CLI or an MCP tool), or when a member turned on **Decide for me** for the app.
  Decide for me is off by default.
- Even with Decide for me on, changes to the database, CI workflows,
  dependencies, agent instructions, sign-in or payments, and deploy config always
  wait for a person.
- A second AI reviews each agent pull request. A **hold** verdict blocks merging
  from Mushi Mushi until a member gives a reason ([Agent PR review](/concepts/agent-pr-review)).

## Brakes on automatic fixes

When an app is set to draft fixes on its own, Mushi Mushi stops starting new ones when:

| Brake | When it applies |
| --- | --- |
| Too many open fixes | **5** of its fix pull requests are open and waiting for review. You can change the number in **Settings → General → Spend limits**. |
| Enough drafts wait for you | **2** fixes it started on its own wait for your OK, across all your apps. Your users' reports and security findings do not count. |
| Fixes for this kind rarely ship | Bugs from Sentry, library upgrades, AI scans and skill runs are diagnosed, not drafted. The bug says so. |
| Your branch is red | **7** of the last **10** runs of a workflow on your default branch failed, within the last **7** days. |
| The diagnosis is not confident | A guess never starts an agent; it waits for you. |

Each stop records its reason, and you can still start a fix by hand.

## What leaves your machine

- Report text, screenshots and logs go to the model that writes the diagnosis.
  Mushi Mushi asks its model routes not to train on your data. Zero-retention
  routing is an option for your own OpenRouter key.
- When you connect a repository, the coding agent you chose (for example Cursor (now Grok Build))
  reads the code it needs to make the fix, under that vendor's terms.
- Report text is treated as untrusted data: the models that read it are told not
  to follow instructions inside it, and the agent PR review reports any such
  instructions it finds in a change.

## Undo

- Close the pull request on GitHub.
- A merged fix can be reverted from the console with **Revert this fix**: Mushi
  Mushi opens a revert pull request that you merge like any other.
- To stop new fixes for an app, set **Fixes** back to **Diagnose only**. To stop
  queued merges, turn off **Decide for me**.

## Report a problem

If Mushi Mushi did something in your repository that this page says it should not,
please report it privately as described in the
[security policy](https://github.com/kensaurus/mushi-mushi/security/policy).
