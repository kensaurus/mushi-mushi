# Mushi Mushi — Vision & Positioning (the constitution)

> **This file is the source of truth for what Mushi *is*.** When the README hero,
> the landing page, the npm description, or the pricing page disagree with each
> other, they defer to this file. Nothing ships that contradicts Section 1. If
> Section 1 needs to change, it changes *here first*, deliberately — never by
> drift in a downstream surface.
>
> This is an excerpt (Sections 1 and 2.1) of the full *Mushi Mushi — Full Liftup
> Plan*. The anti-drift system that keeps the surfaces honest lives in
> [`scripts/check-positioning-consistency.mjs`](../scripts/check-positioning-consistency.mjs)
> and the pre-release checklist.

*Owner: Kensaurus 合同会社 · Last ratified: June 2026 · Category, product sentence and buyer amended 2026-11-30 by the owner ([ADR 0075](./adr/0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md), superseding [ADR 0058](./adr/0058-one-stop-platform-to-enhance-vibe-coded-apps.md))*

---

## 1. The immovable core — vision, mission, positioning

*This section is load-bearing. Memorize it. It is propagated (compressed) into
the README hero, the landing hero, the npm description, the pitch, and
`AGENTS.md` so even the coding agents stay on-message.*

### 1.1 Vision

**A world where shipping fast doesn't mean understanding slow.** AI lets one
person build what used to take ten. But when it breaks, or when people get
stuck and leave, that same person is alone with code they didn't really write.
Mushi Mushi exists to close that gap — to make *improving* an app as fast as
*creating* it.

### 1.2 Mission

**Turn "something is wrong with my app" into "here's exactly why, and here's the
fix" — for the bugs, for the journeys people take through the app, and for the
code itself — without the builder ever leaving their editor.**

### 1.3 The product sentence

> **The bug button for apps built with AI. A user taps it; you get the cause
> in plain English with the file and line, and a fix prompt in your editor.
> Open source.**

This is the one sentence (ADR 0075 §1). GitHub, npm, the landing page, the
console title, the docs home and every directory use it, or its short form
"The bug button for apps built with AI" where space is tight. No surface
contradicts it.

### 1.4 Who it is for (and who it is *not*)

| | |
|---|---|
| **Primary buyer** | The **solo builder** with an AI editor (Cursor, Claude Code), often called a vibe coder: builds fast with AI, ships to real users, then loses whole afternoons when something breaks because they don't fully grasp the generated code. |
| **Second** | The no-code builder on Lovable or Bolt: same pain, no terminal. They paste the fix prompt into the builder. |
| **The same buyer, later** | The solo builder who now runs several apps alone. Same person, same editor, same diagnosis. Never a separate hero. |
| **Later** | Small teams and agencies. Not before the first two are served (ADR 0075 §2). |
| **Explicitly NOT (for now)** | The enterprise SRE running Sentry + Datadog + Firebase who wants a fourth integration hub. We may serve them later via the Enterprise tier — but **we do not lead with them, market to them, or shape the README around them.** That audience pulled the product off its wedge once already. |

### 1.5 The category we own

**The bug button for apps built with AI.** (ADR 0075, the owner, 2026-11-30.
It was "One place to improve AI-built apps", ADR 0058; "Bug fixing for AI-built
apps", ADR 0056; and "the bug mediator for AI-built apps", ADR 0004. "Mediator"
still names how it works inside, below, but never leads a public surface.)

The product is the diagnosis. A person taps the button (or a Sentry alert, a
Slack thread or a failing check feeds the same queue), and each bug comes out
as the cause in plain English, with the file and line, and a fix prompt for
the editor or agent the builder already uses (MCP, CLI, skills). The free site
check is a way in, labelled as one. Everything else (the code map, checks and
audits, journeys, tester rewards, voice) is a Lab, off by default per project
(ADR 0075 §3), and never leads a public surface.

Not "error monitoring" (that's Sentry's word, and it sounds like ops work). Not
"observability" (enterprise-coded, config-heavy, allergy trigger). Not a "QA
platform" either: the button ends in a fix, never a dashboard.

