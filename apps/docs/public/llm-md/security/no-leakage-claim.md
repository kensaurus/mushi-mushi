# No client data leakage: what we promise and how we enforce it

Source: https://kensaur.us/mushi-mushi/docs/security/no-leakage-claim

---
title: "No client data leakage: what we promise and how we enforce it"
description: Explicit enumeration of Mushi Mushi's privacy boundaries, the gaps we've closed, and the controls that keep client data isolated.
---

# No client data leakage

This page is the single-source citation for the privacy claims made on the Mushi Mushi landing page. It enumerates exactly what Mushi Mushi promises, which controls enforce each promise, and which gaps have been closed or documented as follow-ups.

  **Short version:** Your reports are RLS-isolated per project. Screenshots sit in a private bucket and open through links that work for an hour. Common PII patterns are scrubbed before writing to Postgres and before the diagnosis models see a report. Code snippets and, for a fix, whole files go to a model for diagnosis, fixes, reviews and code search, and cloud coding agents work in your repo under your own account. Diagnoses and fixes run on your own AI keys first. If your own keys fail, Mushi Mushi's keys take over, unless AI privacy is set to **Keep nothing**.

---

## The three promises

### 1. Your data doesn't cross project boundaries

**Control:** Row-Level Security (RLS) is enabled on every customer-facing table. The `reports`, `fix_attempts`, `qa_story_runs`, `llm_invocations`, `byok_audit_log`, and 30+ sibling tables use `project_id IN (SELECT id FROM projects WHERE owner_id = auth.uid())` or the org-member equivalent. The `soc2-evidence` cron snapshots `mushi_rls_coverage_snapshot()` daily and records a failing CC6.1 control if a public table has RLS disabled.

**Verification:** `SELECT schemaname, tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity;` should return zero rows.

### 2. PII is scrubbed before it reaches Postgres or an LLM

**Control (at-rest, Wave 5 Gap A):** `scrubPii()` from `_shared/pii-scrubber.ts` is called in the ingest path (`api/helpers.ts::ingestReport`) before the `reports` row is inserted. Fields scrubbed: `description`, `user_intent`, `console_logs[].message`, `network_logs[].url` (including query parameters). Patterns cover: SSN, credit-card PAN, AWS/Stripe/Slack/GitHub/OpenAI/Anthropic keys, JWTs, IPv4, IPv6, emails, phone numbers.

**Control (client-side, at capture — SDK 1.27+):** The web and Node SDKs now scrub PII *before the report leaves the browser or server process*, so sensitive values never travel the wire in the first place. The web SDK runs `scrubUrl()` over every captured network URL and route-timeline entry; the Node SDK runs `scrubPii()` / `scrubUrl()` over `description`, `environment.url`, and `error.message` / `error.stack` in `captureReport`, the Express handler, and the trace middleware. This is the same pattern set as the server-side scrubber (shared source of truth), so client and server redact identically — the at-rest and pre-LLM scrubs below are now defence-in-depth behind it rather than the first line.

**Control (pre-LLM, defence-in-depth):** `scrubReport()` is also called in `classify-report` and `fast-filter` before building the Anthropic prompt, so even if the ingest scrub is ever bypassed the LLM never sees raw PII.

**Gap not yet closed:** `performance_metrics` and `selected_element` JSONB columns are not yet scrubbed — these fields are unlikely to contain PII but are not covered by the current scrubber. Filed as a follow-up.

### 3. Screenshots are behind short-lived signed links

**Control:** Screenshots and session replays go to the private `screenshots` bucket (`public = false`), which only the server can read. Mushi Mushi stores the file's path, never a link. Each time a report is opened, by a person in the console, an MCP client or an API key, the server checks access first and then signs a link that works for at most one hour. Once a person leaves the team, the links they were given stop working within the hour. Links made before this change, which lasted years, stopped working within a minute of every stored screenshot moving to a new path.

**What leaves Mushi Mushi:** Slack cards say a report has a screenshot and link to the report in the console; they carry no picture. The image check sends the model provider the image itself, not a link. Fix and skill packets say a screenshot exists without linking to it. Deleting a report, erasing a person or deleting a project deletes the file first, and a deleted file's link stops working within a minute (the storage CDN can serve a copy someone opened just before for up to 60 seconds); a copy already saved in someone's browser is outside our reach.

