/**
 * FILE: scripts/page-layout/hints.mjs
 * PURPOSE: C12 of check-page-layout: an (i) that stands alone on its line. Where a label fills the
 *          width, the sign wraps under it and explains nothing any more (2026-12-24).
 *
 * `loneHints` is a function source to run with page.evaluate; it returns the failing signs. A sign is
 * fine when words or a control stand on its line, close to it or in the same head (a tile's corner), or when
 * it says its own words. The triggers carry `data-hint`
 * (MetricHelpTrigger, ConfigHelp, HelpNote).
 */
export function loneHints() {
  const NEAR = 48
  const root = document.querySelector('main') ?? document.body
  const shown = (e) => (!e.checkVisibility || e.checkVisibility()) && !e.closest('.sr-only, [hidden]')
  const lone = []
  let hints = 0
  for (const hint of root.querySelectorAll('[data-hint]')) {
    const glyph = (hint.querySelector('svg') ?? hint).getBoundingClientRect()
    if (!shown(hint) || glyph.width < 2) continue
    hints += 1
    const head = hint.parentElement?.parentElement
    const beside = (e, r) =>
      r.width > 1 && r.height > 1 &&
      Math.min(r.bottom, glyph.bottom) - Math.max(r.top, glyph.top) > glyph.height / 2 &&
      (head?.contains(e) || Math.max(glyph.left - r.right, r.left - glyph.right) < NEAR)
    let around = hint
    for (let up = 0; up < 5 && around.parentElement && around !== root; up += 1) around = around.parentElement
    const words = document.createTreeWalker(around, NodeFilter.SHOW_TEXT)
    let found = false
    while (!found && words.nextNode()) {
      const node = words.currentNode
      if (!node.textContent.trim() || node.parentElement.closest('[data-hint] [aria-hidden="true"]') || !shown(node.parentElement)) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      // The whole text's box: a sign centred beside a label of two lines stands beside it.
      const own = node.parentElement
      found = beside(node, (own.contains(hint) || hint === own ? range : own).getBoundingClientRect())
    }
    if (!found) found = [...around.querySelectorAll('input, select, textarea, button:not([data-hint]), [role="switch"], [role="img"], img')].some((e) => shown(e) && beside(e, e.getBoundingClientRect()))
    if (!found) lone.push({ what: (hint.getAttribute('aria-label') ?? '').slice(0, 60), after: (hint.parentElement?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) })
  }
  return { hints, lone }
}

const line = 'style="display:flex;flex-wrap:wrap;width:200px;font:14px/20px sans-serif"'
const sign = '<button data-hint aria-label="About" style="width:16px;height:16px;padding:0"><svg width="13" height="13"></svg></button>'
/** What the rule must say of a sign beside its label and of one pushed onto its own line. [html, lone] */
const HINT_CASES = [
  [`<main><div ${line}><span>Label</span>${sign}</div></main>`, 0],
  [`<main><div ${line.replace('wrap;', 'nowrap;align-items:center;')}><span style="width:80px">Two lines of label</span>${sign}</div></main>`, 0],
  [`<main><div ${line}><span style="width:200px">Label that fills it</span>${sign}</div></main>`, 1],
]

/** Runs the cases in `page`; returns what went wrong, or null. */
export async function loneHintSelfTest(page) {
  for (const [html, want] of HINT_CASES) {
    await page.setContent(html)
    const got = (await page.evaluate(loneHints)).lone.length
    if (got !== want) return `${got} lone signs, expected ${want}`
  }
  return null
}
