/**
 * Less verbosity (owner 2026-12-06: "users need less verbosity and more intuitive user design").
 *
 * - No banner explains the app scope. "This page shows one app at a time: …" sat above every
 *   one-app page in All apps mode; the header chip names the app and `?apps=all` leaves the URL
 *   of a one-app page instead. The words survive only as the chip's tooltip.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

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

describe('verbosity budget (owner, 2026-12-06)', () => {
  it('has no banner explaining the app scope; only the header chip tooltip says it', () => {
    const says = sourceFiles(SRC)
      .filter((f) => readFileSync(f, 'utf8').includes('This page shows one app at a time'))
      .map(rel)
      .sort()
    expect(says).toEqual(['components/ProjectSwitcher.tsx', 'lib/projectScope.ts'])
  })
})
