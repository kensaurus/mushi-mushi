# Mushi Design System (cross-surface)

> Living governance doc for the three intentional visual identities and the
> shared primitive source of truth. Companion burndown:
> [`docs/archive/plans-2026-07/plan-uiux-unification.md`](./archive/plans-2026-07/plan-uiux-unification.md).

## North star

Enhance the existing system — do not replace it. Operator console (amber/zinc),
editorial/marketing/docs (washi/vermillion), and the SDK widget (washi/vermillion
hex) stay visually distinct. What is unified: **primitive tokens**, **scales**,
and **guardrails**.

## Three identities

| Identity | Surface | Theme attribute | Token entry |
|----------|---------|-----------------|-------------|
| Operator | `apps/admin` console | `html[data-theme]` | `@theme` in `apps/admin/src/styles/theme-tokens.css` |
| Editorial | docs, marketing-ui, testers, admin public pages | `data-mushi-theme` / Nextra `.dark` | `--mushi-*` from `@mushi-mushi/brand/editorial.css` |
| Widget | `@mushi-mushi/web` + `@mushi-mushi/react-native` | JS `getTheme()` | `@mushi-mushi/core` `design-tokens.ts` |

Product decisions (FAB shape, BetaBanner vs SDK banner, RN parity):  
[`docs/admin/SDK-UI-UNIFICATION-DECISIONS.md`](./admin/SDK-UI-UNIFICATION-DECISIONS.md).

## Token ownership

```
packages/brand/tokens/brand.tokens.json   ← DTCG SSOT (edit here)
        │
        ▼  pnpm build:brand-tokens
packages/brand/src/editorial.css          ← --mushi-* for public surfaces
packages/brand/src/tokens.generated.ts    ← TS snapshot (+ BRAND_WIDGET_PALETTE_LIGHT)
        │
        ├─ apps/docs, packages/marketing-ui, apps/testers
        ├─ apps/admin editorial bridge (--color-editorial-*)
        └─ packages/core/src/design-tokens.ts  (must stay parity-checked)
```

**Who owns what**

| Change | Owner path | Gate |
|--------|------------|------|
| New primitive color / scale | `brand.tokens.json` → rebuild | `check:brand-tokens-fresh` + `check:token-parity` |
| Operator semantic token | `theme-tokens.css` | `check:design-tokens` |
| Widget visual change | `core/design-tokens.ts` + `web/styles.ts` | `no-raw-hex-in-widget` + web tests |
| Chip / status recipes | `apps/admin/src/lib/chipTone.ts` | `check:chip-contrast` |

## Scales (shared vocabulary)

| Scale | Brand CSS | Core TS | Admin |
|-------|-----------|---------|-------|
| Spacing | `--mushi-space-*` | `MUSHI_SPACING` | Tailwind spacing + density |
| Radius | `--mushi-radius-*` | `MUSHI_RADIUS` | `--radius-*` |
| Type size | `--mushi-text-*` | `MUSHI_TYPE` | `--text-2xs`, `--text-3xs` (12 px), `--text-xs` (14 px, ADR 0078), then Tailwind `text-sm`…`text-2xl` |
| Elevation | `--mushi-elevation-*` (incl. `key`, `key-fill`, `key-ink` keycap edges) | (widget shadows) | `--shadow-card/raised`, `shadow-editorial-key*` |
| Z-index | `--mushi-z-*` | `MUSHI_Z` | Tailwind `z-0`…`z-50` in the app shell; above it `--z-toast` 60, `--z-alert` 70, `--z-top` 100 |
| Motion | `--mushi-ease-stamp`, `--mushi-duration-*` | `MUSHI_MOTION` / `MUSHI_DURATION` | `--ease-stamp`, `--duration-*` |

## Component catalogs

| Surface | Primitives | Notes |
|---------|------------|-------|
| Admin | `apps/admin/src/components/ui/*` via `ui.tsx` barrel | Prefer `Btn`, `Modal`, `Drawer`, `CHIP_TONE`, `PageHeaderBar` + `PagePosture` |
| Admin page order | [`page-scaffold.ts`](../apps/admin/src/components/ui/page-scaffold.ts) | Canonical Page* set |
| Admin recipes | [`_design-system-README.md`](../apps/admin/src/design-system/_design-system-README.md) | Posture slots |
| Docs | [`docs/docs-site/COMPONENT-REGISTRY.md`](./docs-site/COMPONENT-REGISTRY.md) + TOKEN-CONTRACT | `--mushi-*` only |
| Marketing | `packages/marketing-ui` | Token-driven; no own palette |
| Widget | Shadow DOM classes in `packages/web/src/styles.ts` | Hex only via core |

## ESLint rule graduation

Rules live in `packages/eslint-plugin-mushi-mushi`.

1. **New rule** ships as `warn` in `recommended` (or admin-only) for one release.
2. After debt is cleared, promote to `error` in `recommended` and/or admin config.
3. Domain exceptions use `// mushi-mushi-allowlist: <reason>` on the preceding line
   **only in JS/attribute context** (safe). Never put bare `//` as a JSX child — React
   renders it as visible text. Inside a children list, use
   `{/* mushi-mushi-allowlist: <reason> */}` instead. Enforced by
   `mushi-mushi/no-allowlist-jsx-textnode`.