The mediator sits *between* your users, your monitoring, your tracker, your
chat, and your coding agents: one queue, one audit trail, one diagnosis per
bug, with the fix dispatched from wherever you already are. Underneath, we are
still the layer that makes a problem *understandable* — the mediator is where
that layer lives. That is the word: **understandable.**

**The recipe.** Mushi keeps each app's recipe — its schema, design tokens,
routes, gates, CI, deploy targets and which env vars exist — so a diagnosis
can point at what changed, and a fix lands as a reviewed PR that respects the
app's own system. For someone running several apps, the recipes roll up into
one portfolio that shows what the apps share and where they disagree. The
recipe is optional context: every part of it is a "connect when you want"
on-ramp, never a prerequisite.

### 1.6 The wedge against Sentry — exact, current, defensible

Sentry owns "errors your code throws." We do not fight there. We sit where
Sentry is weak for *our* buyer:

- Sentry's free tier caps at **5,000 errors/month**; bill-shock above it is the
  #1 complaint.
- Sentry's AI root-cause (Seer) is a paid add-on to the Team, Business or
  Enterprise plan at **$40 per active contributor per month**, on top of the
  plan (Team is $26/mo), and it is not available in self-hosted Sentry
  (sentry.io/pricing, checked 2026-09-21).
- Sentry's whole shape is team-and-ops. It assumes you can read the trace.

**Mushi's wedge:** plain-English diagnosis + a ready-to-apply fix, editor-native,
that works **standalone with no Sentry required** — and becomes strictly better
when Sentry (or Crashlytics, Rollbar, Bugsnag) feeds it. The canonical answer to
"why Mushi and not just Sentry?" — used verbatim wherever the question comes up:

> **Sentry is built around what the code threw, with a User Feedback widget and
> replay alongside. Mushi starts from what the user reported, ingests Sentry's
> errors too, explains each one in plain English, and hands your agent a fix
> prompt to start from. One queue, with or without Sentry.**

Sentry error alerts route straight into the queue (`/v1/webhooks/sentry`), a
Mushi fix resolves the linked Sentry issue, and a Sentry-side resolve closes the
linked report. Instead-of or alongside is the customer's call — both are
first-class, and no other page gets to answer the question differently.

### 1.7 The three things we will not do

1. **We will not require a monitoring stack to get value.** Standalone-first,
   always. Every inbound integration is an optional on-ramp into the same
   queue, never a prerequisite. If the README ever again assumes the reader
   runs Sentry+Datadog+Firebase before Mushi is useful, it has drifted.
2. **We will not make you rip anything out.** Sentry, Crashlytics, Linear,
   Jira, Slack, your coding agents — they all stay. Mushi mediates between
   them: bugs flow in from any of them, fixes and resolutions flow back out.
   An integration pitch that reads as a migration demand has drifted.
3. **We will not let the surfaces diverge.** Tagline, vision sentence, and buyer
   are identical across npm, repo, and landing — enforced by the pre-release
   consistency checklist.

### 1.8 How we build: the experience promise (the north star)

> **Never take the user's flow away from their intent. When it happens, make it
> visible and recoverable.**

