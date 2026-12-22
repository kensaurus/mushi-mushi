/**
 * One status language, read from the source (console consistency pass, 2026-12-06).
 *
 * docs/DESIGN-SYSTEM.md: a connection says ConnectionStatus' words (Working, Needs attention,
 * Expires in N days, Not connected, Not checked yet); a check, a verdict or a stage says one of
 * four (OK, Needs you, Not checked, Running, lib/statusWords.ts). The pass found the same states
 * also called "Healthy", "Failing", "Passing", "Degraded", "Partly checked" and "Having trouble"
 * on twelve surfaces, two of them on one page (Providers: "Anthropic healthy" beside "Working").
 *
 * A string literal that is exactly a retired word fails here. A file may keep one only where the
 * word names a set of items or a fact, never a state, with its reason below. The list only
 * shrinks: a file in it that no longer uses a retired word fails too.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

// "Partly checked" left this list on 2026-12-15: the owner's review r4 (P0-2) made it one of the
// promise tiles' states (lib/promiseTiles.ts, apart from the four status words); still never a status word.
const RETIRED = ['Healthy', 'Unhealthy', 'Failing', 'Passing', 'Degraded', 'Having trouble', 'Operational', 'All good', 'Unverified', 'Needs action', 'Broken']

/** Files where a retired word is a label for items or a fact, not a state. */
const NOT_A_STATE: Record<string, string> = {
  'lib/copy.ts': 'stat and tab labels that count items ("Failing" tests, failing deliveries, failing probes)',
  'lib/qaCoverageFilter.ts': 'filter chips that pick test runs by outcome',
  'pages/QaCoveragePage.tsx': 'counts of tests by their last outcome',
  'pages/CompliancePage.tsx': 'a filter that lists the failing controls',
  'lib/appSignals.ts': 'an alert reason: a page of the app does not load',
  'components/home/SitemapCard.tsx': 'a fact about one page: it does not load',
  'lib/sdkVersionCompare.ts': 'a version chip: this SDK version has not been seen running yet',
}

const LITERAL = new RegExp(`(['"\`])(${RETIRED.join('|')})\\1|>\\s*(${RETIRED.join('|')})\\s*<`, 'g')

/** Retired words in code (comments skipped), as "line: word". */
export function retiredWordLines(source: string): string[] {
  const out: string[] = []
  source.split('\n').forEach((line, i) => {
    const t = line.trim()
    if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) return
    for (const m of line.matchAll(LITERAL)) out.push(`${i + 1}: ${m[2] ?? m[3]}`)
  })
  return out
}

const SRC = join(__dirname, '..')
const SKIP = new Set(['lib/comprehensionRules.ts', 'lib/statusWords.ts'])

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const files = sourceFiles(SRC)
  .map((p) => ({ path: relative(SRC, p).split(sep).join('/'), source: readFileSync(p, 'utf8') }))
  .filter((f) => !SKIP.has(f.path))

describe('one status language (docs/DESIGN-SYSTEM.md)', () => {
  it('no console surface names a state with a retired word', () => {
    const hits = files.filter((f) => !(f.path in NOT_A_STATE)).flatMap((f) => retiredWordLines(f.source).map((l) => `${f.path}:${l}`))
    expect(hits).toEqual([])
  })

  it('every file allowed a retired word still uses one (the list only shrinks)', () => {
    for (const path of Object.keys(NOT_A_STATE)) {
      const f = files.find((x) => x.path === path)
      expect(f, path).toBeDefined()
      expect(retiredWordLines(f!.source).length, `${path} no longer uses a retired word: drop it from the list`).toBeGreaterThan(0)
    }
  })

  // RED on the shapes the pass found.
  it('catches the shapes it bans, and skips comments and longer phrases', () => {
    expect(retiredWordLines("  ok: { tone: 'ok', label: 'Healthy' },")).toEqual(['1: Healthy'])
    expect(retiredWordLines("{severity === 'ok' ? 'Healthy' : severity === 'red' ? 'Failing' : 'Degraded'}")).toEqual(['1: Healthy', '1: Failing', '1: Degraded'])
    expect(retiredWordLines('<Badge tone="danger">Broken</Badge>')).toEqual(['1: Broken'])
    expect(retiredWordLines(" * Health read \"Passing\" in green")).toEqual([])
    expect(retiredWordLines("  label: 'Failing checks first',")).toEqual([])
  })
})
