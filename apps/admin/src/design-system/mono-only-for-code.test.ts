/**
 * Monospace is for code, ids and commands, never for ordinary values (owner, 2026-12-04:
 * "10m ago", "1,150 files", "+70 reports, 7d" and a key's name read as terminal output).
 *
 * Code goes in <code>, <kbd>, <pre> or <samp>: the browser (and Tailwind's preflight) set those
 * in the mono face, so they need no class. A `font-mono` class on any other element is counted.
 * It is a ratchet: each file may keep the count in mono-baseline.json, the baseline must match
 * every file exactly (so a sweep that removes one lowers it), and the total only goes down.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Opening JSX tags with their attributes (multi-line), as in flat-layout.test.tsx. */
const TAG_OPEN = /<([A-Za-z][\w.]*)\b((?:[^>"'{}/]|\/(?!>)|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*)\/?>/g
const CODE_TAGS = new Set(['code', 'kbd', 'pre', 'samp'])
const MONO = /(^|[\s"'`{:])font-mono(\s|$|["'`}])/

/** A tag's className value: `{…}` through the last `}`, or a quoted string (no backtracking regex). */
function classNameValue(attrs: string): string | undefined {
  const key = 'className='
  const lastBrace = attrs.lastIndexOf('}')
  for (let i = attrs.indexOf(key); i >= 0; i = attrs.indexOf(key, i + 1)) {
    const start = i + key.length
    const open = attrs[start] ?? ''
    let end = -1
    if (open === '{') end = lastBrace
    else if (open === '"' || open === "'") end = attrs.indexOf(open, start + 1)
    if (end > start) return attrs.slice(start, end + 1)
  }
  return undefined
}

/** Lines where a non-code element (or a component) is given `font-mono`. */
function findMonoOutsideCode(source: string): number[] {
  const lines: number[] = []
  for (const m of source.matchAll(TAG_OPEN)) {
    const tag = m[1] ?? ''
    if (CODE_TAGS.has(tag)) continue
    const cls = classNameValue(m[2] ?? '')
    if (!cls || !MONO.test(cls)) continue
    lines.push(source.slice(0, m.index).split('\n').length)
  }
  return lines
}

const SRC = join(__dirname, '..')
const BASELINE = JSON.parse(readFileSync(join(__dirname, 'mono-baseline.json'), 'utf8')) as Record<string, number>
/** Sum of the baseline on 2026-12-04 (830 before the sweep). Lower it, never raise it. */
const MAX_MONO_OUTSIDE_CODE = 646

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (name.endsWith('.tsx') && !/\.test\.tsx$/.test(name)) out.push(p)
  }
  return out
}

describe('monospace only for code (owner, 2026-12-04)', () => {
  const perFile: Record<string, number> = {}
  for (const f of sourceFiles(SRC)) {
    const n = findMonoOutsideCode(readFileSync(f, 'utf8')).length
    if (n) perFile[relative(SRC, f).split(sep).join('/')] = n
  }

  it('the baseline matches every file exactly, so a sweep lowers it and a new mono value fails', () => {
    expect(perFile).toEqual(BASELINE)
  })

  it(`the total stays at or under ${MAX_MONO_OUTSIDE_CODE}`, () => {
    expect(Object.values(BASELINE).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(MAX_MONO_OUTSIDE_CODE)
  })

  it('the Manage apps panel, rail and page numbers carry no mono outside code', () => {
    for (const f of [
      'components/projects/ProjectsListPanel.tsx',
      'components/projects/ProjectFolderTabRail.tsx',
      'components/projects/ProjectsSnapshotStrip.tsx',
      'components/projects/ProjectBottleneckCard.tsx',
      'components/HumanActionAlert.tsx',
      'components/VerifySetupPanel.tsx',
    ]) {
      expect(BASELINE[f] ?? 0, f).toBe(0)
    }
  })

  it('the scanner counts mono on values and components, and ignores code elements', () => {
    expect(findMonoOutsideCode('<span className="font-mono tabular-nums">10m ago</span>')).toHaveLength(1)
    expect(findMonoOutsideCode('<dd className={`font-mono text-lg ${x}`}>{v}</dd>')).toHaveLength(1)
    expect(findMonoOutsideCode('<SignalChip className="font-mono uppercase">{b}</SignalChip>')).toHaveLength(1)
    expect(findMonoOutsideCode('<code className="font-mono text-xs">mushi doctor</code>')).toHaveLength(0)
    expect(findMonoOutsideCode('<code>{key.key_prefix}</code>')).toHaveLength(0)
    expect(findMonoOutsideCode('<span className="tabular-nums">1,150</span>')).toHaveLength(0)
    expect(findMonoOutsideCode('<span className="font-mono-ish">x</span>')).toHaveLength(0)
  })
})