```tsx
// ✅ Safe — attribute-line comment
<div
  // mushi-mushi-allowlist: intentional arbitrary layout
  className="min-h-[1.375rem]"
/>

// ✅ Safe — expression-group comment
{show && (
  // mushi-mushi-allowlist: intentional arbitrary layout
  <div className="min-h-[1.375rem]" />
)}

// ✅ Safe — JSX block comment in children
<div>
  {/* mushi-mushi-allowlist: intentional arbitrary layout */}
  <span className="min-h-[1.375rem]" />
</div>

// ❌ Renders as text in the UI
<div>
  // mushi-mushi-allowlist: intentional arbitrary layout
  <span className="min-h-[1.375rem]" />
</div>
```

`recommended` currently includes: dead-handler, mock-leak, raw-palette, text-3xs floor,
hand-rolled dialog/tablist, missing posture, legacy shadcn, accent-for-selection,
raw-hex-in-widget, card-elevated allowlist, raw-semantic-on-muted, raw-css-var-text,
redundant-border-on-chip-tone, legacy-page-header-in-pages, page-root-padding,
arbitrary-length-value, allowlist-jsx-textnode. Admin-only / warn-graduating: `prefer-card-primitive`.

## Console pages (admin)

The bar for every console page: someone who isn't an expert can tell, in a few
seconds, what each thing is, whether it works, and what to do next. Settings
(`apps/admin/src/pages/SettingsPage.tsx`) is the reference build.

### One job per view

How a page is laid out: views, summary, drawer, where setup goes, and the checks.
Read [`docs/design/one-job-per-view.md`](./design/one-job-per-view.md) before you add or change a page.

### One page layout: desktop is not a wide phone (2026-12-10)

The owner, 2026-12-10, on eight pages at 1280 px: "why is everything simply stacked on top of
each other aligned to the left?" A page body uses the width by alignment, never by bigger boxes.
The primitives are in `apps/admin/src/components/ui/page-layout.tsx` and `stat-line.tsx`, the
class strings in `lib/pageLayout.ts`:

| Part | Use | Desktop | Phone (390) |
| --- | --- | --- | --- |
| Header row | `PageHeaderBar`: title, posture, primary action at the right | one row | actions wrap under |
| Key numbers | `StatLine spread` (ADR 0081: label and value at body size), on its own line above the columns | its entries spaced across the page | wraps |
| Body | `PageColumns`: the page's job in the main column, an `aside` for context, filters, history and secondary panels | from a 56rem body (`@4xl`, a 1280 px screen with the sidebar open), main + `--container-aside` (20rem) | one column, aside after main; `asideFirst` puts it first when it says what the main column is about (which check, which run, the page map). `asideWidth="panel"` (30rem, from a 64rem body) for an aside holding a table (Releases' notes) |
| Lists | `ListRows` + `ListRow`: mark · title (its reason on one muted line) · meta · actions, columns shared by every row (subgrid) | one line a row; detail opens on a click on the row or its ▸ | wraps: mark and title, then meta and actions |
| Card collections | `CARD_GRID` (`lib/pageLayout.ts`) inside its own `@container` wrapper | 2 columns from a 36rem container, 3 from 56rem | one column |
| Empty page or view | `PageEmpty`, or `PageFirstStep placement="page"` | centred in the body: Kenji on the bug's line (`kind`: `new`, `clear`, `none`, `off`; docs/mascot/README.md), one sentence, one next step. An empty part inside a page is `EmptyState`: text, no picture | the same |

- A row's warning (checks failing, a stopped fix) is a chip in its meta column and its full
  sentence in the row's detail, open from the start (`defaultOpen`, read on every render, so a
  warning that arrives with a reload opens its row): never hidden. An open row shows its whole
  title and line; a click inside its detail never closes it.
- The aside holds nothing the page's next step needs. Its track is reserved from the first render,
  so content loading into it never shifts the main column. Two cards that each load on their own
  in one aside are mounted together and shown once both have answered (Front to back check): shown
  one at a time, the second pushed the first down the page (C6).
- `@container` is always on a wrapper, never on the grid it sizes, and the grid's base is
  `grid-cols-1` (a container query never matches its own element).
- Measured by `check:page-layout` **C7** at 1440×900: the ink (text lines, images, svg, form
  fields; cut text clipped to its box) in the page body, without the header, tabs, dialogs and the
  developer-details foot, cut into 8 px lines. A line reaches when some of its ink ends right of
  the column's 60 % mark. A view with two or more parts fails when fewer than half
  (`LIMITS.reach`) of its inked lines reach: most of the page is one left column over less than
  60 % of the width. On 2026-12-10 the ten measured views read 0.20–0.48 on master and 0.52–0.93 after.

### One white sheet, one dark button, one picture (ADR 0163)

The owner, 2026-12-25, on the drawn pages: "this uiux is so much better and graphical". It overrides the
two sections below where they disagree.

- **Surface.** From 640 px the page is one white ground. A `Section` or `Card` stands on it under a
  hairline; the shared styles draw it, and take it away where nothing stands above. Write no border,
  fill or radius round a part. A phone keeps white sheets on grey (ADR 0158).
- **Bar.** `PageHeaderBar` holds the name, the views (`strip`) and the actions. Set no widths in it.
- **One filled button in a view** (`variant="primary"`), in ink for every kind: the first thing to do
  there. The rest are `ghost` or `link`. A dialog is a view of its own.
