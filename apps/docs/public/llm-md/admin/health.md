# Mushi Mushi health

Source: https://kensaur.us/mushi-mushi/docs/admin/health

---
title: Mushi Mushi health
description: The Mushi Mushi health page shows whether Mushi Mushi itself works (AI calls, background jobs, provider connections), so you catch a degraded integration early.
robots:
  index: false
  follow: true
---

# Mushi Mushi health [#mushi-health]

**Route:** `/health` (the sidebar called it "App health" until October 2026)

This page is about Mushi Mushi itself, not your app: the AI calls behind your diagnoses
and fixes, Mushi Mushi's background jobs, and live provider connectivity. Use it to catch
degradation before it surfaces as a user-facing bug. Your own app's uptime and
errors are on **Home**.

The page opens on **Mushi Mushi’s AI & jobs** (described below). The views about your own app are pages of their own, under **Improve › Your code**:
**[App weight](/admin/code-health)**, **[Database changes](/admin/drift)** and
**[Sudden jumps](/admin/anomalies)**. Inside **Mushi Mushi’s AI & jobs**, the tabs are
**Overview**, **AI calls**, **Scheduled jobs** and **Recent traces**. **Safety stops** is the last tab in
the same row ([how they work](/admin/safety-stops)).

**First on the page:** one line with the worst problem and its button, in this order:

| The line says | Button |
|---|---|
| "1 scheduled job failed on its last run: Triage grading." | **Run now** (or **Open jobs** for several jobs, or one the console can't run) |
| "9% of AI calls failed in the last 24h, usually a provider outage or an expired key." | **See failed calls** |
| "1 scheduled job is overdue: Weekly summary." It is late, or it is not in the scheduler although a migration schedules it; the job's row says which. | **Run now** / **Open jobs** |
| "2% of AI calls failed …" or "… switched to the backup model …" | **See failed calls** / **See AI calls** |

When nothing is wrong the line points at **Home** for your app's own health. **Run now**
runs Triage grading or Weekly summary straight away (it spends AI budget; admins only);
Data clean-up only runs on its schedule. The three numbers beside it are pictures: **AI
calls** as one bar split into answered, answered by the backup model and failed;
**Failed calls** against the 5% line; **Background jobs on time** with one status mark per
job.

---

## Time window

Use the **Last hour / Last 24h / Last 7 days** picker to scope the AI-call stats and
charts to a time window. The window is persisted in the URL (`?window=`).

---

## LLM health summary

The top section shows aggregate stats across all LLM-touching pipelines for the selected
window:

| Stat | Description |
|------|-------------|
| **Total calls** | Number of `llm_invocations` rows in window |
| **Fallback rate** | % of calls that used a fallback model |
| **Error rate** | % of calls that returned an error |
| **Speed avg / p95** | Average and 95th-percentile response time |

Below the summary, a **table by AI task** shows calls, avg/p95 latency, cost
(USD), fallback count, errors, and last failure time for each task (its function name is in the hover text)
(`fix-worker`, `classify-report`, `judge-batch`, `pdca-runner`, etc.).

A **per-model breakdown** table shows calls, token count, and errors for each LLM model
in use.

---

## Provider probes

On the **Recent traces** tab, two cards test the Anthropic and OpenAI keys set on the
Mushi Mushi server (`ANTHROPIC_API_KEY` and `OPENAI_API_KEY`). They do not test the
BYOK keys you add in Settings.

| Provider | What's tested |
|----------|--------------|
| **Anthropic** | A 1-token `POST /v1/messages` call: confirms the key works and can reach the probe model |
| **OpenAI** | `GET /v1/models/<probe model>`: confirms the key and its access to the model, and costs nothing |

Each card shows a **status badge** (`ok`, `degraded`, `down` or `unknown`), the
**latency**, and the **last probed** time. Click **Probe now** to run the test on demand.

---

## Cron job health

The **Scheduled jobs** tab has a card for each background job: `judge-batch`,
`intelligence-report` and `data-retention`. Each shows:

- **Last run** timestamp and a staleness note when a run is late
- **Run count**, **success rate** and **average duration**, read from the most recent
  100 job runs (not filtered by the time window)

Click **Trigger now** on `judge-batch` or `intelligence-report` to run it immediately.
It spends AI budget, and only admins can use it. `data-retention` has no manual trigger.

### Stuck reports

Above the job cards, **Stuck reports** counts this app's reports stuck before triage
(new or held for over 5 minutes, under 3 tries), failed triage jobs with tries left,
and jobs that have waited for the worker for over 15 minutes. **Run recovery now**
does what the 5-minute `pipeline-recovery` job does, for this app only: it sends the
stuck reports to triage again, retries the failed jobs, and closes jobs whose report
was already triaged. The result shows on the same line ("Re-sent 3 stuck reports to
triage, retried 1 failed job."). It spends AI budget, so only owners and admins can
run it. The same line shows on the **Overview** tab while something is stuck.

A run by hand does not count as a run of the scheduled job, so a scheduled job that
is not running still shows as late.

---

## Recent LLM calls log

The **Recent traces** tab lists the most recent `llm_invocations` rows for this project,
with the time, task, model, fallback and error badges, key source (when it is not
the server key), latency, token count, and a link to the Langfuse trace when one was recorded.

Use the **Show** filter (`all / errors / fallbacks`) to isolate problem calls. The URL
param `?recent=` persists the filter. The list auto-updates via a realtime subscription.

---

## Recommended actions

On the **Overview** tab, the summary reads **Critical probes failing**, **Something is
failing**, **Degraded probes**, **Needs a look** or **All systems nominal**, from the red and
amber signals and the same status line the page leads with. A scheduled job that has never
run is never "nominal".
When something needs you (error rate, a fallback spike, a failed or late job, or no AI
calls at all in the window), a recommended next step appears with a link.

---

## Server doctor (operators only)

Super-admins also see the **Server doctor** card: the same checks as
`npx mushi-mushi selfhost doctor`. Problems come first, each with the app it belongs to,
a one-line fix and a button where the console can fix it (**Re-index** for a stalled code
index, **Fix** for a missing AI key). Optional extras that are not set up (Langfuse,
Sentry, an AI key) and passing checks fold into "N optional" and "N checks OK". Server
secrets are named as set or missing, never shown.

---

## Related pages

- [Settings](/admin/settings) — configure BYOK keys
- [Draft and review rounds](/admin/iterate) — the highest per-run LLM cost driver
- [Fixes](/admin/fixes) — fix-worker call detail
