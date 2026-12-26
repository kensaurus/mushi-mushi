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

/**
 * Runs in the page: the targets a thumb can hit by mistake (2.5.8's spacing rule, and the hit
 * area the console adds). For each target whose visible box is under 24 × 24 px:
 *   spacing   the 24 px circle on its centre touches another target, or another undersized
 *             target's circle;
 *   covered   its invisible ::after hit area lies over part of another target you can see, and a
 *             hit test there finds this one: a tap on the neighbour lands here. (Overlap alone is
 *             not enough: of two controls that overlap, the later one is on top.)
 * An icon button that reaches past its place on purpose (negative margins) is held to the 24 px at
 * its middle; the rest is spare room.
 * Not counted: links inside a sentence, two controls that go to the same place, and a stretched
 * link (its ::after covers its card by design, under the card's own controls).
 * Returns { pairs: [{ what, near, why, gap }] }: one entry per crowded target, its nearest neighbour.
 */
export function crowdedTargets() {
  const MIN = 24
  const R = MIN / 2
  const SLACK = 0.5
  const sel = 'a[href], button, summary, input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"]'
  const root = document.querySelector('main') ?? document.body
  const visible = (e) => {
    if (e.closest('[role="dialog"], dialog[open], [aria-hidden="true"], [hidden], .sr-only')) return false
    // Inside a closed <details> a control still has a box, over whatever follows; nobody can press it.
    if (e.checkVisibility && !e.checkVisibility()) return false
    const r = e.getBoundingClientRect()
    const s = getComputedStyle(e)
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none'
  }
  const inSentence = (e) => {
    if (e.tagName !== 'A') return false
    const block = e.closest('p, li, dd, td, span[data-sentence]')
    if (!block) return false
    const own = (e.textContent ?? '').trim().length
    return (block.textContent ?? '').trim().length - own >= 12
  }
  const name = (e) => `${e.tagName.toLowerCase()}:${(e.getAttribute('aria-label') || e.textContent || e.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 28)}`
  const targets = [...root.querySelectorAll(sel)].filter(visible).filter((e) => !e.parentElement?.closest(sel)).map((e) => {
    // A form field is worked by the label that wraps it.
    const box = /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) ? (e.closest('label') ?? e) : e
    const full = box.getBoundingClientRect()
    const own = getComputedStyle(box)
    const trim = (size, a, b) => (parseFloat(a) < 0 || parseFloat(b) < 0 ? Math.max(0, (size - MIN) / 2) : 0)
    const tx = trim(full.width, own.marginLeft, own.marginRight)
    const ty = trim(full.height, own.marginTop, own.marginBottom)
    const r = new DOMRect(full.left + tx, full.top + ty, full.width - 2 * tx, full.height - 2 * ty)
    const after = getComputedStyle(box, '::after')
    const grown = after.content !== 'none' && after.content !== 'normal' && after.position === 'absolute'
    const stretched = grown && own.position === 'static'
    const w = grown && !stretched ? Math.max(r.width, parseFloat(after.width) || 0) : r.width
    const h = grown && !stretched ? Math.max(r.height, parseFloat(after.height) || 0) : r.height
    const c = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    // Where the hit area sits: centred, or grown upward only (`.hit-up`).
    const up = grown && after.bottom === '0px'
    const hit = { left: c.x - w / 2, right: c.x + w / 2, top: up ? r.bottom - h : c.y - h / 2, bottom: up ? r.bottom : c.y + h / 2 }
    return { e, box, full, r, c, stretched, small: r.width < MIN || r.height < MIN, hit, goes: e.tagName === 'A' ? e.href : null }
  })
  // The edges of the list a control scrolls in, or null.
  const paneOf = (e) => {
    for (let p = e.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return { p, r: p.getBoundingClientRect() }
    return null
  }
  // Its middle lies under the list's edge and `b` stands outside the list: nobody can tap it there, and
  // scrolled into view it is away from `b`.
  const scrolledAway = (a, b) => {
    const pane = paneOf(a.e)
    return Boolean(pane && !pane.p.contains(b.e) && (a.c.y < pane.r.top || a.c.y > pane.r.bottom))
  }
  const distToRect = (c, r) => Math.hypot(Math.max(r.left - c.x, 0, c.x - r.right), Math.max(r.top - c.y, 0, c.y - r.bottom))
  // Does a tap on the part of `b` under `a`'s hit area land on `a`? Scrolled into view first: a hit
  // test only sees the viewport.
  const steals = (a, b, over) => {
    const was = b.full
    const dx = (over.left + over.right) / 2 - was.left
    const dy = (over.top + over.bottom) / 2 - was.top
    b.e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const now = b.box.getBoundingClientRect()
    const at = document.elementFromPoint(now.left + dx, now.top + dy)
    return Boolean(at && (a.e === at || a.e.contains(at)))
  }
  const scroll = [window.scrollX, window.scrollY]
  const pairs = []
  for (const a of targets) {
    if (!a.small || a.stretched || inSentence(a.e)) continue
    let worst = null
    for (const b of targets) {
      if (a === b || b.e.contains(a.e) || (a.goes && a.goes === b.goes)) continue
      const centres = Math.hypot(a.c.x - b.c.x, a.c.y - b.c.y)
      const spacing = !scrolledAway(a, b) && (distToRect(a.c, b.r) < R - SLACK || (b.small && !inSentence(b.e) && centres < MIN - SLACK))
      const over = { left: Math.max(a.hit.left, b.r.left), right: Math.min(a.hit.right, b.r.right), top: Math.max(a.hit.top, b.r.top), bottom: Math.min(a.hit.bottom, b.r.bottom) }
      const covered = over.right - over.left > SLACK && over.bottom - over.top > SLACK && steals(a, b, over)
      if ((covered || spacing) && (!worst || centres < worst.gap)) worst = { what: name(a.e), near: name(b.e), why: covered ? 'covered' : 'spacing', gap: centres }
    }
    if (worst) pairs.push({ ...worst, gap: Math.round(worst.gap) })
  }
  window.scrollTo({ left: scroll[0], top: scroll[1], behavior: 'instant' })
  return { targets: targets.length, pairs }
}

