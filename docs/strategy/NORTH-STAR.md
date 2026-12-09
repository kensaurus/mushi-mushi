# Product sentence and Phase-1 metric: the bug button for apps built with AI

> **Canonical source of truth:** [`docs/VISION.md`](../VISION.md) (the constitution).
> This file is the internal working notes layer: it carries the *shipped vs.
> target* honesty table and the Phase-1 GTM metric. When this file and
> `docs/VISION.md` disagree on identity, **`docs/VISION.md` wins** — update this file, not
> the other way around.

Public surfaces import copy from `@mushi-mushi/brand` and
[`docs/marketing/VOICE.md`](../marketing/VOICE.md). Those, in turn, compress the
product sentence below. ("North star" names the experience promise,
[ADR 0131](../adr/0131-the-experience-promise-and-seven-promises.md); this file keeps its
name so links hold.)

## One line

> **The bug button for apps built with AI. A user taps it; you get the cause
> in plain English with the file and line, and a fix prompt in your editor.
> Open source.**

## Category

**The bug button for apps built with AI** ([ADR 0075](../adr/0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md),
owner, 2026-11-30; it was "One place to improve AI-built apps" (ADR 0058),
before that "the bug mediator for AI-built apps", then "Bug fixing for AI-built
apps"). The product is the diagnosis; everything else is a Lab. Underneath,
still the layer that makes a problem *understandable*: between *something is
wrong* and *here's the fix ready to paste*.

Not error monitoring. Not observability. Not a "synthesis layer / integration
hub." Those signal ops burden to the vibe-coder buyer, or assume they already
run a monitoring stack. The word is **understandable**.

## Primary buyer

The solo / indie **vibe coder** who builds fast with AI and loses whole
afternoons when something breaks. Small teams/agencies are secondary. The
enterprise SRE is explicitly *not* who we lead with. See `docs/VISION.md` §1.4.

## Primary surface

**MCP-first** inside Cursor / Claude Code. Standalone SDK capture is the front
door for reports; MCP is the front door for comprehension. Standalone-first —
Sentry enrichment is the upgrade reveal, never the hero.

## What we are / are not

- Plain-English diagnosis + paste-ready fix prompt
- MCP-native: agent pulls the answer, human never context-switches
- Works standalone with no Sentry required (enrichment = upgrade reveal)
- Not a full observability platform
- Not an enterprise integration hub
- Not a testing-discipline lecture

## Shipped vs target (docs honesty)

| Capability | Status |
|------------|--------|
| MCP `get_fix_context` + `summarize_report_for_fix` | **Shipped** |
| No second LLM vendor key for MCP | **Shipped** |
| SDK + wizard (`npx mushi-mushi`) | **Shipped** |
| Optional draft PR via `dispatch_fix` | **Shipped** (opt-in) |
| Sub-10-second diagnosis SLA | **Target** |
| Dedicated fix-prompt generator tool | **Target** (prompt exists today) |
| Accountless / zero-signup install | **Target** |

## Phase-1 GTM metric

**North-star (2026-09-20): activated external projects per week** — a project
outside the founder's org receives its first SDK-originated report and the
owner sees the diagnosis. Measured by `company_funnel_weekly` → `/growth` in
the console, split by `signup_source`. Baseline on 2026-09-20: 0 (0 of 4
external projects ever). Plan: `docs/plan-gtm.md`; weekly rows:
`docs/marketing/scorecard.md`.

**Input metric: time-to-first-diagnosis after install** — target under
~2 minutes (top-quartile time-to-value is < 5 minutes; over 24 h collapses
activation) before scaling reach.
