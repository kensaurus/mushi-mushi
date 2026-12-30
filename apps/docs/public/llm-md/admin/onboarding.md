# Onboarding

Source: https://kensaur.us/mushi-mushi/docs/admin/onboarding

---
title: Onboarding
description: Get your first bug report into Mushi Mushi with the console's Set up page, from naming your project to a report with a plain-English diagnosis.
---

# Onboarding

**Route:** `/onboarding` (sidebar: **Settings › Set up & connect › Set up**)

> **Scenario:** You signed up 5 minutes ago. Your goal: get a real bug report from your
> app into Mushi Mushi before your afternoon standup. The page's own target is a first
> plain-English diagnosis in under 2 minutes.

The **Set up** page is the shortest path from signup to a report in your queue.

---

## First run: two screens

While your project has no report yet, the page shows two screens instead of the full
checklist:

### Name your project
Enter a project name and create it. That is the only input: the create call also
makes your report key (`report:write`), so there is no separate key step. The
screen shows **2 of 4 done** under the Set up title, the same count as the sidebar and Home.

### See a sample diagnosis
Click **Send test report**. The report goes through the real ingest path. Its
diagnosis was written in advance, so you see what an answer looks like, and it appears on the
same screen (**3 of 4 done**). Then the screen asks for one
thing: **Put the report button in your app**, so real bugs arrive the same way.
Connecting GitHub and your editor waits until your first real report arrives; they
appear on this screen then.

Add `?view=all` to the URL, or click **Show all steps**, to see the full checklist
instead.

### Signed up from a free check

If you signed up with **Save this report to a free account** on a [free check](/check) report,
the first run opens on **Your site, checked**: that report's problems, worst first
(at most five), each with a prompt to copy into your editor or AI builder. The app
name is filled in from the checked address. The report holds only what any visitor
of your site can see, and it is deleted 90 days after the check.

### Is it live?

Once your app's key checks in, an **Is it live?** card says where it was seen:

| It says | Meaning | What to do |
| --- | --- | --- |
| **OK** | The report button was seen on a deployed site or in a store app | Nothing. Bugs your users report now arrive. |
| **Needs you** | Seen only on your computer (localhost), or only from a server or a script | Deploy the change, then open your live site once. |
| **Not checked** | Nothing has checked in yet, or the check could not run | Add the report button, deploy, then open your live site. |

The card checks when the page opens, when you come back to the tab, and when you
press **Check again**. It is also in the **Add the report button** step.

---

## Full checklist

Once your project has a report (or with `?view=all`), the page lists four steps, named
the same as the checklist on [Home](/admin/dashboard): **Name your app**, **Make an app
key**, **Add the report button** and **Send a test report**. The line above them reads
"*n* of 4 done. Next: …", and "Your app is wired up" when all four are done.

One step is open at a time. The page opens the next one for you, and a finished step
opens again when you press it. If a test report arrives before the button is in your app,
the earlier step stays the next one.

Under the steps:

