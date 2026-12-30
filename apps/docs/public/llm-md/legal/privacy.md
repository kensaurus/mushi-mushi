# Privacy Policy

Source: https://kensaur.us/mushi-mushi/docs/legal/privacy

---
title: Privacy Policy
description: What Mushi Mushi collects, why, who processes it, how long it is kept, and how to exercise your rights under GDPR and Japan's APPI.
---

# Privacy Policy

  **Checked against the primary sources on 2026-12-07. Not reviewed by a licensed lawyer.**
  Questions: kensaurus@gmail.com.

**Effective date:** 2026-12-23 · **Version:** 15. Removed the entry for a tester session: no release ever stored one. Version 14 names TypeSafe (Typesafe AI, Inc., US) in section 5. OpenRouter sends it a short, scrubbed part of each report from the apps Mushi Mushi's operator owns, as a test of a fast decision model, and section 5 says what is sent and what is kept. The code allows the test only on the operator's own apps, and each call asks OpenRouter for TypeSafe's zero-data-retention route. It will not run on your apps without 30 days' notice. Version 13 said a new vendor is listed here before it is used, but this test was switched on with a release on 2026-12-08, before this listing. Our model-call records show that no report had been sent to TypeSafe when this version was published. Section 6 adds TypeSafe to the sub-processors that are not certified under the EU-US Data Privacy Framework. Version 13 says in sections 7 and 8 that you can close your account yourself in Settings, and adds to section 2 that Bounties testers give the country they live in, which decides whether they can take part. Version 12 says in section 7 that our copy of a fine-tune export is deleted when the job ends, and how long QA run records are kept. Version 11 adds one sentence to section 8: erasing someone's data in Mushi Mushi does not erase text already sent to a service on your own account, such as your own Cursor account. It points to the new Data Processing Addendum (section 4) and says that AI agents help us run the service and what they may read (section 5). It corrects three statements: a fix never runs on Mushi Mushi's own Cursor account (section 5); an account is closed by email, not from Settings (sections 7 and 8); and fine-tune export files stay in our storage until you ask or your account is closed (section 7). There is no new sub-processor. Version 10, 2026-12-06, adds one sentence to section 5 about local model shadow runs, which are off by default: if an app's owner turns them on, the prompt of that app's quick check or classification goes to the owner's own Mushi worker and the model server they run, and the answer comes back to Mushi Mushi. There is no new sub-processor. Version 9, 2026-12-02, says how long the AI providers keep what we send them and what Mushi Mushi asks them to do (section 5): Mushi Mushi's own OpenRouter calls ask for providers that don't train on the data, and a project can choose stricter routing for its own OpenRouter key. It names the cloud coding agents you can hand fixes to (Cursor, and the models it runs, and GitHub Copilot). It says the in-app assistant answers on your own AI key unless you turn on Mushi Mushi's key. It also says Firecrawl is asked not to cache the pages it reads and receives no report summary or description, and that Langfuse receives scrubbed, shortened text only. It corrects four statements: which calls are scrubbed before they reach the AI providers (section 5), which transfer safeguard covers each US sub-processor (section 6), how backups work (database backups are daily and kept 7 days, with no point-in-time recovery, and our host may keep backups and logs up to 365 days after deletion; section 7), and how we check sub-processors outside Japan (section 9). It names the Slack and Discord channels where we get our own billing and support notices, lists Google Cloud Storage, Cloudflare R2 and MinIO as storage you can bring, and gives 30 days' notice before a new sub-processor (sections 4 and 12). It also describes changes made the same day: typed form values are masked in screenshots by default (section 2); Mushi Mushi's own keys call only the listed AI vendors (section 5); there is no region choice, every project is stored in Tokyo (section 6); retention for model-call records, fix events and unattached voice transcripts, and the Free plan's first report (section 7); and data export and erasure, including voice notes and Langfuse traces (section 8). There is no new sub-processor. Version 8, 2026-11-29, moves Langfuse, which receives model-call trace metadata, to its Japan region (AWS Tokyo, section 5); it is not a new sub-processor. Version 7, 2026-11-19, keeps reports on the Free plan for 30 days instead of 14 (section 7). Version 6, 2026-11-11, added the operator's address (sections 1, 9 and 13); nothing about the data we handle changed. Version 5, 2026-10-29, added two things we record from that day: for each SDK key, the first and last time it checked in from each kind of place (dev machine, live site, store app, server), with the host only; and milestones our servers record about your account and projects (section 2, "Product usage events" and "SDK key check-ins"). Version 4, earlier the same day, lists Langfuse and Browserbase, which we already used but had left out of section 5; neither is new, and we are telling console account holders about the omission by email; says Sentry also receives errors from Mushi Mushi's own servers; says model providers also receive code snippets for fixes and reviews; describes the request tracker as it is (it records requests, it does not produce a signed export); and corrects the tester ID-check threshold to US$400. (Version 3, 2026-10-28, did not include the version 4 corrections; version 2, 2026-10-10, did not list the free production check or the cookieless visit count; version 1, 2026-09-21, did not list the opt-in known-fix search sent to Firecrawl.)

