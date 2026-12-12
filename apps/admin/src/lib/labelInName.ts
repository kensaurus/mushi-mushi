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
 *          Case and punctuation are ignored, as axe ignores them. Spaces are not: two inline
 *          elements side by side read as one word (see standsApart). Text in parentheses in the
 *          name does not count (comparedName), as in axe-core 4.14, which the Screens worker runs.
 *
 *          Not modelled here: axe's label-content-name-mismatch takes its visible text from every
 *          text node on screen, aria-hidden ones included (visibleVirtual). jsdom cannot tell which
 *          breakpoint shows a span, so this checker skips aria-hidden parts. Decorative letters on a
 *          named control are drawn by CSS instead (the avatar's initials: data-initials + ::before,
 *          SidebarUserCard.labelInName.test.tsx).
 */

const CONTROLS =
  'button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], summary'

/** Lower case, letters and digits only, single spaces. */
export function nameWords(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/**
 * A name as axe-core 4.14 compares it: text in parentheses is dropped first, nested pairs included
 * (label-content-name-mismatch's word list, 2026-12-12). "Search (Ctrl K)" compares as "Search", so a
 * button showing "Search Ctrl K" failed on every page of the Screens check (run 20261212-061113-ffvp)
 * although axe 4.12 had passed it. Keep words the screen shows out of parentheses in a name.
 */
export function comparedName(label: string): string {
  let s = label
  for (let prev = ''; prev !== s; ) {
    prev = s
    s = s.replace(/\([^()]*\)/g, '')
  }
  return nameWords(s)
}

/**
 * Phrasing elements (HTML's phrasing content): axe's subtreeText joins two of them side by side
 * with no space, so "mushi" + "mushi" is one word, "mushimushi". Every other element is padded
 * with a space on each side.
 */
const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'button', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'img', 'input', 'ins', 'kbd', 'label', 'mark', 'meter', 'output', 'progress', 'q', 's', 'samp', 'select', 'small', 'span', 'strong', 'sub', 'sup', 'textarea', 'time', 'u', 'var', 'wbr'])

/**
 * Whether `e` stands apart from its neighbours as its own word. axe decides by the tag alone
 * (axe-core 4.12 subtree-text.js appendAccessibleText): CSS plays no part. The live check of
 * 0.1.835 found what the old version of this test missed by counting a flex item or a `block`
 * span as its own word: an inline-flex button with <span>Search</span><kbd>Ctrl</kbd><kbd>K</kbd>
 * reads "SearchCtrlK" to axe, which "Search (Ctrl K)" does not contain. Put a space between them
 * in the markup ({' '} in JSX): flex and grid boxes do not lay out a text node that is only space.
 */
function standsApart(e: Element): boolean {
  return !INLINE_TAGS.has(e.tagName.toLowerCase())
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
    if (!comparedName(label).startsWith(words)) problems.push(`${el.tagName.toLowerCase()} shows "${shown}" but is named "${label}"`)
  }
  return problems
}