- **Amber says "look here"** (`warn`), and more of something is amber only when it is bad. For the word
  mark there is `brand-mark`.
- **A bug's way** is the picture over the open bug (`BugGround`), and `StateMark` in a row (ADR 0169). Steps of
  anything else are `StepLine`.
- **An inner page's picture** is `PlaceGround` with a scene from `components/ground/places/` (ADR 0172): one mark for
  each thing counted, the page's answer as its heading, the numbers on the soil. Pass `ready` only when every answer has come.
- **A page's picture** comes from data the page already loads, stands once, costs no row at 1440 x 900,
  and draws nothing it has not counted.
- **The chosen row** has a pale tint and a thin line at its left edge, in every list and table, and that
  look means "chosen" only. `PaneRow` and `PaneItem` draw it; any other row, also a `<tr>`, takes
  `row-chosen`.
- **Coloured words lead to another page** (`text-link`; `LINK_ACCENT` has the underline too, and
  `Btn kind="open" variant="link" to` takes it by itself). A small action that acts here ("Refresh",
  "Copy link") is ink, with the hue in its icon only.

### A bug looks the same everywhere (ADR 0169)

- **Severity** has one palette, `lib/severityTraffic.ts`. `SeverityBlock` is the fill with its shape and word; a drawn
  bug, a count and a bar take the same tokens. Never a severity's colour without its shape or its word.
- **Where a bug is** comes from `bugLook` (`lib/bugLook.ts`): one word and one `StateMark`. Write no second word for it.
- **Age** is the short number and `AgeBar`.
- **Fixes' three parts** are `FixGroup`: ink for your move, blue for being fixed, green for shipped.
- **Piazzolla** (`--font-ground`) is for titles (`.ground-title`), lead numbers (`.ground-figure`) and answers
  (`.ground-word`) on Home, Bugs, a bug and Fixes. Everything else is Inter. It holds Latin letters only; other scripts
  fall to the console's sans fonts.
- The CSS is in `styles/bug-look.css` and `styles/home-look.css`.

### One level of panel, and place follows priority (ADR 0147)

The owner, 2026-12-18, on the drawn pages: "looks so much better - please proceed with the
enhancement thoroughly, keeping in mind for visualization, data display, layout, condensed and
smart placement of items based on user priority and context." Every page has it but the
maps (`pageSurfaceForPath` in `lib/pageLayout.ts`); it overrides the section below where they disagree.

- **Surface.** Since ADR 0163 a panel only on a phone; on a wide screen a hairline. One CSS rule draws
  both and skips anything inside another section, so never write a panel by hand. A table that runs
  to the panel's edges sits in `panel-bleed`.
- **Order.** Is it all right? (`KpiRow` of `KpiTile`s, fixed places) → what next? ("Needs you", one
  black button) → what changed? (one trend). All three inside the first 900 px at 1440 wide.
- **The page follows the situation.** A new app shows its setup steps, not zeros. Nothing to do is
  one line, and the trend takes its room. A failed read is an em dash and why, never 0.
- **Picture by question.**

| Question | Use | Not |
| --- | --- | --- |
| How much of a whole | `StackedShareBar` with `--color-part-*` fills and a shape per part | a pie, a donut, a gauge |
| Against a target | `TargetMeter`; no target, no bar | a bar that invents a target |
| Over time | `DayColumns`: from zero, the busiest day named | a bare sparkline as the page's trend |
| Compare many things | a table, with a bar in the number's column | a grid of cards |

- **Parts of a whole** use one ramp, dark to light in importance. Red and green segments never
  touch. New fills go through the colour-vision check before they ship.
- **Text.** `text-fg` is the fact, `text-fg-secondary` the sentence, `text-fg-faint` the unit and
  the caveat. A lead number is `text-3xl`; its caveat is one 12 px line or the (i).
- **Rows.** 39–40 px for one line, 55 for two. Every title starts at the same x, with nothing but
  the state's mark before it.

### Flat, ruled and dense (ADR 0099)

The owner, 2026-12-02: "stop using rounded container and nested container everywhere …
dense and layout with proper lining and visual and graphical representation … not this
kind of ai slop". This overrides the card rules below where they disagree.

- A section is its heading on a 1 px rule (`Card`, `Section`, `.layout-section`): no
  fill, no frame, no radius, no shadow. `Card` strips box classes passed in `className`.
- No container in a container: a nested `Card`/`Section` draws nothing; `ContainedBlock`
  is never a box (a tinted one keeps a 2 px left rule; `boxed` only for a code well).
- Rows and cells are split by hairlines (`divide-rule-subtle`); a grid of tiles becomes
  a ruled table or rows.
- Radius only on small controls, 4–6 px. `rounded-lg` and larger are capped at 6 px;
  `rounded-card` is 0. Never put `border` + `rounded-*` on a layout `div`: the
  `mushi-mushi/no-layout-box` lint rule (per-file baseline in
  `flat-layout-baseline.json`) and the `flat-layout.test.tsx` ratchet count them;
  the numbers only go down.
- Controls are flat: no glow, gradient, hover lift or press scale. One primary action per
  section; other row actions are `ghost`, or `Btn variant="link"` for text actions.
- Dense: 14 px section titles, 32–36 px one-line rows, 32 px page gutters, Settings rows
  in two columns from `lg`.
