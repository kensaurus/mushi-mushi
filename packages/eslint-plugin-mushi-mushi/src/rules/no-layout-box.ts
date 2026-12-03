/**
 * Rule: `mushi-mushi/no-layout-box`
 *
 * ADR 0099: the Mushi console is flat and ruled. A section is a heading over
 * a hairline, not a rounded bordered box. This rule finds hand-rolled boxes:
 * a block element (div, section, li…) whose class list has an all-round
 * `border` and a radius from `rounded-md` up, with no tone edge (a tinted
 * callout keeps its colour).
 *
 * It is a ratchet. `baseline` maps a file under `apps/admin/src/` to the
 * boxes it still has; a file with more than its number (0 when absent) gets
 * an error on each box. Lower the number when a sweep removes boxes; the
 * console's `flat-layout.test.tsx` fails until you do.
 *
 * The patterns are the ones in `apps/admin/src/design-system/flat-layout.test.tsx`,
 * kept in step: both tests run the same cases.
 */

import type { Rule } from 'eslint'

const BLOCK_TAGS = 'div|section|article|li|ul|ol|aside|details|figure|header|footer|nav|form|fieldset'

const BLOCK_OPEN = new RegExp(`<(${BLOCK_TAGS})\\b((?:[^>"'{}/]|\\/(?!>)|"[^"]*"|'[^']*'|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*)\\/?>`, 'g')

const LARGE_RADIUS = /(^|[\s:"'`{])rounded-(md|lg|xl|2xl|3xl|card)(\s|$|["'`}])/
const ALL_ROUND_BORDER = /(^|\s|["'`])border(\s|$|["'`])/
const TONE_EDGE = /border-(warn|danger|info|ok|brand|accent)|border-dashed|data-keep-frame/

/** @internal Exported for tests. Files that define the primitives (and their CSS recipes) may draw frames; overlays keep a surface. */
export function isExemptFile(path: string): boolean {
  const p = path.replace(/\\/g, '/')
  return (
    /\/components\/ui\//.test(p) ||
    /\.test\.tsx?$/.test(p) ||
    /\/design-system\//.test(p) ||
    /(Modal|Dialog|Drawer|Popover|Palette|Toast|Tooltip|Sheet|Menu)\.tsx$/.test(p)
  )
}

/**
 * @internal Exported for tests.
 * A tag's className value: `{…}` through the last `}` in the tag, or a quoted string. A scan
 * instead of a regex: `/className=(\{[\s\S]*\}…)/` backtracks polynomially on repeated
 * `className={{` (CodeQL js/polynomial-redos). It returns the same text the regex captured.
 */
export function classNameValue(attrs: string): string | undefined {
  const key = 'className='
  // Each search runs once: the last `}` up front, and a quote that never closes is not looked for again.
  const lastBrace = attrs.lastIndexOf('}')
  const unclosed = new Set<string>()
  for (let i = attrs.indexOf(key); i >= 0; i = attrs.indexOf(key, i + 1)) {
    const start = i + key.length
    const open = attrs[start] ?? ''
    let end = -1
    if (open === '{') end = lastBrace
    else if ((open === '"' || open === "'") && !unclosed.has(open)) {
      end = attrs.indexOf(open, start + 1)
      if (end < 0) unclosed.add(open)
    }
    if (end > start) return attrs.slice(start, end + 1)
  }
  return undefined
}

/** @internal Exported for tests. Offsets of hand-rolled neutral boxes in one file's source. */
export function findLayoutBoxes(source: string): number[] {
  const hits: number[] = []
  for (const m of source.matchAll(BLOCK_OPEN)) {
    const attrs = m[2] ?? ''
    const cls = classNameValue(attrs)
    if (!cls) continue
    if (!LARGE_RADIUS.test(cls) || !ALL_ROUND_BORDER.test(cls) || TONE_EDGE.test(attrs)) continue
    hits.push(m.index ?? 0)
  }
  return hits
}

const SCOPE = 'apps/admin/src/'

const rule: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'No new rounded bordered layout boxes in the Mushi console: use a flat <Card>/<Section>, a hairline, or a tone <Callout> (ADR 0099).',
    },
    messages: {
      box:
        'Rounded bordered box: this file has {{count}}, its ceiling is {{max}}. Use <Card> or <Section> (flat, ruled), a hairline (border-t), or a tone <Callout> (ADR 0099).',
    },
    schema: [
      {
        type: 'object',
        properties: {
          baseline: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
        },
        additionalProperties: false,
      },
    ],
  },

  create(context) {
    const filename = (context.filename ?? '').replace(/\\/g, '/')
    const at = filename.indexOf(SCOPE)
    if (at < 0 || !filename.endsWith('.tsx') || isExemptFile(filename)) return {}
    const rel = filename.slice(at + SCOPE.length)
    const baseline = ((context.options[0] ?? {}) as { baseline?: Record<string, number> }).baseline ?? {}
    const max = baseline[rel] ?? 0

    return {
      'Program:exit'() {
        const sc = context.sourceCode
        const hits = findLayoutBoxes(sc.text)
        if (hits.length <= max) return
        for (const index of hits) {
          const start = sc.getLocFromIndex(index)
          context.report({ loc: { start, end: { line: start.line, column: start.column + 1 } }, messageId: 'box', data: { count: String(hits.length), max: String(max) } })
        }
      },
    }
  },
}

export default rule
