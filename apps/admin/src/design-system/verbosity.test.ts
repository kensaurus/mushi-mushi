/**
 * Less verbosity (owner 2026-12-06: "users need less verbosity and more intuitive user design").
 *
 * - A page's subtitle (PageHeader / PageHeaderBar `purpose` or `description`) is one short line:
 *   at most 90 characters. Five ran 91 to 165 ("Pick a lane — … everything else lives here.").
 * - No banner explains the app scope. "This page shows one app at a time: …" sat above every
 *   one-app page in All apps mode; the header chip names the app and `?apps=all` leaves the URL
 *   of a one-app page instead. The words survive only as the chip's tooltip.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')
const MAX_SUBTITLE = 90

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const rel = (p: string) => relative(SRC, p).split(sep).join('/')

/** Opening PageHeader / PageHeaderBar tags, attributes spanning lines. */
const HEADER_TAG = /<(PageHeader|PageHeaderBar)\b((?:[^>"'{}]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*)>/g
/** A literal subtitle: "…", {'…'}, {"…"} or a template literal with no ${}. */
const SUBTITLE = /\b(purpose|description)=(?:"([^"]*)"|\{\s*'([^']*)'\s*\}|\{\s*"([^"]*)"\s*\}|\{\s*`([^`$]*)`\s*\})/g

/** Every literal page subtitle longer than the budget, as "file: prop (n chars)". */
function longSubtitles(): string[] {
  const out: string[] = []
  for (const file of sourceFiles(SRC)) {
    const source = readFileSync(file, 'utf8')
    for (const tag of source.matchAll(HEADER_TAG)) {
      for (const m of (tag[2] ?? '').matchAll(SUBTITLE)) {
        const text = m[2] ?? m[3] ?? m[4] ?? m[5] ?? ''
        if (text.length > MAX_SUBTITLE) out.push(`${rel(file)}: ${m[1]} (${text.length} chars)`)
      }
    }
  }
  return out.sort()
}

describe('verbosity budget (owner, 2026-12-06)', () => {
  it(`keeps every page subtitle to one line of at most ${MAX_SUBTITLE} characters`, () => {
    expect(longSubtitles()).toEqual([])
  })

  it('has no banner explaining the app scope; only the header chip tooltip says it', () => {
    const says = sourceFiles(SRC)
      .filter((f) => readFileSync(f, 'utf8').includes('This page shows one app at a time'))
      .map(rel)
      .sort()
    expect(says).toEqual(['components/ProjectSwitcher.tsx', 'lib/projectScope.ts'])
  })
})