const HIT_AREA = 'main a{position:relative;display:block;width:120px;height:16px;font:12px/16px sans-serif}main a::after{content:"";position:absolute;left:50%;top:50%;width:max(100%,24px);height:24px;transform:translate(-50%,-50%)}'

/**
 * Three links 16 px tall, `gap` px apart, and what the rule must say of them: a guard that reads 0
 * on a page must have just seen a crowded one. [gap, crowded links]
 */
const CROWDED_CASES = [[2, 3], [6, 3], [8, 0]]
const crowdedCase = (gap) => `<main><style>${HIT_AREA}</style>${[0, 1, 2].map((i) => `<a href="/${i}" style="margin-bottom:${gap}px">Link ${i}</a>`).join('')}<details><summary style="height:24px;margin-top:40px">Closed</summary><button style="height:10px">A</button><button style="height:10px">B</button></details></main>`

/** Runs the cases in `page`; returns what went wrong, or null. */
export async function crowdedSelfTest(page) {
  for (const [gap, want] of CROWDED_CASES) {
    await page.setContent(crowdedCase(gap))
    const got = (await page.evaluate(crowdedTargets)).pairs.length
    if (got !== want) return `links ${gap} px apart: ${got} crowded, expected ${want}`
  }
  // A bar under a list that scrolls: a link half behind the list's edge is no neighbour of it, one in view is.
  for (const [top, want] of [[90, 0], [80, 1]]) {
    await page.setContent(`<main><style>*{margin:0;box-sizing:border-box}a{position:absolute;left:0;width:120px;height:16px;top:${top}px}button{display:block;width:200px;height:40px}</style><div style="position:relative;height:96px;overflow-y:auto"><a href="/x">Link</a><div style="height:400px"></div></div><button>Bar</button></main>`)
    const got = (await page.evaluate(crowdedTargets)).pairs.length
    if (got !== want) return `a link ${top} px down a list of 96 px over a bar: ${got} crowded, expected ${want}`
  }
  return null
}
