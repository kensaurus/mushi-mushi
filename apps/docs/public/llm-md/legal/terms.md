# Terms of Service

Source: https://kensaur.us/mushi-mushi/docs/legal/terms

---
title: Terms of Service
description: The terms for Mushi Mushi Cloud, the admin console, the SDKs and the Bounties tester marketplace. Plans, limits, AI-output disclaimer, licenses and liability.
---

# Terms of Service

  **Checked against the primary sources on 2026-12-07. Not reviewed by a licensed lawyer.**
  Questions: kensaurus@gmail.com.

**Effective date:** 2026-12-08 · **Version:** 8 (version 8 says in section 12 that you can close your account yourself in Settings, and adds to section 15 that Bounties testers tell us the country they live in, and that people who live in the EU or EEA cannot join for now; version 7 says in section 6 that our copy of a fine-tune export is deleted when the job ends; version 6 rewrites section 13 so the liability limits are separate for consumers and businesses; adds section 9a, what the AI is for; makes the [Data Processing Addendum](/legal/dpa) part of these terms in section 6; says in section 6 what happens to fine-tune files; and corrects section 12: you close an account by email, not from Settings. For accounts that existed before 2026-12-07, section 9a takes effect on 2027-01-08; version 5, 2026-12-02, says in section 6 that one customer's data is never used for another, and how a fine-tune an owner starts uses the project's data; version 1, 2026-09-21, described the Indie and Pro plans; version 2, 2026-10-28, described Free, Builder, Studio and Enterprise, each limited by apps watched and diagnoses a month, and lengthened Free history from 7 to 14 days; version 3, 2026-11-11, set the governing law and court in section 14 and added the operator's address and responsible person in section 17; version 4 raises Free in section 7 to three apps, 300 diagnoses a month and 30 days of history, with no diagnosis cap for a project that uses its own AI key). For accounts that existed before 2026-11-11, the section 14 change takes effect on 2026-12-11, 30 days after notice, as section 16 promises; everything else in version 3 takes effect on 2026-11-11.

These terms are between you and **Kensaurus 合同会社** (Japan,
"Mushi Mushi", "we") and cover **Mushi Mushi Cloud** at `kensaur.us/mushi-mushi`,
the **admin console**, the **hosted MCP server**, the **docs site**, and the
**Mushi Mushi Bounties** tester marketplace (together, the "Service"). The
open-source software is licensed separately (section 3).

## 1. Acceptance

You accept these terms by creating an account, sending a report through the
SDK to Mushi Mushi Cloud, connecting an editor to the hosted MCP server, or joining
Bounties. If you accept on behalf of a company, you confirm you can bind it.
If you do not agree, do not use the Service — the [self-hosted
server](/self-hosting) is available under its open-source license instead.

## 2. The Service

Mushi Mushi collects bug reports from the apps you build, turns each into a
plain-English **diagnosis** (one finished root cause), and can hand your editor
or a coding agent a fix. A diagnosis is the unit we meter and bill; filtered
noise and duplicates collapsed into one row do not count. We may change,
add, or retire features. We give notice on the [changelog](/changelog) and, for
removals that affect paid plans, by email at least 30 days ahead.

## 3. Software licenses

The Service runs on open-source code. Three licenses apply, and the split is
deliberate:

| Component | License | What it means for you |
| --- | --- | --- |
| **SDKs** (`@mushi-mushi/web`, `react`, `react-native`, `node`, `cli`, `mcp`, and the rest) | [MIT](https://github.com/kensaurus/mushi-mushi/blob/master/LICENSE) | Embed in proprietary apps with no copyleft obligation |
| **Server** (`@mushi-mushi/server`, `agents`, `verify`) | [AGPLv3](https://github.com/kensaurus/mushi-mushi/blob/master/packages/server/LICENSE) | Self-host free. If you offer a *modified* server as a network service, publish your changes |
| **Enterprise edition** and hosting Mushi Mushi for third parties | [Commercial license](https://github.com/kensaurus/mushi-mushi/blob/master/docs/legal/COMMERCIAL-LICENSE.md) | A separate agreement that replaces AGPL terms for that use |

Using Mushi Mushi Cloud does not grant you a license to the Service's hosted
configuration, brand, or content beyond what these terms allow.

## 4. Accounts

- You need a working email address or a Google / GitHub login. Keep your
  credentials and API keys secret; you are responsible for what happens under
  them. Rotate a key from **Settings → API keys** the moment you suspect a leak.
- One person per seat. Team seats on Studio and Enterprise are for named people
  in your organisation.
- You must be **16 or older**.
- We may suspend an account that breaks section 5, does not pay, or is used
  in a way that endangers the Service or other users. We tell you why unless
  the law or an active investigation prevents it.

## 5. Acceptable use

You agree **not** to:

- send reports from apps you do not own or are not authorised to instrument;
- use the Service to build a competing hosted bug-diagnosis product by
  bulk-extracting diagnoses, prompts, or fix output;
- probe, scan, or load-test the Service outside the rules in
  [.github/SECURITY.md](https://github.com/kensaurus/mushi-mushi/blob/master/.github/SECURITY.md#safe-harbor);
- upload malware, credentials that are not yours, or content that is illegal
  where you or we are;
- game usage limits, bounties, or the anti-abuse controls;
- resell or sublicense access to Mushi Mushi Cloud.

**Duty to inform your users.** The SDK can capture screenshots, console and
network log excerpts, the page URL, and, if you enable it, a voice recording
that is transcribed. **You** are the controller of that data and you must
tell your users, in your own privacy notice, that a bug report may include
these things, and obtain any consent your law requires before enabling voice
intake or passing end-user identifiers. Mushi Mushi acts as your processor under
the [Data Processing Addendum](/legal/dpa).

## 6. Your data and the license you give us

Everything you and your users send stays **yours**. You give us a
non-exclusive, worldwide license to store, copy, sanitise, transmit to the
sub-processors listed in the Privacy Policy, and process that data **only** to
provide the Service to you, to keep it secure, and to meet legal duties. We do
not train models on your reports or code, and we never use one customer's data
for another. If an owner or admin of your organization starts a fine-tune in
the console, your data trains a model used only for your project. When the job
ends, we ask OpenAI to delete the training file and delete our own copy of the
exported file, unless a legal hold on the project keeps it. When you delete data, or your
retention window passes, the license ends for that data and we delete it on the
schedule in the Privacy Policy.

Aggregate, de-identified usage figures (for example "reports processed this
month") may appear in our own public proof lines. They never identify you, your
users, or your app.

**Data Processing Addendum.** Where we process personal data for you, the
[Data Processing Addendum](/legal/dpa) (DPA) is part of these terms. You accept it
by accepting these terms; no signature is needed. If the DPA and these terms
conflict about that data, the DPA wins.

## 7. Free tier

The **Free** plan includes **three apps and 300 diagnoses per month**, one seat,
and 30-day report retention. At 300, the pipeline **stops** for the rest of the
calendar month: reports are still accepted and stored, but no new diagnoses
run until the counter resets or you upgrade. A project that uses its own
Anthropic or OpenAI key is not stopped. We do not silently bill overage
on Free. We may change Free limits with 30 days' notice on the pricing page.

## 8. Paid plans and billing

- Plans, prices, and limits are on the [pricing page](/pricing). Billing runs
  through **Stripe**; we never see your full card number.
- Plans bill **monthly** or **annually** in advance, in US dollars, plus any
  tax we must collect.
- **Overage** on monthly Builder and Studio plans is metered per diagnosis at the rate shown on
  the pricing page and capped by a **spend cap** ($50 on Builder, $200 on Studio
  by default, set per subscribed app). Annual plans have no overage.
  When the cap is reached the pipeline stops, like Free, until the next period
  or until you raise the cap in **Billing**. You get email alerts at 50 %,
  80 %, and 100 % of your included diagnoses.
- **Plan changes** made with **Change plan** (Builder ↔ Studio, monthly ↔
  annual), upgrades and downgrades alike, take effect immediately and are
  prorated: unused time is credited and the new plan is charged for the rest
  of the period. **Cancellations** take effect at the end of the current
  period; you keep the plan until then.
- **No refunds** for partial months or years except where the law requires
  one. If we terminate your paid plan under section 12 for a reason that is
  not your breach, we refund the unused portion.
- If a payment fails we retry for 14 days and email you. After that the
  project drops to Free limits until payment succeeds; your data is kept for
  the Free retention window.
- Enterprise terms, SLAs, and invoicing are set in a separate order form that
  wins over this section where they conflict.

## 9. AI output — read before you merge

Diagnoses, fix briefs, generated tests, and draft pull requests are produced
by large language models. **They can be wrong, incomplete, or unsafe.** You
agree that:

- you review every diagnosis and every fix before acting on it, and you are
  responsible for anything you merge or deploy;
- AI output is provided "as is" and is not advice of any kind (section 13 says what
  we owe you if we are at fault);
- prompt-injection defences reduce but do not remove the risk that a
  malicious report steers a model; keep the fix agent on draft PRs and human
  review, which is the default.

## 9a. What the AI is for, and what it must not be used for [#9a-what-the-ai-is-for]

Mushi Mushi's AI features have one purpose: helping people find, understand, test
and fix defects in their own software. They classify and summarise bug reports,
explain code, review and propose code changes, and draft release notes.

They are not designed or assessed for any use listed in Annex III of the EU AI Act
(Regulation (EU) 2024/1689), and you must not use them or their output for one. In
particular, do not use them:

- to recruit or select people;
- to decide on promotion, termination, pay or task allocation;
- to monitor or evaluate how employees, contractors or testers perform or behave,
  which includes ranking developers by review verdicts or report outcomes;
- as a safety component of critical infrastructure.

These AI systems are not to be changed into high-risk AI systems within the meaning
of Article 25(2) of the EU AI Act. What each feature does, and its limits:
[AI features and their limits](/security/ai-features).

## 10. Intellectual property

- **Your code is yours.** Connecting a repository or letting the fix agent
  open a draft PR grants us no rights beyond section 6.
- **Fix output is yours** to the extent we can grant it, with no attribution
  required. The same output may be produced for other users because models are
  not exclusive.
- **Mushi Mushi's marks** — the names "Mushi Mushi" and "Mushi Mushi Bounties", the
  logo, and the 虫々 mark — are ours. Open-source use of the code does not
  include the marks; the "Bug reports by Mushi Mushi" widget mark may be shown only
  as the SDK renders it.
- Feedback you send us may be used without obligation to you.

## 11. Third-party services

The Service depends on the providers listed in the
[Privacy Policy](/legal/privacy#5-sub-processors) and on integrations you
connect (GitHub, Slack, Linear, Jira, Sentry, and your model provider under
BYOK). Their terms govern your relationship with them. If you bring your own
model key, **you** pay that provider and are bound by its usage policies; we
are not responsible for their availability, pricing, or output.

## 12. Termination

- **You** can close your account any time yourself, under **Settings → General →
  Advanced → Close account**, which deletes it at once after you type your email; or by
  emailing kensaurus@gmail.com from the address on the account, and we close it within 5
  business days. Testers can delete their
  tester data themselves in their tester settings; the sign-in stays. Data is
  deleted on the schedule in the [DPA](/legal/dpa#10-return-and-deletion-art-283g)
  and the Privacy Policy; export it first.
- **We** can suspend or terminate for breach of section 5, non-payment after
  the retry window, a legal requirement, or if we shut the Service down. For a
  shutdown we give **90 days' notice** and an export path; the open-source
  server remains available so you can self-host.
- Sections 6 (for data still held), 9, 9a, 10, 13, 14, and 15 survive termination.

## 13. Warranties and liability

Nothing in these terms limits our liability for damage we cause intentionally or
through gross negligence (故意又は重大な過失), for death or personal injury, or for
anything else the law does not let us limit.

**If you use the Service as a consumer** (an individual not acting for a
business): where we cause you damage through
ordinary negligence only (軽過失の場合に限り), we pay for the direct and ordinary
damage, up to the amount you paid us in the 12 months before the claim, or US$100
if that is more. You keep every right consumer law gives you.

消費者（個人。ただし、事業として又は事業のためにご利用になる場合を除きます。）のお客様について: 当社の軽過失によりお客様に損害が生じた場合に限り、当社は、直接かつ通常の損害を、請求前12か月間にお客様が当社に支払った金額又は100米ドルのいずれか高い額を上限として賠償します。当社に故意又は重大な過失がある場合、この上限は適用されません。

**If you use the Service for a business:** except where we acted intentionally or
with gross negligence, the Service is provided "as is" and "as available"; we are
not liable for indirect or consequential damage, lost profits, lost data or the
cost of substitute services; and our total liability is limited to the amount you
paid us in the 12 months before the claim, or US$100 if you paid nothing.

Uptime commitments exist only on the [status page](/operating/status) and in
Enterprise contracts.

You will indemnify us against third-party claims caused by your breach of
section 5, including claims from your own users about data the SDK captured
without proper notice. If you are a consumer, this applies only where you were at
fault.

## 14. Governing law and disputes

These terms are governed by the **laws of Japan**. The **Tokyo District
Court (東京地方裁判所)** has exclusive jurisdiction as the court of first
instance for any dispute arising from or relating to these terms or the
Service. Before going to court, please raise the dispute with us by email
(kensaurus@gmail.com) so we can try to settle it in good faith. Consumers keep
any right the law gives them to bring claims in their home courts.

## 15. Mushi Mushi Bounties tester program [#15-mushi-bounties-tester-program]

If you join Bounties as a tester, this section also applies:

- **Points.** Accepted bug reports earn mushi-points at the rate the app's
  developer set. Points have no cash value until redeemed, cannot be
  transferred, and can be revoked for duplicate, fabricated, or automated
  reports. Developer decisions on acceptance are final; use the feedback to
  improve your next report.
- **No AI decides your points.** A report earns its triage points once it is
  classified, whatever our AI concludes about its category, severity or
  confidence. Acceptance, reputation and payouts are decided by people and
  fixed rules.
- **Where you live.** When you join, you tell us which country you live in, and
  you keep it up to date in Settings. People who live in the European Union or
  the European Economic Area cannot join Bounties for now, because we have not
  yet worked out how the new EU rules on platform work (Directive (EU)
  2024/2831) apply to it. If you move there, you can no longer join apps or
  send reports; the points you already have stay in your account.
- **Redemption.** 1,000 points redeem for US$10 in gift cards (delivered by
  Tremendous) or US$13 in Mushi Mushi plan credit. Redemption thresholds and
  catalogue are shown in your wallet.
- **KYC.** Once your gift-card redemptions reach **US$400 in a calendar
  year**, further redemptions are held until you complete a
  tax-identification form (W-9 or W-8BEN). Gift-card redemptions are capped
  at **US$599 per calendar year**. Plan credit is not subject to this gate.
- **Sanctions.** Bounties is not available in jurisdictions under US OFAC
  sanctions. We may cancel redemptions we cannot lawfully pay.
- **Testing rules.** Test only apps listed on the marketplace, stay within
  the app's stated scope, never access other users' data, and report
  security findings privately through the app's channel or
  [.github/SECURITY.md](https://github.com/kensaurus/mushi-mushi/blob/master/.github/SECURITY.md).

Full mechanics are on [How it works](https://kensaur.us/mushi-mushi/testers/how-it-works/).

## 16. Changes to these terms

We will post changes here and bump the version. For changes that materially
reduce your rights, raise prices, or change limits on a plan you pay for, we
email account holders at least **30 days** before they take effect. Continued
use after the effective date means the new terms apply. If you disagree, close
your account before that date and we refund any prepaid, unused annual period.

## 17. Contact

- **Operator:** Kensaurus 合同会社 (registered name: kensaurus合同会社)
- **Address:** 〒150-0043　東京都渋谷区道玄坂1丁目10番8号　渋谷道玄坂東急ビル2F-C, Japan
- **Responsible person (運営統括責任者):** 櫻元 賢次
- **Email:** [kensaurus@gmail.com](mailto:kensaurus@gmail.com), subject `[mushi-legal]`

The disclosure Japan's Act on Specified Commercial Transactions requires
(prices, renewal, cancellation, refunds) is on the
[特定商取引法に基づく表記](/legal/tokushoho) page.

Related: [Privacy Policy](/legal/privacy) · [Data Processing Addendum](/legal/dpa) · [特定商取引法に基づく表記](/legal/tokushoho) · [Pricing](/pricing) ·
[Security summary](/security) · [Commercial license](https://github.com/kensaurus/mushi-mushi/blob/master/docs/legal/COMMERCIAL-LICENSE.md)