- Data as graphics: a trend has an axis (a max tick, a baseline, a period divider); a
  distribution is a chart (`components/charts/ScoreHistogram.tsx`, `StackedShareBar`);
  table numbers are right-aligned, tabular, with units and deltas.
- Tables: one that sorts or selects rows is `components/DataTable.tsx`; every other
  `<table>` sits inside `components/ResponsiveTable.tsx`. `check:residue` counts the bare ones
  (73 on 2026-12-07) and only lets the count fall.
- Light is the default: the light page is white, the first paint is light
  (`index.html`), and only an explicit theme choice is stored.

### Type, hierarchy and space (ADR 0078)

| Role | Use |
| --- | --- |
| Page title | `PageHeaderBar title`: 20–24 px. Give it a `purpose` (one plain line, always shown) and put the page's actions in its children, with one primary |
| Section title | `text-sm font-semibold text-fg` on the section's rule (`Section`; ADR 0099) |
| Tile title | `text-xs font-medium text-fg-secondary` (a section's own sub-heading; ADR 0099) |
| Body | `text-sm text-fg` (rows, problems, fixes); the line under it `text-fg-secondary`. Every sentence a person must read to answer "is it OK / what next / why" is body: a hero line, a promise's value and state, the next step, an empty state, an error or blocked message (lead's ruling, 2026-12-16; `check:page-layout` C9) |
| Caption, hint | `text-xs` (14 px since ADR 0147, in `text-fg-secondary`) |
| Metadata | `text-2xs` (12 px): times, ids, counts. A small line that is a full sentence of scope (window, newest data, a timestamp, a unit, a row's name) carries `data-meta`, the declaration C9 reads |
| Prose | `max-w-reading` (70ch) |

- Sections sit 24 px apart (`PAGE_CONTENT_STACK` is `gap-6`). Group with space, not borders.
- A card is `Card`: since ADR 0099 a ruled section (a top hairline and its title), with no
  surface, radius, padding box or shadow.
- One page width (ADR 0125): Layout gives every page the same shell, the main column's full
  width up to 160 rem with the same padding, so every page starts at the same x. A page never
  sets its own width or centres its own column (`no-page-root-padding`,
  `design-system/page-width.test.ts`); prose stays readable with `max-w-reading`. Side panels
  use `w-panel` (30 rem).
- Card lists use `CARD_GRID` (`lib/pageLayout.ts`), the same columns as `AlertCards`, so a
  lone last card sits under the first card above at its width, never half width. Put it
  inside its own `@container`, so the columns follow the space the list is given (a
  full page or a main column beside an aside).
- Buttons and tabs are at least 40 px tall on a phone and 32 px on a desktop (`Btn`,
  `SegmentedControl` and `MoreActionsMenu` do this).
- A page's few numbers are one `StatLine` (ADR 0081): label and value at body size, a dot
  for the tone, the old tile's sub-line as `detail` (hover text, and spoken). A number
  that filters is a toggle (`onClick`, `active`); one that opens a list is a link (`to`,
  `linkText`). `StatCard` tiles are for dashboards that chart many numbers. A snapshot with
  a name and a freshness pill is a `StatLineSection`; `useStatLineItems` turns a page's old
  tile props into its items (accent → dot, sub-line and ⓘ → hover).
- The page header is two lines: the title with its actions, then the purpose across the
  full width (on a phone the purpose comes before the actions). It sits 12 px over its tabs.

### Lists and numbers are dense (ADR 0081)

The owner, 2026-12-02: "so much wastes space, so much floating elements and containers
and texts … not minimally dense". Density comes from removing boxes, not from smaller type.

- A list is rows split by `divide-y` hairlines under the section's rule (ADR 0099: no
  surface around the list). No card per row and no box inside a row (`ProposedFix bare`, `ScreensFindingActions compact`).
- A row: the state (dot and word) in a fixed column, the title on one line from `sm` up
  with the whole title on hover (two lines on a phone), the one next step at the row's end.
  A muted second line holds the reason or the fix, cut to one line until the row opens.
- Say a thing once: a sentence that repeats the section counts is `sr-only`; a short list
  the table below also shows is one line with the next ones behind a disclosure; a hint
  joins the pager line instead of taking a bar.
- Filters are the list's header, inside its surface (`ReportsFilterBar embedded`); rarely
  used selects sit behind "More filters", which stays open while one of them is set.
- Secondary actions (copy an address, open in a new tab) go under `MoreActionsMenu`, with
  their test ids kept.
- It holds for every project, not the one you test with (owner, 2026-12-02): no numbers
  draws no `StatLine`; a wrapped line never starts with its "·"; long labels and titles
  truncate or break (`wrap-break-word`) instead of widening the page; with many apps the
  `AppGroupSection` header wraps its counts under the name rather than cutting the name.
  Check a phone width against `main`'s scroll width, not the document's: `main` scrolls.

### One level of card

- A topic is **one card**, and its contents are **rows separated by a hairline**:
  `SettingsList` (title, one-sentence description) holding `SettingsRow`s, both in
  `components/settings/SettingsRow.tsx`.
- No card inside a card. Don't wrap text in `ContainedBlock`, callout boxes or
  `SettingsCard`-style frames to "group" it. Use a row, a divider or white space.
  `Card` enforces it for `ContainedBlock`: inside a card the block draws no box (a tinted
  one keeps a 2 px rule in its hue); `boxed` is for a code well that must read as one.
