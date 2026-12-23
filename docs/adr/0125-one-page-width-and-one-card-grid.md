# 0125. Every console page has one width, and card lists share one grid

Status: Accepted (2026-12-05). The owner said: "some of the UI/UX is laid out properly like CI
runners, but why are some weird like Checks?", with two screenshots: /ci filling the page, and
/checks in a narrower centred column with a card orphaned at half width. The owner delegated
design and approval to the lead and its agents.
Date: 2026-12-05
Amended by [0153](0153-bugs-fill-the-window.md) (2026-12-23) §1: Bugs fills the window with panes. Every other page keeps this.

Supersedes ADR [0078](0078-the-console-reads-at-14px-with-one-header-and-card-per-topic.md)
decision 4 (standard pages cap at 80 rem; wide and fluid routes keep their own caps). Keeps
0078's 70ch `max-w-reading` for prose blocks and 0099's flat, ruled sections.

## Context

Page width was decided per route in `lib/pageLayout.ts`:

| Width | Routes | Cap | Side padding at 1280 px+ | Top padding |
|-------|--------|-----|--------------------------|-------------|
| standard | every page but two | 80 rem, centred | 32 px | 28 px |
| wide | /ci only (added 2026-11-17) | 160 rem | 24 px | 16 px |
| fluid | /explore, /graph | none | 24 px | 16 px |

So /ci started 8 px further left and 12 px higher than every other page. On a screen wider
than 80 rem plus the sidebar, every page but /ci became a centred column with empty margins. A
mock render at 2560 px put the Checks title at x = 792, against x = 264 for /ci.

/checks also stacked two card grids that switched columns at different container widths:
`AlertCards` went to 3 columns at 56 rem, the checks list under it only at 64 rem. Between the
two, one card sat at half width under a row of three, which is the owner's second screenshot.

Pages did not add their own wrappers. Only ContentQualityDetailPage capped its body
(`max-w-4xl`), and the eslint rule `no-page-root-padding` already bans width and padding on a
page's root. The difference came from the shell.

## Decision

1. **One shell for every page.** Layout gives every console page
   `w-full max-w-[min(100%,160rem)] mx-auto px-4 sm:px-5 xl:px-6 py-4`, which is /ci's.
   Canvases (/explore, /graph) use the same padding with no cap. Every page starts at the
   same x and y. The tester portal (`TesterLayout`) is not the console: outside testers work
   through one task, form or wallet at a time, so it keeps its 80 rem column
   (`TESTER_SHELL_CLASS`).
2. **Readability is per element, never a narrower page.**
   - A paragraph in a page stops at 110 characters (`--container-line`). The rule is a
     zero-specificity CSS rule in `styles/components.css`, so a `max-w-*` on the element
     wins.
   - Paragraphs that lay out a row are left alone: flex, grid, truncate, nowrap, line-clamp,
     and centred or right-aligned text.
   - Prose blocks keep `max-w-reading` (70ch).
3. **One card grid.** `CARD_GRID` in `lib/pageLayout.ts` is 1 column, 2 from a 36 rem
   container and 3 from 56 rem, with a 16 px gutter. `AlertCards` and the card lists beside
   it use it, so their columns line up, and a lone last card sits in the first column at the
   width of the cards above it.
4. **Guards.**
   - `design-system/page-width.test.ts` fails when a console page centres its own column
     (`mx-auto` with `max-w-*`).
   - It also fails when a full-width body is capped (`w-full` or `flex-1` with `max-w-2xl`
     to `max-w-7xl`), except for named pages that live outside the shell (sign-in, public
     page, Slack link, tester portal).
   - It fails when anything other than Layout imports `PAGE_SHELL_CLASS`.
   - It fails when a file that renders `AlertCards` sets its own container-query columns.
   - `lib/pageLayout.test.ts` pins the shell, the shared padding and the grid.

## Evidence

Each page was rendered with its own test's mocks inside the real shell class beside a 240 px
sidebar, in Chromium with the compiled admin CSS. The shots are kept outside the public
repository.

| Page | Width | Title x, before → after | Longest line, before → after |
|------|-------|-------------------------|------------------------------|
| Checks | 1280 | 272 → 264 | 60 → 40 |
| Checks | 2560 | 792 → 264 | 40 → 60 |
| Security | 2560 | 792 → 264 | 133 → 133 (266 without the line rule) |
| Fix progress | 2560 | 792 → 264 | 162 → 89 |
| CI runners | 1280 to 2560 | 264 → 264 (unchanged: it had this shell) | 179 → 179 |

- Checks at 1280, set up like the owner's screenshot (three alert cards, one lone card under
  them): before, the alert cards were 315 px and the lone card 484 px, half the row; after,
  all four are 320 px and the lone card sits in the first column.
- No page scrolls sideways at any width.
- Other files with container-query grids were checked: only /checks stacked two card grids
  with different column counts. PipelineFunnel picks one template from its stage count, and
  CiStatusBoard is /ci's own machine grid.

## Consequences

- At 1920 px and wider, list and table pages show more columns and longer rows, as /ci
  already did. Single-column pages (Security, Settings) keep their text at 110 characters,
  while their section rules and section actions span the page.
- `data-page-width` on the shell is now `standard` or `fluid`.
- A page that genuinely needs a narrow column (a form, a reading page) caps the element
  (`max-w-reading`, `w-panel`), never the page.

## Rejected

- **A "prose pages" route list with a narrower cap.** It brings back the per-route widths
  this decision removes, and a list that someone must remember to extend. The paragraph rule
  measures every page the same way.
- **Making a lone last card span the rest of its row.** Spans need `nth-child` rules per
  column count and per container size, and a full-width last card no longer lines up with the
  cards above it. A card in the first column at its usual width reads as part of the grid.
