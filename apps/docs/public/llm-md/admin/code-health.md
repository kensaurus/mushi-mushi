# App weight

Source: https://kensaur.us/mushi-mushi/docs/admin/code-health

---
title: App weight
description: The App weight page in the Mushi Mushi console charts bundle size and oversized files from your CI over time, so you see an app getting heavier before users do.
---

# App weight

**Route:** `/health?view=code` (sidebar: **Improve › Your code › App weight**). The old `/code-health` link
redirects there. Until October 2026 this was called Code health, and until December 2026 Code size.

> **Scenario:** Your mobile CI posts bundle KB and god-file LOC on every push to
> your main branch. You want one console view that shows whether the app is getting heavier
> or sprouting unmaintainable files — without opening GitHub Actions logs.

Mushi Mushi only **reads** here: the view never triggers a scan. Data arrives via
`POST /v1/ingest/metrics` from your repo's CI workflow.

---

## What you see

| Section | Source |
|---------|--------|
| **Status sentence** | How many files are over or close to the 2,000-line budget, the largest file, and the latest bundle KB. Sizes older than 30 days say so first |
| **Newest sizes from your CI** | The date and time of the newest numbers your CI sent |
| **Oversized files** | A bar per large file, longest first, against the budget line (`code_health.*` gate) |
| **Bundle size over time** | Sparkline per `bundle.*` metric from `metric_series` |
| **Largest file over time** | The longest file's line count per run, when CI sends it |
| **How to split each file** | Each oversized file with its split hint |
| **What the code lives with** | The newest weekly count of each kind of known shortcut (errors caught and dropped, tests skipped, lint rules and type errors switched off, TODO notes, "known issue" lines), with the change since the week before. CI sends one `code_health.unknown_knowns` point per kind; Mushi Mushi's own repo does it from `scripts/unknown-knowns.mjs --metrics` in its weekly digest |

Known security holes in your dependencies are not repeated here: one line links to
[Front to back check](/admin/fullstack-audit), where they are listed and managed.

---

## Wiring CI ingest

1. Mint an SDK **ingest** key on [Manage apps](/admin/projects).
2. Add repo secrets: `MUSHI_API_URL`, `MUSHI_INGEST_KEY`.
3. In CI, build a JSON body of `metrics` (names starting `bundle.` or `code_health.`)
   and `findings`, then post it with the key in the `X-Mushi-Api-Key` header:

```yaml
- name: Push code-health metrics to Mushi Mushi
  env:
    MUSHI_API_URL: ${{ secrets.MUSHI_API_URL }}
    MUSHI_INGEST_KEY: ${{ secrets.MUSHI_INGEST_KEY }}
  run: |
    curl -sf -X POST "${MUSHI_API_URL}/v1/ingest/metrics" \
      -H "Content-Type: application/json" \
      -H "X-Mushi-Api-Key: ${MUSHI_INGEST_KEY}" \
      --data-binary @mushi-payload.json
```

Mushi Mushi does not ship the script that writes `mushi-payload.json`; your CI builds it.
A short script is enough: it measures your bundle, lists the files over your line limit, and
writes both like this:

```json filename="mushi-payload.json"
{
  "metrics": [{ "metric_name": "bundle.web.gzip_kb", "dimension": "web", "value": 182.4 }],
  "findings": [{ "rule_id": "god_file", "severity": "warn", "file_path": "src/app.ts", "line": 2400, "message": "src/app.ts has 2,400 lines (budget 2,000)." }]
}
```

---

## API

```bash
GET /v1/admin/code-health?project_id=<uuid>
POST /v1/ingest/metrics   # CI push — apiKeyAuth, prefix allow-list bundle.* / code_health.*
```

From your editor, the MCP tool `get_code_health` returns the same data
(trends default to the last 30 days; pass `days` for more). Pass a god file's
`id` to `explain_finding` for its fix in one sentence. A project key reads its
own project; an account-level key needs `projectId` (`project_id` on the API).

---

## Related pages

- [Front to back check](/admin/fullstack-audit) — DB advisors + gate runs (push-button)
- [Database changes](/admin/drift) — schema drift vs previous snapshot
- [Connect](/admin/connect) — wire GitHub + CI secrets in one place
