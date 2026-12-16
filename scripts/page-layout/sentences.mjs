/**
 * FILE: scripts/page-layout/sentences.mjs
 * PURPOSE: A sentence a person must read is body text, 14 px (ADR 0078 roles; lead's ruling on the
 *          owner's console audit, 2026-12-16: the lines that answer "is it OK / what next / why" sat
 *          at 12–13 px, measured live as 32 on Home, 1 on Bugs and 57 on Promises). One rule, used
 *          by check-page-layout's C9 and by any live measurement, so the guard and the numbers agree.
 *
 *          A block fails when its own text, set under 14 px, holds 7 or more words (a verb and about
 *          six more): its text nodes, up to the next block inside it, in elements smaller than 14 px.
 *          Not counted, because they are labels or metadata by ADR 0078 and stay 12–13 px:
 *            - anything inside [data-meta]: a scope line (window, newest data), a timestamp, a unit,
 *              a row's name. The attribute is the declaration; a reviewer reads it in the diff;
 *            - labels and headers: label, th, dt, caption, legend;
 *            - controls and chips: button, [role=button], [role=tab], select, option, input, textarea;
 *            - code: code, pre, kbd;
 *            - what nobody reads at that size: hidden, aria-hidden, screen-reader-only text (a 1 px
 *              box that clips), open dialogs (measured with their own page).
 *
 * `smallSentences` is a function source to run with page.evaluate; it returns the failing blocks.
 */

/** Runs in the page: blocks with 7+ words of their own text under 14 px, as { what, px, words }. */
export function smallSentences() {
  const MIN_PX = 14
  const MIN_WORDS = 7
  const SKIP = '[data-meta], label, th, dt, caption, legend, button, [role="button"], [role="tab"], select, option, input, textarea, code, pre, kbd, [hidden], [aria-hidden="true"], [role="dialog"], dialog'
  const root = document.querySelector('main') ?? document.body
  const style = (e) => getComputedStyle(e)
  // Screen-reader-only text: a box of 1 px or less that clips what overflows it.
  const srOnly = (e) => {
    for (let x = e; x && x !== root; x = x.parentElement) {
      const r = x.getBoundingClientRect()
      if (r.width <= 1 && r.height <= 1 && style(x).overflow === 'hidden') return true
    }
    return false
  }
  const block = (e) => {
    let x = e
    while (x && x !== root && /^(inline|contents)$/.test(style(x).display)) x = x.parentElement
    return x ?? root
  }
  const groups = new Map()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement
    if (!p || p.closest(SKIP)) continue
    const words = n.data.split(/\s+/).filter((w) => /\p{L}/u.test(w))
    if (!words.length) continue
    const px = parseFloat(style(p).fontSize)
    if (!(px < MIN_PX)) continue
    const s = style(p)
    if (s.visibility === 'hidden' || s.display === 'none' || !p.getClientRects().length || srOnly(p)) continue
    const b = block(p)
    const g = groups.get(b) ?? { words: 0, px }
    g.words += words.length
    g.px = Math.min(g.px, px)
    groups.set(b, g)
  }
  const fails = []
  for (const [b, g] of groups) {
    if (g.words < MIN_WORDS) continue
    const what = (b.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
    fails.push({ what: `${b.tagName.toLowerCase()}:${what}`, px: Math.round(g.px * 10) / 10, words: g.words })
  }
  return { blocks: groups.size, fails }
}
