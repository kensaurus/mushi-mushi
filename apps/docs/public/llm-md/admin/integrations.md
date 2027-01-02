# Integrations

Source: https://kensaur.us/mushi-mushi/docs/admin/integrations

---
title: Integrations
description: Set up Mushi Mushi integrations on one page. Open fix pull requests on GitHub, send bugs to Linear, Jira or GitHub Issues, alert Slack and import Sentry errors.
---

# Integrations

**Route:** `/integrations/config` (sidebar: **Settings › Set up & connect › Integrations**, always listed)

> **Scenario:** You just set up Mushi Mushi and want fix PRs to open on your GitHub repo,
> new bugs to land in Linear, and Sentry errors to flow in, all from one page.

The Integrations page wires Mushi Mushi to the tools your team already uses. Every
integration is optional except GitHub, which fixes need.

The top of the page shows which tools are connected, what is broken, and the next step.

---

## Sections

| Section | Cards |
| --- | --- |
| **Your code** | GitHub (code repo) |
| **Alerts** | Slack, Discord, Microsoft Teams |
| **Fix agent** | Cursor Cloud, Claude Code Agent, plus the codebase index, a dry-run panel and **Deployment readiness** |
| **Issue trackers** | Linear, Jira, GitHub Issues, PagerDuty |
| **Errors you already catch (optional)** | Sentry; Langfuse under **Advanced: trace Mushi Mushi's AI calls in your own Langfuse** |

At the foot of the page are links to [Editor agents](/admin/mcp), [Agent skills](/admin/skill-pipelines),
and [Answers to reporters](/admin/notifications).

---

## GitHub (code repo)

| Field | Description |
|-------|-------------|
| **Repo URL** | The repo Mushi Mushi opens fix PRs against (SSH URLs are normalized) |
| **Default branch** | Base branch for fix PRs; `main` when blank |
| **Installation token** | A GitHub App installation token (preferred) or a fine-grained PAT with Contents: write and Pull requests: write |
| **Webhook secret** | Optional HMAC secret; set the same value on the repo's webhook (events: Check runs, Check suites) |

