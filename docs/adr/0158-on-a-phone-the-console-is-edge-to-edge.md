<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0158. On a phone the console is edge to edge, with one header line

Status: Accepted 2026-12-24 (owner, after the built before-and-after pictures: "is good please proceed and
release too. fix all pages too!"). That is the approval ADR
[0149](0149-the-look-changes-only-after-draw-compare-approve.md) §2 asks for. The pictures showed a phone held
upright. Three parts came after them, on the lead agent's order or in carrying it out, and the owner has not seen them:
the same frame held sideways (1), the main button as the first line (5) and the report button moving above the
foot bar (6).
Date: 2026-12-24
Amends, on phones only: ADR [0147](0147-one-level-of-panel-and-text-in-three-steps.md) §1 and ADR
[0153](0153-bugs-fill-the-window.md) §3. Wider windows keep both as they are.
Serves promise: N5 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): respect body and habit)

## Context

The owner, 2026-12-24, about Mushi Mushi on a phone: "you could make it more immersive? still have margin and
wasted space". Each page drew its sections as cards with a margin, a border and round corners, so words
started well inside a 390 px screen, and the header, the title and the views took several lines before the
first content. A phone held sideways got the desktop frame, with a sidebar and a header that took more than
half of its height.

## Decision

1. **What a phone is.** Narrower than 640 px, or at most 480 px high and narrower than 1024 px: a phone held
   sideways has the same frame. `PHONE_QUERY` in `apps/admin/src/lib/phone.ts` and the Tailwind variant
   `phone:` say it in the same words. What depends on width alone keeps `max-sm:`.
2. **Sections touch the edges.** No side margin, border or corner. Words and marks start 16 px from the edge,
   once. Between sections is a hairline or a grey band of 8 px. The shared section styles do this; a page
   brings no numbers of its own.
3. **One header line of 48 px**: menu, title, app picture, search, "…". What a page's header held stays behind
   "…", with a dot when something in there needs a look and is said nowhere on the screen.
4. **Views directly under it, 44 px**, only where a page has views. While reading, the header slides away and
   the views stay. With reduced motion it goes and comes back without moving.
5. **The page's main button is the first line of the content**, with its full words, not behind "…"
   (`PhoneLead`). On Bugs, "Report" and "Import" may stay behind "…".
6. **An open bug, fix or group is a screen of its own**, with its way back in the header line and its next step
   in a bar at the foot. The report button moves above that bar by itself.
7. **Rows.** The whole row is the target and its arrow has no box. A second action keeps its button. Every
   target is at least 44 px; the (i) beside a label may be 24 px.
8. **The screen's own shape.** `viewport-fit=cover`, safe areas on all four sides, `dvh`, and the installed app
   turns with the phone.
9. **Nothing is lost.** Text sizes and contrast (6:1) stay as they are, and no page scrolls sideways at 360 or
   320 px. Tables, code, charts and a strip of steps or tabs may scroll in their own frame.

## What changes in the rules, and why

- **ADR 0147 §1, "a white panel on a grey page: a 1 px edge, 6 px corners".** On a phone the screen's edge is
  the panel's edge. A second line beside it only costs width.
- **ADR 0153 §3, "One line on top".** On a phone the title, the search and "…" are that line, and the views are
  a line of their own. Bugs, severities and all, keeps one line on wide screens.

## How it is kept

`scripts/check-page-layout.mjs`, rule C13, measures the pages it covers at 390 and at 360 px: words and marks
at 16 px, sections edge to edge, content at most 58 px down, or 102 px with views. It proves itself first on
small pages with one fault each. A box that has to stay carries `data-keep-frame`. A page that has to stay out
of the frame is named in `PHONE_KNOWN` with its reason; the list is empty.

## Consequences

- On 2026-12-24 all 54 console pages were measured with made-up data and touch on, at 390, 360 and 320 px and
  at 844 × 390. C13 itself covers only the pages that have a committed fixture, and two widths.
- At 844 × 390 with the header away, views and foot bar take 88 of 390 px on Bugs.
- Held sideways the report button keeps its larger form and lies over the end of a row until you scroll. It fades
  while you do.
- Not tested: a real iPhone, and safe areas on a screen with a notch.

## Rejected

- **A tab bar at the foot.** It takes height on every page for places the menu already has, and it would stand
  where the next step and the report button are.
- **Smaller text to fit more.** The space came from margins and lines, so the text did not have to shrink.
- **The desktop frame for a phone held sideways.** Its sidebar and header leave less than half the height.
- **Numbers per page.** One page would drift from the next.
