<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0173. Each step has its own colour, in the menu and over its pages

Status: Accepted 2026-12-30. The owner, with a picture of the console: "sidebar - each step could be color coded. same for
header - uiux could be better represented visually - for easier reading". Asked before about such work, the owner said to
go on without waiting, so this shipped without the drawn choice of three pages that ADR
[0149](0149-the-look-changes-only-after-draw-compare-approve.md) asks for; before and after pictures of six pages were made
for the owner to look at. If the owner says no, this record is withdrawn and the tokens go.
Date: 2026-12-30
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0168](0168-one-piece-of-ground.md) (the numbers in the menu were white, the bar over Bugs and Fixes was sky)

## Decision

1. **Five fills, one per step, the same in every theme:** Catch pink, Fix blue, Check aqua, Ship green, Improve violet
   (`--color-step-*`). Blue and green agree with ADR [0169](0169-a-bug-looks-the-same-everywhere.md): being fixed, shipped.
2. **The number carries it.** The same round mark with the step's number stands in the menu and at the start of the bar
   over every page of that step, on a phone too. Colour never says it alone.
3. **The bar is a tint of the step's colour** and ends in a line of it. Home, All apps, Settings and Operator have no step
   and no colour.
4. **In the open step** the pages' icons and the edge of the page you are on have the step's colour.
5. **A step's colour is never a state** and is not used inside a page. Red, orange and yellow stay free for trouble.
6. **Under a closed step only whole page names stand.** A page that needs you comes first, as a filled tag. What does not
   fit is left out instead of being cut in the middle of a word.

## How the colours were chosen

Computed, not picked by eye, in OKLab times 100, with the worst of the three kinds of colour blindness: neighbouring steps
differ by at least 12.5, any two steps by at least 5.2. Dark ink on a fill is at least 6.7:1; a fill on the menu is at
least 5:1. `packages/server/src/__tests__/menu-ground-contrast.test.ts` measures the last two in every theme.

## What gets worse

- With colour blindness some steps that are not neighbours look alike. The number tells them apart.
- Fewer page names stand under a closed step than before, because none is cut any more.
- On a page with a picture, the bar no longer runs into the picture's sky.

## Not measured

No person new to the console and no real phone has been tried.