The **Codebase index** card shows the indexing status for the active project's repo:
`ok`, `stale`, `failed`, `off`, or `never`. The index powers the [Pull requests page](/admin/repo)
and the fix agent's code context. It also shows coverage in files against your plan's
file limit (see [how much of a large repo is indexed](/admin/explore#how-much-of-a-large-repo-is-indexed)).
For a repo connected with a Personal Access Token, it shows the webhook URL that turns on push indexing.

## Fix agents

### Cursor Cloud

| Field | Description |
|-------|-------------|
| **API Key** | Your Cursor (now Grok Build) API key (`crsr_…`), stored encrypted in Supabase Vault; never shown again in the UI |
| **Default model** | The Cursor model id every Cursor agent runs (for example `grok-4.7`). Required: with none, no Cursor agent starts and the fix says why |
| **Auto-create PRs** | On by default: Cursor opens a signed draft PR when the agent finishes. Turn off to review the branch first. |

With a key saved, Mushi Mushi can dispatch a Cursor Cloud agent to fix a classified
report; the agent opens a signed draft PR and the link shows on the [Fixes page](/admin/fixes).
For event-driven dispatch, install the [_Cursor Cloud Agent_ plugin](/plugins/cursor-cloud)
with `POST /v1/admin/plugins`.

The API Key is stored via Supabase Vault. The raw key is never written to any database column. For self-hosted deployments where Supabase Vault is not accessible from the Node orchestrator, set `MUSHI_CURSOR_API_KEY_OVERRIDE` in your Node orchestrator environment as an escape hatch.

### Claude Code Agent

A GitHub Actions workflow for your repo that runs the Claude Code CLI on a fix prompt,
commits a fix branch and opens a draft PR, with your Anthropic key kept in your GitHub
secrets. Mushi Mushi checks the key and gives you the workflow, but it does **not**
trigger the workflow yet: you run it yourself with a `repository_dispatch` event. To have
Mushi Mushi open fix PRs on its own, use Cursor Cloud or the GitHub cloud agent.

## Sentry

| Field | Description |
|-------|-------------|
| **Org slug** | Your Sentry organization |
| **Project slug** | Optional; narrows event search to one project |
| **More Sentry projects** | Optional; up to 10 more projects this app reports to, for import |
| **Auth token** | `project:read` + `event:read` (import, enrichment) and `event:write` (resolve on merge) |
| **DSN (optional)** | Only needed if you want Mushi Mushi reports forwarded as Sentry events |
| **Webhook secret** | The Client Secret of the Sentry internal integration whose webhook URL is the **Receive URL** shown on the card |

## Langfuse (advanced)

| Field | Description |
|-------|-------------|
| **Host** | Langfuse base URL: EU cloud (`cloud.langfuse.com`), US cloud (`us.cloud.langfuse.com`), Japan cloud (`jp.cloud.langfuse.com`), or self-hosted. Keys work only in the region that made them |
| **Public key** | Langfuse project public key |
| **Secret key** | Langfuse project secret key |

When configured, Mushi Mushi's AI calls send traces to your own Langfuse project.

## Card controls

Each card shows its connection state, when it was last probed, and a short health
sparkline. **Test connection** runs a live probe and reports the result as a toast;
**Edit credentials** (or **Configure integration**) opens the form. Only admins can edit.

---

## Issue trackers

| Destination | What it does |
|-------------|-----------------|
| **Linear** | Creates a Linear issue for a new `critical` or `high` report; when the report is marked fixed, its Linear issue is completed, and when the issue is completed in Linear, the open report is marked fixed (this second way needs a webhook that a Linear workspace admin adds; the Linear card shows how). Reports grouped as the same bug can share one issue: completing it in Linear marks each of them fixed, and Mushi Mushi completes it when the last of them is fixed. A canceled or duplicate issue leaves a team note, and the report stays open |
| **Jira** | Creates a Jira issue for a new `critical` or `high` report, with severity mapped to Jira priority |
| **GitHub Issues** | Opens a GitHub Issue for a new `critical` or `high` report, with severity and category labels; closes it when the report is resolved |
| **PagerDuty** | Pages on-call (Events API v2) for `critical` reports only; resolves the incident when the report is closed |

Each routing card has **Test connection**, a **Pause / Resume** toggle and **Disconnect**.
While paused, new reports are not forwarded to it.

**Connecting a routing provider:**
1. Click **Connect**.
2. Enter the required credentials (for Jira: base URL, user email, API token, project key;
   for GitHub Issues: PAT with Issues: write, owner, repo; for PagerDuty: routing key).
3. Click **Save**, then **Test connection**.

For more event routing (your own webhooks), install a plugin with `POST /v1/admin/plugins`.
The trackers here are pre-built connectors.

---

## Common tasks

### Connecting GitHub so the fix agent can open PRs
1. On the **Your code on GitHub** card, press **Connect GitHub**.
2. Sign in to GitHub. If the Mushi Mushi GitHub App is not on your account or
   organization yet, GitHub asks you to install it and choose its repositories.
3. Pick the repository. Mushi Mushi lists only repositories you can open, with
   the one named like your app first, and saves it with its default branch.
4. Open [Pull requests](/admin/repo): the header shows your connected repo.

Self-hosted, or no GitHub App? Open **Use a GitHub token instead** under the
card and paste a fine-grained token with Contents: write and Pull requests:
write.

Your tests run on a pull request before a person has read it. Keep passwords
and keys out of workflows that run on branches and pull requests, or put them
behind a [required approval](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/control-deployments).

### Bringing Sentry errors into Mushi Mushi
1. On the **Sentry** card, click **Configure integration**.
2. Enter your org slug, auth token, and optionally the project slug.
3. Click **Save**, then **Test connection**.
4. For live delivery, create a Sentry internal integration whose webhook URL is the card's
   **Receive URL**, and paste its Client Secret as the **Webhook secret**.
   If the card says alerts are being dropped, click **Fix it for me** instead:
   Mushi Mushi uses your token to make that integration a new Client Secret and saves it.

### Routing critical reports to PagerDuty
1. In **Issue trackers**, find PagerDuty and click **Connect**.
2. Enter your Events API v2 routing key.
3. Click **Save**, then **Test connection**.
4. The next report classified `critical` pages your on-call.

### Setting up Cursor Cloud auto-fix
1. Create a Cursor API key at [cursor.com/dashboard/integrations](https://cursor.com/dashboard/integrations) → API Keys.
2. Connect **GitHub (code repo)** first: Cursor agents need your repo URL and token.
3. On the **Cursor Cloud** card, click **Configure integration**, paste the `crsr_…` key, then **Save** → **Test connection**.
4. For automatic dispatch, install the [**Cursor Cloud Agent** plugin](/plugins/cursor-cloud) with `POST /v1/admin/plugins` (subscribe to `report.classified`).
5. Dispatch a fix on a report: the [Fixes page](/admin/fixes) shows the Cursor agent badge and PR link once the run completes.

---

## API

```bash
GET    /v1/admin/integrations/platform
PUT    /v1/admin/integrations/platform/:kind   { ...credentials }
POST   /v1/admin/health/integration/:kind      (live probe)
GET    /v1/admin/integrations                  (issue-tracker destinations)
POST   /v1/admin/integrations                  { type, ...config }
DELETE /v1/admin/integrations/:type
```

## Slack buttons and your account

Buttons on Slack cards (Dispatch fix, Resolve, Dismiss, Approve and the others) act as the Mushi Mushi member who pressed them. The first press answers, only to you, with a one-time link to **/slack/link**: check the Slack user it names and press **Link my Slack account**. Linked accounts are listed in **Settings → General → For every app → Slack buttons**. Details: [Slack](/plugins/slack#buttons-act-as-your-mushi-account).

## Related pages

- [Pull requests](/admin/repo): powered by the GitHub integration
- [Mushi Mushi health](/admin/health): Mushi Mushi's own AI calls and jobs
- [Fixes](/admin/fixes): Cursor agent badge, artifact gallery, and live streaming view
