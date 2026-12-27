<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0166. The menu follows a bug's way, and every page says what it is for

Status: Accepted 2026-12-26 by the owner, after seeing the drawing on Home, Bugs, Fixes and other real pages: "this is
much better - i think we could do better than this - but please proceed with the enhancement and better explanation and
visualizeion." The names, the order inside a step and point 6 were decided by the lead agent and were in the drawing.
Date: 2026-12-26
Serves promise: N5 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0148](0148-the-sidebar-follows-the-job.md) (which pages are the top level, and the groups under them;
its rule that one field, `navGroup`, places a page stands); ADR
[0163](0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) point 2 (text about a page is behind "?") and
point 6 (nothing about a page costs rows); the page names in ADR
[0131](0131-the-experience-promise-and-seven-promises.md). The status words of ADR 0118 and 0131 stand.

## Context

The owner said it on 2026-12-26: "mushi-mushi lacks helpful user journey", "user wont click it because they dont know
what it is", "steps are not logical, pages are not arranged logically too", "tabs could be more visual - to show user
what each steps does in the entire developement flow". The menu had eight rows named after parts of Mushi Mushi
(Signals, Promises, Health). A page's explanation was behind a "?" that a person has to suspect first.

## Decision

1. **Five steps, in the order a bug goes: Catch, Fix, Check, Ship, Improve.** They are a strip across the top of every
   page, each with what it gets you. Home draws them in full with the line that joins them; other pages show one slim
   row. The step you are in is marked.
2. **The menu beside the page lists the pages of that step only**, each with a short sentence. Home and Settings are
   places too, and are not steps. The Operator section stays below, for operators.
3. **A page is named after what a person gets from it**, in words a person who has never seen Mushi Mushi can guess.
   The old name still finds the page in the search, and addresses do not change.
4. **Kenji's note is on top of every page of the menu**: what it is, when to come here, and how things stand right now.
   "Right now" is the line the page itself publishes. While that loads, or when it failed, the note leaves it out.
5. **The note can be put away per page**, and "Explain this page" beside the name brings it back.
6. **The strip and the note cost height.** That is the price for a page that explains itself. A person who knows the
   page hides the note and gets the rows back; focus mode hides the strip.
7. **A step says what waits in it only when it was counted.** An unknown count says nothing, never "all clear".
8. **A phone has no strip.** Its menu lists the same places, with the one you are in open. The note's words stand there and behind
   "…", not over the page: a phone's first screen belongs to the content (ADR 0158).
9. **A button that starts a job answers in place.** At once: it runs. Then how it ended, in the server's words. After a
   set time without a result: no answer came, and where to look. It never says "failed" when nobody reported that. The
   owner, 2026-12-26: "everything should have immedaite feedback for user so they know if its working or not".
   (`useFollowRun`, `RunLine`.)

## What gets worse

- Going from a page of one step to a page of another is two presses where a folded list was one or two.
- Long names ("Same bug, many reports") take two lines in a narrow menu.
- Somebody who learned the old names has to look once. The search answers to both.

## Rejected

- **A tour over the page.** ADR 0069 rejects it: it stands in front of the work and is gone when it is needed.
- **Better words behind the "?".** The people who need them are the ones who never press it.
- **An advice line written by a model.** It costs tokens on every visit, and it can be wrong about counts the page
  already knows.
- **A button per app for every feature.** The owner has many apps and cannot press one by one; a daily look is on for an
  app or it is off.
