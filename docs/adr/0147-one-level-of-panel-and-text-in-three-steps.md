<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0147. One level of panel, text in three clear steps, and place follows priority

Status: Accepted 2026-12-18 at the owner's request, after they compared drawn Home, Bugs and Settings pages
with the live ones: "looks so much better - please proceed with the enhancement thoroughly, keeping in mind
for visualization, data display, layout, condensed and smart placement of items based on user priority and
context."
Date: 2026-12-18
Serves promise: N4, N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0099](0099-the-console-is-flat-ruled-and-dense.md) decision 1 ("a section is a heading on a
rule … no fill … no radius") and the white page of decision 8, on pages that have moved to panels. Its other
decisions stand, and decision 2 ("no container inside a container") is now enforced by the stylesheet.
Amends also: ADR [0071](0071-chips-have-an-edge-and-actions-take-an-intent-colour.md) decision 4 and
[0130](0130-a-button-shows-what-kind-of-action-it-is.md) decision 1, for one button: decision 7 below.
Amended by [0163](0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) (2026-12-25): decision 1 (panels, on a wide screen) and decision 7 (the red Fix).
Amended by [0158](0158-on-a-phone-the-console-is-edge-to-edge.md) (2026-12-24) §1: on a phone a panel touches
the screen's edges, with no border and no corners.
Amended by [0153](0153-bugs-fill-the-window.md) (2026-12-23) §1: Bugs fills the window with panes. Every other page keeps this.

## Context

The look has swung twice on the owner's word. ADR 0078 made every topic a padded, shadowed card; the owner
then said "stop using rounded container and nested container everywhere which wastes space" (2026-12-02), and
0099 removed every box. On 2026-12-17 an outside visual review found the result hard to read. Its counts held
when they were measured again: 81 % of the size classes in the code were the two smallest, Settings had a
line of 185 characters, and a Bugs page showed 785 separate pieces of text.

Two causes were not in that review:

- The light theme's four text colours had a lightness of 0.14, 0.25, 0.32 and 0.40. All read as black, so a
  caveat weighed as much as the number it qualified.
- On Bugs, badges stood before the title, so no two titles started at the same place, and severity was drawn
  three times in each row.

## Decision

1. **One level of panel.** A top-level section is a white panel on a grey page: a 1 px edge, 6 px corners,
   12 × 16 px padding, no shadow. A section inside a section draws nothing. One rule in `components.css` does
   both, so a nested box cannot come back by accident.
2. **Text in clear steps.** The secondary, muted and faint inks are 9.6, 8.1 and 7.1 to 1 on a panel, and at
   least 5.8 to 1 on every tint. A lead number is 30 px, a page
   title 24, body and captions 14, a unit or a caveat 12. The 13 px step is gone: it set most of the console's
   words, and beside 14 it ranked nothing.
3. **Place follows priority.** A page answers, in this order: is it all right, what should I do next, what
   changed. Lead numbers keep fixed places; only lists reorder, by risk and then by age. The main column is
   what to act on, the aside is context.
4. **The page follows the situation, not a setting.** A new app shows its setup steps instead of zeros. With
   nothing to do, "Needs you" is one line. A count too small to judge stays a count ("3 of 4").
5. **The question picks the picture.** A part of a whole is one stacked bar with a key; a number against a
   target is a bar with a tick; change over time is columns from zero; comparing many things is a table. A
   fact is said once per page.
6. **Parts of a whole use tested ramps** (`--color-part-*`): one hue each, every step at least 2 to 1 on the
   panel, told apart by colour-blind readers, with their own dark steps. The key carries a shape as well.
7. **The panel's next step is black; red stays where a fix starts.** Beside the Bugs list, "Fix it" is the
   page's one black button (the theme's primary, so yellow in dark), as drawn. It starts nothing: it opens
   the checklist, and the button there that does start the agent keeps the red Fix, as does the bug page.
   Do not turn the panel's button red. `BugPanel.test.tsx` holds both colours.

Lists stay tables and settings stay rows. Panels group them; they never turn a list into cards.

## What stays

- Dense rows (39–40 px on one line), one page width (ADR 0125), monospace for code only (owner, 2026-12-04),
  the prose budget (0099, amended 2026-12-15), two visible actions per row, and the shared status words.

## Rejected

- **Cards for everything, 8 px corners, 16–24 px padding, 44–48 px rows**, as the review proposed. That is
  0078 again, which the owner turned down for wasting space. NN/g: cards are harder than lists to compare and search.
- **A panel switch per page for good.** The look was tried on 15 live pages at once; none broke, because pages
  already use the shared sections. Every page has it, and maps (`/explore`, `/graph`) keep their own surface.
