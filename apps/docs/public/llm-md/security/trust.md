# Trust

Source: https://kensaur.us/mushi-mushi/docs/security/trust

---
title: Trust
description: Mushi Mushi's security and compliance status in one page. Follows the SOC 2 Trust Services Criteria; no independent SOC 2 audit yet. Controls in place, sub-processors, the self-serve DPA, and what is not done yet.
---

# Trust

  **Follows the SOC 2 Trust Services Criteria; no independent SOC 2 audit yet.**

"Follows" means we use the AICPA Trust Services Criteria (Security and
Confidentiality) as our checklist. It does not mean an auditor has checked us.
Mushi Mushi has **no SOC 2 report, no ISO 27001 certificate and no other
third-party attestation**. Most criteria are partly met today. The list below
says what is not done yet; the rest of the page shows what is in place and
where you can check it.

## Not done yet

| Item | Status |
| --- | --- |
| Independent SOC 2 audit (Type 1, then Type 2) | Not started. We will book one when a customer needs a report |
| Independent penetration test | Not done. Our own security review and automated scanning are not a substitute |
| Information security policies | Written (14 policies); formal adoption and an independent annual review are pending |
| Point-in-time database recovery | Not used. Backups are daily and kept 7 days, so up to a day of data could be lost in a disaster |
| Recorded restore test | Not done yet |
| EU / UK representative (GDPR Art. 27) | Not appointed; the [DPA](/legal/dpa#8-international-transfers) says when we will |
| Zero-data-retention terms with AI providers | Not in place. OpenAI and Anthropic keep API data up to 30 days for abuse monitoring |
| Being built now | Required two-step sign-in for console organisations, a tamper-evident audit log, a sandbox for local coding agents, approval gates for every merge path, and stricter control of AI prompt changes. Each moves to "in place" when it is released and announced in the [changelog](/changelog) |

## Legal documents

| Document | What it is |
| --- | --- |
| [Data Processing Addendum](/legal/dpa) | Self-serve. Part of the Terms, accepted by using the service; a countersigned PDF on request. GDPR Art. 28, EU SCCs, UK Addendum, Swiss FADP, Japan APPI and CCPA terms. Breach notice within 48 hours |
| [Sub-processors](/legal/subprocessors) | Who processes your data, where, on what safeguard, and each one's own certifications. 30 days' notice before a change |
| [Privacy Policy](/legal/privacy) | What we collect for our own account, billing and support data |
| [Terms of Service](/legal/terms) | The agreement for Mushi Mushi Cloud |

## Controls in place

Each row links to a public page with the mechanism. None of these is an audit
result.

| Area | Control | Evidence |
| --- | --- | --- |
| Data location | All customer data stored in one Supabase project in Tokyo (AWS `ap-northeast-1`) | [Data residency](/security/data-residency) |
| Tenant isolation | Postgres row-level security on the public tables, with a nightly coverage check | [No client data leakage](/security/no-leakage-claim) |
| Data minimisation | The SDK never reads network bodies or headers, removes secrets and contact details from text, and blanks password, card and marked fields in screenshots | [What leaves the browser](/security/what-leaves-the-browser) |
| Your own keys and storage | Run AI calls on your own provider account; keep screenshots in your own bucket. Keys sit in Supabase Vault | [BYOK](/security/byok) · [BYO storage](/security/byo-storage) |
| AI safety | Two-stage diagnosis so the main model never reads raw report text; sanitised text for fix agents; fixes only as draft pull requests after automated checks | [Prompt-injection defence](/security/prompt-injection) |
| Retention | Reports hard-deleted daily after your plan or project window; legal hold supported; signed erasure API for one person's data | [SOC 2 readiness → retention](/security/soc2#data-retention-policies) |
| Evidence | A nightly job records control snapshots; the console's Compliance view shows them | [SOC 2 readiness](/security/soc2) |
| Encryption | TLS in transit; encryption at rest by Supabase on AWS; private file storage with short-lived signed links | [Security overview](/security) |
| Secure development | CodeQL, secret scanning, Dependabot, OpenSSF Scorecard, SHA-pinned GitHub Actions with runner hardening, and a 7-day minimum age for new dependency releases | [Workflows](https://github.com/kensaurus/mushi-mushi/tree/master/.github/workflows) · [dependabot.yml](https://github.com/kensaurus/mushi-mushi/blob/master/.github/dependabot.yml) |
| Open source | The SDKs (MIT) and the server (AGPLv3) are public, so anyone can read the code that handles the data | [GitHub](https://github.com/kensaurus/mushi-mushi) |
| Vulnerability disclosure | A public policy with response times and safe harbour | [SECURITY.md](https://github.com/kensaurus/mushi-mushi/blob/master/.github/SECURITY.md) |
| Breach notice | Customers told without undue delay, and within 48 hours of us becoming aware | [DPA section 9](/legal/dpa#9-personal-data-breaches-art-283f-art-332) |

## Sub-processors and their certifications

Our main vendors hold their own audits. Their reports cover their services, not
Mushi Mushi.

| Vendor | Role | Their certifications |
| --- | --- | --- |
| Supabase (on AWS) | Database and hosting, Tokyo | SOC 2 Type II, ISO 27001 |
| OpenAI | Main AI model | SOC 2 Type II, ISO 27001 |
| Anthropic | Fallback AI model | SOC 2 Type II, ISO 27001, ISO 42001 |
| OpenRouter | Fallback AI router | SOC 2 Type II |
| GitHub | Code access and draft pull requests | SOC 2 Type II, ISO 27001 |
| Sentry, Langfuse, Resend, Browserbase, Firecrawl | Monitoring, email, QA browsers, crawling | SOC 2 Type II each (Firecrawl's renewal in progress) |

The full list, with links to each vendor's page, is on the
[sub-processor page](/legal/subprocessors).

## Policies

We have written 14 information security policies, following the SOC 2 criteria:
information security, access control, change management (including changes made
by AI agents), incident response, business continuity and disaster recovery,
vendor management, risk assessment, data classification and retention,
acceptable use, secure development, vulnerability management, logging and
monitoring, encryption and key management, and AI use and agent governance.
They name internal systems, so they are not published. Formal adoption is
pending (see above). Customers can read them under NDA on request.

## Security questionnaires

We keep answers ready for the **CSA CAIQ-Lite (v4.1)**. Email
[kensaurus@gmail.com](mailto:kensaurus@gmail.com) with the subject
`[mushi-security]` and we will fill in your questionnaire, or send ours under
NDA. The answers say "no" where the honest answer is no.

**Last reviewed:** 2026-12-02.
