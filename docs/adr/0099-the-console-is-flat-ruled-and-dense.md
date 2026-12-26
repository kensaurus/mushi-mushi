# 0099. The console is flat, ruled and dense: sections are rules, not boxes

Status: Accepted 2026-12-02 at the owner's request. The owner said: "console uiux are
still clunky - i asked to stop using rounded container and nested container
everywhere which wastes space and looks so weird", "i asked for dense and layout
with proper lining and visual and graphical representation and formatting and
layouting - not this kind of ai slop", and "would appreciate the light mode as
default". The owner allows overturning ADRs when we can do better. The owner
reviews this after deploy.

Related: [0163](0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) (2026-12-25) brings decision 1 back on wide screens, where 0147 had made panels.

Supersedes:
- [0078](0078-the-console-reads-at-14px-with-one-header-and-card-per-topic.md)
  decision 3 ("a card is a raised panel with one radius … and a soft shadow") and
  its section-title size (16 px becomes 14 px).
- [0081](0081-lists-are-rows-and-numbers-are-one-line.md) decision 1's "one `Card`
  holding a divide-y list". The list is still hairline rows, now under the
  section's rule with no surface of its own.
- The frame and fill of [0077](0077-labels-are-a-dot-and-a-word-not-a-tinted-box.md)'s
  outlined tag, which becomes a lighter outline with no fill.

What stays:
- 0077's dot-and-word states, `ScoreBadge`, `SeverityPill` and counts.
- 0078's type scale (14 / 13 / 12 px), its one page header and its phone targets.
- 0081's `StatLine`, its one-line rows and "say a thing once".

Date: 2026-12-02

Related:
- Tokens: `apps/admin/src/styles/theme-tokens.css` (`--radius-*`, `--color-rule`,
  `--color-rule-subtle`, the flat `--gradient-*` and `--shadow-*-glow`) and
  `styles/base-and-density.css` (the white light page).
- Recipes: `styles/components.css` (`.layout-section`, `.layout-nested`,
  `.layout-grid`, the transitional net).
- Primitives: `components/ui/layout.tsx` (`Card`, `Section`, `PanelHeader`),
  `lib/flatLayout.ts` (`flattenLayoutClasses`), `components/report-detail/ReportSurface.tsx`
  (`ContainedBlock`), `components/ui/forms.tsx` (`Btn` `link` variant, no lift),
  `components/settings/SettingsRow.tsx` (two columns), `components/charts/ScoreHistogram.tsx`.
- Guard: `apps/admin/src/design-system/flat-layout.test.tsx` (the scanner lives in that test).
- First paint: `apps/admin/index.html` (`data-theme="light"`, light `theme-color`).
- Docs: `docs/DESIGN-SYSTEM.md` ("Flat, ruled and dense"),
  `apps/admin/src/design-system/_design-system-README.md`.

## Context

0078 made every topic a white card with a 12 px radius, padding and a shadow,
on a grey page. 0081 put lists in one card each. The owner's screenshots of
Home, Fixes and Screens on 2026-12-02 showed what that adds up to:

- Every block was a rounded, bordered card, and cards sat inside cards. Home had
  status tiles in cards beside a picture card. Fixes had a "Proposed fix" box in
  each fix card.
- Padding and the gaps between cards took more room than the content.
- Numbers were sentences: "Bugs today 55 new, rising", "11 need work · 31 OK with
  problems · 31 good".
- Trends were 16 px sparklines with no axis, so there was no telling what a bar
  meant.
- Buttons glowed, lifted on hover and carried gradients.

The console's own Screens review scored most of its pages 3–6 out of 10.

Counted on the base (b10, 2026-12-02), not counting tests:
- 322 `<Card>` uses in 184 files, 198 `<Section>`s and 105 `ContainedBlock`s.
- About 217 hand-rolled blocks with a `border` and a `rounded-md` or larger radius.
- 12 Card or Section elements written inside another one.

## Decision

1. **A section is a heading on a rule.** `Card`, `Section`, `Panel`, `.card-flat`,
   `.card-elevated` and `.panel` draw a 1 px top rule (`--color-rule`) and nothing
   else: no fill, no side or bottom border, no radius and no shadow. `Card` strips
   box utilities a caller still passes through `className`: fills, all-round
   borders, radius, shadow, ring and side padding. `p-N` becomes `py-N`.
   Layout utilities pass through.
2. **No container inside a container.** A `Card` or `Section` inside another
   renders as `layout-nested`: no rule and no frame. `ContainedBlock` draws no box
   anywhere. A tinted one keeps its 2 px left rule, and only `boxed` (a code well)
   draws a frame.
3. **Rows and cells are split by hairlines** (`divide-rule-subtle`), not boxes. A
   grid of tiles becomes a ruled table or rows. Home's health lights are rows of
   one table: label, mark and value, when.
4. **Radius is for small controls only.** Buttons, inputs and chips are 4–6 px.
   `--radius-lg`, `-xl`, `-2xl` and `-3xl` are capped at 6 px, and `--radius-card`
   and `--radius-panel` are 0. `rounded-full` stays for dots, pills and avatars.
5. **Controls are flat.** No glow, no gradient, no hover lift and no press scale.
   The token names stay so call sites compile, but every gradient is one colour
   and every glow is `none`. Each section has one primary action. Other row
   actions are bordered `ghost` buttons, or the new `link` variant (text) where a
   row has several.
