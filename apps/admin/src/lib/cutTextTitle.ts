/**
 * A name that is cut with "…" shows whole on hover, on every page. Many places set a `title` by hand
 * and many forgot; the pointer asks once here instead. Only text that is cut right now gets one, and
 * only where no `title` or tooltip already says it.
 */

const MARK = 'data-cut-title'

/** Is its text cut: "…" on one line, or lines left out by a clamp. */
function isCut(el: HTMLElement): boolean {
  const style = getComputedStyle(el)
  if (style.textOverflow === 'ellipsis' && style.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) return true
  const clamp = style.getPropertyValue('-webkit-line-clamp')
  return clamp !== '' && clamp !== 'none' && el.scrollHeight > el.clientHeight + 1
}

/** @internal Exported for tests. */
export function titleCutText(target: EventTarget | null): void {
  if (!(target instanceof HTMLElement)) return
  let el: HTMLElement | null = target
  // The cut box is the text's own box or one just around it.
  for (let i = 0; el && i < 4; i++, el = el.parentElement) {
    // One set here before: the text may have changed, or fit by now.
    if (el.hasAttribute(MARK)) {
      el.removeAttribute(MARK)
      el.removeAttribute('title')
    }
    if (el.closest('[title], [aria-describedby], [data-tooltip]')) return
    if (isCut(el)) {
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!text) return
      el.setAttribute('title', text)
      el.setAttribute(MARK, '')
      return
    }
  }
}

export function installCutTextTitle(doc: Document = document): void {
  doc.addEventListener('pointerover', (e) => titleCutText(e.target), { passive: true })
}
