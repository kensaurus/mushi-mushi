/**
 * FILE: scripts/page-layout/targets.mjs
 * PURPOSE: WCAG 2.2 2.5.8 Target Size (Minimum), measured in the page (owner's console audit,
 *          2026-12-16: Home had 39 of 51 controls under 24 px, Bugs 115 of 173). One rule, used by
 *          check-page-layout's C8 and by any live measurement, so the guard and the numbers agree.
 *
 *          A target passes when its hit box is at least 24 × 24 CSS px: the element's box, or the
 *          invisible hit area the console grows around it (a positioned ::after, styles/base-and-
 *          density.css). Links inside a sentence are exempt (2.5.8's inline exception), and a form
 *          field is measured by the label that wraps it (clicking the label works it).
 *          2.5.8 also lets an undersized target pass when nothing else is within 12 px of its centre;
 *          the console passes that everywhere already, so the audit's box rule is the one held here
 *          (owner's console audit: a control should be easy to hit, not just far from others).
 *          `spacingOnly` counts the targets that pass only by that exception, for the record.
 *          Targets: visible links, buttons, summaries, form fields and role=button/tab/checkbox/radio/
 *          switch/menuitem inside <main>, without open dialogs.
 *
 * `smallTargets` is a function source to run with page.evaluate; it returns the failing targets.
 */

/** Runs in the page: the targets whose hit box is under 24 × 24 (outside sentences), as { what, w, h }. */
export function smallTargets() {
  const MIN = 24
  const R = MIN / 2
  const sel = 'a[href], button, summary, input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"]'
  const root = document.querySelector('main') ?? document.body
  const visible = (e) => {
    if (e.closest('[role="dialog"], dialog[open], [aria-hidden="true"], [hidden]')) return false
    const r = e.getBoundingClientRect()
    const s = getComputedStyle(e)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
  }
  // A control inside another control (an icon button inside a link) counts once, as the outer one.
  const all = [...root.querySelectorAll(sel)].filter(visible).filter((e) => !e.parentElement?.closest(sel))
  const rects = all.map((e) => e.getBoundingClientRect())
  const inSentence = (e) => {
    if (e.tagName !== 'A') return false
    const block = e.closest('p, li, dd, td, span[data-sentence]')
    if (!block) return false
    const own = (e.textContent ?? '').trim().length
    return (block.textContent ?? '').trim().length - own >= 12
  }
  // The hit box: the element, its wrapping label for a form field, and a positioned ::after hit area.
  const hit = (e, r) => {
    const label = /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) ? e.closest('label') : null
    const base = label ? label.getBoundingClientRect() : r
    const a = getComputedStyle(label ?? e, '::after')
    if (a.content === 'none' || a.content === 'normal' || a.position !== 'absolute') return { w: base.width, h: base.height }
    return { w: Math.max(base.width, parseFloat(a.width) || 0), h: Math.max(base.height, parseFloat(a.height) || 0) }
  }
  const small = all.map((e, i) => ({ e, r: rects[i], i, box: hit(e, rects[i]) })).filter(({ box }) => box.w < MIN || box.h < MIN)
  const centre = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const distToRect = (c, r) => Math.hypot(Math.max(r.left - c.x, 0, c.x - r.right), Math.max(r.top - c.y, 0, c.y - r.bottom))
  const fails = []
  let spacingOnly = 0
  for (const s of small) {
    if (inSentence(s.e)) continue
    const label = (s.e.getAttribute('aria-label') || s.e.textContent || s.e.getAttribute('name') || s.e.tagName).trim().replace(/\s+/g, ' ').slice(0, 28)
    fails.push({ what: `${s.e.tagName.toLowerCase()}:${label}`, w: Math.round(s.box.w), h: Math.round(s.box.h) })
    const c = centre(s.r)
    let clash = false
    for (let j = 0; j < all.length && !clash; j++) {
      if (j === s.i) continue
      const o = rects[j]
      // Another target's box inside this circle.
      if (distToRect(c, o) < R) clash = true
      // Another undersized target's circle meeting this one.
      else if ((o.width < MIN || o.height < MIN) && Math.hypot(c.x - centre(o).x, c.y - centre(o).y) < MIN) clash = true
    }
    if (!clash) spacingOnly++
  }
  return { targets: all.length, fails, spacingOnly }
}