- A row's next step is a quiet `sm` button with a small icon in its intent's hue (`IntentDot`),
  the same weight on every row; the sealed icon (ADR 0130) carries the urgency, not a filled block.
- Selectable option tiles (radio cards) and pop-over dialogs are controls, not
  wrappers, so they may sit inside a row.
- Endpoints, ids, raw counts and other developer-only values go in the collapsed
  `DeveloperDetails` disclosure at the bottom of the page.

### A row has five parts

| Part | What it is |
| --- | --- |
| Icon | `BrandIcon` for a third-party service, a console icon for a Mushi setting |
| Name | `text-sm font-medium`, the noun the user knows ("Slack channel", not "slack_channel_id") |
| Purpose | One plain-English line: what this does for you |
| Status | `RowStatus` — the shared `ConnectionStatus` chip plus the reason in `text-sm` |
| Action | The one obvious button. A problem's fix sits next to the problem |

Fields and lists that belong to the row go in its body, under the text.

### One status language

Use `ConnectionStatus` (`components/ui/ConnectionStatus.tsx`) and its six words.
Don't invent "healthy", "active", "validation needed" or other synonyms.

| State | Says | Use when |
| --- | --- | --- |
| `working` | Working · "Verified 2h ago" | It was checked and passed. Never without evidence |
| `attention` | Needs attention · the reason | It failed, expired, ran out, or should be removed. Always offer the fix |
| `expiring` | Expires in N days | A known expiry date is close (keys warn 7 days ahead) |
| `paused` | Paused · what stops | Somebody paused it: slate pause sign, a Resume button, no history bar. Never counted as a problem, always listed |
| `not_connected` | Not connected | Nothing is set up; the action connects it |
| `checking` | Not checked yet | Saved, but Mushi has no proof it works. Never shown as working |

#### Checks, verdicts and stages: four words (2026-12-05)

A connection says the words above. Anything else with a state (a check on Security, a
health row on Home, a worker, a stage) says one of these, through `StatusWord`
(`components/ui/StatusWord.tsx`, words in `lib/statusWords.ts`), with its reason after it:

| Word | Mark | Means |
| --- | --- | --- |
| OK | ✓ | Checked recently; nothing needs you. Never without a check behind it |
| Needs you | ◷ amber, ✕ red when it blocks | A person must look. The count and reason follow |
| Not checked | ○ | No proof either way: never ran, older than 7 days, ran only in part, or not set up |
| Running | ● | A check is running now |

"Partly checked", "To fix", "Blocks", "Healthy" and "Go there" are retired. Severity is the
mark's colour and the count's words ("2 serious"), never a fifth word. A link says where it
goes ("Set it up", "Open Fixes").

