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

/** The text a person reads on `el`: every text node outside aria-hidden or hidden parts. */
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
    const tag = e.tagName.toLowerCase()
    if (tag === 'svg' || tag === 'title' || tag === 'style' || tag === 'script') return
    for (const child of Array.from(e.childNodes)) walk(child)
    parts.push(' ')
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
