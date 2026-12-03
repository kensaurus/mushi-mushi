/**
 * FILE: apps/admin/src/lib/flatLayout.ts
 * PURPOSE: The console's layout is flat and ruled (ADR 0099, 2026-12-02: "stop
 *          using rounded container and nested container everywhere"). A
 *          section is a heading over a hairline, not a box. `Card` and
 *          `Section` keep their call sites, so this strips the box a caller
 *          still asks for through `className`: a fill, an all-round border, a
 *          radius, a shadow, a ring and side padding. Layout classes (grid,
 *          flex, gap, spans, heights, overflow) pass through untouched.
 */

/** Utilities that would draw a box around a section. Variant prefixes (`sm:`, `hover:`) are covered. */
const BOX_UTILITY = [
  // Fill: a section sits on the page colour. Tinted state fills (`bg-danger-muted`) stay; they carry meaning.
  /^bg-(surface|panel|card|chrome)(-[a-z]+)?(\/\d+)?$/,
  /^bg-gradient-/,
  // An all-round border or its colour. One-sided rules (`border-t`, `border-l-2`) stay.
  /^border$/,
  /^border-(0|2|4)$/,
  /^border-(edge|edge-subtle|edge-strong|panel-border|chrome-border)$/,
  // Radius of any size: a layout block is square.
  /^rounded(-[a-z0-9]+)?$/,
  // Lift.
  /^shadow(-[a-z0-9-]+)?$/,
  /^ring(-[0-9])?$/,
  /^ring-(edge|edge-subtle)$/,
  // Side padding: a ruled section lines up with the heading and the page edge.
  /^p-/,
  /^px-/,
  /^pl-/,
  /^pr-/,
]

/** Vertical padding the caller gave through `p-N` survives as `py-N`, so a tile keeps its height. */
function keepVertical(base: string, prefix: string): string | null {
  const m = /^p-(.+)$/.exec(base)
  return m ? `${prefix}py-${m[1]}` : null
}

/**
 * @public Remove box utilities from a class list. `p-3` becomes `py-3`, `sm:p-5` becomes
 * `sm:py-5`; every other box utility is dropped.
 */
export function flattenLayoutClasses(className: string | undefined): string {
  if (!className) return ''
  // A tinted card (`border border-warn-edge`) is a callout: its colour is the message, so it
  // keeps a 2 px leading rule in that colour instead of losing its edge.
  const toned = /(^|\s)border-(warn|danger|info|ok|brand|accent)\b/.test(className)
  const out: string[] = toned ? ['border-l-2'] : []
  for (const token of className.split(/\s+/)) {
    if (!token) continue
    const cut = token.lastIndexOf(':')
    const prefix = cut >= 0 ? token.slice(0, cut + 1) : ''
    const base = cut >= 0 ? token.slice(cut + 1) : token
    if (toned && /^border-(warn|danger|info|ok|brand|accent)\b/.test(base)) {
      out.push(token)
      continue
    }
    if (!BOX_UTILITY.some((re) => re.test(base))) {
      out.push(token)
      continue
    }
    // Hover and focus fills on an interactive section stay: they are the click affordance.
    if (/^(hover|focus|focus-visible|active|group-hover):/.test(prefix) && base.startsWith('bg-')) {
      out.push(token)
      continue
    }
    const vertical = keepVertical(base, prefix)
    if (vertical) out.push(vertical)
  }
  return [...new Set(out)].join(' ')
}
