/**
 * One page width (ADR 0125): Layout gives every console page the same shell
 * (lib/pageLayout.ts PAGE_SHELL_CLASS), and a page never sets its own width.
 *
 * Owner, 2026-12-05: "some of the UI/UX is laid out properly like CI runners, but why are some
 * weird like Checks?" Only /ci had the full-width shell; every other page sat in an 80rem centred
 * column with wider padding, and /checks put a 2-column card list under a 3-column row of alert
 * cards, so one card sat at half width under three.
 *
 * Three rules, read from the source (the eslint rule no-page-root-padding covers a page's root
 * element; these cover what it does not):
 *  1. A page draws no column of its own: no `mx-auto` + `max-w-*` (a centred column) and no
 *     `w-full`/`flex-1` body capped with `max-w-2xl`…`max-w-7xl`, except pages that live outside
 *     the console shell (sign-in, public, tester portal), each named below with its reason.
 *     Prose stays readable per element with `max-w-reading`.
 *  2. Only the two shells read PAGE_SHELL_CLASS.
 *  3. A file that renders AlertCards lays any card list beside them on CARD_GRID, never its own
 *     container-query column template.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Pages outside the console shell: their own centred column is the whole screen. */
const OUTSIDE_SHELL: Record<string, string> = {
  'pages/LoginPage.tsx': 'sign-in screen, no console shell',
  'pages/PublicIntegrationsPage.tsx': 'public marketing page, no console shell',
  'pages/SlackLinkPage.tsx': 'standalone Slack account-link screen',
  'pages/tester/TesterLearnPage.tsx': 'tester portal (TesterLayout), not the console',
  'pages/tester/TesterSettingsPage.tsx': 'tester portal (TesterLayout), not the console',
}

/** The console shell, the one reader of PAGE_SHELL_CLASS (the tester portal has TESTER_SHELL_CLASS). */
const SHELLS = new Set(['components/Layout.tsx'])

/** String literals on one line: "…", '…' and `…` (template text only). */
const STRINGS = /"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g
const CENTRED = /(?:^|\s)mx-auto(?:\s|$)/
const CAP = /(?:^|\s)(?:[a-z0-9]+:)?max-w-(?!full\b|none\b|reading\b)\S+/
const BODY = /(?:^|\s)(?:w-full|flex-1)(?:\s|$)/
const WIDE_CAP = /(?:^|\s)max-w-(?:[2-7]xl|screen-\w+|\[\d+(?:\.\d+)?rem\])(?:\s|$)/
const CQ_COLUMNS = /@[\w[\]-]+:grid-cols-\d/

/** Lines of a file whose class strings draw a page column of their own. */
export function ownColumnLines(source: string): number[] {
  const out: number[] = []
  source.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(STRINGS)) {
      const s = m[1] ?? m[2] ?? m[3] ?? ''
      if ((CENTRED.test(s) && CAP.test(s)) || (BODY.test(s) && WIDE_CAP.test(s))) {
        out.push(i + 1)
        break
      }
    }
  })
  return out
}

/** Lines that set a container-query column template in a file that renders AlertCards. */
export function ownCardGridLines(source: string): number[] {
  if (!/<AlertCards\b/.test(source)) return []
  const out: number[] = []
  source.split('\n').forEach((line, i) => {
    if (CQ_COLUMNS.test(line) && !/\bCARD_GRID\b/.test(line)) out.push(i + 1)
  })
  return out
}

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const rel = (p: string) => relative(SRC, p).split(sep).join('/')
const files = sourceFiles(SRC).map((p) => ({ path: rel(p), source: readFileSync(p, 'utf8') }))

describe('one page width (ADR 0125)', () => {
  it('no console page draws its own column', () => {
    const hits = files
      .filter((f) => f.path.startsWith('pages/') && !(f.path in OUTSIDE_SHELL))
      .flatMap((f) => ownColumnLines(f.source).map((l) => `${f.path}:${l}`))
    expect(hits).toEqual([])
  })

  it('every page named as outside the shell exists and still needs it', () => {
    for (const path of Object.keys(OUTSIDE_SHELL)) {
      const f = files.find((x) => x.path === path)
      expect(f, path).toBeDefined()
      expect(ownColumnLines(f!.source).length, `${path} no longer draws its own column: drop it from the list`).toBeGreaterThan(0)
    }
  })

  it('only the console shell reads PAGE_SHELL_CLASS', () => {
    const readers = files.filter((f) => /import\s*(?:type\s*)?\{[^}]*\bPAGE_SHELL_CLASS\b/.test(f.source)).map((f) => f.path)
    expect(readers.sort()).toEqual([...SHELLS].sort())
    expect(readers.filter((p) => !SHELLS.has(p))).toEqual([])
  })

  it('card lists beside AlertCards use CARD_GRID, so their columns line up', () => {
    const hits = files.flatMap((f) => ownCardGridLines(f.source).map((l) => `${f.path}:${l}`))
    expect(hits).toEqual([])
  })

  // RED on the markup the owner saw: the rules catch the old /checks list, the old detail body and
  // a centred column inside the shell.
  it('catches the shapes it bans', () => {
    expect(ownCardGridLines('<AlertCards />\n<ul className="grid list-none grid-cols-1 gap-2 p-0 @xl:grid-cols-2 @5xl:grid-cols-3">')).toEqual([2])
    expect(ownCardGridLines('<AlertCards />\n<ul className={`${CARD_GRID} list-none p-0`}>')).toEqual([])
    expect(ownColumnLines('<div className="flex-1 overflow-auto px-4 py-4 space-y-4 max-w-4xl w-full">')).toEqual([1])
    expect(ownColumnLines('<div className="mx-auto max-w-5xl space-y-6">')).toEqual([1])
    expect(ownColumnLines('<p className="max-w-reading text-sm">')).toEqual([])
    expect(ownColumnLines('<Card className="max-w-md p-6">')).toEqual([])
  })
})
