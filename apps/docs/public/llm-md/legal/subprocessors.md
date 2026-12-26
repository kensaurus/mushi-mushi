# Sub-processors

Source: https://kensaur.us/mushi-mushi/docs/legal/subprocessors

---
title: Sub-processors
description: Who processes Mushi Mushi customer data, what each receives, where, on what transfer safeguard, and their own certifications.
---

# Sub-processors

This page lists the companies we use to process the personal data in your
projects, what each one receives, where, and on what transfer safeguard. It is
Annex III of the [Data Processing Addendum](/legal/dpa). We email organisation
owners at least 30 days before we add or replace one.

  **Following changes.** Every change to this list is a change to this page:
  watch [its history on GitHub](https://github.com/kensaurus/mushi-mushi/commits/master/apps/docs/content/legal/subprocessors.mdx).
  Questions: [kensaurus@gmail.com](mailto:kensaurus@gmail.com).

**Last updated:** 2026-12-26.

All customer data is stored in Japan (Tokyo). "Transfer safeguard" says what
covers data that a sub-processor handles outside Japan. "DPF" means the
company is certified under the EU-US Data Privacy Framework, its UK Extension
and the Swiss-US framework, as shown on
[dataprivacyframework.gov](https://www.dataprivacyframework.gov/list) on
2026-12-02. "Certifications" are the vendor's own claims, linked to its page;
Mushi Mushi has not audited them.

## Sub-processors of your data

| Company | What it does for us | What it receives | Where | Transfer safeguard | Its certifications |
| --- | --- | --- | --- | --- | --- |
| **Supabase, Inc.** (hosting on AWS) | Database, sign-in, file storage and server functions | Everything stored in the Service | AWS `ap-northeast-1` (Tokyo) | Storage stays in Japan. Remote vendor access: SCCs in [Supabase's DPA](https://supabase.com/legal/customer-resources/data-processing-addendum), including Module Three. Its terms allow backups and system logs to be kept up to 365 days after deletion | SOC 2 Type II, ISO 27001 ([security](https://supabase.com/security)) |
| **OpenAI, L.L.C.** | Main AI model: triage, diagnosis, fixes, reviews, the console assistant, screenshot reading, voice transcription | Report text and logs, screenshots, audio, code snippets and, for a fix, whole files | United States | SCCs and the UK Addendum in OpenAI's data processing terms. Does not train on API data; keeps API data up to 30 days for abuse monitoring | SOC 2 Type II, ISO 27001, 27017, 27018, 27701 ([trust portal](https://trust.openai.com/)) |
| **Anthropic, PBC** | Fallback AI model, fix verification, design scoring | As OpenAI, except audio | United States | SCC Modules Two and Three, with UK and Swiss terms, in [Anthropic's DPA](https://www.anthropic.com/legal/data-processing-addendum). Does not train on API data; deletes API data within 30 days by default | SOC 2 Type II, ISO 27001, ISO 42001 ([trust portal](https://trust.anthropic.com/)) |
| **Anthropic, PBC** (Claude Code) | AI agents that help us build and operate Mushi Mushi ([DPA, section 5](/legal/dpa#5-confidentiality-art-283b)) | Counts, settings, and system logs with project, report and user IDs. Not the content of your reports | United States | Not yet confirmed. See the exceptions below | As above |
| **OpenRouter, Inc.** | Fallback router when the main model fails; forwards each call to the model provider in our route (OpenAI today, and TypeSafe for the decision-model test below) | As OpenAI, when it is used | United States | OpenRouter's standard DPA includes SCC Module Two and the UK Addendum. See the exceptions below. OpenRouter stores prompts only for accounts that turn on prompt logging | SOC 2 Type II ([trust portal](https://trust.openrouter.ai/)) |
| **Typesafe AI, Inc.** (TypeSafe), reached through OpenRouter | A test of its Jev decision model: it picks how a report's experience broke, to compare with the diagnosis. The answer never changes a report | **Not your data today.** Only reports from the apps Mushi Mushi's operator owns: the app's name, the report description with emails, phone numbers, card numbers, keys and tokens removed, a short note of what the person expected and what happened, and the reporter's "What happened?" choice. No screenshot, logs, code or user identifiers | United States (AWS, and Modal for model calls, per its [trust center](https://trust.typesafe.ai/)) | No contract with Mushi Mushi; reached under OpenRouter's terms. See the exceptions below. Every call asks for its zero-data-retention route, which OpenRouter lists as keeping no prompts; if that route is unavailable, nothing is sent. Says it does not train on what it receives | SOC 2 Type II (2026), per its [trust center](https://trust.typesafe.ai/); report on request |
| **Langfuse GmbH** (ClickHouse, Inc. group) | Monitoring of AI cost and quality | Model-call metadata: model, token counts, timing, project and report IDs, and short error or status text with personal data patterns and secrets removed. No prompt or response bodies | Japan (AWS Tokyo) | No transfer. The parent company is DPF certified | SOC 2 Type II, ISO 27001 ([security](https://langfuse.com/security)) |
| **Functional Software, Inc.** (Sentry) | Error monitoring for our own services and the console | Stack traces with project and report IDs | United States | DPF | SOC 2 Type II, ISO 27001 ([security](https://sentry.io/security/)) |
| **Plus Five Five, Inc.** (Resend) | Transactional email, including reporter status emails you turn on | Email address and the message about the report | United States | DPF (EU-US and UK, re-certification under review; no Swiss-US certification) | SOC 2 Type II ([security](https://resend.com/security)) |
| **GitHub, Inc.** | The Mushi Mushi GitHub App: reads your repository and opens draft pull requests | Code, and the model-written summary of a report in the pull request | United States | DPF | SOC 2 Type II, ISO 27001 ([trust center](https://ghec.github.trust.page/)) |
| **Browserbase, Inc.** | Remote browsers for QA stories, when you run one on Browserbase | The pages of your app a story visits | United States | Vendor's data processing terms | SOC 2 Type II ([trust center](https://trust.browserbase.com/)) |
| **Mendable, Inc.** (Firecrawl) | Crawls of public pages you point us at, and the optional known-fix web search | Public URLs; for the known-fix search (off by default), an error message with IDs, URLs and long numbers removed. Never a report's summary or description | United States | No DPA in place. See the exceptions below | SOC 2 Type II, renewal in progress per the vendor ([security](https://docs.firecrawl.dev/security)) |
| **Amazon Web Services, Inc.** | Hosting for the docs site and console files | No customer data (our own static files) | United States and global edge | Not applicable | SOC 2 Type II, ISO 27001 ([compliance](https://aws.amazon.com/compliance/soc-faqs/)) |

A new AI provider, router destination or other vendor is added to this table
before it receives any customer data.

## Exceptions

Where a sub-processor's contract falls short of a full data processing contract,
we say so here.

| Sub-processor | Exception | What we do about it |
| --- | --- | --- |
| **Mendable, Inc.** (Firecrawl) | Firecrawl offers a DPA only on its Enterprise plan, and we are not on it, so there is no data processing contract with Firecrawl | It receives only public URLs and, when you turn on the known-fix search, error text with IDs, URLs and long numbers removed. Leave the known-fix search off (the default) if you need every sub-processor under a DPA |
| **Anthropic, PBC** (Claude Code) | We have not yet confirmed that the terms of the account our agents run on are data processing terms. The Anthropic row for the AI features you use is separate and is under its DPA | Until we confirm it, the agents do not open the content of customers' reports |
| **Typesafe AI, Inc.** (TypeSafe) | Mushi Mushi has no contract with TypeSafe. OpenRouter routes the call to it, and [TypeSafe's DPA](https://typesafe.ai/legal/data-processing) covers only its own customers. It is not DPF certified | The code sends it only reports from the operator's own apps, never yours, and only on its zero-data-retention route. Before it runs on any customer's app, we email organisation owners at least 30 days ahead (DPA section 7.2) and say then which contract covers it |
| **OpenRouter, Inc.** | Its standard DPA has SCC Module Two (controller to processor). Module Three, which matches our role as your processor, is not in its standard terms | OpenRouter is used only when the main model fails. Diagnosis, fix and review calls run on your own AI key first. If it fails, such a call on Mushi Mushi's key can still go through OpenRouter, unless AI privacy is set to **Keep nothing** |

## Services you connect yourself

These are not our sub-processors. You choose them and contract with them, and we
send data only because you configured them:

- your own AI model keys (OpenAI, Anthropic, OpenRouter and other providers),
  and cloud coding agents run on your own key;
- work tools: Slack, Linear, Jira, PagerDuty, Microsoft Teams, Discord, Zapier,
  GitHub Issues and Telegram;
- your own error tools: Sentry, Bugsnag, Rollbar, Crashlytics, or an
  OpenTelemetry collector you name;
- store connectors (Google Play Console, App Store Connect);
- your own storage bucket for screenshots: S3, Google Cloud Storage,
  Cloudflare R2 or MinIO ([BYO storage](/security/byo-storage)).

## Where Mushi Mushi is the controller

For our own account, billing and support data, we are the controller, and the
[Privacy Policy](/legal/privacy) applies. Recipients there include Stripe
(billing), Tremendous (tester gift cards), Google (our support email), and
Slack and Discord channels where we receive our own billing and support notices.
