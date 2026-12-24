# Admin design-system reference

Authoritative catalog for Design System v2 primitives used in the operator console.

## Three-layer token model

| Layer | Source | Consumed by |
|-------|--------|-------------|
| **Primitives (DTCG)** | [`packages/brand/tokens/brand.tokens.json`](../../../../packages/brand/tokens/brand.tokens.json) → `pnpm build:brand-tokens` → [`packages/brand/src/editorial.css`](../../../../packages/brand/src/editorial.css) + `tokens.generated.ts` | Public/marketing (`--mushi-*`), docs, editorial pages |
| **Semantic (`@theme`)** | [`apps/admin/src/index.css`](../index.css) → [`styles/theme-tokens.css`](../styles/theme-tokens.css) (+ modes / ask-mushi / components partials) — oklch color roots, spacing, type scale | Operator console Tailwind utilities (`bg-surface`, `text-fg-muted`, …) |
| **Component recipes** | [`lib/chipTone.ts`](../lib/chipTone.ts), [`lib/actionIntent.ts`](../lib/actionIntent.ts), [`lib/tokens.ts`](../lib/tokens.ts), [`lib/motion-tokens.ts`](../lib/motion-tokens.ts) | Badges, banners, posture chips, action intents, viz runtime |

**Rule of thumb:** never hand-roll `bg-*-muted text-*`, opacity chips (`bg-ok/15 text-ok`) or a grey `bg-surface-overlay` chip. Use a tone from `CHIP_TONE` (`ok · warn · danger · info · accent · brand · medium · neutral`) through a primitive below. Each tone is a tinted fill + its `*-foreground` ink + `inset-ring inset-ring-<tone>-edge`. The ring is inset, so chips never grow. For soft selected/pressed chips use `SELECTED_TONE` / `SELECTED_TONE_IDLE`. Prefer `editorial-*` utilities over raw `var(--mushi-*)` in operator TSX.

### Monospace only for code (2026-12-04)

Code, ids and commands go in `<code>`, `<kbd>`, `<pre>` or `<samp>`, which are monospace by default. Counts, times, money, versions in prose, names and labels use the normal face; give numbers `tabular-nums`, never `font-mono`. Guard: `src/design-system/mono-only-for-code.test.ts` counts `font-mono` on any other element per file; `mono-baseline.json` must equal each file's count, so a sweep lowers it and a new mono value fails. `MAX_MONO_OUTSIDE_CODE` (646) only goes down.

### One status vocabulary and a comprehension guard (2026-12-05)

A check, verdict, health row, worker or stage says **OK**, **Needs you**, **Not checked** or
**Running** through `<StatusWord state>` (`components/ui/StatusWord.tsx`, `lib/statusWords.ts`);
connections keep `ConnectionStatus`. Raw ids, SQL names and commands go behind
`<Details summary="what is behind it">` (`components/ui/Details.tsx`). A covered page's test
asserts `comprehensionProblems(container)` (`lib/comprehension.ts`) is `[]`: no 6+ word sentence
twice, no SQL name / UUID / CLI command outside a closed `<details>`, no other status word.
The covered list in `src/design-system/comprehension.test.tsx` only grows. Spec: `docs/DESIGN-SYSTEM.md`
("Checks, verdicts and stages", "A page must read").

### One level of panel (2026-12-18, ADR 0147)

On every page but the maps (`pageSurfaceForPath`, `lib/pageLayout.ts`) a top-level `<Section>` or `<Card>` is drawn as a panel by one rule in `styles/components.css`; nested ones draw nothing. Lead numbers: `KpiRow` + `KpiTile` with a `StackedShareBar` or `TargetMeter`. A trend: `DayColumns`. Guide: `docs/DESIGN-SYSTEM.md`.

### Flat, ruled layout (2026-12-02, ADR 0099)

| You need | Use | Not |
|----------|-----|-----|
| A page section | `<Section title>` or `<Card>`: a heading on a 1 px rule, no surface | a `rounded-* border bg-surface-raised p-4` div |
| A group inside a section | a nested `<Card>` (draws nothing) or rows with `divide-y divide-rule-subtle` | a card in a card, a `ContainedBlock` box |
| Tiles in a grid | rows of one table, or `.layout-grid` (column hairlines) | a grid of bordered tiles |
| A hairline | `border-rule` (section) / `border-rule-subtle` (rows, cells) | `border-edge` boxes |
| A secondary action | `<Btn variant="ghost">` on a row, `<Btn variant="link">` for text | a second primary in the section |
| A distribution or trend | `ScoreHistogram`, `StackedShareBar`, a chart with an axis tick and baseline | "11 need work · 31 OK · 31 good" prose |

