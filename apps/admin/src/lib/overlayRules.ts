/**
 * FILE: apps/admin/src/lib/overlayRules.ts
 * PURPOSE: The rules every header overlay keeps, checked on a rendered panel (owner 2026-12-06:
 *          popovers read as boxes inside boxes, with scroll inside scroll and terminal type).
 *
 *   - one surface: nothing inside the panel draws a full border (a card inside the card); a form
 *     field keeps its outline;
 *   - no scroll inside the panel: the page or the drawer scrolls, never a box in it;
 *   - mono only for code: `font-mono` only on <code>, <kbd>, <pre> or <samp>;
 *   - a popover is at most 360 px wide (a drawer or modal passes `maxWidthPx: null`);
 *   - on a phone every control is at least 40 px tall (`min-h-10` or more, plain or `max-sm:` /
 *     `pointer-coarse:`), so a thumb can hit it (lead 2026-12-06, the 390 px re-check).
 *
 * Test-only (excluded from knip's production project, like comprehension.ts).
 */

const FULL_BORDER = /^border(-\d+)?$/
const INNER_SCROLL = /^(overflow|overflow-y|overflow-x)-(auto|scroll)$/
const CODE_TAGS = new Set(['CODE', 'KBD', 'PRE', 'SAMP'])
/** A field keeps its outline: it is a control, not a card inside the card. */
const FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

/** Tailwind width classes to px: `w-[22.5rem]`, `w-[360px]`, `w-80`. Null when there is none. */
function widthPx(classes: string[]): number | null {
  for (const c of classes) {
    const arbitrary = /^w-\[(\d+(?:\.\d+)?)(rem|px)\]$/.exec(c)
    if (arbitrary) return Number(arbitrary[1]) * (arbitrary[2] === 'rem' ? 16 : 1)
    const scale = /^w-(\d+(?:\.\d+)?)$/.exec(c)
    if (scale) return Number(scale[1]) * 4
  }
  return null
}

const CONTROLS = 'button, a[href], input, select, textarea, [role="option"], [role="tab"]'
const PHONE_TAP = /^(?:(?:max-sm|pointer-coarse):)?(?:min-h|h)-(?:1[0-9]|[2-9][0-9])$/

const classesOf = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)

/** Every break of the overlay rules, as readable lines; [] when the panel keeps them. */
export function overlayProblems(panel: Element, opts: { maxWidthPx?: number | null } = {}): string[] {
  const out: string[] = []
  const max = opts.maxWidthPx === undefined ? 360 : opts.maxWidthPx
  if (max !== null) {
    const w = widthPx(classesOf(panel))
    if (w === null) out.push('panel: no fixed width')
    else if (w > max) out.push(`panel: ${w}px wide (max ${max})`)
  }
  for (const el of panel.querySelectorAll('*')) {
    const cls = classesOf(el)
    const name = `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}"`
    if (!FIELD_TAGS.has(el.tagName) && cls.some((c) => FULL_BORDER.test(c))) out.push(`box inside the panel: ${name}`)
    if (cls.some((c) => INNER_SCROLL.test(c))) out.push(`scroll inside the panel: ${name}`)
    if (cls.includes('font-mono') && !CODE_TAGS.has(el.tagName)) out.push(`mono outside code: ${name}`)
    if (el.matches(CONTROLS) && !el.closest('[role="menu"]') && !cls.some((c) => PHONE_TAP.test(c))) out.push(`small tap target on a phone: ${name}`)
  }
  return out
}
