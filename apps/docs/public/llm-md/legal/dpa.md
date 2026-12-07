# Data Processing Addendum

Source: https://kensaur.us/mushi-mushi/docs/legal/dpa

---
title: Data Processing Addendum
description: "Mushi Mushi's self-serve Data Processing Addendum: part of the Terms, no signature needed. GDPR Art. 28, EU SCCs, UK, Swiss, Japan APPI and CCPA terms."
---

# Data Processing Addendum (DPA)

  **Checked against the primary sources on 2026-12-07. Not reviewed by a
  licensed lawyer.** The sources are the GDPR, the EU Standard Contractual
  Clauses, the UK Addendum, the Swiss FADP, Japan's APPI and the CCPA
  regulations. Mushi Mushi is run by a very small team. If your organisation
  needs legal certainty, have your own counsel read these terms.

**Effective date:** 2026-12-08 · **Version:** 3. Version 3 says in section 10.2 that you can close your account yourself in the console, and that your apps' data is then deleted at once. Version 2 says that deleting a project deletes all its files, that an owner or admin can delete a single report in the console, that our copy of a fine-tune export is deleted when the job ends, and how long QA run records are kept. The
[page history on GitHub](https://github.com/kensaurus/mushi-mushi/commits/master/apps/docs/content/legal/dpa.mdx)
shows every change.

## How this DPA works

- **No signature needed.** This DPA is part of the [Terms of Service](/legal/terms)
  (section 6). When you accept the Terms, by creating an account or using
  Mushi Mushi Cloud, you also accept this DPA. It applies automatically to
  any personal data Mushi Mushi processes for you.
- **Signed copy on request.** If your procurement process needs a signed
  document, email [kensaurus@gmail.com](mailto:kensaurus@gmail.com) with the
  subject `[mushi-dpa] signed copy`. Include your organisation's legal name,
  address and the name of the person signing. We return a countersigned PDF of
  this same version within 5 business days. The signed copy does not change
  the terms; it records that they apply.
- **Sub-processors** are listed on the [sub-processor page](/legal/subprocessors),
  which is Annex III.
- **Security measures** are in Annex II below. The [Trust page](/security/trust)
  explains what is in place and what is not done yet.
- **Changes.** We announce changes to this DPA at least 30 days ahead (section 17.3).

| Part | Where |
| --- | --- |
| Main terms | Sections 1 to 17 below |
| Annex I: description of the processing | [Annex I](#annex-i-description-of-the-processing) |
| Annex II: technical and organisational measures | [Annex II](#annex-ii-technical-and-organisational-measures) |
| Annex III: sub-processors | [Sub-processors](/legal/subprocessors) |
| Annex IV: EU SCCs, UK Addendum and Swiss terms | [Annex IV](#annex-iv-international-transfer-terms) |
| Annex V: Japan (APPI) terms | [Annex V](#annex-v-japan-appi) |
| Annex VI: California (CCPA) terms | [Annex VI](#annex-vi-california-ccpa-service-provider-terms) |

## Parties

- **Customer:** the person or organisation that accepted the Terms for a
  Mushi Mushi Cloud organisation ("you"). You act as the controller, or as a
  processor for your own client (section 1.3).
- **Mushi Mushi:** kensaurus合同会社, 〒150-0043　東京都渋谷区道玄坂1丁目10番8号　渋谷道玄坂東急ビル2F-C, Japan ("we"). We act
  as your processor.
- **Contact for this DPA:** [kensaurus@gmail.com](mailto:kensaurus@gmail.com),
  subject `[mushi-dpa]`.

## 1. Scope, roles and precedence

**1.1 Scope.** This DPA applies to personal data that we process for you when we
provide Mushi Mushi Cloud: the SDKs, the API, the console, the hosted MCP
server, the connectors and the AI fix pipeline (the "Service"). We call that
data "Customer Personal Data". Annex I describes it.

It does not cover data for which we are the controller: your console account,
billing, support email, security logs about our own systems, and the Mushi
Mushi Bounties tester program. The [Privacy Policy](/legal/privacy) covers
those.

**1.2 Roles.** You are the controller and we are the processor of Customer
Personal Data. Under Japan's APPI, you entrust (委託) the handling of personal
data to us, and we are the entrusted party (委託先) (APPI Art. 27(5)(i);
Annex V).

**1.3 If you are a processor.** If you process Customer Personal Data for
another controller (for example, an agency running an app for its client), we
are your sub-processor. You confirm that the controller has authorised us and
the sub-processors in Annex III, and you pass on that controller's instructions.
SCC Module Three applies where Annex IV needs SCCs.

**1.4 Services you connect are not our sub-processors.** When you connect a
service with your own account or key, it is a recipient you choose, under your
own contract with it. Examples: your own AI model keys (BYOK), Slack, Linear,
Jira, GitHub Issues, PagerDuty, Microsoft Teams, Discord, Zapier, Telegram,
your own Sentry, Bugsnag, Rollbar, Crashlytics or OpenTelemetry collector,
store connectors, your own storage bucket, and cloud coding agents on your own
key. We send data to them only because you configured them.

**1.5 Precedence.** For Customer Personal Data, this DPA prevails over the Terms
and the Privacy Policy if they conflict. Where the SCCs apply (Annex IV), they
prevail over this DPA. Annexes V and VI prevail for the laws they cover.

## 2. Details of the processing

Annex I sets out the subject matter, nature and purpose of the processing, the
types of personal data and the categories of data subjects. The processing lasts
for the term of the Terms plus the deletion period in section 10.

## 3. Instructions (GDPR Art. 28(3)(a))

**3.1 Your instructions.** We process Customer Personal Data only on your
documented instructions, including for transfers to a third country. Your
instructions are:

- the Terms and this DPA;
- your configuration of the Service: SDK capture options, project settings
  (retention, AI features, the known-fix web search, voice intake),
  integrations and your own keys;
- the actions your authorised users take in the console, the API, the CLI or
  the MCP server.

You may give further written instructions that are consistent with the Terms.

**3.2 Legal requirements.** If a law that applies to us requires other
processing, we tell you before we do it, unless that law forbids telling you on
important grounds of public interest.

**3.3 Instructions that break the law.** We tell you straight away if we think an
instruction infringes the GDPR or other data protection law. We may pause the
affected processing until you confirm or change the instruction.

**3.4 No training for anyone else.** We do not use Customer Personal Data to
train or improve any model for anyone other than you, and we never use one
customer's data for another. If an owner or admin of your organisation submits
a fine-tune in the console, your data trains a model that only your project
uses. When the job ends, we ask OpenAI to delete the training file and delete
our own copy of the exported file, unless a legal hold on the project keeps it.

**3.5 AI outputs.** Diagnoses, classifications and fix proposals come from AI
models and can be wrong. Code changes arrive as pull requests, and are
merged only by your own action or by a rule you set. This describes the
processing; it is not a warranty.

## 4. Your obligations

You are responsible for:

- the lawfulness of the processing you instruct, including a legal basis for
  collecting your users' reports, screenshots, console output and voice;
- telling your own users that screenshots and console output may be captured,
  and that report data may be analysed by AI providers in the United States;
- marking fields that hold sensitive data so the SDK masks them
  (`data-mushi-mask`, `data-private`), leaving the masking of typed form values
  on, and not sending special-category data on
  purpose (Annex I, section 5).

## 5. Confidentiality (Art. 28(3)(b))

Everyone we authorise to process Customer Personal Data is bound to
confidentiality, by contract or by law. Access is limited to people who need it
to run, secure or support the Service. Before anyone new gets production access,
they sign a confidentiality undertaking that survives the end of their
engagement, and we keep a record of who has access.

**AI agents that help us run the Service.** We use AI coding agents (Anthropic's
Claude Code) to build and operate Mushi Mushi, under the responsibility of a named
person. From 2026-12-07, our working rule is that they may receive counts,
settings, and system logs with project, report and user IDs, and that they do not
open the content of your reports. We have not yet confirmed that the terms of the
account they run on are data processing terms (see the exceptions on the
[sub-processor page](/legal/subprocessors#exceptions)). Once we have, they may open
report content only when an incident or your support request needs it, and we
change the sub-processor page first, with 30 days' notice. This is a rule we
follow, not a technical block. It is separate from the AI features you use in the
Service, which read your reports to do what you asked (Annex I).

## 6. Security (Art. 28(3)(c), Art. 32)

**6.1** We apply the measures in Annex II.

**6.2** We may update Annex II, but we will not lower the overall level of
security during the term.

**6.3** We help you with your own Art. 32 duties by providing Annex II, the
documents in section 13 and answers to reasonable security questionnaires.

## 7. Sub-processors (Art. 28(2) and (4))

**7.1 General authorisation.** You authorise the sub-processors listed on the
[sub-processor page](/legal/subprocessors) (Annex III).

**7.2 Notice of changes.** We tell you at least **30 days** before a new or
replacement sub-processor starts processing Customer Personal Data. We email
your organisation's owners and update the sub-processor page. The notice names
the company, its location, what it will process and the transfer safeguard.

**7.3 Changes made by our sub-processors.** Some of our sub-processors give us
shorter notice of their own sub-processors (for example, model providers that a
router uses). We pass such notice on to you within 5 business days of receiving
it.

**7.4 Objection.** You may object on reasonable data protection grounds by
writing to the contact above within the notice period. We will discuss it in
good faith and may offer an alternative, such as keeping your projects off the
new sub-processor, using your own key, or turning off the feature that needs it.
If we cannot agree before the change takes effect, you may end the affected
Service by written notice and receive a pro-rata refund of prepaid fees for the
unused term.

**7.5 Emergencies.** If a sub-processor must be replaced at short notice to keep
the Service secure or running, we may use the replacement at once. We tell you
within 5 business days, and your right to object runs from that notice.

**7.6 Same protection, full liability.** Each sub-processor is bound by a written
contract (usually its data processing terms) with data protection obligations
that give the same level of protection as this DPA, except where the
sub-processor page states an exception. Where a sub-processor's standard terms
differ in a way that matters, for example how long it keeps backups, or a
contract is not yet in place, we say so on that page and limit what that
sub-processor receives. We remain fully liable to you for
each sub-processor's performance (Art. 28(4)).

**7.7** On request, we give you a copy of a sub-processor's data protection
terms. We may remove commercial terms.

## 8. International transfers

**8.1 Where the data is.** Customer Personal Data is stored in Japan, in
Supabase on AWS `ap-northeast-1` (Tokyo). There is no other storage region
today ([data residency](/security/data-residency)).

**8.2 Transfers you authorise.** You instruct and authorise the transfers to the
sub-processors in Annex III. Most of them are in the United States. The
sub-processor page lists each one's location and transfer safeguard.

**8.3 EEA and UK data to Japan.** The European Commission recognises Japan as
adequate for transfers to business operators under the APPI (Decision (EU)
2019/419), and the UK recognises it too. We apply the Supplementary Rules of
that decision to EEA and UK data. For onward transfers from Japan we rely on
binding contracts with each recipient that give equivalent protection, not on
instruments such as APEC CBPR.

**8.4 Swiss data.** Switzerland does not list Japan as adequate. For Customer
Personal Data subject to the Swiss FADP, the SCCs with the Swiss terms in
Annex IV apply now.

**8.5 Onward transfers to the United States.** Except where the sub-processor
page states an exception, for each US sub-processor we keep at least one of: the EU SCCs (usually Module Three) in the sub-processor's data
processing terms, with the UK and Swiss terms where they are relevant; or, for
UK and Swiss data, the sub-processor's UK Extension or Swiss-US Data Privacy
Framework certification.

**8.6 SCCs as a fallback.** If the Japan adequacy decision is repealed or
suspended, or an authority or court finds that it does not cover a transfer
under this DPA, the SCCs in Annex IV apply to that transfer from that date, to
the extent their use is permitted. Accepting this DPA has the same effect as
signing them.

**8.7 GDPR territorial scope.** We take the cautious view. Where your app offers
goods or services to people in the EEA or the UK, or monitors their behaviour,
we treat our processing of their data as within the GDPR and the UK GDPR
(Art. 3(2)), and we apply a processor's duties under those laws directly. That
is why section 8.3 relies on adequacy first and section 8.6 keeps the SCCs as a
fallback. We have no EU or UK representative under Art. 27 today. We will
appoint one when the first paying customer established in the EEA or the UK
starts using the Service, or earlier if a customer or a supervisory authority
asks, and we will name it here.

**8.8 Review.** We review our transfer assessment at least once a year, and when
a sub-processor's terms, its Data Privacy Framework status or the relevant law
changes.

## 9. Personal data breaches (Art. 28(3)(f), Art. 33(2))

**9.1 Notice.** We tell you about a personal data breach affecting Customer
Personal Data **without undue delay, and in any case within 48 hours** of
becoming aware of it. We are aware when we are reasonably certain that a
security incident has compromised Customer Personal Data, including when a
sub-processor tells us so. This leaves you time for your own 72-hour notice to
a supervisory authority (GDPR Art. 33(1)) and your APPI preliminary report
(速報).

**9.2 Content.** As far as we know at the time, and in stages where needed, the
notice describes:

- what happened, the categories and approximate number of people and records
  concerned;
- the likely consequences;
- what we have done or propose to do to address it and limit its effects;
- a contact point;
- for Japanese customers, the items in APPI Enforcement Rules Art. 8(1), so you
  can file your 速報 and 確報.

**9.3 Cooperation.** We take reasonable steps to contain and fix the breach,
keep a record of the facts, effects and remedies, and help you notify
authorities and the people concerned. We do not notify your users or your
regulators about Customer Personal Data without your consent, unless the law
requires it. Notice is not an admission of fault.

## 10. Return and deletion (Art. 28(3)(g))

**10.1 During the term.** You can retrieve Customer Personal Data through the
API and the console. You can delete a project in the console, and one person's
data with a signed call to `POST /v1/sdk/erase-subject` or, on plans that include
Compliance, in the console. An owner or admin can delete a single report in the
console. Each of these deletes the files first (screenshots, session replays and
voice audio; for a project also screen captures, release files and fine-tune
exports, and it asks OpenAI to delete the training files) before the records that
point to them, and stops if a file cannot be deleted. Retention windows apply as you set them
(Annex I, section 7).

**10.2 At the end.** The Terms end for you when you close your account in the console, when
we close it within 5 business days of your email, or when we end them (Terms, section 12).
Cancelling a paid plan does not close your account. When you close it in the console, the
apps only you can open are deleted at once, with their files; the same dialog lets you download
your data first, and apps of teams that stay are kept for their other members. Otherwise you have
30 days after the end of the Terms to export your data. After that, we delete Customer Personal Data from our live systems within
30 days, unless you ask in writing for earlier deletion or for a return in a
common machine-readable format (JSON for records, original files for
screenshots and audio).

**10.3 Copies that remain for a while.** Some copies are deleted later. They stay
under this DPA until they are:

- **Our database backups.** Daily, kept 7 days. We do not use point-in-time
  recovery today.
- **Our host's backups and system logs.** Supabase's data processing terms allow
  it to keep these for up to 365 days after deletion.
- **AI providers' abuse-monitoring copies.** Kept for up to 30 days at OpenAI and
  Anthropic. We do not have zero-data-retention terms with them today.
- **Model-call traces in Langfuse.** They hold metadata and short status or error
  text with personal data patterns and secrets removed. Erasing a person asks
  Langfuse to delete the traces about their reports. At the end of the Terms we
  delete the rest for your projects on request.

**10.4 Confirmation.** On request, we confirm deletion in writing, after checking
both database rows and stored files, and listing any copies under 10.3 with when they
will go.

**10.5 Legal retention.** We may keep data where Japanese or other applicable law
requires it. We then keep it confidential, use it only for that purpose and
delete it when the requirement ends.

## 11. Requests from your users (Art. 28(3)(e))

**11.1** The Service gives you tools to answer requests: signed
subject export and erasure, project deletion, retention settings and, on plans
that include Compliance, a request tracker with **Export data** and **Erase
data** in **Compliance → DSARs**
([how it works](/security/soc2#dsar-data-subject-access-request)).

**11.2** If one of your users contacts us about Customer Personal Data, we pass
the request to you within 5 business days. We do not answer it ourselves, except
to point the person to you, unless you instruct us or the law requires it.

**11.3** Where the tools are not enough, we help you answer within your legal
deadline, as far as the nature of the processing allows.

## 12. Other help (Art. 28(3)(f))

We help you with your security duties (section 6), breach notices (section 9),
data protection impact assessments and prior consultations (GDPR Arts. 35 and
36). For an impact assessment we provide Annex I, Annex II, the sub-processor
page and a description of the AI features involved.

## 13. Information and audits (Art. 28(3)(h))

**13.1 Documents.** On request, and under confidentiality, we provide:

- this DPA and its annexes;
- our SOC 2 readiness evidence. No SOC 2 report exists yet
  ([Trust page](/security/trust));
- our information security policies (written; formal adoption is pending);
- the security attestations of our sub-processors, where they allow us to share
  them;
- answers to one reasonable security and privacy questionnaire a year. We keep
  answers ready for the CSA CAIQ-Lite (v4.1).

**13.2 Audits.** If those documents are not enough to show compliance, or a
supervisory authority requires it, you, or an independent auditor you appoint
under confidentiality, may audit our compliance with this DPA:

- at most once in 12 months, except after a personal data breach or where a
  regulator requires it;
- with at least 30 days' written notice and an agreed scope;
- remotely by default, or at our office during business hours (our
  sub-processors' facilities are covered by their own reports);
- at your cost, unless the audit finds a material breach of this DPA.

**13.3** We tell you straight away if we think an audit instruction infringes
data protection law.

## 14. Requests from public authorities

If a public authority asks us for Customer Personal Data, we:

- refer it to you where we can;
- tell you promptly, before disclosure, unless the law forbids it;
- check that the request is lawful, and challenge it where there are reasonable
  grounds;
- disclose only the minimum required;
- record the request.

## 15. Liability

Each party's liability under this DPA is subject to the limits in the Terms.
Those limits do not reduce the rights of data subjects under the GDPR (Art. 82)
or the SCCs (Clause 12).

## 16. Term

This DPA lasts as long as we process Customer Personal Data. Sections 10 and 13
continue until deletion is complete.

## 17. General

**17.1 Form.** This DPA is concluded in electronic form (GDPR Art. 28(9)), by
accepting the Terms. A countersigned PDF is available on request (see
"How this DPA works").

**17.2 Governing law.** This DPA is governed by the law that governs the Terms
(Japan), except that the SCCs are governed as set out in Annex IV.

**17.3 Changes.** We may update this DPA for changes in the law or in the Service,
with at least 30 days' notice on this page and by email to organisation owners.
A change that reduces your protection needs your agreement.

---

## Annex I: Description of the processing

This is Annex I of the DPA and Annex I.B of the SCCs.

### A. Parties (Annex I.A)

| | Data exporter | Data importer |
| --- | --- | --- |
| Name and address | The Customer, as identified in the console or an order form | kensaurus合同会社, 〒150-0043　東京都渋谷区道玄坂1丁目10番8号　渋谷道玄坂東急ビル2F-C, Japan |
| Contact | The organisation owner in the console | [kensaurus@gmail.com](mailto:kensaurus@gmail.com), subject `[mushi-dpa]` |
| Activities | Using Mushi Mushi Cloud for bug reports from its applications | Hosting, and AI-assisted triage, diagnosis and fixing of bug reports |
| Role | Controller (Module Two), or processor (Module Three) | Processor, or sub-processor |
| Signature and date | By accepting the Terms, which has the effect of signing | By publishing this DPA; a countersigned copy on request |

### B. Description of the transfer (Annex I.B)

**1. Categories of data subjects**

- End users of your applications who file a report (by the SDK, by voice or
  through an integration).
- Other people who happen to be visible in captured context: names or messages
  on screen when a screenshot is taken, or in console output.
- Your own staff and contractors as they appear in processed content: commit
  authors, reviewers, assignees, people named in comments.
- Testers who run QA stories against your app, when you use QA stories.

**2. Categories of personal data**

| Category | What it is |
| --- | --- |
| Report content | Description, the user's intent, generated summary, comments |
| Technical context | Recent console entries (capped in length), recent network requests (method, URL, status, timing; never bodies or headers). In URLs, query values with sensitive names such as `token`, `email` or `session` are replaced; other query values stay, page URL, browser and screen size, breadcrumbs, the selected element |
| Screenshots | An image of the page when the report is made. Password fields, payment-card fields and anything marked `data-private` or `data-mushi-mask` are blanked. Other typed form values are masked by default, which your app can turn off. Other visible content is captured unless you mark it |
| Session replay | Off by default. When you turn it on, inputs and text are masked |
| Voice | Audio clips for voice reports, their transcripts and summaries |
| Identifiers | A random reporter token stored as a one-way hash. An external user ID, email hash, display name or traits, only if your app passes them. A notification email, only if the reporter opts in |
| Code and repository content | Files, diffs, commit details and pull request text from repositories you connect |
| AI outputs | Classifications, similarity embeddings, diagnoses, fix proposals, review results |
| Operational metadata | Model-call metadata (model, tokens, timing, IDs; no prompt or response text), fix events, MCP call metadata, audit log entries |

Before a report leaves the browser, the SDK removes email addresses, phone
numbers, card numbers, keys and tokens from the report text. Our servers remove
them again before classification. Reports your backend sends straight to the API
skip the first step. Fix, review and quality-check calls to the AI models get the
report text as stored. Names, addresses and text inside screenshots are not
removed. See [what leaves the browser](/security/what-leaves-the-browser).

**3. Sensitive data (special categories)**

None is intended, and the Service does not ask for it. It may appear by
accident in free text, screenshots, console output or voice. Voice is used to
transcribe, never to identify a speaker. Safeguards: access limited to the
people in section 5 of the DPA; private storage with short-lived signed links;
masking you control; voice audio deleted after transcription by default; no
model training for anyone else (section 3.4).

**4. Frequency of the transfer.** Continuous, for each report received.

**5. Nature of the processing.** Collection, storage, organisation, analysis by AI
models, transmission and erasure:

1. **Ingest.** The SDK or API sends a report, which is stored in Tokyo.
2. **Triage.** AI models filter, classify, deduplicate and judge the report.
3. **Diagnosis and fix.** A model reads the report with code context and proposes
   a fix as a pull request. A person, or a rule you set, decides whether to merge.
4. **Notification.** Through the integrations you choose, and optional status
   emails to the reporter.
5. **Optional, when you turn it on.** The known-fix web search, QA stories, voice
   transcription and fine-tuning.
6. **Erasure.** By retention schedule, by request or by subject erasure.

**6. Purposes.** To receive, store, triage, diagnose and help fix software
defects reported from your applications; to notify you and, when you turn it
on, the reporter; and to keep the Service secure. Not for advertising,
profiling your users, selling or sharing personal information, or training
models for anyone other than you.

**7. Retention**

| Data | How long |
| --- | --- |
| Reports | Your plan's window (Free 30 days, Builder 90, Studio 180, Enterprise as agreed), or a shorter per-project policy, unless a legal hold is set. On the Free plan, a project's first report is kept up to 90 days, so a new project is not empty |
| Screenshots and session replays | Deleted before the report they belong to. If a file cannot be deleted, the report is kept and tried again the next day |
| Voice audio | Deleted after transcription by default, or at the window you set |
| Voice transcripts not attached to a report | 30 days |
| QA run records (which step, which log) | Your plan's report window, or the shorter per-project policy, unless a legal hold is set. Mushi Mushi does not keep QA screenshots |
| Fine-tune export files | Until the fine-tune job ends, unless a legal hold is set |
| Model-call records (no prompt or response text) and fix events | 400 days, or the shorter window you set |
| After deletion | The copies in section 10.3 of the DPA |

**8. Transfers to sub-processors.** The subject matter, nature and duration are
as above, limited to what each sub-processor needs. See the
[sub-processor page](/legal/subprocessors).

### C. Competent supervisory authority (Annex I.C)

The authority that SCC Clause 13 designates for you. Where you are established
in an EU Member State, that is the authority of that Member State. For data
under the Swiss FADP, it is the Federal Data Protection and Information
Commissioner (FDPIC).

---

## Annex II: Technical and organisational measures

This is Annex II of the DPA and of the SCCs. It lists measures that are in
place today. Measures that are still being built are on the
[Trust page](/security/trust); they join this Annex when they are released and
announced in the [changelog](/changelog).

**Organisation and people**

- One named person is accountable for security and data protection, and
  answers security and privacy email.
- Production access is limited to the people in section 5, each bound to
  confidentiality.
- A public vulnerability disclosure policy with response times and safe harbour
  ([SECURITY.md](https://github.com/kensaurus/mushi-mushi/blob/master/.github/SECURITY.md)).

**Access control and tenant isolation**

- Postgres row-level security on the public tables, scoping rows to the projects
  a user owns or belongs to, with a nightly coverage check
  ([details](/security/no-leakage-claim)).
- Organisation roles (owner, admin, member, viewer) for console access, and
  two-step sign-in that an owner or admin can require
  ([identity](/security/identity)).
- API keys stored only as SHA-256 hashes, with scopes; browser-exposed keys
  cannot use the MCP server.
- OAuth with PKCE (S256) for MCP clients.
- Model and storage keys you bring are held in Supabase Vault and never shown
  back in plain text ([BYOK](/security/byok)).

**Data minimisation in the SDK**

- Network capture never reads request or response bodies or headers, and replaces
  query values with sensitive names.
- Secrets and contact details are removed from report text in the browser.
- Password and payment-card fields, and anything you mark, are blanked in
  screenshots, and other typed form values are masked by default. Session replay is off by default and masks inputs and text when
  on.

**Processing controls**

- Diagnosis runs in two stages: the second model gets structured findings from the
  first, not raw console lines, network URLs or stack traces. Text from reports is
  fenced off as data in every AI prompt. This guards against prompt injection; it
  does not remove personal data
  ([prompt-injection defence](/security/prompt-injection)).
- Secrets are redacted from our own logs and error reports.
- Outbound fetches are limited to public HTTPS addresses, with private and
  cloud-metadata addresses blocked.
- Automatic merging is off by default. Before Mushi Mushi merges a fix, automated
  checks look for weakened tests and changes to protected files. Merges you make
  directly in GitHub do not pass through these checks.
- Rate limits on ingest, MCP and erasure endpoints.
- Bring-your-own key and bring-your-own storage options
  ([BYO storage](/security/byo-storage)).

**Encryption**

- TLS for all traffic to the API, console, SDK endpoints and sub-processors.
- Encryption at rest by Supabase (on AWS) for the database and file storage.
- Screenshots in private storage, delivered only through short-lived signed
  links.

**Availability and recovery**

- Daily database backups, kept 7 days, by Supabase.
- Automatic fallback between AI providers when one fails.

**Retention and deletion**

- A daily job deletes reports and QA run records past the plan or project window,
  skipping legal holds.
- Subject export and erasure through a signed API call; project deletion in the
  console.

**Logging and monitoring**

- An append-only audit log of administrative actions per project, readable under
  row-level security.
- Error monitoring and model-cost monitoring on our own services.

**Secure development**

- CodeQL code scanning, secret scanning (gitleaks), Dependabot, OpenSSF
  Scorecard, GitHub Actions pinned to commit SHAs with runner hardening, and a
  7-day minimum age for new dependency releases
  ([workflows](https://github.com/kensaurus/mushi-mushi/tree/master/.github/workflows)).

**Sub-processors**

- Before we add a vendor, we review its data processing terms, security
  attestation, location and transfer safeguard, and record them on the
  [sub-processor page](/legal/subprocessors).

---

## Annex IV: International transfer terms

### Part A. EU Standard Contractual Clauses

The **Standard Contractual Clauses** in the Annex to Commission Implementing
Decision (EU) 2021/914 ([EUR-Lex](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32021D0914))
are incorporated by reference, unchanged. **Module Two** (controller to
processor) applies where you are a controller; **Module Three** (processor to
processor) applies where you are a processor (section 1.3). When they apply
(sections 8.4 and 8.6), accepting this DPA has the same effect as signing them,
and they are completed as follows:

| Clause | Choice |
| --- | --- |
| Clause 7 (docking clause) | Included |
| Clause 9(a) (sub-processors) | Option 2, general written authorisation; at least **30 days'** notice of intended changes; the list is Annex III |
| Clause 11(a) (redress) | The optional wording is not used |
| Clause 13(a) (supervision) | As in Annex I.C |
| Clause 17 (governing law) | Option 1: the law of **Ireland** |
| Clause 18(b) (forum) | The courts of **Ireland** |
| Annex I | Annex I of this DPA |
| Annex II | Annex II of this DPA |
| Annex III | The [sub-processor page](/legal/subprocessors) |

### Part B. UK International Data Transfer Addendum

For transfers subject to the UK GDPR, the ICO's **International Data Transfer
Addendum to the EU Commission Standard Contractual Clauses**, version B1.0, in
force from 21 March 2022
([ICO](https://ico.org.uk/media2/migrated/4019539/international-data-transfer-addendum.pdf)),
is incorporated by reference, with its Part 2 Mandatory Clauses unchanged. Its
tables are completed as follows:

| Table | Fill-in |
| --- | --- |
| Table 1: Parties | The parties and contacts in Annex I.A; start date: the date you accepted the Terms |
| Table 2: Selected SCCs | The Approved EU SCCs, Modules Two and Three, with the choices in Part A: Clause 7 docking included; Clause 11 option not used; Clause 9(a) general authorisation with 30 days' notice |
| Table 3: Appendix information | Annex I.A, Annex I.B, Annex II and Annex III of this DPA |
| Table 4: Ending the Addendum when the Approved Addendum changes | **Either party** (importer and exporter) |

### Part C. Switzerland (FADP)

For transfers subject to the Swiss Federal Act on Data Protection, the SCCs in
Part A apply with these changes:

- References to Regulation (EU) 2016/679 are read as references to the FADP,
  insofar as the transfer is subject to the FADP.
- The competent supervisory authority is the **Federal Data Protection and
  Information Commissioner (FDPIC)** for transfers governed by the FADP. Where
  the GDPR also applies, the authority in Annex I.C applies in parallel.
- References to "Member State" must not be read so as to prevent data subjects
  in Switzerland from suing for their rights where they habitually reside
  (Clause 18(c)).
- Governing law and forum stay as in Part A.

---

## Annex V: Japan (APPI)

For Customers subject to Japan's Act on the Protection of Personal Information:

1. **Entrustment.** You entrust (委託) the handling of personal data to us under
   APPI Art. 27(5)(i). Your users' consent is not needed for that. You supervise
   us under APPI Art. 25; Annex II, the documents in section 13 and the audit
   right support that.
2. **Re-entrustment abroad.** We re-entrust handling to the sub-processors in
   Annex III, some of them in the United States. For each, except where the
   sub-processor page states an exception, we keep a contract
   that establishes the system (体制) required by APPI Enforcement Rules
   Art. 16(i), take the continuing measures in Rules Art. 18(1), and give you, on
   request, the information in Rules Art. 18(3).
3. **Breaches.** We notify you under section 9, with the items in Rules
   Art. 8(1) that we know, so you can file your preliminary report (速報) and
   final report (確報).

日本語の要約:

- 受託者は、別紙III記載の再委託先に個人データの取扱いを再委託することについて、委託者の一般的な承諾を得る。再委託先を追加又は変更する場合は30日前までに通知し、委託者は合理的な理由がある場合に異議を述べることができる。
- 受託者は、再委託先一覧に例外として記載した場合を除き、外国にある再委託先との間で、個人情報の保護に関する法律施行規則第16条第1号に定める体制を契約により確保し、同規則第18条第1項各号の措置を講じる。委託者の求めに応じ、同条第3項各号の事項に関する情報を提供する。
- 受託者は、委託者の個人データについて漏えい等が発生し、又は発生したおそれがあることを知ったときは、速やかに、遅くとも48時間以内に、規則第8条第1項各号の事項のうちその時点で把握しているものを委託者に通知する。
- 受託者は、委託者による法第25条の監督に必要な情報を提供し、年1回の監査に協力する。

---

## Annex VI: California (CCPA) service provider terms

Where you are a "business" under the California Consumer Privacy Act and Customer
Personal Data includes personal information of California consumers, we act as
your **service provider** for it, and (following Cal. Code Regs. tit. 11,
§ 7051):

1. We do not sell or share that personal information.
2. You disclose it to us only for these business purposes: receiving and storing
   bug reports from your applications; triaging, deduplicating and classifying
   them with AI models; diagnosing them and proposing code fixes as draft pull
   requests in your repositories; notifying you, and the reporter where you turn
   it on; securing the Service and preventing abuse; and, where you start one,
   fine-tuning a model used only for your project.
3. We do not retain, use or disclose it for any other purpose, except as the
   CCPA allows.
4. We do not retain, use or disclose it outside our direct business relationship
   with you, and we do not combine it with personal information from other
   customers or sources, except as the CCPA allows.
5. We comply with the CCPA as it applies to service providers and give the same
   level of privacy protection the CCPA requires of businesses. We help you with
   consumer requests (section 11), your cybersecurity audit and risk assessment
   (Annexes I and II, section 13) and keep the measures in Annex II.
6. You may take reasonable and appropriate steps to confirm that our use is
   consistent with your CCPA obligations, including the documents and audit in
   section 13, once every 12 months.
7. We tell you in writing within 5 business days if we decide we can no longer
   meet our CCPA obligations.
8. On notice, you may take reasonable and appropriate steps to stop and fix
   unauthorised use, including suspending the affected processing. On request, we
   confirm in writing that we no longer keep or use the personal information of
   consumers whose valid deletion requests you pass to us.
9. We help you comply with consumer requests through the tools in section 11.
   Where they are not enough, you tell us about the request and give us the
   information needed, and we act within your legal deadline.
10. We engage sub-processors only under written contracts that restrict their use
    of the personal information to the services they provide to us, except where
    the [sub-processor page](/legal/subprocessors) states an exception.