Radius is for controls only (≤ 6 px). Guard: the `mushi-mushi/no-layout-box` lint rule fails a file with more hand-rolled rounded boxes than its number in `flat-layout-baseline.json`, and `src/design-system/flat-layout.test.tsx` (render checks, plus the baseline must equal each file's count) makes you lower that number when you remove a box; `MAX_LAYOUT_BOXES` (214) and `MAX_NESTED_SECTIONS` only go down. A leftover neutral box in page content is drawn flat by the transitional net in `styles/components.css`; a tinted one keeps its tint and a 2 px leading rule; `data-keep-frame` keeps its frame.

### Label, count, banner and action primitives (2026-12-01, ADR 0077; actions ADR 0071)

| You need | Use | Not |
|----------|-----|-----|
| A tag: plan, "Beta", "you", "Local dev", a platform | `<Badge>Beta</Badge>`: an outlined tag on the panel colour (`neutral`, the default, or `brand`) | `<span className="bg-brand-subtle text-brand px-1">` |
| A state with no run glyph ("Serious", "Ready to review") | `<Badge tone="danger">` or `variant="danger"` (`info`, `success`, `warning`, `danger`): a dot and the word, no box; `dot` keeps a neutral state in the same shape; `icon` replaces the dot | a tinted box hugging the word |
| A score | `<ScoreBadge score={4} />` → numeric pill `4/10` with its band as the dot | `<Badge tone={scoreTone(n)}>` |
| A bug severity | `<SeverityPill severity="critical" short />` → "▲ Crit" | tinted "Crit" text, colour alone |
| A run state (queued / running / succeeded / failed) | `<StatusPill status="passed" label="Succeeded" />` (signal kit) | `Badge className={runStatusChipTone(…)}` for a run |
| A count (sidebar, tab, "+3") | `<CountBadge count={n} label="13 pages" />` plain digits; `tone="danger"` / `"warn"` a solid pill when it needs you | coloured digits, a tinted wash |
| A keyboard shortcut | `<Kbd>Ctrl</Kbd><Kbd>K</Kbd>` | grey text |
| Tabs / views | `SegmentedControl`: selected = raised tile + accent edge | an accent wash on the label |
| A banner or note | `<Callout tone="info">` (tone edge, 2px leading bar, default icon) | `<p className="bg-info-muted …">` |
| A row or inline action | `<Btn intent="fix">Fix →</Btn>`, `intent="triage"`, `"primary"`, `"neutral"`, `"destructive"`; `btnClassName({ intent })` when it can't be a `Btn` | per-page `bg-brand text-brand-fg` pills |
| Freshness | `FreshnessPill` | — |

Intent → colour: `fix` = solid danger red (the Critical hue), `triage` = solid amber `warn-fill` with **dark** ink (white on yellow fails AA; this is the High hue), `primary` = brand, `neutral` = ghost, `destructive` = red confirm (never a row action). The map is in `lib/actionIntent.ts`. "Fix it" in the Bugs panel is the black primary: it opens the checklist, and the button that starts the agent is red (ADR 0147 decision 7).

**Don't:** hand-roll a label `<span>` with a tone (ESLint `mushi-mushi/no-ad-hoc-tinted-chip`), put text on a flat tint with no edge, append `border`/`ring-1` to a `CHIP_TONE` recipe, or mix your own `/50` alpha. A heat-map cell, a full-width diff line, or a preview of the host app's own palette may keep a fill; mark it `// mushi-mushi-allowlist: <reason>`.

Gates: `pnpm check:tinted-text` (`scripts/audit-tinted-text.mjs`, also in `lint:tokens` and `check:design`), ESLint `mushi-mushi/no-raw-semantic-on-muted` and `no-redundant-border-on-chip-tone`, `scripts/audit-chip-contrast.mjs --strict`. Contrast proof for every tone, edge and intent fill in dark / light / high contrast: `packages/server/src/__tests__/console-tone-contrast.test.ts`. Inventory and readability numbers: [`docs/design/tinted-text-inventory-2026-11-27.md`](../../../../docs/design/tinted-text-inventory-2026-11-27.md).

### Container-query responsive grids (Wave 2)

Reusable cards that split into columns must respond to **their own width**, not the viewport — otherwise nesting a `lg:grid-cols-2` card inside a page-level `xl:grid-cols-2` squeezes content to ~¼ width on wide screens.

```tsx
<div className="@container/sdk">
  <div className="grid gap-4 @2xl/sdk:grid-cols-2">…</div>
</div>
```

- Put `@container/{name}` on a **wrapper**; put `@*\/{name}:grid-cols-*` on the **child grid**.
- Prefer named containers when nesting.
- Ban nesting a viewport `md:/lg:/xl:grid-cols-*` inside another at an equal-or-smaller breakpoint.

Editorial (`data-mushi-theme`) and operator (`data-theme`) stacks stay intentionally separate. The SDK widget uses [`packages/core/src/design-tokens.ts`](../../../../packages/core/src/design-tokens.ts).

Regenerate editorial primitives:

```bash
pnpm build:brand-tokens
```

## PagePosture slot recipes

| Recipe ID | Reference route | Slots |
|-----------|-----------------|-------|
| `status-only` | `/anti-gaming` | Status banner |
| `status-snapshot` | `/audit` | Banner → SnapshotStrip |
| `status-snapshot-guide` | `/rewards` | Banner → SnapshotStrip → Guide/Readout |

### Canonical page order

```
PageHeaderBar
PagePosture (≤2 rows Beginner · ≤3 Advanced)
SegmentedControl (scrollable when 4+ tabs)
Primary work UI
```

### Guardrails

- ESLint `mushi-mushi/no-hand-rolled-tablist` — warn on `role="tablist"` in `*Page.tsx`
- ESLint `mushi-mushi/no-missing-page-posture` — warn when operator pages omit `PagePosture`
- ESLint `mushi-mushi/no-raw-semantic-on-muted` — error on WCAG-failing chip pairings
- ESLint `mushi-mushi/no-redundant-border-on-chip-tone` — warn when appending `border` / `ring-1` onto CHIP_TONE recipes (they carry their inset ring edge)
- `node scripts/audit-tinted-text.mjs --strict` — CI gate: no text on a tinted fill without an edge (`pnpm check:tinted-text`)
- ESLint `mushi-mushi/no-text-3xs-on-interactive` — error (12px floor on buttons/links)
- ESLint `mushi-mushi/no-ad-hoc-tinted-chip` — error: a hand-rolled label `<span>`/`<code>` that paints a tone recipe, a page tone map or a tinted wash (ADR 0077)
- ESLint `mushi-mushi/no-allowlist-jsx-textnode` — error (`// mushi-mushi-allowlist` as JSX child text; use `{/* … */}` or attribute-line `//`)
- `node scripts/audit-chip-contrast.mjs --strict` — CI gate for muted **and** opacity chip contrast drift
- `node scripts/check-design-tokens.mjs` — unknown roots, hex, raw `var(--mushi-*)` in operator TSX, theme pairs, and retired forms (`err`, `warning`, `warning-foreground`, `*-subtle`, `surface-2/3`, `fg-primary`, `duration-micro`, `text-label/body/title/heading/display`, the old `--z-*` names, bracketed z-index literals and bare z-index utilities above 50, hand-written keycap / overlay shadows; decision log in [`docs/design/housekeep-design-state-2026-10-16.md`](../../../../docs/design/housekeep-design-state-2026-10-16.md))
- Finding severity chips (error / warn / info) use `FindingSeverityBadge`; PR state chips use `prStateChipTone()` / `PR_STATE_TONE_KEY` from `lib/chipTone.ts`
- Stacking: Tailwind `z-0`…`z-50` inside the app shell, `z-(--z-toast | --z-alert | --z-top)` above it
- `node scripts/audit-admin-hint-duplication.mjs` — PageHeaderBar hint dedupe audit
- Playwright [`examples/e2e-dogfood/tests/admin-chrome-budget.spec.ts`](../../../../examples/e2e-dogfood/tests/admin-chrome-budget.spec.ts) — posture row budget + contrast spot-checks (`/health`, `/reports`, `/marketplace`)
- Playwright [`examples/e2e-dogfood/tests/admin-visual-regression.spec.ts`](../../../../examples/e2e-dogfood/tests/admin-visual-regression.spec.ts) — visual baseline (extend before adding Storybook/Chromatic)
- Page layout, one job per view: [`docs/design/one-job-per-view.md`](../../../../docs/design/one-job-per-view.md)
- Cross-surface governance: [`docs/DESIGN-SYSTEM.md`](../../../../docs/DESIGN-SYSTEM.md)
- Finished burndown: [`docs/archive/plans-2026-07/plan-uiux-unification.md`](../../../../docs/archive/plans-2026-07/plan-uiux-unification.md)
- Wave 2 Connect/chrome: [`docs/admin/CONSOLE-UIUX-UNIFICATION-WAVE2.md`](../../../../docs/admin/CONSOLE-UIUX-UNIFICATION-WAVE2.md)

See also: `docs/admin/UX-UNIFICATION-BURNDOWN.md` (chrome wave — closed); this token/CSS debt pass is the follow-on.
