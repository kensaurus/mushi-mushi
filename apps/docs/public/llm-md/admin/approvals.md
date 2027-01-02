# Waiting for your OK

Source: https://kensaur.us/mushi-mushi/docs/admin/approvals

---
title: Waiting for your OK
description: A coding agent or the CLI asks to merge a fix, start a fix agent or change settings; a person approves it first. Every merge passes the same checks.
---

# Waiting for your OK

A coding agent (MCP), the CLI or a script signs in with an API key. A key can
**ask** Mushi Mushi to merge a fix's pull request or to start a fix agent. It
cannot make it happen. A person on the project approves each request on the
console page **Waiting for your OK** ([ADR 0088](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0088-every-merge-path-same-gates-and-a-person-approves-agent-merges.md)).

## What you see

Each request shows what was asked ("Merge PR #195 in acme/app"), which key
asked (its prefix, and the tool it said it was), and when it expires. A request
waits 24 hours, then expires and nothing runs.

- **Approve** runs the action as you. A merge runs every check again, on the
  exact commit the agent asked about. If someone pushed since, GitHub refuses
  and nothing merges.
- **Decline** stops it. Add a reason if you like; the agent sees it.

Project owners, admins and members can approve. Viewers cannot. Every answer
goes to the audit log.

## Set up in one prompt

Tell your AI agent how you want Mushi Mushi to look and when it should alert you, in
your own words: "Our blue, bottom left, and only alert us about serious bugs."
The agent sends one plan, and it waits here.

1. Press **Copy the request** on this page, or under **Connect → Customize the report
   button**. Paste it to an agent that is [connected over MCP](/sdks/mcp) and add your wish.
2. Open the link it gives you. Each row shows a setting before and after, and why.
3. Untick what you don't want, then press **Change settings**. Nothing changes before that.
4. **Undo** puts it back. A setting you changed yourself since then is kept.

| An agent can suggest | Stays with you |
| --- | --- |
| The feedback button's colour, corner, theme and text | API keys, sign-in and members |
| The text of the notice under a screenshot | Plan and spending, and so the assistant's switch |
| The in-app assistant's name, greeting and first questions | Connecting Slack, Discord or Teams |
| Which alerts are sent, and from which severity | Hiding the feedback button or the screenshot notice |

**App not set up yet?** Copy the request in the **Add the report button** step of **Set up**. Your agent
adds the button and connects itself first. After one restart it sends the plan.

**No agent?** The same step asks five short questions: the button's words, colour and corner, the note
under a screenshot, and which bugs send a message. Each has a suggested answer, and a drawing of your app
shows what you chose. **See the changes** makes the same plan, with one press and one undo. If everything
is set that way already, it says so and there is nothing to press.

Alerts reach you only in a chat that is connected. The plan says when Slack, Discord and Teams are all missing.

Only owners and admins of the app can press or undo, signed in to the console. An
API key, a Slack button and an AI agent's own account cannot. A plan waits 24 hours,
and a newer plan replaces it. If your app's own code sets one of these values, your
code wins ([runtime config](/concepts/runtime-config)).

## The checks every merge passes

The console, an API key, MCP and Mushi Mushi's own verified merge all use the same
checks, on the pull request's latest commit:

| Check | Passes when |
| --- | --- |
| AI review | For a fix PR: a review finished on this commit and nothing is on hold. A person's own PR has no AI review to wait for |
| CI | CI ran on this commit and passed. With "Merge without CI" on, a commit nothing tested may pass; a failing or running check never does |
| Tests | The change weakens no test and touches no protected path |

When a check fails, the console lists every failed check. A project **owner or
admin** can choose **Merge anyway** and write why; the reason goes to the audit
log. An API key, the CLI and MCP never can.

An AI agent that signs in with its own account is not a person here. It merges
only a fix the quality gate says to ship on that exact commit. It cannot approve
a request on this page, approve a fix the gate stopped, or merge anyway.

## Key switches

Two scopes decide what a key may ask for. `mcp:write` includes neither.

| Switch in the console | Scope | Default |
| --- | --- | --- |
| Can ask to start fixes | `fixes:dispatch` | On for keys with `mcp:write` |
| Can ask to merge | `fixes:merge` | Off. An owner or admin turns it on per key |

Find them under **Manage apps → your app → Keys**, on each coding-agent key. A key
without the scope gets `403 INSUFFICIENT_SCOPE` naming the switch.

## From an agent or the terminal

- **MCP:** `merge_fix` and `dispatch_fix` answer `status: "approval_required"`
  with the console link. Nothing has run. The agent gives you the link and
  checks the answer with `get_approval`. On the hosted MCP server, a client that
  supports MCP elicitation asks you in the client instead, and the action runs
  when you say yes.
- **CLI:** `mushi fix <reportId>` and `mushi fixes merge <fixId>` print the link
  and exit with status 4 ("waiting, nothing ran"). Add `--wait` to wait up to
  30 minutes for the answer.
- **API:** `POST /v1/admin/fixes/:id/merge` and `POST /v1/admin/fixes/dispatch`
  answer `409 APPROVAL_REQUIRED` with `data.approval` (`id`, `url`,
  `expiresAt`). Read it with `GET /v1/admin/approvals/:id`.

  An MCP client that supports elicitation shows the question to you and does
  not let the model answer it. Mushi Mushi cannot check that a client does
  this. If every agent action must be approved in the console, use clients you
  trust, or keys without these scopes.

## GitHub access per job

Each job gets a GitHub token for one repository with only the permissions it
needs: a merge gets contents and pull requests write plus checks read; a review
gets pull requests write only. If the GitHub App lacks a permission a job
needs, the job stops and says which one.
