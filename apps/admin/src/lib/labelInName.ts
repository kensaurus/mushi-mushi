/**
 * FILE: apps/admin/src/lib/labelInName.ts
 * PURPOSE: WCAG 2.5.3 (Label in Name) for a rendered piece of the console. A control's spoken name
 *          must start with the words a sighted person reads on it, so a voice-control user can say
 *          what they see ("click Personal workspace"). Screens' axe scan found one serious
 *          `label-content-name-mismatch` on every page of the console (run 20261210-063248-n62a):
 *          the team chip showed "Personal workspace · Free" and was named "Team: Personal
 *          workspace — switch team".
 *
 *          The words a person reads are the control's text outside `aria-hidden` and `hidden`
 *          parts (what axe calls the visible text). jsdom has no layout, so a span shown only at
 *          one breakpoint counts at every width: the name has to hold at all of them.
 *          Case, punctuation and spacing are ignored, as axe ignores them.
 */

const CONTROLS =
  'button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], summary'

/** Lower case, letters and digits only, single spaces. */
export function nameWords(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/** Phrasing elements: inline, so two of them side by side read as one word ("mushi" + "mushi"). */
const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'dfn', 'em', 'i', 'img', 'kbd', 'label', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var'])
/** Unconditional display utilities (no breakpoint prefix): jsdom has no layout, so the class decides. */
const BLOCK_CLASS = /(?:^|\s)(?:block|flex|grid|table|list-item)(?:\s|$)/
const LAYOUT_PARENT_CLASS = /(?:^|\s)(?:flex|inline-flex|grid|inline-grid)(?:\s|$)/

/**
 * Whether `e` stands apart from its neighbours as its own word: a block-level element, or any
 * child of a flex or grid box (its items are laid out as blocks). Two inline spans with no space
 * between them run together, as axe reads them: the logo's "mushi" + "mushi" is "mushimushi",
 * which the name "Mushi Mushi home" does not contain (Screens check, walk r9).
 */
function standsApart(e: Element): boolean {
  if (!INLINE_TAGS.has(e.tagName.toLowerCase())) return true
  if (BLOCK_CLASS.test(e.getAttribute('class') ?? '')) return true
  return LAYOUT_PARENT_CLASS.test(e.parentElement?.getAttribute('class') ?? '')
}

/**
 * The text a person reads on `el`: every text node outside aria-hidden, hidden and sr-only parts
 * (sr-only text is not on screen), plus the alt text of an image that is not hidden, as axe reads
 * it (the app switcher's favicon alt "mushi-mushi icon" was part of its visible text).
 */
export function readableText(el: Element): string {
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      parts.push(node.textContent ?? '')
      return
    }
    if (node.nodeType !== 1) return
    const e = node as Element
    if (e.getAttribute('aria-hidden') === 'true' || e.hasAttribute('hidden')) return
    if ((e.getAttribute('class') ?? '').split(/\s+/).includes('sr-only')) return
    const tag = e.tagName.toLowerCase()
    if (tag === 'svg' || tag === 'title' || tag === 'style' || tag === 'script') return
    const apart = standsApart(e)
    if (apart) parts.push(' ')
    if (tag === 'img') parts.push(e.getAttribute('alt') ?? '')
    for (const child of Array.from(e.childNodes)) walk(child)
    if (apart) parts.push(' ')
  }
  for (const child of Array.from(el.childNodes)) walk(child)
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/**
 * One line per control under `root` (and `root` itself) whose aria-label does not start with the
 * text it shows. Controls without an aria-label take their name from that text, so they pass.
 */
export function labelInNameProblems(root: Element): string[] {
  const controls = [...(root.matches(CONTROLS) ? [root] : []), ...Array.from(root.querySelectorAll(CONTROLS))]
  const problems: string[] = []
  for (const el of controls) {
    const label = el.getAttribute('aria-label')
    if (label == null) continue
    const shown = readableText(el)
    const words = nameWords(shown)
    if (!words) continue
    if (!nameWords(label).startsWith(words)) problems.push(`${el.tagName.toLowerCase()} shows "${shown}" but is named "${label}"`)
  }
  return problems
}
