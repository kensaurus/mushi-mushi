<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0163. One white sheet, one dark button, and a bug's way as a drawing

Status: Accepted 2026-12-25 by the owner, after seeing drawn Home, bug and CI pages: "this uiux is so much better
and graphical - i think you should implement and apply to all other pages and release plesae." Points 3, 6 and 7 were
decided by the lead agent and were visible in the drawing the owner approved.
Date: 2026-12-25
Serves promise: N5 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0147](0147-one-level-of-panel-and-text-in-three-steps.md) decision 1 (a section is a white panel on a grey
page) and decision 7 (which "Fix it" is black and which is red); ADR
[0099](0099-the-console-is-flat-ruled-and-dense.md) where 0147 had changed it: on a wide screen a section is a heading
on a rule again; ADR [0130](0130-a-button-shows-what-kind-of-action-it-is.md) decision 1 (a hue for the filled button)
and decision 2 (a solid cell); ADR [0071](0071-chips-have-an-edge-and-actions-take-an-intent-colour.md) decision 4 (Fix
is solid red). Their other decisions stand. ADR [0158](0158-on-a-phone-the-console-is-edge-to-edge.md) keeps its sheets
on grey on a phone.

## Context

Every page of the console looked like the next one: panels on grey, a row of numbers, a list. The filled button had
seven colours, so a page could show a red, a teal and a black one, and none was clearly first. On dark, amber meant
"press me" and "look out" at once. Nothing on a page said what Mushi Mushi is about: a bug, and how far it is from
being gone.

## Decision

1. **One sheet.** On a wide screen the page is one white ground to the window's edges. A section stands on it under a
   hairline, with no box. A frame stays only round what a person types in, a picture, or a chosen item.
2. **One bar over every page** holds its name, its views and its actions. Text about the page is behind "?".
3. **One filled button in a view, in ink, whatever its kind.** It is the first thing to do there. The kind (0130) is in
   the icon, the icon's hue and its place; the other buttons are an outline or words. Two things stay red: the dashed
   button that confirms a removal, and marks of a failure. So a button that starts an agent is no longer red: it says so
   in words before it starts.
4. **Amber means "look here"**, and nothing else, but for the word mark. On dark the filled button is light with dark
   words.
5. **A bug's way is one line**: received, sorted, fixing, live, confirmed. It falls when somebody reports the bug,
   climbs while the fix is written and is level when the fix is live. It is drawn large on the bug and small in a row,
   and only from a state the server knows. A bug that ends without a fix has no line.
6. **Each page has one job, one first action and a picture of its own**, made from data the page already loads. The
   picture draws only what was counted. No data, no picture. It never costs rows: the first screen at 1440 x 900 shows
   at least as many as before.
7. **For a bug, copying the prompt leads on a wide screen and "Fix it" leads on a phone.** Copying costs nothing and the
   editor is open beside the console (0075 §5: new projects only diagnose); on a phone there is no editor to paste into
   (0159 §4). Both stay visible on both.
8. **Worst first on every width.** A phone has no order of its own.
9. **A part that breaks says so in its own place**, and the rest of the page works. A number that could not be read is
   never 0 and never "all clear".

## What gets worse

- Red no longer warns before "Fix it" is pressed. The dialog that follows says what it starts and what it can cost.
- With no boxes, a page whose spacing is wrong falls apart sooner. The shared styles own the lines and the space.
- Every page needed a picture of its own, so there are more drawings to keep.

## Rejected

- **Only turning the pages white.** That is a colour, not an idea: it still could be any dashboard.
- **A filled button in the colour of its kind.** With seven colours the first action is the one that is loudest, not
  the one that matters.
- **A picture on every page, data or not.** A drawing of nothing reads as good news.
