<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0169. A bug looks the same everywhere: a severity's fill, a small picture and one word

Status: Accepted 2026-12-28. The owner saw a drawing of the Bugs list, a bug's page, Home and Fixes and was asked: "Do
you want me to build this new look into the Mushi console for the Bugs list, bug page, Home and Fixes, or change
something in the drawing first?" The answer was `/complete-everything`. Dark and high contrast were not in the drawing.
Date: 2026-12-28
Serves promise: N3 and N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0163](0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) §4, §5 and §7, ADR
[0168](0168-one-piece-of-ground.md) §2, §4 and §5, ADR [0118](0118-one-status-vocabulary-and-a-comprehension-guard.md) §1,
ADR [0077](0077-labels-are-a-dot-and-a-word-not-a-tinted-box.md) §1 and ADR
[0147](0147-one-level-of-panel-and-text-in-three-steps.md) §2 and §5. It uses the lock of ADR
[0149](0149-the-look-changes-only-after-draw-compare-approve.md): a drawing, then the owner's yes.

## Context

On these four pages nearly every word was one size and one grey. A severity was a dot of 8 px, a state was a word, and
the same bug could read "Likely cause" in the list and "Not checked" when opened. "Likely cause" also stood on bugs
whose cause nobody had read.

## Decision

1. **One severity palette** (`lib/severityTraffic.ts`, tokens `--color-sev-*`). In a list the fill covers the row's left
   edge and holds the shape and the word. Counts, bars and drawn bugs use the same fill. The word on a fill is at least
   6:1 in light, dark and high contrast. Stripes with a "?" say that nobody has checked it.
2. **One function gives a bug its picture and its word** (`lib/bugLook.ts`): No cause yet, Weak clue, Likely cause, From
   a check, Your call, Being fixed, Fix failed, Fix to review, Merged, Live, Confirmed, Closed. The list, the open bug,
   its page and Fixes all ask it.
3. **A cause is claimed only when something named it.** "Likely cause" needs the second read. A library update, a
   security check and a finding of a code audit say "From a check": they name their own cause. "No cause yet" is for a
   bug nobody has looked into. "Live" needs a fix that shipped; without one the bug says "Closed".
4. **Age is a number and four steps** that fill and darken: today, this week, this month, longer.
5. **The open bug answers in one order**: Tried, Should, Got; how sure it happens; why it breaks; what now. "How sure" is a
   row of steps, four for a report and three for a finding read in the code. As many are filled as the word has reached:
   none for "Guess", one for "One sign", all four for "Confirmed live". "What now" has the one filled button.
6. **Ink is your move, blue is being fixed, green has shipped.** On Fixes these are the grounds of the three headings, and
   each has a picture, a number and words.
7. **Home**: a filled cell before each task holds what was counted, or a sign when nothing was. Each health light is a
   filled cell. The week is a number and two bars, this week and last, on one scale.
8. **Headings, big numbers and answers are in Piazzolla** (`--font-ground`, `.ground-title`, `.ground-figure`,
   `.ground-word`); every other word stays in Inter, and code alone is monospace. The space in our copy of the font was
   too narrow to part two words, so that glyph is wider; the change is noted beside the licence.
9. **Every picture is hidden from screen readers, and what it counts stands beside it in words.** A picture enters once
   and stops; with reduced motion it stands still.

## What it changes in earlier records

- **0163 §4, amber means only "look here".** Orange and yellow are now also the fills of High and Medium, always with a
  shape and a word. For everything that is not a severity, amber still means "look here".
- **0163 §5, a bug's way as a line.** The large drawing stays on the open bug, on the ground of 0168. In a row the small
  picture of its place takes over from the line.
- **0163 §7, copying the prompt and "Fix it" both visible.** They stay where both can be done. Where a fix cannot start
  because the bug names no code, "Check the evidence" is the filled button instead, and "Dismiss" stands beside it, in the
  side panel and on the bug's page. The line says "dismiss it" only to a person who has that button. No main button shows
  before the bug is read.
- **0168 §2 and §4, the picture on Fixes.** It stands over the open bug beside the list. The picture above the list, where
  the list has the page to itself, is gone: a phone starts with the bugs that need you.
