/**
 * @vitest-environment jsdom
 */

/**
 * ADR 0099 guard: the console's layout is flat and ruled. These fail when a
 * container comes back inside a container, when a primitive draws a box
 * again, or when the count of hand-rolled rounded boxes grows. The ceilings
 * only go down: lower them when a sweep removes boxes, never raise them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { Card, Section } from '../components/ui'
import { ContainedBlock } from '../components/report-detail/ReportSurface'
import { flattenLayoutClasses } from '../lib/flatLayout'

// The scanner lives in the test that uses it: a helper file only tests import is dead code to a
// production build (knip). The lint rule in eslint-plugin-mushi-mushi carries its own copy.
const BLOCK_TAGS = 'div|section|article|li|ul|ol|aside|details|figure|header|footer|nav|form|fieldset'

/** Opening tags of block elements, with their attributes (multi-line). */
const BLOCK_OPEN = new RegExp(`<(${BLOCK_TAGS})\\b((?:[^>"'{}/]|\\/(?!>)|"[^"]*"|'[^']*'|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*)\\/?>`, 'g')

const LARGE_RADIUS = /(^|[\s:"'`{])rounded-(md|lg|xl|2xl|3xl|card)(\s|$|["'`}])/
const ALL_ROUND_BORDER = /(^|\s|["'`])border(\s|$|["'`])/
const TONE_EDGE = /border-(warn|danger|info|ok|brand|accent)|border-dashed|data-keep-frame/

/** Files that define the primitives (and their CSS recipes) may draw frames. */
function isExemptFile(path: string): boolean {
  const p = path.replace(/\\/g, '/')
  return (
    /\/components\/ui\//.test(p) ||
    /\.test\.tsx?$/.test(p) ||
    /\/design-system\//.test(p) ||
    // Overlays keep a surface: they float over the page.
    /(Modal|Dialog|Drawer|Popover|Palette|Toast|Tooltip|Sheet|Menu)\.tsx$/.test(p)
  )
}

interface LayoutBoxHit {
  line: number
  snippet: string
}

/** A tag's className value, scanned as in the lint rule's classNameValue (no backtracking regex). */
function classNameValue(attrs: string): string | undefined {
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

/** Hand-rolled neutral boxes in one file's source. */
function findLayoutBoxes(source: string): LayoutBoxHit[] {
  const hits: LayoutBoxHit[] = []
  for (const m of source.matchAll(BLOCK_OPEN)) {
    const attrs = m[2] ?? ''
    const cls = classNameValue(attrs)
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
function findNestedSections(source: string): LayoutBoxHit[] {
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

/** Hand-rolled neutral boxes (`border` + `rounded-md` or larger) outside the primitives, all files. */
const MAX_LAYOUT_BOXES = 188
/** Per file, what the `mushi-mushi/no-layout-box` lint rule allows (eslint.config.js reads it too). */
const BASELINE = JSON.parse(readFileSync(join(__dirname, 'flat-layout-baseline.json'), 'utf8')) as Record<string, number>
/** `<Card>` / `<Section>` written inside another one in the same file. */
const MAX_NESTED_SECTIONS = 12

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (name.endsWith('.tsx') && !isExemptFile(p)) out.push(p)
  }
  return out
}

/** Render to static markup and parse it, so the test reads the real class lists. */
function render(ui: ReactElement) {
  const container = document.createElement('div')
  container.innerHTML = renderToStaticMarkup(ui)
  const getByTestId = (id: string) => {
    const el = container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    if (!el) throw new Error(`no [data-testid="${id}"]`)
    return el
  }
  return { container, getByTestId }
}

const BOX_CLASS = /(^|\s)(rounded-(sm|md|lg|xl|2xl|card)|shadow-card|border\b(?!-)|bg-surface-raised)/

describe('flat layout primitives (ADR 0099)', () => {
  it('a top-level Card is a ruled section with no frame', () => {
    const { getByTestId } = render(
      <Card data-testid="c" className="rounded-xl border border-edge bg-surface-raised p-4 shadow-sm grid gap-2">
        x
      </Card>,
    )
    const el = getByTestId('c')
    expect(el.getAttribute('data-layout')).toBe('section')
    expect(el.className).toContain('layout-section')
    expect(el.className).not.toMatch(BOX_CLASS)
    // Layout classes pass through; vertical padding survives as py-.
    expect(el.className).toContain('grid')
    expect(el.className).toContain('py-4')
  })

  it('a Card inside a Card draws nothing of its own', () => {
    const { getByTestId } = render(
      <Card>
        <Card data-testid="inner" className="rounded-lg border p-3">
          y
        </Card>
      </Card>,
    )
    const inner = getByTestId('inner')
    expect(inner.getAttribute('data-layout')).toBe('nested')
    expect(inner.className).not.toContain('layout-section')
    expect(inner.className).not.toMatch(BOX_CLASS)
  })

  it('a Section inside a Section is nested, not a second frame', () => {
    const { container } = render(
      <Section title="Outer">
        <Section title="Inner">z</Section>
      </Section>,
    )
    const layouts = [...container.querySelectorAll('[data-layout]')].map((n) => n.getAttribute('data-layout'))
    expect(layouts).toEqual(['section', 'nested'])
  })

  it('a ContainedBlock draws no box unless asked', () => {
    const { container } = render(<ContainedBlock tone="muted">w</ContainedBlock>)
    expect(container.querySelector('[data-contained]')?.getAttribute('data-contained')).toBe('flat')
  })

  it('flattenLayoutClasses drops box utilities and keeps layout', () => {
    expect(flattenLayoutClasses('rounded-card border border-edge-subtle bg-surface-raised p-4 sm:p-5 flex gap-3 hover:bg-surface-hover'))
      .toBe('py-4 sm:py-5 flex gap-3 hover:bg-surface-hover')
    expect(flattenLayoutClasses('border-t border-l-2 border-danger bg-danger-muted px-3')).toBe('border-l-2 border-t border-danger bg-danger-muted')
  })

  it('a tinted card keeps its colour as a leading rule, not a frame', () => {
    const out = flattenLayoutClasses('p-2 border border-warn-edge rounded-card')
    expect(out.split(' ')).toEqual(expect.arrayContaining(['border-l-2', 'border-warn-edge', 'py-2']))
    expect(out).not.toMatch(/(^|\s)border(\s|$)/)
    expect(out).not.toMatch(/rounded/)
  })
})

describe('flat layout ratchet (ADR 0099)', () => {
  const files = sourceFiles(SRC)
  const boxes = files.flatMap((f) => findLayoutBoxes(readFileSync(f, 'utf8')).map((h) => `${f.slice(SRC.length)}:${h.line}`))
  const perFile: Record<string, number> = {}
  for (const f of files) {
    const n = findLayoutBoxes(readFileSync(f, 'utf8')).length
    if (n) perFile[relative(SRC, f).split(sep).join('/')] = n
  }
  const nested = files.flatMap((f) => findNestedSections(readFileSync(f, 'utf8')).map((h) => `${f.slice(SRC.length)}:${h.line}`))

  it(`hand-rolled rounded boxes stay at or under ${MAX_LAYOUT_BOXES}`, () => {
    // A new box: use <Card> / <Section> (flat), a hairline (`border-t`), or a tone Callout.
    expect(boxes.length, boxes.slice(0, 20).join('\n')).toBeLessThanOrEqual(MAX_LAYOUT_BOXES)
  })

  it('the lint baseline matches every file exactly, so a removed box lowers it', () => {
    // A file over its number fails lint; a file under it fails here until the number comes down.
    // Regenerate: count per file with findLayoutBoxes and write flat-layout-baseline.json.
    expect(perFile).toEqual(BASELINE)
    expect(Object.values(BASELINE).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(MAX_LAYOUT_BOXES)
  })

  it(`Card/Section written inside another stays at or under ${MAX_NESTED_SECTIONS}`, () => {
    expect(nested.length, nested.join('\n')).toBeLessThanOrEqual(MAX_NESTED_SECTIONS)
  })

  it('the scanner sees a box and ignores a tone callout and a control', () => {
    expect(findLayoutBoxes('<div className="rounded-lg border border-edge p-4">a</div>')).toHaveLength(1)
    expect(findLayoutBoxes('<div className="rounded-lg border border-warn-edge p-4">a</div>')).toHaveLength(0)
    expect(findLayoutBoxes('<button className="rounded-md border px-2">a</button>')).toHaveLength(0)
    expect(findLayoutBoxes('<div className="border-t rounded-sm">a</div>')).toHaveLength(0)
    expect(findNestedSections('<Card><Section title="x">a</Section></Card>')).toHaveLength(1)
    expect(findNestedSections('<Card><Card className="x" /></Card>')).toHaveLength(1)
    expect(findNestedSections('<Card>a</Card><Card>b</Card>')).toHaveLength(0)
  })
})
