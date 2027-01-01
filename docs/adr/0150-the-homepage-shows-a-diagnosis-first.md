<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0150. The homepage shows a diagnosis right after the hero

Status: Accepted 2026-12-20 (owner: "yes please proceed for me", on the question "lead with a real diagnosis?")
Date: 2026-12-20. Amended the same day (§2, the install box) and on 2027-01-01 (§2, the action while the free check is off; §3, which diagnosis)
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
2. **The hero keeps one action**, the free check, and no links. The install box, its second action since ADR 0056,
   moves below the diagnosis card (owner 2026-12-20: "proceed", on the question "move the 'add the report button'
   box below the diagnosis?"). The order is hero, diagnosis, install box, how it works.
3. **The card keeps its label.** It shows a real answer from the model to a report the team wrote, and says both.
   On the Japanese page the report and the answer stay in English, as written.

**Note of 2027-01-01 on §2 (Accepted by Kenji 2027-01-01).** The free check had no working key, so the first button a
visitor pressed answered "switched off right now". The hero still has one action. While the check is off it is **"Add
the report button to your app"**, which goes to the install box on the same page, and the check is not offered anywhere:
not in the menu, the pages, the README or the npm page. The menu button reads "Get started" and opens the setup guide.

- The site asks the server (`GET /v1/public/production-check`: one yes or no). Only a clear yes brings the check back,
  by itself: a no, an error or three seconds of silence keep it hidden.
- The yes means that the check's key resolves and that our own account did not stop the newest check of the last day.
- `/check` opened directly says the check is paused and leads to the setup. Links to old reports still open.
- The README and the npm page cannot ask, so they leave the check out until somebody puts it back.
- The block in the hero keeps one height for both actions, so nothing moves when the answer comes.

**Note of 2027-01-01 on §3 (Accepted by Kenji 2027-01-01).** The model's answer on the card was in programmers' words
("resolves", "stale", "gated on"), and it is the first text a visitor reads. The card now shows the sample of
`/demo/diagnosis`, a Pay now button that does nothing on a phone, cut to what was written, what is wrong in plain
words, and how the fix arrives. Both places read `data/sample-report.json`. The card says that we wrote both halves. The
Japanese card adds our own translation of the cause. The model's answer moves to `/demo/diagnosis`, under the sample.
This takes back the reason given below against the sample: an answer nobody can read shows less than a sample we label.

**Note of 2027-01-01 on one idea per screen (Accepted by Kenji 2027-01-01).** A newcomer read two products on the first
screen, code in a step that promised none, and a sample whose label a phone did not show. So, in both languages:

- **Hero:** the subline is the brand ladder's `micro` line with "likely", and two facts stay, the price first.
- **Sample card:** the line that says it is a sample comes first. Then the report, the plain answer and the text to
  paste. The full text and the technical part open on a tap.
- **Install box:** one step is open at a time, with "Next". For Lovable and Bolt no code shows before a tap, and the
  example line has no Copy button, because it cannot work. The message asks for "every page", not for `index.html`:
  Lovable's new projects have been built on TanStack Start since May 2026.
- **The visit question** waits until the sample and the install box are above it, so it never covers what a button led
  to. Somebody who leaves before that is not asked, and counts only in the count that needs no consent.
- **One name for one thing:** every link to the sign-up starts with "Sign up free". The menu button to `/quickstart` is
  "Setup guide" (it was "Get started").

## Consequences

- With the install box still in the hero, the diagnosis started 3.0 screens down on a phone and 1.6 on a desktop. The
  box is about 1,000 px tall on a phone, which is why it moved.
- Measured with the box below the card: the diagnosis starts 1.3 screens down on a phone and 0.9 on a desktop (1.5 and
  1.0 in Japanese).
- The install box starts below the diagnosis, about one card lower than before. `/#install` still opens it, and its
  analytics location keeps the name `hero-install`, so the sign-up funnel has one history.
- "How it works" moves down by the height of the card, to 4.9 screens on a phone.

## Rejected

- **A real person's report.** `/proof` promises that report text is never shown, and few fixes so far began with
  a report from a person.
- **The bug in the walkthrough video (PR #689).** The bug and the fix are real, but the report is a technical note
  by the team, not someone tapping the button. ADR 0052 says a team-written report must not borrow the
  credibility of a live one.
- **The sample diagnosis (`/demo/diagnosis`).** The team wrote the answer too. It stays one link away.