- **0168 §5, white for the work, sage beside it.** This now holds on the open bug too, where "What now" is sage.
- **0118 §1, four status words, and 0077 §1, a state is a dot and a word.** Both hold for checks, health and settings. A
  bug's place has the words above, a picture in place of the dot, and its severity has a fill.
- **0147 §2 and §5.** Lead numbers on these pages are in Piazzolla. The week's columns per day are gone: two bars answer
  "more or less than last week", which is what the card asks.

## What stays as decided

- **0139 §3: the Live tab means "closed as fixed, not confirmed".** On 2026-12-28 glot.it's tab held 557 bugs; 258 had a
  shipped fix and 299 had none. So 299 rows say "Closed" under a tab named "Live". The tab keeps its name and its count,
  and says its meaning in one visible line, since a phone has no hover.
- Rows are 39 to 40 px (0147), and the list fills the window (0153). Measured at 1440 x 900: 18 bugs on Bugs, 17 on the
  Live tab, 16 and part of the next on Fixes.
- One filled button in a view, in ink (0163 §3). A number that could not be read is never 0 (0163 §9).

## Numbers that looked like one story

Home said "34 live" and Fixes "39 shipped", both for 30 days; Home said "5 fixes are stuck" and Fixes "3 need you". Each
pair counts different things, so the words now say so in place:

- Of 43 bugs with a fix shipped in 30 days, 34 were live and not confirmed, 4 confirmed, and 5 had come back. Fixes counts
  the confirmed ones and one whose newer fix holds. It says "merged or live in 30 days", because "shipped" was read as
  "users have it" beside a row that said "Merged". Home says "live in 30 days, not confirmed yet" and "confirmed, in
  the last 30 days". Bugs counts the confirmed ones of all time.
- Home's "live" follows the Live tab, so a merged fix whose deploy nobody saw is in it too. On 2026-12-28 glot.it had none.
- Of the 5 that were stuck, 3 had no fix. Home says "5 are stuck: 3 without a fix, 2 with a fix that waits".

## Differences from the drawing

- Critical has dark stripes in light, so the white word stays readable. Low is duller in dark.
- "From a check" has a picture of its own, and an audit finding says "The audit says where".
- Tried, Should and Got stand under each other in the side panel: three columns would hold 22 letters a line.
- The two heading lines of the list, the "…" menu's narrow column and the line "Fixes are not paused" stay. That line says
  who can pause them to a person who may not.
- "Start a fix" in the triage row of the bug's page is gone while "Fix it" stands in "What now". Both open the same
  question: the repo and the branch, who pays, a note for the agent. The choice of repo stays in the triage row, and so
  does "Start a fix anyway" where Mushi Mushi does not offer a fix.
- "How it broke" is a plain line in the panel and is not on the phone's cards.
- "Every detail" and "Open the full report" are still there: the drawing had no way to the rest.
- The button says "Dismiss", as elsewhere, not "Not a bug".
- On a phone the steps under the picture share one line and have no dates.
- "What now" stands in its place on the wide bug page and does not follow the page.
- A story that says nothing new is not told. A summary that was cut off gives way to the whole text. A bug closed without
  proof stands on level ground.
- Fixes shows every shipped bug beside the open one, and "Proposed fix" is open from the start.
- Home's health lights have five looks (good, look here, broken, running, not known), not three. "Watch them on Fixes" and
  every section below the week stay. On a phone the links on the picture are 44 px high.

## Rejected

- **Renaming the Live tab.** 0139 §3 decided it, and the server cannot tell merged from deployed there.
- **A second palette for the new look.** Two yellows for "medium" is how a colour stops meaning anything.
- **Stripes on every finding from code.** Only a bug the server calls unchecked has them.

## Newcomer test, 2026-12-28

Four fresh AI agents stood in for newcomers, two on the live pages and two on these, with the same 12 tasks. This is not
user research. All 12 were right in every run; the two runs on the live pages were sure of 8 and 8, the two on these of 8
and 9. "Which bugs wait for a person" went from a guess to sure. Five faults they found are fixed in the text above.

Misreads we know of and left:

- The "?" beside "How sure it happens" and the stripes on a severity are guessed right, but nothing on the page explains them.
- Supervision on Fixes counts every fix that shipped in 30 days (45), its heading the bugs whose fix still holds (40).

## Not measured

No person who is new to the console has used these pages. The pictures were looked at on live data in light and dark, on a
computer and at 390 px, and Home in high contrast.
