<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0168. One piece of ground, and the menu says where the work is

Status: Accepted 2026-12-27. The owner saw a clickable drawing of Home, Fixes and All apps and was asked whether to
build it on those pages "replacing the white-sheet look, the top strip and Kenji's notes there". The answer, in
writing: "go ahead and enhance thoroughly, together with the philosophical north star as your guiding point too.
everything should be intuitive to use. stop making cryptic user journey."
Date: 2026-12-27
Serves promise: N3 and N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0163](0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) (the white sheet, on three pages and in
the menu), ADR [0166](0166-the-menu-follows-a-bug-and-every-page-says-what-it-is-for.md) (the strip of steps, and the
note on three pages) and ADR [0167](0167-kenji-says-the-first-thing-to-do.md) (where the first task stands). It uses
the lock of ADR [0149](0149-the-look-changes-only-after-draw-compare-approve.md): a drawing, then the owner's yes.

## Context

The owner rated the console 5 out of 10: floating text, one colour, no motion, no alignment, no clear order of
information. In a newcomer test (an agent stands in for a person: 12 tasks, menu text and pictures only) today's
console and the drawing both scored 9 of 12. The drawing looked better and was not easier. The misses were in the
words and in what a person could do, so this record changes those too.

## Decision

1. **The menu is one dark column in every theme**, and it replaces the strip. It lists Home, All apps, the five steps
   (Catch, Fix, Check, Ship, Improve) and Settings. Under a closed step stand the names of its pages, and a number
   stands beside the name of the page it counts. The open step shows its pages.
2. **Home, Fixes and All apps begin with a picture of the ground.** Open bugs lie in a hole, bugs being fixed climb
   out, a live fix is a flag, a confirmed one is a tree. Each number stands under its place and opens those bugs.
   Live and Confirmed count 30 days, and open every live or confirmed bug. On Fixes the picture shows the one bug that
   is open. On All apps each app has its own hole.
3. **Only what was counted is drawn.** A failed read says so in words and draws nothing. A tree stands only for a fix
   somebody saw work. When one drawn thing stands for several, the picture says for how many.
4. **The first task and the page's one filled button stand on the ground**, from the same function as before
   (`homeLead`, `queueLead`, `appsLead`). These three pages have no note. The other pages keep theirs.
5. **Below the ground the work is on white and the context in a sage column beside it.**
6. **A live fix asks "does it work now?"** with two answers of the same weight, "It works now" and "It came back". The same question
   stands on a bug closed as fixed, beside the Bugs page's Live tab and on the bug's own page, where Home's "Tried one?
   Say if it works" leads. Before, they had "Reopen" or nothing. If the fix was not
   seen live, it says "Once the fix is live, try it in your app."
7. **Fixes says whether fixes are paused, and has the switch.** Before, it showed only while something was stopped.
8. **Words**: "shipped past a hold" is "went live without an OK" where nobody has read the fix, and plain "went live" for the total, "CI" is "code checks", and a button on All apps says
   what it opens.
9. **This app comes before other apps.** On a phone, Home also lists what waits in other apps. Those rows never take the
   headline while this app needs something.
10. **The picture enters once per page, until the tab is reloaded.** New numbers after that change in place. It stands still under
   reduced motion.

## Differences from the drawing

- "10 to read" is a row in the list, not a place on the ground: those fixes already stand as flags, and would count
  twice.
- Bugs on All apps are grey: the answer for all apps has no severities.
- After "It works now" there is no undo button. Setting the old status back would change the fix date and notify the
  reporter again, so a message says "Open the bug to change it", with a button to it.

## Tested

Four newcomer agents, a new one each time, did the same 12 tasks on pictures: where would you press first?

| Pages | Right first choice | Right and sure |
| --- | --- | --- |
| Before | 9 of 12 | 6 |
| The drawing | 9 of 12 | 5 |
| Built, first version | 10 of 12 | 7 |
| Built, later version | 11 of 12 | 10 |

The first version missed "I tried it and it works" and "change what you pay". Both are right in the later one, after the
live number got "Tried one? Say if it works" and the plan in the menu got the word "plan". The later one missed "stop the
robot for today": the newcomer looked in Settings. Home then got "Watch or pause fixes" under the bugs being fixed. That
line, and the last small changes after it, have not been tested again.

The runs are not exactly alike. Before the last run, "Tried one? Say if it works" was added to the key as a right answer,
because it was new, and one of the four pictures became the Live tab of Bugs. An agent stands in for a person here, and it
had this project's instructions loaded, so it was not fully new to the product. One run each. It is not user research.

## Added 2026-12-27, after a walk through nine apps

Live and Confirmed on Home also count the fixes of findings worked out from code. A goal leaves those out (ADR
[0143](0143-how-a-finding-is-known-is-apart-from-who-filed-it.md)) and still does. The lists these numbers open hold them, and one app said "1 live" over a list of 10. The
answer carries them as their own two counts, `from_code_live` and `from_code_confirmed`.

## What gets worse

- The sentence that said what each page is for left the menu. On these three pages it shows only while nothing has the
  headline; otherwise it is in the page's help (the question mark).
- An open step pushes the later steps down.
- The picture takes about a third of a laptop's first screen, and cannot be hidden.
- Security, sign-offs and the release moved to the side column. On a phone they come after the list.
- One more font (Piazzolla, headings on these pages) and one more small read on Fixes.

## Rejected

- **The ground on every page.** Most pages have no place on a bug's way, and the picture would be decoration.
- **A picture that a person can hide.** The first task and its button stand in it.
- **Movement that loops.** `docs/MOTION.md` forbids it in the frame, and it asks for attention all day.