**BYO storage:** S3, R2, GCS and MinIO sign screenshot and replay links the same way, for one hour. Other files follow `project_storage_settings.signed_url_ttl_secs`.

---

## BYOK — your API keys run against your account

**What "BYOK" means:** Mushi Mushi does not train models on your bug reports. When you add your own Anthropic or OpenAI key (**Settings → AI keys**), the classify, fix and judge calls use your key and your account first. If your own keys fail, Mushi Mushi's keys take over, unless AI privacy is set to **Keep nothing**. Search and finding similar bugs need OpenAI. Without an OpenAI or OpenRouter key of your own, they run on Mushi Mushi's key, with the same exception. The console's assistant can still run on Mushi Mushi's keys.

**What happens without BYOK:** LLM calls fall back to Mushi Mushi's platform Anthropic/OpenAI account. Your prompt content (the scrubbed bug description, code context, diff) flows through that account. This is recorded as `llm_invocations.key_source = 'env'`.

**Keeping Mushi Mushi's keys out:** AI privacy on **Keep nothing** (**Settings → AI keys**) is the one setting for it. It covers the work on that app: diagnoses, fixes, reviews and finding similar bugs. The console's assistant can still run on Mushi Mushi's keys. `project_settings.require_byok` exists in the schema, but it does not block the platform-key fallback today.

**Vault encryption:** BYOK key values are stored as `vault://<id>` references pointing to Supabase Vault (`vault.secrets`). `dereferenceKey()` in `_shared/byok.ts` rejects a raw (non-vault) key reference when the environment is `production`.

---

## Where your code goes

There are two fix paths, and they treat code differently:

- **Mushi Mushi's own `fix-worker` model call** reads your codebase through a vector index (`project_codebase_files`). The GitHub indexer fills it once indexing is on for the app's connected repo. Files you send with `mushi index` are stored there too, and diagnoses read them as soon as they are there, also without a connected repo. While indexing is turned off for the app's repo, nothing is read from this index, uploaded files included; in an app with several repos, only the files of the repo that is off are left out. The switch covers the stored index only: a fix still reads the files it may change straight from GitHub. Indexed chunks keep a short `content_preview` for the console plus an embedding for search, are RLS-isolated by `project_id`, and are deleted with the project (`ON DELETE CASCADE`). The prompt holds the matching snippets and the files the fix may change, read from your GitHub repo at that moment: up to eight whole files for one bug, up to 16 when one fix covers several. Of a very large file it gets only a part.
- **Cloud coding agents** (Cursor (now Grok Build), GitHub's agent) work directly in your repository under your own key or account, the same as when you run them yourself. Mushi Mushi sends them the report and its diagnosis.

---

---

## Vault secret scoping

**Control (Wave 5 Gap F):** The `vault_store_secret(name, value, project_id)` Postgres function now enforces the naming convention `mushi_<project_id>_*` when `project_id` is supplied. A misconfigured caller cannot overwrite a different tenant's secret. The three-arg form is used by all admin routes that manage BYOK keys.

---

## What we defer (known follow-ups)

| Gap | Description | Status |
|-----|-------------|--------|
| C | SSRF allowlist for self-hosted deployments should auto-derive from `project_storage_settings.endpoint` | Deferred — needs ops coordination |
| H | Sentry Replay in the admin console runs on routes that display customer report data. DOM structure may implicitly reveal topic/count metadata. | Deferred — disable Replay on `/reports/:id`, `/fixes/:id`, `/query` |
| Langfuse tenant isolation | Mushi Mushi's Langfuse workspace correlates project IDs with prompt+response payloads. Self-hosted Langfuse per region for "no third-party LLM observability" customers is possible but not yet automated. | Deferred — document opt-out path |

---

## Compliance surfaces

- `project_retention_policies` — per-project data retention with `legal_hold` support
- `data_subject_requests` — GDPR/CCPA DSR tracking
- `soc2_evidence` — daily snapshots of five evidence checks (RLS and policies, retention, audit-log volume, data-subject request lag, integration health); [SOC 2 readiness](/security/soc2#automated-controls) lists each with its control code
- `audit_logs` — all admin write actions
- `byok_audit_log` — BYOK key add/rotate/remove/use events per project
