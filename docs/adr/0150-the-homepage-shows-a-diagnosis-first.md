<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0150. The homepage shows a diagnosis right after the hero

Status: Accepted 2026-12-20 (owner: "yes please proceed for me", on the question "lead with a real diagnosis?")
Date: 2026-12-20
Serves promise: N1 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): intent first)
Amends: the section order in ADR [0052](0052-public-surface-leads-with-one-job.md) and
[0056](0056-lead-with-what-breaks-in-the-live-app.md) (how it works came second).
Builds on: ADR [0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md): the product is the diagnosis.

## Context

An outside audit of v1.49.0 said a visitor has to scroll far before seeing the thing Mushi Mushi sells, a
plain-English diagnosis. Measured on 2026-12-20, the homepage showed none: only a link to a sample, under
"How it works", which itself began 2.9 screens down on a phone (393 x 659) and 1.5 on a desktop (1440 x 900).

## Decision

1. **The diagnosis card comes directly after the hero**, on the English and the Japanese page. "How it works"
   follows it.
2. **The hero does not change.** It keeps its two actions and no links, so the card sits outside it.
3. **The card keeps its label.** It shows a real answer from the model to a report the team wrote, and says both.
   On the Japanese page the report and the answer stay in English, as written.

## Consequences

- The diagnosis starts 3.0 screens down on a phone and 1.6 on a desktop (3.1 and 1.6 in Japanese). The hero's
  install box, about 1,000 px tall on a phone, is what still sits above it. Moving that box is a separate decision
  for the owner, because ADR 0056 put it in the hero.
- "How it works" moves down by the height of the card, to 5.0 screens on a phone.

## Rejected

- **A real person's report.** `/proof` promises that report text is never shown, and few fixes so far began with
  a report from a person.
- **The bug in the walkthrough video (PR #689).** The bug and the fix are real, but the report is a technical note
  by the team, not someone tapping the button. ADR 0052 says a team-written report must not borrow the
  credibility of a live one.
- **The sample diagnosis (`/demo/diagnosis`).** The team wrote the answer too. It stays one link away.
