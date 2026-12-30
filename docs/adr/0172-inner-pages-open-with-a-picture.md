<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0172. Five inner pages open with a picture of what was counted

Status: Accepted 2026-12-29. The owner on the look of ADR [0171](0171-plain-pages-wear-the-same-look.md): "its too dull
... information should be easy to find with graphics and colors and motions and typography and layout ... not texts". The
owner then got large pictures of every page before and after, and answered: "yes its much better. console looks better."
That is the yes ADR [0149](0149-the-look-changes-only-after-draw-compare-approve.md) asks for.
Date: 2026-12-29
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0168](0168-one-piece-of-ground.md) (the ground stood on Home, All apps and the open bug only) and ADR
[0171](0171-plain-pages-wear-the-same-look.md) §4 and §5 (counts as figures, on the pages below)

## Decision

1. **One band, `PlaceGround`, under the page's bar.** The page's answer is its heading, what was counted stands on the
   ground, and the numbers stand on the soil under it, each with the mark it has in the picture.
2. **Each page has its own thing that is counted.**
   - Releases: a flag for every deploy; tall when it carried a fix, fallen when it failed.
   - Integrations: a sign for every service. A green frame works, a red one hangs, a dashed one is not connected.
   - Health: a lamp for everything Mushi Mushi runs. What failed or is late hangs first, large and with its name.
   - Agent skills, Sources: a plant for every skill, in flower when the last sync changed it.
   - Rewards: people on the step they reached.
3. **The picture claims only what was read.** Nothing is drawn before every answer it counts has come. What could not be
   read says so, is never green and is never a 0. "Not checked" and "off on purpose" are two different lamps.
4. **What does not fit is counted in words**, or the marks get smaller until each has its place.
5. **Colours keep the meaning of ADR 0169.** Green works, red is broken, orange and yellow ask you to look.
6. **It enters once and then stands still.** With reduced motion it does not move. It is hidden from screen readers, and the
   heading and the numbers say the same in words.
7. **Settings stays a form.** Only who plans, writes and reviews a fix is drawn, as a path.

## Amendment 2026-12-30: a sixth page

Answers to reporters opens with a picture too: a letter for every answer, shut when the person was told, open when they
opened it, answered back when they replied. The page's question is "did anybody read it?", and three bare counts did not
answer it. The rules above hold for it. The owner had asked that day for the console to be easier to read, with better colour
and typography; nobody drew and compared versions of this one page first, as ADR 0149 asks.

## What gets worse

- The list under the picture starts lower on the five pages.
- On Integrations, a service with two or more checks shows them as columns; the time of the last check is in its tooltip.
- The words on the first screen fell clearly on Releases and Integrations only. Health and Rewards have about as many as
  before; Agent skills has more, because it was nearly empty.

## Not measured

No person new to the console, no real phone and no screen reader has been tried. The pages were looked at on live data in
light, dark and high contrast, at 1440 and 390 px, and with a broken service, 88 jobs and an empty app as test data.