6. **Dense.**
   - Section titles are 14 px semibold. A tile title is 13 px in the secondary ink.
   - Rows are 32–36 px for one line and about 52 px for two.
   - Page columns are 32 px apart.
   - Settings rows are two columns from `lg`: what it is on the left (20 rem),
     its controls on the right.
7. **Data as graphics.**
   - A trend gets an axis: at least a tick with the scale's maximum, a baseline
     and, for two periods, a divider.
   - A distribution is a chart. Screens shows its scores as a 1–10 column chart
     with every score labelled and each bar in its band's colour.
   - Numbers in tables are right-aligned and tabular, with their delta.
8. **Light by default.**
   - The page is white, and the sidebar keeps the cool grey.
   - `index.html` ships `data-theme="light"` and a light `theme-color`, so the
     first paint is light before the saved choice loads.
   - Only an explicit choice in the theme switch is stored (`mushi:theme:v1`), and
     it persists. Dark and System stay one click away.
9. **The guard is a ratchet, in lint and in a test.**
   - `mushi-mushi/no-layout-box` (ESLint, the monorepo's `internal` preset, never
     `recommended`) errors on a hand-rolled rounded bordered box in a console
     file that has more boxes than its number in
     `design-system/flat-layout-baseline.json` (0 for a file not listed).
   - `flat-layout.test.tsx` checks the primitives render flat and nested
     sections draw nothing. It fails until the baseline equals the count in
     every file, so a sweep that removes a box must lower the number. The total
     (214) and nested `Card`/`Section` (12) have ceilings that only go down.
   - A transitional CSS net in `components.css` draws a leftover neutral box in
     page content as a ruled block, and a tinted box (`border-warn`, `-danger`,
     `-info`, `-ok`, `-brand`) as its tint with a 2 px rule in its tone at the
     start, no frame and no radius. Dashed drop zones and `data-keep-frame` keep
     their frame.
10. **Callouts, status banners and alert cells are ruled, not framed.**
   `Callout`, `StatusBannerShell` and `AlertCards` (Checks, CI runners, Spend
   credits, Apps, Integrations) draw a 2 px rule in their tone at the start of
   the block. A callout keeps a light tint; a banner and an alert cell have none.

## Consequences

- Every page that uses the primitives turned flat with no diff of its own. The
  sweep then rebuilt Home, Fixes, Bugs, Screens and Settings by hand, in that
  order of traffic.
- Overlays (modals, drawers, popovers, the command palette) float over the page
  and keep their surface. The scan exempts them.
- The transitional net matches on class names. A control styled as
  `div.rounded-lg.border` in page content loses its frame; give it
  `data-keep-frame` or make it a real control.
- `HealthStrip` no longer needs `healthTileSpansRow`: a table has no empty cell.
  The test now checks the table.
- The bands in `ScoreHistogram` match `ScoreBadge`: 1–4, 5–6 and 7–10.

## Rejected

- **Keeping cards and only lowering the radius.** That still leaves a box per
  topic and a box in a box, and those were the complaint.
- **An ESLint error on every existing box.** About 215 existing boxes would turn
  lint red on every branch, including the security branches that touch admin
  pages. The rule takes a per-file baseline instead, so only a new box fails.
- **Making the dark tokens light at the root.** The light theme is an override
  of dark `@theme` roots, and flipping the root would touch every token. A static
  `data-theme="light"` on `<html>` gives the same first paint.

## Amendment 2026-12-15: a prose budget (Proposed)

The owner, on Fixes › Pull requests: "are you sure we are good uiux? text walls? what is going on?
I thought we discussed about this already?" That page restated its own numbers in a sentence
("2 PRs ready to merge; 2 fix PRs open, CI green on 0"), printed five lines of setup prose above the
list, explained every group in a paragraph, quoted raw diff text in each row, and gave each row
three large buttons. The visual language agreed on 2026-11-17 (state = colour + glyph, numbers =
marks or bars, repeats grouped, prose only for an instruction) was never enforced, so it drifted.

- **Rule:** static body text in the console is at most 18 words. Longer copy becomes a mark, a chip,
  a bar or a grouped row, or moves into a tooltip (`InfoHint`), help, a closed disclosure or an
  empty state. One primary action per row; the rest go behind "⋯".
- **PageStatus:** when its numbers are shown and the state is ok, info or neutral with no action,
  its sentence is read to screen readers only. A warn or danger sentence stays, because it is the
  instruction.
- **Guard:** `scripts/check-prose-budget.mjs` (`pnpm check:prose-budget`, part of `check:design`)
  reads the TSX syntax tree. It counts JSX text and body-text props (`description`, `subtitle`,
  `sentence`, `detail`, `body`, `message`, `line`, `text`), never tooltips. Help drawers, empty
  states, confirmations, closed disclosures and legal copy are allowed, each with its reason.
- **Ratchet:** `scripts/prose-budget-baseline.json` held 390 findings in 237 files when it landed.
  A file may only go down; `--update` cannot raise a count or add a file.
- **Not covered:** text built in `lib/` helpers or sent by the server (a hold reason, an audit
  note). Rows show those as one short chip with the full sentence as the tooltip
  (`shortReason`, `mergeBlockerWord`), and the live walk measures them per page.