| Section | What it holds |
| --- | --- |
| **Setup gaps** | Configuration that is missing or broken ([below](#setup-gaps)) |
| **More to connect** | Optional tools to connect, each with its state and one button |
| **Fix a problem** | SDK heartbeat, version and fix-dispatch checks for one project, with copy-paste commands. Press **Show the checks** to open it |

Links to the page's old tabs still work: `?tab=sdk` opens **Add the report button**,
`?tab=verify` opens **Make an app key** or **Send a test report** (whichever is next), and
`?tab=diagnose` opens **Fix a problem**.

### After you create a project

The page goes on to **Add the report button**, with the new key already in the code. If
the key could not be made automatically, it opens **Make an app key** instead.

In [CLI setup mode](#cli-setup-mode-setupcli) a **success panel** shows:

- Your **Project ID** (UUID) in a one-click copy chip
- The key that was made for you, and one prefilled
  **`mushi init --project-id … --api-key …`** command
- A **Generate API key** button instead, if the key could not be made automatically

### Make an app key
**Make the key and show the code** makes an SDK key (`report:write`) and fills it into the
code for your app. The key is shown in plaintext exactly once, so copy it immediately.

  **Not Settings → AI keys.** That tab holds your own Anthropic, OpenAI, Cursor (now Grok Build) and
  Firecrawl keys. SDK report keys are made here, or on **Manage apps** (`/projects`).

### Test the connection
**Report something now from your app** is the real test. To try the path without your app,
press **Send a test report from here**: it sends a synthetic report through the ingest
pipeline and says whether it arrived, with a link to the test bug. Test reports are limited
to 10 per user per hour.

The step also shows the **Time from your key to the first diagnosis**: how long from making
your first API key to seeing a plain-English diagnosis on a report. The target is **under
2 minutes**.

### Install the SDK
**Add the report button** shows the one snippet that fits your app.
**Other frameworks and widget options** opens install snippets per framework (a script tag, React, Vue,
Svelte, React Native, Expo, Capacitor, Node, Express, Fastify, Hono and plain
JavaScript), filled in with your API key and project ID.

Or run the CLI wizard from your app repo: see [Setup from the terminal](/quickstart/cli-console-loop).

---

## CLI setup mode (`?setup=cli`)

When you run `npx mushi-mushi` without saved credentials, the wizard can open the console
at:

```
/onboarding?tab=steps&setup=cli
```

| Behavior | Normal onboarding | `setup=cli` |
| --- | --- | --- |
| First-run screens | Shown until the first report | Skipped: the page opens on **Name your app** |
| Create form | Hidden if you already have projects | **Always shown**, so you can add another project |
| Banner | None | "Your terminal is waiting" |
| After creating | Goes on to the next step | Success panel with the project ID, key and CLI command, for pasting back into the terminal |

Use this path when the terminal wizard sent you here, or when you need a **second project**
without leaving the Set up page.

---

## CLI setup strip

The empty state on **Manage apps** (`/projects`) shows a **1-2-3 CLI setup** strip. Set up
itself shows one line with the command while you have no project.

Steps match the [Setup from the terminal](/quickstart/cli-console-loop): create → mint key →
`mushi init` or `mushi connect`.

---

**One-time key reveal** — the plaintext API key is shown exactly once after generation.
Copy it before clicking away. If you lose it, generate a new key on
[Manage apps](/admin/projects). The old one can't be recovered.

---

## Troubleshooting the test report

If the test report shows `fail`:

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| `401 Unauthorized` | Wrong API key in the SDK install | Re-copy the key from the reveal card |
| `429 Too Many Requests` | You sent more than 10 test reports in an hour | Wait up to an hour (the response's `Retry-After` header says how long), then try again |
| Status stuck at `running` | No AI key the triage can use (self-hosted installs) | Go to [Settings](/admin/settings) → **AI keys** → add an Anthropic key |
| Success but no report on **Bugs** | Wrong project in the SDK snippet | Check `projectId` in your install code |

---

## What happens after setup

Once the SDK sends its first real report from your app:
1. The "waiting for your first report" card on [Home](/admin/dashboard) goes away.
2. The report gets a plain-English read and appears on [Bugs](/admin/reports).
3. Set up marks **Send a test report** as done.

---

## Setup gaps

Once the app exists, **Setup gaps** lists the configuration that is missing or
broken, before a button fails. Each line has a **Fix** link to the page where you
fix it. Checks that pass fold into one line, and a check Mushi Mushi could not read says
so: the page never reads "all fine" while a check is unknown.

| Check | What it reads | Why it matters |
| --- | --- | --- |
| GitHub access, per repo | The Mushi Mushi GitHub App's permissions, a classic token's scopes, or a fine-grained token's harmless reads | Pushing fix branches, opening pull requests and re-running CI each need their own permission. Without secrets access, Mushi Mushi gives you copy-paste commands instead. |
| What your GitHub token can do | The scopes of a stored classic token | A token that can do more than Mushi Mushi needs is worth more to a thief. The line names each extra scope in plain words. It breaks nothing and pauses nothing. |
| Review follow-up key | Your team's follow-up setting and the Cursor key it uses | Mushi Mushi turns follow-ups off on its own when that key is deleted. |
| Auto-fix agent key | Whether auto-fix is on and a Cursor key can start an agent | With no usable key, no fix starts on its own. |
| Deploy events | The last deploy Mushi Mushi saw | With none in 14 days, reporters are not told when their fix goes live. |
| Slack bot token | The latest Slack check (every 15 minutes) | Slack stops accepting a token when the app is removed from the workspace. |

Mushi Mushi only reads to check. It never writes to GitHub to find out whether it may
write, so a fine-grained token's write permissions read **can't tell**. GitHub also does
not say what else such a token can do, so the line says that Mushi Mushi cannot see it; open
the token on GitHub to check. A classic token works on every repository you can open, even
with no extra scopes. Results are
kept for 10 minutes; **Check again** re-checks.

---

## Restarting the tour

Click **Start tour** at the bottom of the page to take the first-run tour of the
console (it reads **Restart tour** once you have finished or closed it). It opens Home
and starts the tour again. It does not reset your setup
progress or delete any projects or data.

---

## API

```bash
POST /v1/admin/projects               { name }          → also makes a report:write key
POST /v1/admin/projects/:id/keys      { scopes?, label? }  (scopes default to ['report:write'])
POST /v1/admin/projects/:id/test-report
GET  /v1/admin/onboarding/time-to-first-diagnosis   → { keyMintedAt, firstDiagnosisAt, ms }
GET  /v1/admin/setup-gaps?projectId=                → { projects: [{ gaps: [{ id, status, title, summary, fixHref }] }] }
```

---

## Related pages

- [Setup from the terminal](/quickstart/cli-console-loop): terminal wizard and deep link
- [Manage apps](/admin/projects): manage multiple projects and keys
- [Connect](/admin/connect): SDK heartbeat and copy-ready CLI commands
- [Settings](/admin/settings): your own AI keys and SDK settings after setup
- [Home](/admin/dashboard): the summary page for one app
