# 0077. Console labels are a dot and a word, not a tinted box

Status: Accepted 2026-12-01 at the owner's request, in response to the owner's report ("all the mushi
console has weird text floating in background color … the uiux and design
system of mushi console is broken … please fix thoroughly"). The owner reviews
it after deploy. Supersedes decision 1 of
[0071](0071-chips-have-an-edge-and-actions-take-an-intent-colour.md) for labels;
0071's tone scale, intent colours and severity glyphs stand.
Partly superseded 2026-12-02 by [0099](0099-the-console-is-flat-ruled-and-dense.md):
the outlined tag keeps a lighter outline and loses its panel fill.
Date: 2026-12-01

Related:
- Code: `apps/admin/src/lib/chipTone.ts` (`BADGE_*`, `DOT_TONE`, `GLYPH_TONE`,
  `COUNT_TONE`, `CHIP_TONE`), `apps/admin/src/components/ui/layout.tsx`
  (`Badge`, `ScoreBadge`, `CountBadge`, `SeverityPill`, `FreshnessPill`),
  `components/signal/StatusMark.tsx` (`StatusPill`), `components/signal/Chip.tsx`.
- Guard: ESLint `mushi-mushi/no-ad-hoc-tinted-chip`
  (`packages/eslint-plugin-mushi-mushi/src/rules/`).
- Proof: `packages/server/src/__tests__/console-tone-contrast.test.ts`.
- Docs: `docs/DESIGN-SYSTEM.md` ("A label is never a tinted box").

## Context

The console drew every label the same way: a tinted fill hugging 12px words,
with 1px of vertical padding and a 2–6px radius. Sev tags, plan tags, Beta,
sidebar counts, score badges on screen pictures, "Your own AI key", "Updated
now", "0 filed · 0 closed", PR states and run states all looked alike.

Two passes tried to fix the look and failed:
- **#1141 (2026-11-16)** removed the edges ("tint only"). The owner called it
  "bare background colour text … really bad".
- **ADR 0071 (2026-11-27)** put back a saturated `inset-ring` edge at 3:1 in
  the tone's hue, to read as a component. On the 2026-12-01 walk the owner
  called the result "weird text floating in background color".

The cause was the same both times: the label was a **class string**, not a
component. `CHIP_TONE` was pasted onto `<span>`s in 159 files (782
references), and each site chose its own padding and radius, mostly
`px-1 py-px rounded-sm`. A coloured box sized to its text, edge or not, reads
as a highlighter mark. Because there were dozens on one screen, colour
stopped meaning anything. The light theme made it worse: the tints sat at
chroma 0.06–0.08 behind 3:1 saturated outlines.

## Decision

1. **A label is one of five shapes, drawn only by a primitive.**
   - A state or a severity: a coloured 8px dot (or its glyph) and the word in
     `fg-secondary`. There is no box. `Badge tone|variant` (`info`, `success`,
     `warning`, `danger`), `SeverityPill`, `StatusPill`, `ResultChip`,
     `FreshnessPill`.
   - A tag (Beta, a plan, a platform, a branch, a SHA, a category): outlined on
     the panel colour (`bg-surface-raised`, a hairline `border-edge-subtle`,
     20px tall). `Badge` with `neutral` (the default) or `brand`, and `Chip`.
   - A score: a numeric pill on an opaque panel fill, with its band as a dot.
     `ScoreBadge` / `Badge variant="score"`.
   - A count: plain digits for inventory, and a solid pill (`warn-fill`,
     `danger`) with its own ink when the count needs you. `CountBadge`.
   - A status line in the sidebar: a dot and words. ("Your own AI key" is no
     longer a highlight.)
2. **`Badge` reads a recipe passed through `className`.** Many pages still
   look a tone up in their own map of class strings
   (`className={STATUS_TONE[s]}`). `Badge` reads the tone from that recipe
   (`toneFromClassName`), drops its fill, ink and edge
   (`stripRecipeColours`), and draws the label shape in that tone. Those
   callers changed with the primitive. New code passes `tone`.
3. **`CHIP_TONE` is for surfaces only.** Use it for banners (`Callout`), icon
   wells, buttons and selected tiles. Its `neutral` tone is now the outlined
   tag (`bg-surface-raised` + `edge-subtle`), not a grey wash.
4. **Muted tints are calmer.** Light-mode `*-muted` fills went from chroma
   0.05–0.08 to 0.025–0.045 at L 0.945–0.965. Dark-mode fills went from 0.05–0.08
   to 0.04–0.06. Ink on every fill still clears 6.4:1.
5. **Contrast proof.** In dark, light and high contrast, every label word
   clears 4.5:1 and every dot 3:1 on surface, raised and overlay. Count digits
   clear 4.5:1 on their fill, and ink on each tint clears 4.5:1. A new token,
   `sev-medium-dot`, exists because the light Medium yellow is 1.6:1 on white;
   the dot takes the olive step, at 3.45:1 or better.
6. **Guard.** `mushi-mushi/no-ad-hoc-tinted-chip` (error in the admin) fails
   an inline text element (`span`, `code`, `kbd` and similar) when it paints:
   - a tone recipe (`CHIP_TONE.<tone>`, a `*ChipTone()` helper, `STATUS_SOFT`);
   - a page map of class strings (`BUG_STATE_TONE[…]`, `STATUS_CHIP[…]`) at
     chip shape;
   - a tone variable (`${tone}`, `${chipCls}`, `${meta.pill}`) at chip shape
     and label size;
   - a literal tint with a text colour at label size.

   Icon wells (fixed squares), block banners and allowlisted lines pass. The
   neutral tag is not a tint, so `<code>`/`<kbd>` may wear `CHIP_TONE.neutral`.

## Consequences

- Most labels now carry no fill, and colour is left to the dot, the glyph,
  the Fix button and real problems. A screen with 20 states reads as text
  with a few coloured marks, not 20 coloured boxes.
- The tag's hairline is about 1.7–2:1. This is deliberate: it is a
  non-interactive label, so its words carry it (WCAG 1.4.11 asks no boundary
  of it). The 3:1 edges stay on tone surfaces and selected controls.
- `Badge` keeps its `tone` prop and all 0071 tone keys, so callers did not
  change meaning. Brand became a tag: on the light console brand is ink, and
  "brand" labels were facts (Beta, plan, web), not states.
- Plan tiers no longer take a status colour: a green "Studio" read as
  "healthy". The glyph tells the tiers apart.

## Rejected

- **Keep the tinted box with more padding.** A bigger tinted pill is still a
  coloured box behind words, and it brings back #1141's "bloated pills".
- **Drop the edge again (#1141).** The owner rejected that look on 2026-11-27.
- **A `before:` pseudo-element dot inside `CHIP_TONE`.** That would reshape
  all 782 references at once, but `CHIP_TONE` also paints icon wells, buttons
  and banners. A dot on a button is wrong, so labels moved to primitives
  instead.
- **Tone-coloured words beside the dot.** Two colour cues per label were
  louder than the problem allowed. The dot carries the hue, and an error line
  (`ResultChip` error, a failed dispatch) keeps its red ink.