§1.3, the product sentence, says what we build; the experience promise is the
north star, the test for how every page, check, worker and message is
built. "North star" means this promise only ([ADR 0131](./adr/0131-the-experience-promise-and-seven-promises.md)). It
holds for the apps we diagnose and for Mushi itself. Seven promises (intent first,
keep the time span, useful seams and a way back, displays that agree with reality,
body and habit, visible and undoable AI with people keeping their judgement, user
report joined to system evidence) are traced to rules, checks and metrics in
[`docs/experience/promise-map.md`](./experience/promise-map.md). The framework
lives in [`docs/experience/`](./experience/README.md); the public versions are
[The experience promise](https://kensaur.us/mushi-mushi/docs/concepts/experience-promise),
[How an experience broke](https://kensaur.us/mushi-mushi/docs/concepts/how-it-broke)
and [Evidence, not confidence](https://kensaur.us/mushi-mushi/docs/concepts/evidence-not-confidence).

---

## 2.1 The three buckets

Everything Mushi has built sorts into three buckets. The **buckets** — not the
feature list — drive each surface. Bucket A (the diagnosis) still opens every
page; Bucket C is no longer quarantined plumbing — it is presented as the
mediator's on-ramps and off-ramps: how bugs get *into* the queue and how fixes
get *out*. What stays banned is leading with enterprise plumbing (SSO, region
routing, Helm) — that remains operator-page material.

The landing page and the README's first screen lead with the one sentence
(ADR 0075, owner 2026-11-30; it replaced the three pillars of ADR 0058). The
free Production Check stays a way in, labelled as one (ADR 0056). Each feature
is named with what it needs — nothing, an account you already have, a paid key
such as Firecrawl, or your own computer running the worker — and only what
works free with no key of your own is promised as free. Buckets B
and C live on docs pages one click away. The operator cockpit
(release trains, workers, credits, CI cost) stays behind the operator account
and never appears on the public path.

| Bucket | What's in it | Where it appears |
|---|---|---|
| **A. The Wedge** (lead with this) | The three pillars (ADR 0058): a bug, a journey where people get stuck, or a code problem → plain-English diagnosis → ready-to-apply fix → editor-native (MCP) → optional draft PR. Standalone, no Sentry. | README hero, landing hero, npm first paragraph, the GIF, the 60-second quickstart |
| **B. The Depth** (earns trust, shown second) | Multi-framework SDKs, dedup via knowledge graph, the app recipe (schema, tokens, routes, gates, CI, deploy, env presence) and its drift, "where it stops" honesty table, self-host, BYOK, Sentry enrichment. | README mid-body, landing second screen, `docs/` |
| **C. The Mediator Fabric** (the on-ramps and off-ramps — shown as "works with everything you already run") | Sentry error ingest + 11 adapters, 13 plugins, Slack act-from-channel, Linear agent sessions, A2A/AG-UI, coding-agent dispatch. Enterprise plumbing (SSO/audit/retention/region, Helm) stays operator-only. | Docs pages linked from the landing's "More" line (`/plugins`, `/compare/sentry-vs-mushi`) + README integrations strip; not a landing section (ADR 0052); enterprise plumbing in `docs/operators/`. |

### The naming of the wedge feature

The magic moment has a single proper noun so people can refer to it: **"the
diagnosis."** A bug comes in; Mushi produces *a diagnosis* — plain-English root
cause + the fix. This is the unit we meter for quota, the word in the GIF
caption, and the verb in the docs ("Mushi diagnosed it"). One word, everywhere.

### 2.2 Cloud pricing canon (November 2026)

These numbers are the source of truth for docs, billing UI, and quota gates. If a
surface shows different limits, it has drifted.

| Plan | Base | Apps | Included diagnoses / mo | Hard stop or overage |
| --- | --- | --- | --- | --- |
| **Free** | $0 | 3 | 300 | **Hard stop** — no overage, no card; no cap with your own AI key |
| **Builder** | $29 ($290/yr) | 3 | 1,000 | Overage $0.03/diagnosis, default **$50** spend cap |
| **Studio** | $79 ($790/yr) | 10 | 3,000 | Overage $0.03/diagnosis, default **$200** spend cap |
| **Enterprise** | from $499 | Unlimited | As agreed | SSO, self-host support |
| **Self-host** | $0 | Unlimited | Unlimited | BYOK — your LLM costs only |

Apps watched is the headline limit; diagnoses are the one meter (plan ids in the
database stay `free_cloud`, `indie`, `pro`). See `docs/plan-pricing.md`.

A **diagnosis** = one completed Stage-2 classification. See
[`apps/docs/content/pricing.mdx`](../apps/docs/content/pricing.mdx) for the full
estimator and FAQ.

---

## The "is this drift?" test for any new feature

Before building or featuring anything, ask: **"Does this help a solo vibe-coder
find and fix what is wrong with their app — a bug, a journey where people get
stuck, or a code problem — faster, without leaving their editor?"**

- **Yes →** it's Bucket A or B. Can lead.
  A hole found before a user hits it is a bug fixed in zero minutes: a check
  that prevents or explains a bug in at least one app passes. Cost and CI
  minutes on their own still do not.
- **No, but operators need it →** Bucket C. Build it if you want, but it goes in
  `docs/operators/`, never the hero.
- **It only matters to enterprise buyers →** Enterprise tier, gated, never the
  front door.

If a feature can't answer "yes" and you're tempted to put it in the hero anyway
— that's the drift starting. Stop.