Amended 2026-12-15 (owner's review r4, P0-2; Proposed in ADR 0069's amendment of that day): the seven
promises have their own state language (`apps/admin/src/lib/promiseTiles.ts`: Meets target, Partly
checked, Needs you, Measured no target, Can't tell yet, Not measured, Planned, Predicted), each with
its own mark. "Partly checked" is a promise state there, never one of the four status words.

Amended 2026-12-16 (owner's console audit): a share held to "at least X" is a sample, so it is
judged by its 95% Wilson interval (`apps/admin/src/lib/uncertainty.ts`, one rule for the tiles,
Experience goals, Triage grading's header and its weekly bars). Meets target means the whole interval is at or above
the target, Needs you means it is all below, and **Can't tell yet** means it straddles the target
(grey, never a colour flip at the line). A count held to "none" is a fact, not a sample, and keeps
its exact rule. Chips say units in words ("7 days", "3 reports"); only ms, KB, MB, GB, px and % may
follow a number as a code (`check:prose-budget` over source, the comprehension guard over rendered
pages). An (i) opens on tap as well as on hover.

Enforced in code (2026-12-06): `apps/admin/src/design-system/status-words.test.ts` fails on a
string literal that is exactly a retired word ("Healthy", "Failing", "Passing", "Degraded",
"Partly checked", "Having trouble", "Broken", ...). A file keeps one only where the word names a
set of items or a fact, not a state ("Failing" tests as a filter), listed there with its reason;
the list only shrinks.

#### A page must read: the comprehension guard (2026-12-05)

The owner, 2026-12-05: "many uiux is not making any sense". Function tests passed while one
card said the same sentence twice, printed a CLI command in a status line and showed 100 raw
`schema.table.policy` names. `lib/comprehension.ts` reads a rendered page the way a person
sees it (a closed `<details>` shows only its summary) and lists:

- a sentence of 6+ words said twice;
- a schema-qualified SQL name, a UUID or a CLI command outside a closed `<details>`;
- a status word outside the four above.

A page's test asserts `comprehensionProblems(container)` is `[]`;
`design-system/comprehension.test.tsx` keeps the list of covered pages, which only grows.
Raw values a person may want go behind `Details` (`components/ui/Details.tsx`) inside a row,
or `DeveloperDetails` at the bottom of a page.

- Work statuses out in a pure function with tests (`keyStatus.ts`, or
  `connectionStateFrom`), and have every place that counts them (banner, tab
  badge, row) read that same function on the same data, so two places can't
  disagree.
- If data is missing, say "Not checked yet". Never fake "healthy" or "0".

### Draw the state: the signal kit

A page shows a state as a mark and a number as a bar. It doesn't describe either
in a sentence. The parts live in `apps/admin/src/components/signal/` and every
page uses the same ones. The CI runners page (`/ci`) is the reference build.

| You have | Use | It draws |
| --- | --- | --- |
| Problems that need the user | `AlertCards` | Worst first: severity shape, the app, the problem, one big number, one action |
| A run state | `StatusMark`, `StatusPill`, `RunBar` | running, passed, failed, waiting, slow, idle or cancelled, each with its own colour and glyph; running also pulses |
| A severity with no run state | `StatusGlyph` | ▲ critical (largest, with "!"), ◆ serious, ● ok (small dot), □ info and ○ off (outlines). Solid means a person is needed; the box is 12 px for all |
| A label (a state, a tag, Beta, a plan, a platform) | `Badge` | `info`, `success`, `warning`, `danger`: a dot and the word; `neutral`: an outlined tag on the panel colour |
| A score | `ScoreBadge` | `4/10` as a numeric pill, its band (poor, fair, good) as the dot |
| A bug's severity as words | `SeverityPill` | ▲ Critical, ◆ High, ● Medium, ○ Low: the glyph in the severity colour, then the word |
| A count | `CountBadge` | Plain digits for inventory; a solid pill when it needs you; 99+ cap |
| Rows × columns of numbers | `HeatGrid` | Each cell graded on its column's scale, with the number inside and a legend |
| A duration, share or progress | `BarCell`, `ThresholdBar` | A bar beside the number; the number stays as text |
| An age | `AgeCell`, `StuckAgeBar` | Darker as it gets older, split into 0–3 d, 3–7 d, 7–30 d and 30 d+ |
| A change since the last visit | `ChangeChip` | ▲ +3 or ▼ −2, red when worse |
| Stages with counts | `StageTrain` | Drafted 4 → CI 2 → Ready 1; only a stuck stage takes a colour |
| A Web Vital | `VitalBadge`, `VitalText` | LCP 7.4 s graded good, needs work or poor against Google's thresholds |
| A name that is not a state | `Chip` | A provider, an app or a parameter |
| More than one action on a row | `MoreActionsMenu` | One primary button, the rest under **More** |

Rules:

- **Red means a failure, or the action that fixes one (2026-11-18, amended 2026-11-27,
  [ADR 0071](./adr/0071-chips-have-an-edge-and-actions-take-an-intent-colour.md)).** `--color-brand`
  is ink: near-black on light and near-white with dark words on dark, for primary buttons,
  active tabs and crumbs. Amber is left for warnings and, on dark, the word mark (`brand-mark`). Selection (a selected segment, an on switch, an unread dot) uses the violet
  `accent`, as an edge, not a wash. Vermillion stays the docs, marketing and widget colour.
  A filled "Fix it" is ink like every first action, also where it starts the agent; only its icon is
  red, and only while it is not the filled one ([ADR 0163](./adr/0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) §3).
  On a wide screen "Copy the fix prompt" is the filled one for a bug, on a phone "Fix it" (§7). Any
  other red element is a bug.
- **A label is never a tinted box (2026-12-01,
  [ADR 0077](./adr/0077-labels-are-a-dot-and-a-word-not-a-tinted-box.md)).** A tint hugging
  12px words read as a highlighter mark, with or without its edge. A state or severity is a
  coloured dot (or glyph) and the word; a tag is outlined on the panel colour; a score is a
  numeric pill; a count is plain digits, or a solid pill when it needs you. Use `Badge`,
  `ScoreBadge`, `SeverityPill`, `StatusPill` or `CountBadge`. `CHIP_TONE` (tinted fill +
  `*-foreground` ink + `inset-ring`) is for surfaces only: banners (`Callout`), icon wells,
  buttons, selected tiles. ESLint `mushi-mushi/no-ad-hoc-tinted-chip` fails a hand-rolled
  `<span>` that paints a tone (a recipe, a page map or a `${tone}` variable); `pnpm check:tinted-text` fails a tinted fill with no edge.
- **A button says what kind of action it is (2026-12-07, [ADR 0130](./adr/0130-a-button-shows-what-kind-of-action-it-is.md)).**
  Every `Btn` has a `kind`: `save`, `fix`, `triage`, `run`, `send` (merge, message, publish, pay),
  `bring` (refresh, copy, import), `open`, `destructive` or `quiet`. `variant` only says how strong it is. Pick the kind
  from what the handler does, not from the label. Since ADR 0163 the kind shows in the icon and its hue,
  not in the fill. `pnpm check:button-kinds` fails a new `Btn` without one.
- **Actions take an intent, not a colour (2026-11-27).** Row and inline actions pass
  `intent` to `Btn` (or `btnClassName({ intent })`): `fix`, `triage`, `primary`, `neutral`, `destructive`
  (`lib/actionIntent.ts`). The hue is the severity's hue and stands in the icon; the fill is ink (ADR 0163).
- **Colour never works alone.** Every status has a shape or glyph too, so it
  reads without colour vision. Motion stops under `prefers-reduced-motion`.
- **Say a state once.** If a mark shows it, no sentence repeats it. Group
  repeated rows instead of listing them.
- **Unknown is not zero.** A cell with no data is hatched and says "no data".
- **Link the panels.** Wrap the page in `HighlightProvider` and give each row
  `useLinked(keys, primary)`. Pointing at a row lights the same app or job in
  every panel; a click pins it and Escape clears it.
- **Grade with `scale.ts`.** `heatClass`, `failClass`, `divergeClass` and
  `badnessClass` map a number to a colour step from the ramps in
  `styles/theme-tokens.css`. Don't pick colours per page.
- **Readable first (2026-12-01, [ADR 0078](./adr/0078-the-console-reads-at-14px-with-one-header-and-card-per-topic.md)).**
  This replaced "Stay dense". The console is read by people who are not experts.
  Hierarchy, size and white space make a page readable. Labels stay small (ADR 0077),
  but the words around them do not.
- **Readable and dense (2026-12-02, [ADR 0081](./adr/0081-lists-are-rows-and-numbers-are-one-line.md)).**
  The type stays at 0078's sizes; the space goes. Lists are rows on one surface, a page's
  numbers are one line, and nothing is said twice.

```tsx
<HighlightProvider>
  <AlertCards alerts={alerts} label="Apps that need you" emptyText="No app needs you right now." testIdPrefix="portfolio" />
  <HeatGrid columns={columns} rows={rows} />
</HighlightProvider>
```

The caller ranks the alerts; `AlertCards` only lays them out.

### Real service icons

- `BrandIcon` (`components/ui/BrandIcon.tsx`) takes an id, a name or a domain
  (`"anthropic"`, `"Microsoft Teams"`, `"linear.app"`).
- Panels, tabs and pages take their icon from one list, `components/ui/titleIcons.tsx`: a panel
  (`Section`, `SettingsList`) by its title, a tab by its label, a page by its sidebar entry. Add the new title or label
  there; `titleIcons.test.tsx` fails for a fixed title without one. A tab strip draws icons only
  when every tab has one.
- Beside a service, account or model name use `BrandName`, with `modelBrand(id)` for a model; for a
  number that covers several makers use `BrandRow`.
- Its marks are vendored in `brandMarks.ts` (Simple Icons, CC0; Firecrawl and
  Browserbase from their own sites). Nothing is fetched at runtime, because the
  admin CSP blocks favicon CDNs and fetching would leak which tools you use.
- Pass `decorative` when the name is printed beside the icon, so screen readers
  don't read it twice. Pass `mono` for a single-colour mark.
- Near-black marks draw in the text colour automatically, so they show on the dark theme.
- To add a service, add its Simple Icons path to `brandMarks.ts` with an
  allowlist comment on the brand colour, and add an alias in `BrandIcon.tsx`.

### Plain language

- Name things by what they do for the user: "Your AI keys", not "BYOK";
  "Web research", not "Firecrawl BYOK". Keep the old term as a command-palette
  keyword (`paletteKeywords` in `navRegistry.ts`) so search still finds it.
- Never show raw error codes, probe statuses (`error_auth`) or UUIDs. Route key
  and provider errors through `lib/byokErrors.ts` (`describeByokError` for
  request failures, `describeByokTestResult` for a Test key result). Ids may
  appear only in small monospace or a tooltip.
- Important text (status reasons, problems, next steps) is `text-sm` (14 px). `text-xs`
  (14 px, in a greyer ink) is for a caption or a hint under it. `text-2xs` and `text-3xs` (12 px) are for
  metadata only (times, ids, a count beside a word).
- Diagrams render labels at 12 px or more at their default zoom.

### Paid screens (2026-12-17)

A screen that asks for money, or says what money buys, is a paid screen: `/billing`, the plan
comparison, the change-plan dialog, upgrade prompts and pills, and the Stripe Checkout page we
configure. The owner said the family's paid pages "look like scam pages". Each rule below answers
something a buyer checks before they trust a price (Apple *Auto-renewable subscriptions*, Google Play
subscriptions policy, NN/g *Communicating Trustworthiness*).

- **The billed amount is the headline price.** An annual plan shows "$290 a year" first and largest;
  "works out to $24.17/mo" and the saving sit under it, smaller. Never lead with a per-month figure
  for something billed yearly.
- **Terms sit beside the price, at body size.** Billing period, auto-renewal, how to cancel and the
  currency are `text-sm`, next to the plans, not `text-2xs` fine print.
- **Say when tax is extra.** The Stripe prices are tax-exclusive with automatic tax, so every price
  display says "plus tax where it applies" (docs: `PRICING_TAX_NOTE` in `apps/docs/lib/public-copy.ts`).
- **No unsourced social proof.** No "Most popular", "Best value" or similar badge unless real
  numbers back it; the recommended plan is shown by its filled button alone.
- **Every claim is true against the code and the plan catalog.** A feature row reads the plan's own
  flag, unless an Accepted ADR puts the feature on every plan (the audit log, ADR 0090). Support
  promises come from the plan's `sla_hours`; Free gets the public promise (community support). SOC 2
  is "evidence collection, not a certification", the same words as the public pricing page.
- **One name per plan.** Free, Builder, Studio, Enterprise: the plan's `display_name`, never an id
  (`indie`, `pro`) or a retired name ("Pro"). No all-caps pills.
- **No pressure chrome.** No looping or attention motion on a buy button or a nudge (`animate-*`),
  no crowns, sparkles or gold, no countdowns, no gamified overlays on the payment step. One primary
  button, on the recommended plan only for an upgrade; nothing pre-selected toward the most
  expensive plan.
- **Say what happened, not what we hope.** After Stripe redirects back, the plan may not have
  changed yet: "Payment received. Your plan updates here within a minute", not "your plan is
  updated". The message stays on the page until it is closed, and a closed checkout says nothing
  was charged.
- **Say who sells.** The plan picker, the Plans tab and a paid plan name the seller, "Sold by
  Kensaurus LLC, Japan", with Terms, renewal and refunds, Privacy, the 特定商取引法 page and the
  support email (`SellerNote`). No wording the legal pages don't have. The registered full-width
  name stays on the Japanese page: in an English font it draws spaced out
  (`english-ui-letters.test.ts` keeps full-width Latin letters out of the UI).
- **Only the buyer's money, in the buyer's words.** No internal cost ("COGS", the platform's own AI
  cost) and no jargon ("BYOK", "truth layer") on a paid screen. A failed payment gives the amount,
  the date and what happens next. A projected bill is never lower than what the server lets the
  team run up: the spend cap bounds overage on top of the base price.
- **The checkout page names the product.** Every Checkout Session sets `branding_settings` (display
  name "Mushi Mushi" and the app icon), because the Stripe account is shared across apps.
- **Prices agree everywhere.** The public pricing rows, the docs estimator and the plan catalog in
  the migrations are checked against each other.

Checks: `apps/admin/src/design-system/paid-screen.test.ts` (no `animate-*`, `uppercase`, "Pro",
compliance overclaims, popularity claims, "COGS" or "truth layer" in `components/billing` and
`BillingPage`), `packages/server/src/__tests__/billing-projection-parity.test.ts` (the projection
follows the server's gate),
`apps/admin/src/components/billing/paidTrust.test.tsx` (billed price first, support promise from the
plan), `apps/docs/lib/pricing-parity.test.ts` (prices agree) and
`packages/server/src/__tests__/checkout-terms.test.ts` (checkout branding).

### Remembered UI state

- Use `usePersistentState(key, default, { projectId, version, validate })` from
  `lib/usePersistentState.ts` for anything a user would expect the console to
  remember: the last tab, open disclosures, list filters, the sidebar mode.
- Keys are `mushi:ui:<projectId>:<key>`, or `mushi:ui:<key>` for console-wide
  state. Values are versioned (`{ v, value }`). Bump `version` when the shape
  changes, and pass `validate` so a removed option falls back to the default.
- Every storage access fails safe: a private window or blocked storage just
  means the default.
- A `?tab=` (or other URL) value always wins over the remembered one.
- This is for per-browser convenience only. State that must be shared or
  reliable belongs in the database.

## Related

- Motion rules: [`docs/MOTION.md`](./MOTION.md) (`pnpm check:motion`)
- Docs vs marketing-ui landing split: [`docs/docs-site/LANDING-SYSTEMS.md`](./docs-site/LANDING-SYSTEMS.md)
- Admin UX burndown: [`docs/admin/UX-UNIFICATION-BURNDOWN.md`](./admin/UX-UNIFICATION-BURNDOWN.md)

## Adopting a new surface

1. Depend on `@mushi-mushi/brand` (editorial) and/or `@mushi-mushi/core` (widget).
2. Wire `eslint-plugin-mushi-mushi` `recommended` in the package eslint config.
3. Add the package path to `scripts/check-design-tokens.mjs` scan roots if it uses Tailwind semantic classes.
4. Do **not** invent a fourth palette — extend `brand.tokens.json`.

## Verification

```bash
pnpm check:design          # tokens + brand freshness + parity + motion + chip + audits
pnpm --filter @mushi-mushi/admin lint typecheck
pnpm --filter @mushi-mushi/web test
pnpm --filter @mushi-mushi/docs lint
```

Visual regression: Playwright dogfood specs  
`examples/e2e-dogfood/tests/admin-chrome-budget.spec.ts` and  
`examples/e2e-dogfood/tests/admin-visual-regression.spec.ts`  
(no Storybook/Chromatic in-repo by design — extend Playwright baselines first).

## Voice

Public marketing: [`docs/marketing/VOICE.md`](./marketing/VOICE.md) + `pnpm check:public-voice`.  
Console body text is at most 18 words: longer copy becomes a mark, chip or bar, or moves into a tooltip, help or a closed disclosure (ADR [0099](./adr/0099-the-console-is-flat-ruled-and-dense.md) amendment 2026-12-15, Proposed; `pnpm check:prose-budget`, a ratchet on `scripts/prose-budget-baseline.json`).  
A line the person must act on (a setup step, a warning, a money limit) never moves behind the (i): `<HelpNote lead={…}>` keeps it on screen with the (i) beside it, and the guard counts the `lead` as body text.  
Console microcopy: prefer `apps/admin/src/lib/copy.ts`; `pnpm check:console-voice` bans VOICE.md corporate lexicon in admin TSX strings.
It also bans the leftover internal words of the 2026-12-01 re-check (R20) in readable strings and JSX text, comments excepted: say "Start a fix" or "Send to my worker", not "Dispatch"; "review changes", not "follow-ups"; "the apps on your own computer", not "work lanes"; "setup items", not "blueprint parts". Dates use one format, `consoleDate` in `lib/format.ts` ("1 Dec 22:07", with the year only when it is not this one).
