# 0078. The console reads at 14 px, with one header and one card per topic

Status: Accepted 2026-12-01 at the owner's request ("are you sure this is the
enhanced version? look at the uiux please"). The owner reviews it after deploy.
Supersedes the "Stay dense" rule in `docs/DESIGN-SYSTEM.md` and the 2026-06-01 /
2026-11-16 type-floor notes in `theme-tokens.css` (12 px as the working size).
[0071](0071-chips-have-an-edge-and-actions-take-an-intent-colour.md) intents and
[0077](0077-labels-are-a-dot-and-a-word-not-a-tinted-box.md) label shapes stand.
Partly superseded 2026-12-02 by [0081](0081-lists-are-rows-and-numbers-are-one-line.md):
decision 5 (StatCard tiles for a page's numbers), the first bullet of decision 7
(Screens' big-number tiles) and the 28 px desktop target floor.
Partly superseded 2026-12-02 by [0099](0099-the-console-is-flat-ruled-and-dense.md):
decision 3 (raised cards with a radius and a shadow) and the 16 px section title.
Partly superseded 2026-12-05 by [0125](0125-one-page-width-and-one-card-grid.md): decision 4
(the 80 rem standard column and per-route caps); every page now has /ci's width.
Date: 2026-12-01

Related:
- Tokens: `apps/admin/src/styles/theme-tokens.css` (`--text-xs`, line heights,
  `--container-reading`, `--container-panel`, `--radius-card`).
- Primitives: `components/PageHeaderBar.tsx` (`purpose`), `components/ui/layout.tsx`
  (`Card`, `PanelHeader level`, `Section`, `HelpBanner`), `components/ui/metrics.tsx`
  (`StatCard`, `linkText`), `components/ui/forms.tsx` (`Btn`, `SegmentedControl`),
  `lib/pageLayout.ts` (`PAGE_SHELL_CLASS`, `PAGE_CONTENT_STACK`),
  `styles/components.css` (`.card-elevated`, `.panel-section-label`).
- Pages: Screens (`pages/ScreensPage.tsx`, `components/screens/*`), Home, Bugs,
  Fixes (queue, progress), Settings, Integrations, Apps › Connections.
- Docs: `docs/DESIGN-SYSTEM.md` ("Type, hierarchy and space").

## Context

After the label fix (0077) the owner looked at the live console and said it still
read as a dense developer tool. Their three screenshots of Screens showed why:

- Almost everything was 12 px. `text-xs` and `text-2xs` were both 12 px and had
  about 4,400 uses between them; `text-sm` (14 px) had 626.
- The page title was 14 px semibold, the same size and weight as the rows under
  it, so nothing told the eye where a page began. A card's title was 12 px grey.
- Cards drew with the page's own grey (`bg-surface`), so they read as grey boxes.
- Screen thumbnails were 8 across at 1280 px, and every picture was forced into a
  9:16 box. A desktop capture showed a thin slice of its middle.
- "Fix these first" printed each cause as one run-on sentence: the title, a
  bracketed technical name and the whole fix.
- The documented rule was "Stay dense. Bigger pills, padding and cards don't
  make a page readable." It was written for expert operators. The owner's lens is
  an end user: one look says what the page is for, what is wrong, and the one
  thing to do.

## Decision

1. **One step per role on the type scale.**
   - `text-sm` 14 px is body: what the user reads (rows, problems, fixes).
   - `text-xs` 13 px (was 12) is secondary: a caption, a reason, a hint.
   - `text-2xs` 12 px is metadata only: times, ids, a count beside a word. Nothing
     a user must read goes below 12 px.
   - `text-base` 16 px is a section title; `text-sm` semibold a card title;
     `text-xl` / `text-2xl` the page title.
   - Prose stops at about 70 characters (`max-w-reading`).
   - Primary text is `fg`. `fg-secondary` is for the line under it, not for
     everything.
2. **One header per page.** `PageHeaderBar` shows the title at 20–24 px, the
   page's one-line purpose under it (`purpose`, always shown), and the page's
   actions on the right. The old `description` stays hidden when help exists,
   so unreviewed copy does not appear on pages this pass did not touch.
3. **Space groups; borders don't.** Sections sit 24 px apart (`gap-6`, the 8 px
   rhythm). A card is a raised panel (`bg-surface-raised`, white in light mode)
   with one radius (`--radius-card`, 12 px), 16–20 px padding and a soft shadow.
   Its title is separated from its content by space, not a rule. A well inside a
   card (`ContainedBlock`) sits on the page colour with a hairline.
4. **One content column.** Standard pages cap at 80 rem (1280 px) with 16 / 24 /
   32 px gutters. Wide and fluid routes keep their own caps.
5. **Numbers read as numbers.** `StatCard` is a 30 px number with a 14 px caption
   and a 13 px detail. A linked tile's accessible name is its label, value and
   destination ("Serious problems: 34. Show the serious problems"). The hover
   text is decoration, hidden from assistive tech.
6. **Targets.** Buttons and tabs are at least 40 px tall on a phone (`max-sm:` and
   a coarse pointer), 28–36 px on a desktop.
   Amended 2026-12-24 after the owner's phone review: on a phone they take a tap 44 px
   wide and tall around their centre, without a bigger look (`.tap`). Fields are 44 px
   tall. Chips in a row keep 32 px. `tap.phone.browser.test.tsx` measures it.
7. **Screens.**
   - The overview is four big-number tiles.
   - "Fix these first" lists each cause as one row: a severity dot, a short bold
     title, and the fix on one line. The technical name, the whole problem and
     the whole fix are behind "Show more" (`splitCauseTitle`).
   - Thumbnails are about four a row at 1280–1440 px. Each box takes the
     pictures' own shape (`mapShape`: landscape for desktop captures, portrait
     for phones), and the score pill always sits in the top-right corner.
   - A screen's review reads at 14 px. Scores by part are a two-column table
     with bars, and each problem is a card with its fix in its own paragraph.
   - The Add screens cards always end in an answer: a loading line, then a
     slow line, then the data or an error with Try again. A disabled "Check my
     site" says why, beside the button.

## Consequences

- Every page that uses the primitives grows one step at once. Pages that set
  their own `text-xs` now read at 13 px without an edit; pages that should read
  at 14 px need their body lines moved to `text-sm`. This pass did that for the
  pages named above.
- Pages are longer. That is the trade: the owner asked for a page that can be
  read at a glance, not one that fits more rows.
- Unreviewed pages keep their old `description` hidden behind help. Each one gets a
  `purpose` line when someone redesigns it.
- `SegmentedControl` hugs its tabs (`self-start`). In a column stack it used to
  stretch into a full-width grey bar.

## Rejected

- **Raise the root font size.** Every `rem` would grow: spacing, icons and
  layout widths as well as text. The pass wanted type to grow, not the whole
  page.
- **Only raise `text-2xs`.** The 12 px problem was `text-xs` as much as `text-2xs`,
  and metadata still needs a smaller size than a reason.
- **Show every page's old `description` under its title.** Many were written for
  the developer ("Banner shows what needs you — then Overview…"). An explicit
  `purpose` is reviewed copy; the old line stays where it was.
- **Keep 9:16 tiles and add columns.** A desktop capture in a portrait box is
  unreadable at any size.
