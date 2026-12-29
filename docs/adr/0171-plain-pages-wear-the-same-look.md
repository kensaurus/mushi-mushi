<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0171. The pages made of sections wear the look of Home and Fixes

Status: Accepted 2026-12-29. The owner sent a picture of Agent skills, Sources: "uiux is hard to read, monochromatic,
typography could be better." ADR [0149](0149-the-look-changes-only-after-draw-compare-approve.md) §3 lets a page be
brought onto the approved look without a new drawing.
Date: 2026-12-29
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0099](0099-the-console-is-flat-ruled-and-dense.md) (section titles of 14 px) and ADR
[0147](0147-one-level-of-panel-and-text-in-three-steps.md) (its text steps, for a section's name)

## Context

ADR [0169](0169-a-bug-looks-the-same-everywhere.md) gave Home, Bugs, the open bug and Fixes a heading face, large figures
and colour. Every other page kept section names of 14 px, the size of the text under them, in black and grey on white.
Nothing told a heading from a row, and a page with one source on it was five grey lines in the top left corner.

## Decision

1. **A section's name is in Piazzolla, 19 px, everywhere** (`.section-title`, `styles/page-look.css`). `Section`,
   `SettingsList`, `PanelSectionLabel` and the headings pages write themselves all use it. A title inside a section, a
   dialog and a drawer keep theirs, so there are two clear levels.
2. **The icon before a section's name is leaf green.** A service keeps its own logo and colours.
3. **The side column stands on sage** (`PageColumns`), from the bar to the bottom of the window. This is 0168 §5, white for
   the work and sage beside it, for every page with a side column. On a phone it is a section like the others.
4. **A count that says what a thing holds is a figure** (`.figure-row`), and the facts about it are a name and a value on
   one line each (`.fact-list`).
5. **Agent skills, Sources is the first page made of these.** The repo is the title, its state is a mark and a word, and
   what you have comes before the form that adds more. "Synced" means that a sync ran, not that the repo has nothing
   newer. A sync that left files out with an error says how many.

## Rejected

- **A sage band behind every section's name.** It was tried. The approved look has no such surface, and with four
  sections on a page the bands were louder than the work.
- **Larger text in the rows, or more space round them.** The console stays dense: only the names grew.

## Not measured

No person new to the console has used these pages. They were looked at on live data in light and dark, at 1440 and 390 px.
