<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0149. The console's look changes only after draw, compare, approve

Status: Accepted 2026-12-19 at the owner's request ("please /complete-everything and fix everything", on the
console review plan of 2026-12-18, whose §4 recommended this freeze).
Date: 2026-12-19
Serves promise: N5 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): respect body and habit)
Builds on: ADR [0147](0147-one-level-of-panel-and-text-in-three-steps.md), which was decided this way.

## Context

The console's look turned over twice in three weeks:

- ADR 0078 (2026-12-01) put every topic in a padded, shadowed card.
- ADR 0099 (2026-12-02) removed every box after the owner's "stop using rounded container and nested
  container everywhere".
- ADR 0147 (2026-12-18) brought back one level of panel.

Each change was right about the problem it fixed. But each one moved what a regular user had learned, which
the experience framework names as the `hab` breakdown, "moved what I knew"
(`docs/experience/breakdowns.md`). The console did to its own users what it tells builders not to do.

ADR 0147 was the first look change decided by a method rather than a single remark. The dev drew three
reference pages (Home, Bugs, Settings), and the owner compared them with the live pages and approved them.
The console review of 2026-12-18 called that the right method and asked whether to make it the rule.

Change aversion is real, but it does not prove a new design is worse (NN/g, "Users Hate Change"). So the
answer is not to freeze the look forever. It is to make each change deliberate, compared and approved once.

## Decision

1. **What counts as the look.** Any change to these needs the steps in 2:
   - the panel and page surfaces (ADR 0147 §1);
   - the type steps (§2);
   - the button kinds and their hues (ADR 0130);
   - the status vocabulary and its marks (ADR 0118, 0077);
   - the place of the top-level navigation (ADR 0148).
2. **Draw, compare, approve.** The change is drawn on at least three real pages, one of them Home. The
   owner compares the drawings with the live pages side by side and approves the change in writing.
   The ADR that records it quotes that approval.
3. **What does not count.** Bringing a page onto the current look is not a look change. Nor are a fix that
   follows an Accepted ADR, new content, or a new page built from the shared parts. None of these needs
   the steps in 2.
4. **No piecemeal drift.** A single reviewer's remark can start a drawing. It never changes the look by
   itself.

## Consequences

- A request such as "make the cards rounder" becomes a drawing first. The live console does not change
  until the owner has compared the drawing with the live pages.
- The 2026-12-18 review's remaining items (the bug report page, the pages not yet on panels, the trend
  lines, the words and colours) bring pages onto ADR 0147. They do not change it, so they ship without a
  drawing (decision 3).

## Rejected

- **Freeze the look for good.** Habits matter, but a wrong look should still be fixable. A deliberate
  change, approved once, costs less than a frozen mistake.
- **Let any accepted review change the look.** That is how 0078 and 0099 turned over within a day.