This policy covers **Mushi Mushi Cloud** (the hosted service at
`kensaur.us/mushi-mushi`), the **admin console**, the **docs site**, the
**Mushi Mushi Bounties** tester marketplace, and the **SDKs** when they send data
to Mushi Mushi Cloud. If you self-host the open-source server, you are the operator
and this policy does not apply to your instance.

## 1. Who is responsible

Mushi Mushi is built and operated by **Kensaurus 合同会社** (registered name:
kensaurus合同会社), based in Japan (the "controller" for the data described in
section 3, and the "processor" for the data described in section 4).

- **Address:** 〒150-0043　東京都渋谷区道玄坂1丁目10番8号　渋谷道玄坂東急ビル2F-C, Japan
- **Contact for anything in this policy:** [kensaurus@gmail.com](mailto:kensaurus@gmail.com)
- **Subject line that gets the fastest answer:** `[mushi-privacy]`
- **Security reports:** see [.github/SECURITY.md](https://github.com/kensaurus/mushi-mushi/blob/master/.github/SECURITY.md) and the [security summary](/security).

There is no separate data-protection officer. The founder answers these
requests personally.

## 2. What data we handle, in one table

| Category | Examples | Where it comes from | Why |
| --- | --- | --- | --- |
| **Account data** | Email address, display name and avatar from Google or GitHub sign-in, the "how did you hear about us" answer and `?src=` signup source, plan and billing status | You, when you create a console account | Run your account, bill you, understand which channels bring users |
| **End-user report data** | Screenshot (typed form values are masked by default, which a site can turn off with `privacy.unmaskInputs`; password and card fields are always blacked out), console and network log excerpts, browser user agent, viewport, page URL, the reporter's free-text description, an opaque reporter token, a hashed device fingerprint (a SHA-256 of browser, screen and time-zone traits, used to spot abuse), any end-user identifier (email, user ID) the host app chooses to pass, voice transcripts when the host app turns on voice intake | The SDK in an app that a project owner built | Diagnose the bug and hand the owner a fix |
| **Fix and repo data** | Repository names, file paths and an index of your code, draft pull requests, MCP tool calls from your editor | The GitHub integration and the MCP server, when you connect them | Produce fixes that fit your codebase |
| **Product usage events** | Console page views, setup-funnel steps (project created, key minted, first report), feature clicks, and a session heartbeat with your browser user agent, tagged with your user ID; and milestones Mushi Mushi's servers record about your account and projects, tied to your user ID and project ID: first SDK check-in from a dev machine and from a live site or app, first report from a live app, first diagnosis viewed, first fix sent to an agent, fixes merged, plan upgrades | The console, through Mushi Mushi's own SDK, and Mushi Mushi's servers | Improve activation and find dead ends |
| **SDK key check-ins** | For each SDK key: when it was first and last used, and from where: the scheme and host of the page or app (for example `https://myapp.com`, `http://localhost:5173` or a local network address), never the path or query; the kind of place (dev machine, live site, store app, server); and the latest user agent | The Mushi Mushi SDK in your app, each time it calls the API | Show you whether your app is live and reaching users, and find where setup stalls |
| **Docs-site analytics** | Views of the landing, quickstart and pricing pages (route, referring page without its query string, `utm_*` tags), clicks on sign-up and demo buttons, a session heartbeat with your browser user agent, and a random browser ID stored in your browser. These are **pseudonymous, not anonymous**: if you later sign in to the console in the same browser, the console links your earlier docs events to your account | The docs and landing pages, through Mushi Mushi's own SDK — only after you accept the consent bar | Measure the funnel from landing to signup |
| **Docs-site page-view count** | For each page view: the page path, the `?src=` campaign tag of the link you arrived by, and the host name of the site that linked to you (for example `news.ycombinator.com`). Stored only as a count per day, path, tag and host. No IP address, cookie, browser ID, user agent or fingerprint is stored, and nothing is written to your browser. To stop one visitor flooding the count, the rate limiter keeps a one-way hash of your IP address salted with a secret and the date, so it cannot be turned back into the address or linked across days, and it is never stored with the counts | The docs and landing pages, without the SDK, before and without consent; skipped when Do Not Track or Global Privacy Control is on | Count how many people each launch post or link brings |
| **Console error telemetry** | Stack traces, browser and OS, the console route you were on when something broke | Sentry, from the admin console | Fix bugs in the console itself |
| **Support and security mail** | Whatever you put in an email to us | You | Answer you |
| **Bounties tester data** | Tester display name, the country you live in (you choose it; used to decide whether you can take part), points balance, gift-card redemptions, and KYC details (legal name, jurisdiction, tax ID) once gift-card redemptions reach US$400 in a calendar year | You, on the Bounties marketplace | Decide whether you can take part, pay out gift cards and meet US tax reporting rules |

We do not sell personal data and we do not run advertising.

## 3. Data where Mushi Mushi is the controller [#3-data-where-mushi-is-the-controller]

This is data about **you**, the person with the console or tester account:
account data, product usage events, docs-site analytics, console error
telemetry, support mail, and Bounties tester data.

**Legal bases (GDPR art. 6(1))**

- **(b) contract** — creating and running your account, billing, delivering
  diagnoses, paying tester bounties.
- **(f) legitimate interests** — keeping the service secure, preventing abuse
  and quota gaming, keeping the console working (error telemetry), and
  understanding which onboarding steps fail. We ran a balancing test on the
  product-usage events: they are scoped to your own account, never shared, and
  expire (section 7).
- **(f) legitimate interests** — the docs-site page-view count: an
  aggregate count per day and page that cannot identify you, with no
  browser storage. Do Not Track and Global Privacy Control turn it off.
- **(a) consent** — docs-site analytics. Until you accept the consent bar
  the docs site loads no analytics code, sends no analytics events, and
  stores nothing for analytics except your answer; Do Not Track and Global
  Privacy Control are honoured as a refusal. "No thanks" keeps it that way.
  The only exception is the page-view count above: it is not the analytics
  SDK, sends only the path, the `?src=` tag and the referring host, and
  stores nothing in your browser.
- **(c) legal obligation** — tax records for paid plans and tester payouts.

**Free production check (added 2026-10-28).** The free production check
reads only the public pages of the address you enter (through Firecrawl,
section 5) and stores the address, the findings, a one-way hash of your IP
address for rate limiting (never the IP itself) and, only if you give it, your
email so we can send you the report link once; the email is cleared after that
send. Legal basis: (f) legitimate interests (preventing abuse of a free tool);
the email is (b) contract — you asked for the report.

## 4. Data where Mushi Mushi is the processor [#4-data-where-mushi-is-the-processor]

End-user report data, fix and repo data, and any voice transcript belong to the
**project owner** — the developer who put the SDK in their app. For that data:

- The **project owner is the controller**. They decide what the SDK captures,
  whether to pass end-user identifiers, whether to enable voice intake, and
  they must tell their own users that screenshots and console output may be
  captured (this duty is in the [Terms](/legal/terms#5-acceptable-use)).
- **Mushi Mushi is the processor** and acts only on the owner's instructions: store
  the report, run the diagnosis, produce a fix, delete on schedule or on
  request.
- **Data-processing summary (DPA).** Mushi Mushi processes this data only to provide
  the service; applies the security measures on the [security summary](/security);
  uses only the sub-processors in section 5 and emails notice at least 30 days
  before adding or replacing one, so the owner can object; assists the owner with data-subject requests through the DSAR
  tracking in the console; deletes or returns the data at the end of the
  contract; and makes the SOC 2 readiness evidence available on request. The full
  terms are in the [Data Processing Addendum](/legal/dpa), which is part of the
  Terms and needs no signature. A countersigned copy is available by email.

End users of a project owner's app should contact **that owner** first. If you
cannot reach them, email us and we will forward the request.

## 5. Sub-processors

| Sub-processor | What they process | Location | Notes |
| --- | --- | --- | --- |
| **Supabase** (on AWS) | Database, auth, storage, edge functions — everything at rest | AWS `ap-northeast-1` (Tokyo) today. Dedicated US and EU clusters are planned, not live; there is no region to choose today ([data residency](/security/data-residency)) | Row-level security, nightly RLS check |
| **Anthropic**, **OpenAI**, **OpenRouter** | Report text and logs, screenshots, and code snippets sent for diagnosis, fixes and reviews; audio clips for voice transcription (OpenAI only); questions your app's users ask the in-app assistant, with the page they are on. Emails, phone numbers, card numbers, keys and tokens are removed in your users' browser before a report is sent, and again on our servers before classification. Fix and review calls currently receive the report text as stored. Names, addresses and text inside screenshots are not removed | US | **BYOK:** if you add your own model key, calls run against *your* provider account. Nothing is billed to or stored by Mushi Mushi's provider account. A diagnosis, fix or review call uses Mushi Mushi's own keys only when you have not added your own; the console's built-in assistant can run on Mushi Mushi's key even when you have added your own. The **in-app assistant** in your app's widget answers on your own key; it uses Mushi Mushi's key only if you turn on **Use Mushi Mushi's AI key** for that project. **What they keep.** Anthropic and OpenAI do not train on API data. They keep API inputs and outputs for up to 30 days to check for abuse, then delete them; Mushi Mushi asks OpenAI not to store responses (`store: false`). We do not have zero-retention terms with them today. OpenRouter passes each call to a provider of the model; on Mushi Mushi's own route today that is OpenAI (US), and for the decision-model test in the TypeSafe row below, TypeSafe (US). Mushi Mushi's own keys call only OpenAI, OpenRouter and Anthropic; a route that names any other vendor is dropped, and a new vendor is listed here before it is used. Mushi Mushi's own OpenRouter calls ask only for providers that don't train on the data. For your own OpenRouter key, **Settings → AI keys → AI privacy** can limit calls to providers that don't train, or to OpenRouter's zero-data-retention routes, which keep nothing (Claude then runs on Amazon Bedrock or Google Vertex, GPT on Microsoft Azure). On those routes a provider may still keep data flagged for abuse review unless you also turn on "ZDR only" in your OpenRouter account. A model with no provider that meets the setting fails with an error; nothing is sent by a less private route |
| **TypeSafe** (Typesafe AI, Inc.), reached through OpenRouter | **Only reports from the apps Mushi Mushi's operator owns, never your apps.** After a report is diagnosed: the app's name; the report's description after our servers remove emails, phone numbers, card numbers, keys and tokens (up to 6,000 characters; names are not removed); the first-pass model's short note of what the person expected and what happened (up to 500 characters each, written from the scrubbed report); and the reporter's "What happened?" choice, if they picked one. No screenshot, logs, code or user identifiers | US (TypeSafe's privacy policy says its service is hosted in the US; its trust center lists AWS and Modal, both US) | **Why.** A test of Jev, TypeSafe's fast decision model: it picks how the person's experience broke and returns a probability for each kind. **What we keep.** Its pick, the probabilities, the model version, the cost and the time, stored with the report until the report is deleted, plus a model-call record with no report text (section 7). It is only compared with the diagnosis: it never changes a report's breakdown, priority or status, and the reporter never sees it. **What they keep.** Every call asks OpenRouter for a provider that doesn't train on the data and for a zero-data-retention route (`data_collection: deny`, `zdr: true`). OpenRouter lists TypeSafe's zero-retention route as keeping no prompts; TypeSafe's standard route, which keeps prompts, is never used, and if the zero-retention route is unavailable the call fails and nothing is sent. TypeSafe also says it does not train on what it receives. Mushi Mushi has no contract with TypeSafe: it is reached under OpenRouter's terms ([exceptions](/legal/subprocessors#exceptions)). **Who it can reach.** The code checks that an app belongs to Mushi Mushi's operator before every call, whatever the release setting says, so it cannot run on a customer's app. Changing that takes a code change, and we will not make it before the 30 days' notice in section 12 |
| **Resend** | Email address and the content of transactional email (verification, usage alerts, invitations, lifecycle nudges) | US | No marketing list, no tracking pixels |
| **AWS S3 + CloudFront** | Static docs and console files | US | Public assets only |
| **Sentry** | Console error telemetry (section 2), and error reports from Mushi Mushi's own edge functions (stack traces with project and report IDs) | US | The SDK in your app never reports to our Sentry |
| **Langfuse** | Trace metadata for each model call: model, token counts, latency, project and report IDs, and short error and status text. Every text field is scrubbed of PII patterns and secrets and cut to a short length before it is sent; a web search keeps only the query's length and a hash, and a page address its path without the query string | Japan (Langfuse Cloud, AWS `ap-northeast-1` Tokyo) | Used to monitor model cost and quality |
| **Browserbase** | The pages of your app that a QA story visits, when a story runs on the Browserbase provider | US | QA stories only |
| **GitHub** | OAuth sign-in profile; repo metadata, code index and draft PRs when you connect a repository | US | Access is scoped to the repos you pick and revocable in GitHub settings |
| **Stripe** | Billing name, email, card details (Stripe holds the card, we never see the full number), invoices | US | Paid plans only |
| **Firecrawl** | Public URLs you point Mushi Mushi at (for example your own site) when running inventory, QA-coverage or story-mapping crawls; queries you run on the Research page; and, only if a project turns on **Search the web for known fixes**: the error message of a report with IDs, URLs and long numbers removed (plus the runtime name, such as `node`), searched in Firecrawl's developer index (GitHub issues, pull requests, READMEs, docs) and on GitHub and Stack Overflow after classification or when someone presses **Search again**, and, for a fix dispatch with little code context, that same error message. Firecrawl never receives a report's summary or description | US | Only pages you ask us to crawl. The known-fix search is off by default and set per project (Settings → Web tools). Mushi Mushi asks Firecrawl not to cache the pages it reads (`storeInCache: false`); a project whose Firecrawl plan has zero data retention can turn it on in Settings → Web tools, and Firecrawl then keeps nothing |
| **Cloud coding agents**: Cursor (and the model it runs, such as xAI's Grok), GitHub Copilot coding agent | The report you hand to the agent and the repository it works in | US | Only when you send a fix to a coding agent. On your own Cursor key or GitHub installation, the agent runs under your contract with that vendor and its retention follows your account's settings there. Mushi Mushi never runs your fix on its own Cursor account |
| **Tremendous** | Gift-card delivery for Bounties testers: email, amount, and KYC data past the threshold | US | Bounties only |

**Services you connect yourself.** When you connect your own account, the data goes there under your contract with that service, not as our sub-processor: your own AI keys (above), cloud coding agents on your own key, Slack, Linear and other integrations, and [your own storage bucket](/security/byo-storage) for screenshots (S3, Google Cloud Storage, Cloudflare R2 or MinIO). Local model shadow runs are off by default. If an app's owner or admin turns them on, the prompt of that app's quick check or classification (built from the report) goes to your own Mushi worker, for apps it has a lane for, and to the model server you run beside it, and the local model's answer comes back to us to be compared, never used. Reports from security sources, and reports rated critical or high, are never sent.

**AI agents that help us run Mushi Mushi.** We use AI coding agents (Anthropic's Claude Code) to build and operate the service, under the responsibility of a named person. From 2026-12-07, our working rule is that they may receive counts, settings, and system logs with project, report and user IDs, and that they do not open the content of your users' reports. We have not yet confirmed that the terms of the account they run on are data processing terms; the [sub-processor page](/legal/subprocessors#exceptions) lists this as an exception. This is a rule we follow, not a technical block.

**Our own notices (Mushi Mushi is the controller).**

| Recipient | What they receive | Location |
| --- | --- | --- |
| **Slack** (our operator workspace) | Notices of a new paying customer, a failed invoice, a cancelled subscription and a new support ticket, without the ticket text | US |
| **Discord** (our operator channel) | The same notices; for a support ticket, only its title, ID and a link, never the sender or the text | US |

## 6. International transfers and residency

Mushi Mushi is operated from **Japan**, and production data is stored in **Tokyo**.

- **EEA and UK → Japan:** the EU and the UK recognise Japan as adequate, so these
  transfers need no extra safeguard. Japan recognises the EEA and the UK in the
  same way.
- **Switzerland → Japan:** Switzerland does not list Japan as adequate, so these
  transfers rely on the EU **Standard Contractual Clauses** with the Swiss changes.
- **Japan → US sub-processors:** except where the
  [sub-processor page](/legal/subprocessors#exceptions) states an exception, each US
  sub-processor is bound by a contract (its
  data-processing terms, with Standard Contractual Clauses) that protects the data
  as Japanese law and the EU-Japan rules require. Sentry and GitHub are also
  certified under the **EU-US Data Privacy Framework**, and Resend's certification
  is under review. OpenAI, Anthropic, OpenRouter, Supabase, Firecrawl and
  Browserbase are not certified, and rely on the contract. TypeSafe is not
  certified either, and Mushi Mushi has no contract with it; it receives only
  reports from the operator's own apps (section 5).

There is no region to choose: every project's data is stored in Tokyo, Japan
(AWS `ap-northeast-1`), and the console says so when you create a project.
Projects created earlier with another region recorded are stored in Tokyo too.
Dedicated US and EU clusters are planned, not live. See
[Data residency](/security/data-residency).

## 7. Retention

| Data | Kept for | Mechanism |
| --- | --- | --- |
| End-user reports and everything attached to them | The retention window of your plan: **Free 30 days · Builder 90 days · Studio 180 days · Enterprise as agreed**, or a shorter per-project policy you set in **Compliance → Data retention**. On the Free plan, a project's first report is kept up to 90 days after it was filed, so a new project is not empty; after that it is deleted like the others | A daily `retention-sweep` job hard-deletes rows past the window. A report's session replay is deleted with the report, here and when a project is deleted or a person's data is erased. Legal-hold rows are skipped |
| Model-call records and fix-progress events | 400 days, unless you set a shorter window or a legal hold applies | Daily `retention-sweep`. The audit log is not trimmed by this window |
| Voice-inbox transcripts not attached to a report | 30 days | Daily `retention-sweep` |
| Fine-tune export files, only if an owner or admin starts a fine-tune | Until the fine-tune job ends, unless a legal hold on the project keeps them | Deleted when the job ends, and we ask OpenAI to delete its copy. Deleting the project deletes them too |
| QA run records (which step ran, with which log) | The report window of your plan, or your per-project policy, unless a legal hold applies. Mushi Mushi does not keep QA screenshots | Daily `retention-sweep` |
| Product usage events (Mushi Mushi's own console analytics) | **730 days (2 years)** | Nightly `prune_product_events` job, using the 730-day retention set on Mushi Mushi's own analytics project |
| Docs-site analytics | 730 days (2 years) | Same table and job as above |
| SDK key check-ins (first and last seen per key and kind of place) | While the key exists | Deleted with the key or the project (database cascade) |
| Free production checks (address, findings, IP hash, optional email) | 90 days | Daily `retention-sweep` |
| Docs-site page-view count | Kept as daily counts; they hold no personal data | The `landing_page_views_daily` table. The salted daily hash used against flooding sits in the rate-limit table, apart from the counts |
| Analytics events your app sends with `Mushi.track()` | 90 days by default, or the per-project override (1–3650 days) | Same nightly job |
| Console error telemetry | 90 days | Sentry retention |
| Account data | Until you delete your account; then gone from our database backups within 7 days, and from our host's backups and logs within 365 days | **Settings → General → Advanced → Close account** closes it at once, or email us from the address on the account and we close it within 5 business days. Testers can delete their tester data themselves in their tester settings; the sign-in stays |
| Billing records and tester payout records | As long as Japanese and US tax law requires (currently up to 7 years) | Stripe / Tremendous exports |
| Support and security email | 2 years | Mailbox |
| Database backups | Daily, kept 7 days. Point-in-time recovery is not enabled. Files in Storage (screenshots, replays) are not in these backups. Supabase, our host, may keep backups and system logs for up to 365 days after deletion under its data-processing terms | Supabase |

## 8. Your rights and how to use them

If you are in the EEA, the UK, or another place with similar law, you can ask
us to **access**, **correct**, **delete**, **restrict**, or **export** your
data, **object** to processing based on legitimate interests, and **withdraw
consent** (the docs consent bar can be reset by clearing site data). You can
also complain to your local supervisory authority.

- **Console accounts:** you can correct your details in **Settings**. To delete your
  account, use **Settings → General → Advanced → Close account**: it lists what is deleted,
  lets you download your data first, and closes the account at once. You can also email
  [kensaurus@gmail.com](mailto:kensaurus@gmail.com) from the address on the account, for a
  full export or to close it.
- **Project owners handling requests from their end users:** the console
  has a DSAR tracker (**Compliance → DSARs**) that records each request and
  who completed it; see
  [SOC 2 readiness → DSAR](/security/soc2#dsar-data-subject-access-request).
  - **Export:** a person's data can be exported as JSON from the console
    (**Compliance → DSARs → Export data**) or by your backend with
    `POST /v1/sdk/export-subject`. The export includes their reports, comments,
    sessions, support tickets, assistant messages, voice notes and one-hour
    screenshot links.
  - **Erasure:** the console's **Erase data**, or `POST /v1/sdk/erase-subject`
    from your backend, deletes the person's reports and reporter data, their
    voice notes and transcripts, and asks Langfuse to delete the traces of
    model calls about their reports. Langfuse deletes asynchronously, usually
    within 15 minutes. Traces of batch jobs that cover many reports at once are
    not tied to one person and are not deleted per person; they follow
    Langfuse's own retention. Backups roll off on the schedule in section 7.
    Text already sent to an AI provider or coding agent on your own account is
    not erased by Mushi Mushi; delete it there.
- **End users of someone else's app:** contact the app's owner. If you cannot,
  email us with the app name and we will route the request.

We answer within **30 days**. We will ask you to prove you own the account
or the reporter identity before releasing anything.

## 9. Japan — Act on the Protection of Personal Information (APPI)

This section applies to personal information handled by Mushi Mushi as a
business operator under the APPI (個人情報の保護に関する法律).

- **Business operator (個人情報取扱事業者):** Kensaurus 合同会社 (registered
  name: kensaurus合同会社), 〒150-0043　東京都渋谷区道玄坂1丁目10番8号　渋谷道玄坂東急ビル2F-C,
  Japan. Contact: [kensaurus@gmail.com](mailto:kensaurus@gmail.com).
- **Purpose of use (利用目的):** to provide and improve the Mushi Mushi service,
  bill for paid plans, answer support requests, keep the service secure, pay
  Bounties testers, and comply with law. We do not use personal information
  beyond these purposes without your consent.
- **Provision to third parties (第三者提供):** we do not provide personal
  information to third parties except (a) to the sub-processors in section 5,
  who act on our instructions under a contract (委託), (b) where required by
  law, or (c) with your consent.
- **Provision to third parties in a foreign country (外国にある第三者への提供):**
  some sub-processors are in the US. Before we provide personal data to them, we
  confirm by contract that they take measures in line with APPI Chapter 4
  Section 2 (施行規則第16条第1号). We re-check this every year (施行規則第18条第1項),
  and on request we tell you how (施行規則第18条第3項). Firecrawl is not yet under
  such a contract, so it receives only public pages and error messages with
  identifiers removed. We have not yet confirmed it for the account our AI agents
  run on (section 5), so they do not open the content of your users' reports. The US has no comprehensive federal privacy law; see the
  Personal Information Protection Commission's country information.
- **Retained personal data (保有個人データ):** you may request disclosure,
  correction, addition, deletion, suspension of use, or suspension of
  third-party provision. Email us with `[mushi-privacy]` in the subject. We
  will verify identity and respond without undue delay. We do not charge a fee.
- **Security measures (安全管理措置):** row-level security on the database tables,
  encryption at rest and in transit, least-privilege access with an
  append-only audit log, and the controls listed on the
  [security summary](/security).
- **Complaints (苦情):** use the same address. If we cannot resolve it, you may
  contact the Personal Information Protection Commission (個人情報保護委員会).

## 10. Children

Mushi Mushi is not directed at anyone under **16**, and we do not knowingly collect
their data. Project owners must not point the SDK at apps built for children
without their own compliance review. If you think a child has given us data,
email us and we will delete it.

## 11. Cookies and browser storage

We use no advertising or cross-site cookies. The docs-site page-view count
(section 2) stores nothing in your browser. What each surface stores in your
browser:

| Surface | Key | Purpose | Lifetime |
| --- | --- | --- | --- |
| Console | Supabase auth session (cookie / localStorage) | Keep you signed in | Until sign-out or expiry |
| Console | `mushi:tour-v1-completed` | Remember that you finished the first-run tour | Until cleared |
| Console | Theme preference | Light / dark | Until cleared |
| Console | `mushi:accounts` | Each account signed in on this browser, with its sign-in session, so the account switcher can change accounts without a new sign-in | Until you remove the account or choose **Sign out of all** |
| Console | `mushi:login:last_email` | The email address on the sign-in form, only when you choose to have it remembered | Until cleared |
| Console | Active organization and project, collapsed panels, dismissed hints, saved views | Interface state | Until cleared |
| Console | Mushi Mushi SDK keys (see the SDK rows below) | The console runs Mushi Mushi's own SDK for bug reports and product analytics | As listed below |
| Docs | `mushi_events_consent_<projectId>` | Remember your answer to the analytics consent bar — the only analytics key the docs site writes unless you accept | Until cleared |
| Docs | Release-banner dismissal, theme preference | Hide a banner you closed; light / dark | Until cleared |
| Docs | `mushi:migration:<guide>:steps` | Your progress through a migration guide's checklist | Until cleared |
| Docs | `mushi:docs:auth`, `mushi:docs:bridge-nonce` (session storage) | Only when you sign in from the docs: a short-lived console session so snippets can show your own project | Until the tab closes |
| Docs, after you accept | `mushi_first_touch_<projectId>` | Where your first visit came from: `utm_source` / `utm_medium` / `utm_campaign`, the referring page without its query string, the landing path, and the time | Until cleared |
| Docs, after you accept | Mushi Mushi SDK keys (see the SDK rows below) | The docs site loads Mushi Mushi's own SDK once you accept | As listed below |
| **SDK** (your app, the console, the docs after consent) | `mushi:reporter-token:<projectId>` (`mushi_reporter_token` when the SDK starts without a project ID) | A random token so repeat reports and analytics events from the same browser group together. It is not an email or a name, but it links events from the same browser | Until cleared |
| **SDK** | `mushi_session_id` (session storage) | Group events from one browser tab session | Until the tab closes |
| **SDK** | `mushi_visit_person` (session storage) | Only when the app tells the SDK who is signed in: the session number and the first 16 characters of the hashed user ID the SDK sends, so two people who use one tab count as two visits | Until the tab closes |
| **SDK** | `mushi_visit_clicks` (session storage) | The session number and how many times somebody clicked the same spot again and again, so the count goes on after a page load | Until the tab closes |
| **SDK** | `mushi_events_consent_<projectId>`, `mushi_events_spill_<projectId>` | The analytics consent state, and analytics events that could not be sent yet (retried on the next visit) | Until cleared or sent |
| **SDK** | `mushi_fingerprint_hash` | The hashed device fingerprint described in section 2, cached so it is computed once | Until cleared |
| **SDK** | Offline report queue (IndexedDB `mushi-mushi`, falling back to `mushi_offline_queue`) and its encryption key (IndexedDB `mushi-mushi-keyring`) | Reports that could not be sent yet, encrypted at rest where the browser allows | Until sent; the key until cleared |
| **SDK** | `mushi:draft:<projectId>` (session storage) | Words typed in the bug form and not sent yet, so a page reload does not lose them. Personal data is masked and the text is encrypted; an app that turned that encryption off keeps it as plain text | Until the report is sent or saved, the form or the tab is closed, or the person signs out; an hour at most |
| **SDK** | `mushi:last-run`, cached runtime and SDK-version settings, `mushi_region_v1:<projectId>` | Technical state: crash-on-last-run detection, cached project settings, and the resolved API endpoint | Until cleared or expired |
| **SDK** | `mushi:lastShown`, `mushi:lastDismiss`, `mushi:consecDismiss`, `mushi:<projectId>:firstSessionShown` | Only when the app turns on proactive report prompts: when a prompt was last shown or dismissed, so it does not keep asking | Until cleared |

The SDK sets no cookies and reads no third-party cookies.

## 12. Changes

We will post changes on this page and bump the version number. For changes
that reduce your rights, we also email console account holders at least
**14 days** before the change takes effect. Before we add or replace a
sub-processor of your end users' data, we email organisation owners at least
**30 days** ahead, and you may object. Continued use
after the effective date means the new version applies.

## 13. Contact

- **Operator:** Kensaurus 合同会社 (registered name: kensaurus合同会社)
- **Address:** 〒150-0043　東京都渋谷区道玄坂1丁目10番8号　渋谷道玄坂東急ビル2F-C, Japan
- **Email:** [kensaurus@gmail.com](mailto:kensaurus@gmail.com), subject `[mushi-privacy]`

Related: [Terms of Service](/legal/terms) · [Data Processing Addendum](/legal/dpa) · [特定商取引法に基づく表記](/legal/tokushoho) · [Security summary](/security) ·
[Data residency](/security/data-residency) · [SOC 2 readiness](/security/soc2)
