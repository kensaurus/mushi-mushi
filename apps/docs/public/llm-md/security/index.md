# Security & compliance

Source: https://kensaur.us/mushi-mushi/docs/security

---
title: Security & compliance
description: How Mushi Mushi protects bug reports. Where data is stored, your own keys and storage, retention sweeps, RLS checks, prompt-injection defence, SOC 2 readiness.
---

# Security & compliance

Mushi Mushi handles raw bug reports: screenshots, console output, sometimes a
user's email. This page is the one-screen summary for whoever has to sign off
on that. Every row links to the page with the mechanism and the evidence.

  **Short version.** Your data is scoped to your project by row-level security,
  you can run diagnoses on your own model keys and keep
  screenshots in your own bucket, old reports are hard-deleted on your plan's
  schedule, and the controls are checked by cron, not by promise. Mushi Mushi is
  **not SOC 2 certified**. It collects evidence toward SOC 2; see the last row.

## Posture at a glance

| Control | What it means for you | Status | Details |
| --- | --- | --- | --- |
| **Filtering in the browser** | Network bodies and headers are never read. Secrets and contact details are scrubbed from text before sending. Screenshots black out password, card and `data-mushi-private` areas, and the web widget shows the reporter every screenshot before it is sent | Live (web SDK) | [What leaves the browser](/security/what-leaves-the-browser) |
| **Data residency** | One hosted region: Tokyo (`ap-northeast-1`) | There is no region to choose. Dedicated US and EU clusters are planned, not live. Self-host to keep data in another region | [Data residency](/security/data-residency) |
| **Bring-your-own-key (BYOK)** | Diagnoses run against *your* Anthropic / OpenAI / OpenRouter account first. If your keys fail, Mushi Mushi's keys take over, unless AI privacy is set to **Keep nothing**. Keys are stored in Vault and never shown back in plaintext | Live | [BYOK](/security/byok) |
| **BYO storage** | Screenshots and crash dumps pinned to your own S3 / R2 / GCS / MinIO bucket; URLs signed server-side | Live | [BYO storage](/security/byo-storage) |
| **Retention sweep** | Reports older than your plan window (Free 30 d · Builder 90 d · Studio 180 d · Enterprise custom) or your per-project policy are hard-deleted daily; legal holds are skipped | Live, daily | [SOC 2 → retention](/security/soc2#data-retention-policies) |
| **Tenant isolation** | Row-level security is enabled on the public tables, and policies scope rows to the projects you own or belong to (`(SELECT auth.uid())`) | Live | [No client data leakage](/security/no-leakage-claim) |
| **Nightly RLS coverage check** | `mushi_rls_coverage_snapshot()` lists every public table and whether RLS is enabled; the `soc2-evidence` job records the result as control CC6.1 | Live, nightly | [SOC 2 → automated controls](/security/soc2#automated-controls) |
| **Prompt-injection defence** | The diagnosis runs in two stages so the main model never reads raw report text; text sent to the fix and review agents passes `sanitizeForLLM()`; screenshots go to an image-only call; an OWASP LLM01-style corpus runs in CI | Live | [Prompt-injection defence](/security/prompt-injection) |
| **Planted agent scripts** | A scan finds scripts that Claude Code, Gemini CLI, Cursor (now Grok Build) or VS Code would start when they open your repo, the way the AI Hulud malware spreads. No agent starts on a repo that has one | Live. Workflow files are not read | [Scripts planted for agents](/security/agent-config-worms) |
| **Old packages** | The exact versions in your lockfiles and runtime pins are checked daily against published holes, with attacked ones first; each fixable one becomes a bug with the upgrade | Live, daily | [Known holes](/concepts/known-holes) |
| **Post-quantum encryption** | Browsers that support it reach the console, docs and API over the new hybrid key exchange (X25519MLKEM768) | Partly ready. Certificates, signatures and some server-to-server calls are not | [Post-quantum encryption](/security/post-quantum) |
| **Encryption** | TLS in transit; Supabase disk encryption at rest; model and storage keys in Supabase Vault. Report columns are not encrypted separately | Live | [SOC 2 readiness](/security/soc2) |
| **Audit log** | `audit_logs` is append-only for every role and sealed in a per-project hash chain (`audit_log_verify`); entries outlive project deletion; key, member, SSO, settings, merge and prompt changes refuse to run when their entry cannot be written; owners and admins read it on every plan | Live | [Activity log](/admin/audit) |
| **DSAR tracking** | File and track data-subject requests per project in **Compliance → DSARs**. The row is the audit trail; you fulfil the request yourself | Live | [SOC 2 → DSAR](/security/soc2#dsar-data-subject-access-request) |
| **SOC 2** | **Readiness, not certification.** A nightly job writes evidence snapshots for five checks (RLS and policies, retention, audit-log volume, data-subject request lag, integration health) that an auditor could start from. No third-party audit has been performed | Evidence collection live · certification not started | [SOC 2 readiness](/security/soc2) |

## Operational transparency

- **Status page:** [updown.io/p/b6lod](https://updown.io/p/b6lod) — live
  availability and history for the API, hosted MCP, console, and docs.
  What is monitored and what we do and do not promise are on
  [Status & uptime](/operating/status).
- **Open source:** the server that enforces all of the above is
  [public](https://github.com/kensaurus/mushi-mushi) under AGPLv3, so the
  policies, the cron jobs, and the tests can be read rather than trusted.
- **Sub-processors, retention table, and your rights:** on the
  [Privacy Policy](/legal/privacy).

## Report a vulnerability

Please do not open a public issue. Use either channel:

1. **Email** (always open): [kensaurus@gmail.com](mailto:kensaurus@gmail.com), subject
   prefix `[mushi-security]`
2. **GitHub private vulnerability reporting**, only when it is turned on for
   the repository: [github.com/kensaurus/mushi-mushi/security/advisories/new](https://github.com/kensaurus/mushi-mushi/security/advisories/new)
   shows a report form when it is. If it does not, use email.

We confirm receipt within a few business days and tell you when to expect a
fix. Triage takes up to 7 days, and a fix for critical and high findings up to
30. The full timeline, safe-harbor terms, and what to
include are in
[.github/SECURITY.md](https://github.com/kensaurus/mushi-mushi/blob/master/.github/SECURITY.md).

## What we do not claim

- No SOC 2 Type 1 or Type 2 report exists yet.
- Dedicated US and EU clusters are not live; all hosted data sits in Tokyo,
  and there is no region choice.
- No cross-region attestation runs yet, and report columns are not encrypted
  beyond Supabase's disk encryption.
- No uptime SLA on any self-serve plan.
- Mushi Mushi is not "quantum-safe". [What is ready and what is not](/security/post-quantum).
- Prompt-injection defences reduce risk; they do not make model output safe to
  merge unreviewed. Keep the fix agent on draft PRs.

The deeper pages: [Security for teams](/security/for-teams) · [BYOK](/security/byok) · [Data residency](/security/data-residency) ·
[BYO storage](/security/byo-storage) · [SOC 2 readiness](/security/soc2) ·
[Prompt-injection defence](/security/prompt-injection) ·
[No client data leakage](/security/no-leakage-claim)
