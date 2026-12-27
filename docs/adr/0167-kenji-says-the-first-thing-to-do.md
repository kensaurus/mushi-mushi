<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0167. Kenji says the first thing to do

Status: Accepted 2026-12-27. The owner approved in writing a drawing of Home, Fixes and All apps, with four clearer
names. The words in each sentence below are the lead agent's.
Date: 2026-12-27
Serves promise: N5 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0166](0166-the-menu-follows-a-bug-and-every-page-says-what-it-is-for.md) point 4 (on three pages the note
says what to do before what the page is) and ADR
[0163](0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) (on those pages the one dark button is in the note).
It uses the lock of ADR [0149](0149-the-look-changes-only-after-draw-compare-approve.md) as that ADR asks: a drawing, then the owner's yes.

## Context

ADR 0166 put a note on every page. On Home, Fixes and All apps it said "Something needs you. Start with the first one
below.", and the task itself stood under it, in smaller type. The first thing a person read was not the thing to do.

## Decision

1. **On Home, the Fixes queue and All apps the note leads with the task**, as a headline: "Start with the critical
   security finding nobody has started." Below it one line of facts, then in small type what the page is for.
2. **The button for that task is in the note, and it is the page's one dark button.** On Home the list starts with
   the second task. On Fixes and All apps the bug or the app keeps its row, and its button there is quiet or gone.
3. **One function per page decides the first task** (`lib/homeFirst.ts`, `lib/queueLead.ts`, `appsLead`). The note and
   the list both read it, so they cannot disagree.
4. **He speaks when everything the sentence rests on has answered.** Until then, and when a read failed, the note says
   what the page is for, as on every other page. "Nothing needs you right now." is said only when it was counted.
5. **He has no button when the task needs more than a link**: a decision with a form, or a prompt to copy. Those stay
   with the bug, where the evidence is.
6. **With the note put away, on a phone, and in setup, the first task and its button are in the list**, as they were.
7. **Four names say what they hold.** The tab "Signals" is "Guesses", the tab "Batch" is "Next to ship", the button
   "Confirm" on a finding of a screen is "Real problem", and "Re-analyze graph" is "Rebuild the code map". Addresses
   and API values do not change.

## What gets worse

- The note is taller on these three pages, about two rows. All apps gives one back: in a wide window its group
  buttons stand beside the tabs.
- A person who acts in the list has to look up for the first task.
- Home's list waits for its slowest count (security, held fixes), so that a late one does not change what Kenji said.

## Rejected

- **The headline on every page.** Most pages have no single first task, and an invented one would be noise.
- **A sentence written by a model.** It costs tokens on every visit, and it can be wrong about counts the page knows.
