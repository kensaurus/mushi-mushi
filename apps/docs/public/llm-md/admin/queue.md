# Processing jobs

Source: https://kensaur.us/mushi-mushi/docs/admin/queue

---
title: Processing jobs
description: The Processing jobs page in the Mushi Mushi console shows reports waiting to be diagnosed, jobs that gave up, and lets you try failed ones again.
robots:
  index: false
  follow: true
---

# Processing jobs

**Route:** `/queue` (sidebar: **Operator › Processing jobs**, operators only)

> **Scenario:** You open Mushi Mushi on a Monday morning and 14 jobs sit in **Gave up**.
> Your LLM key hit a rate limit overnight and reports piled up without being
> diagnosed. This page is where you find what broke and replay the affected jobs.

Processing jobs is the operational view of the background jobs that read and sort new
reports (the fast filter and classification stages). Use it to monitor throughput, find failures, try stuck
items, and recover from outages.

---

## What "Gave up" means

A job says "Gave up" after every automatic try failed (`dead_letter` in the API). Mushi Mushi
won't touch it again until you press **Try again**. This is intentional — automatic
infinite retries can amplify a misconfiguration into a cost spiral.

When jobs gave up:
1. Read the **Last error** on one of the cards to understand why it failed.
2. Fix the root cause (wrong API key, rate limit, misconfigured repo URL).
3. Press **Try again** on one job, or **Try these N again** in the message on top for
   every job on this page of the list.

---

## KPI tiles (14-day sparklines)

| Tile | Healthy baseline | Warning sign |
|------|-----------------|-------------|
| **Gave up** | 0 | Any non-zero number |
| **Failed** | Low — occasional transient failures are normal | Rising trend day-over-day |
| **Pending** | Small queue that clears within minutes | Growing pile-up = processing is slow or stuck |
| **Running** | 1–5 at any time | > 20 may indicate a processing loop |
| **Completed** | Rising trend = healthy throughput | Flat + rising failed = systematic failure |

---

## Throughput chart

The **Daily throughput** chart shows created, completed and failed jobs per day over the
last 14 days. A healthy pipeline completes about as many as it creates, with few failures.

**What to look for:**
- A day where failed > completed → something broke that day. Cross-reference the
  **Audit log** for key changes or deploys.
- Flat completed bars for 2+ days → the pipeline may be paused. Check if your BYOK
  keys expired.

---

## Stage breakdown

Counts per pipeline stage, shown as **Fast filter** (`stage1`), **Classify** (`stage2`),
**Judge** and **Fix suggestion**. If one stage has a disproportionate backlog, that's the
bottleneck. Example:

- **Fast filter has 200 pending** → new reports are not being read. Check the LLM key and
  recent AI calls in [Mushi Mushi health](/admin/health), and the prompt in [AI prompts](/admin/prompt-lab).

---

## Item cards

Paginated list (25 per page). Each card shows:
- **Stage and status badge**, and the attempt count (for example `2/3 attempts`)
- A **Waiting** chip when a pending or running job has been waiting a while
- The first 150 characters of the report, linked to the report page
- **Last error**, which often tells you exactly what went wrong
- **Timestamps**: created and last attempt
- A **Try again** button on jobs that failed or gave up

Use the **Status** and **Stage** dropdowns to filter to just the items you care about.

---

## Bulk actions

| Button | When to use it |
|--------|---------------|
| **Try these N again** | After you fixed the cause: runs every job on this page of the list again. It stands in the message on top |
| **Read them now** | Beside "N reports are parked". The AI stopped answering, so Mushi Mushi set these reports aside; this reads them. Shown only when some are parked |
| **Start them again** | Beside "N stopped on the way". Reads reports again that have waited for more than 5 minutes (up to 50, fewer than 3 attempts) and tries failed jobs again that have tries left. Shown only when something stopped |

These buttons need edit rights on the project; viewers see the page read-only.

Use **Start them again** only when reports have been stuck for more than
5 minutes. Running it while a slow function is still working can process a report twice.

---

## Common tasks

### Monday morning: 14 jobs gave up
1. Set **Status** to **Gave up**. Read **Last error** on the first card.
2. Example error: a rate limit or a rejected LLM key → fix the key in [Settings](/admin/settings) → **AI keys**.
3. Come back, pick **Gave up** above the list and press **Try these N again**. The jobs go to Running, then Completed.
4. If they fail again: the root cause isn't fixed. Repeat the diagnosis.

### "Reports have been stuck for 30 minutes"
1. Look for the **Waiting** chip on pending or running jobs.
2. Press **Start them again** beside "stopped on the way". It reads those reports again and tries failed jobs that have tries left.
3. Watch the Failed count: they should run again and (if the root cause is gone) complete.

### Monitoring after a deploy
1. After deploying, open the queue and set a 5-minute mental timer.
2. If the **Pending** tile rises and doesn't fall: your classify function may be
   failing. Check recent AI calls in [Mushi Mushi health](/admin/health).

---

## API

```bash
GET  /v1/admin/queue?status=&stage=&page=&pageSize=
GET  /v1/admin/queue/stats
GET  /v1/admin/queue/summary
GET  /v1/admin/queue/throughput
POST /v1/admin/queue/:id/retry
POST /v1/admin/queue/flush-queued
POST /v1/admin/queue/recover
```

---

## Related pages

- [Mushi Mushi health](/admin/health): LLM provider errors are a common cause of failed jobs
- [Settings](/admin/settings): the AI keys the diagnosis stages use
- [Audit log](/admin/audit) — cross-reference queue failures with admin actions
