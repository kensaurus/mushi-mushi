/**
 * FILE: apps/admin/src/design-system/flat-layout-scan.ts
 * PURPOSE: Finds the layout patterns ADR 0099 retires, for the ratchet in
 *          `flat-layout.test.ts`:
 *          - a hand-rolled box: a block element (div, section, li…) whose
 *            class list has an all-round `border` and a radius from `rounded-md`
 *            up, with no tone edge (a tinted callout keeps its frame);
 *          - a `<Card>` or `<Section>` written inside another one in the same
 *            file (a container in a container).
 *          The primitives that own the flat look are exempt.
 * @internal
 */

const BLOCK_TAGS = 'div|section|article|li|ul|ol|aside|details|figure|header|footer|nav|form|fieldset'

/** Opening tags of block elements, with their attributes (multi-line). */
const BLOCK_OPEN = new RegExp(`<(${BLOCK_TAGS})\\b((?:[^>"'{}/]|\\/(?!>)|"[^"]*"|'[^']*'|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*)\\/?>`, 'g')

const LARGE_RADIUS = /(^|[\s:"'`{])rounded-(md|lg|xl|2xl|3xl|card)(\s|$|["'`}])/
const ALL_ROUND_BORDER = /(^|\s|["'`])border(\s|$|["'`])/
const TONE_EDGE = /border-(warn|danger|info|ok|brand|accent)|border-dashed|data-keep-frame/

/** Files that define the primitives (and their CSS recipes) may draw frames. */
export function isExemptFile(path: string): boolean {
  const p = path.replace(/\\/g, '/')
  return (
    /\/components\/ui\//.test(p) ||
    /\.test\.tsx?$/.test(p) ||
    /\/design-system\//.test(p) ||
    // Overlays keep a surface: they float over the page.
    /(Modal|Dialog|Drawer|Popover|Palette|Toast|Tooltip|Sheet|Menu)\.tsx$/.test(p)
  )
}

export interface LayoutBoxHit {
  line: number
  snippet: string
}

/** Hand-rolled neutral boxes in one file's source. */
export function findLayoutBoxes(source: string): LayoutBoxHit[] {
  const hits: LayoutBoxHit[] = []
  for (const m of source.matchAll(BLOCK_OPEN)) {
    const attrs = m[2] ?? ''
    const cls = /className=(\{[\s\S]*\}|"[^"]*"|'[^']*')/.exec(attrs)?.[1]
    if (!cls) continue
    if (!LARGE_RADIUS.test(cls) || !ALL_ROUND_BORDER.test(cls) || TONE_EDGE.test(attrs)) continue
    const line = source.slice(0, m.index).split('\n').length
    hits.push({ line, snippet: m[0].replace(/\s+/g, ' ').slice(0, 140) })
  }
  return hits
}

/**
 * `<Card>` / `<Section>` opened while another is still open in the same
 * file. A self-closing tag does not open anything.
 */
export function findNestedSections(source: string): LayoutBoxHit[] {
  const hits: LayoutBoxHit[] = []
  const tag = /<(\/)?(Card|Section)\b((?:[^>"'{}/]|\/(?!>)|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*)(\/)?>/g
  let depth = 0
  for (const m of source.matchAll(tag)) {
    const closing = !!m[1]
    const selfClosing = !!m[4]
    if (closing) {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth > 0) {
      const line = source.slice(0, m.index).split('\n').length
      hits.push({ line, snippet: m[0].replace(/\s+/g, ' ').slice(0, 140) })
    }
    if (!selfClosing) depth += 1
  }
  return hits
}
