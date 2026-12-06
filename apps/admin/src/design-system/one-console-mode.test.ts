/**
 * The console has one mode (2026-10-20). Until DC2 (2026-12-06) a frozen `useAdminMode()` still
 * answered "beginner", and 24 per-page *ModeUx modules turned that constant into flags, with a
 * Quick and an Advanced branch nobody could reach behind every one. They are folded away; this
 * keeps a second mode from creeping back in through the old names.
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

const files = sourceFiles(SRC).map((p) => ({ rel: relative(SRC, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }))

describe('one console mode', () => {
  it('has no mode hook and no per-page mode modules', () => {
    const modeFiles = files.filter((f) => f.rel === 'lib/mode.ts' || /ModeUx\.tsx?$/.test(f.rel)).map((f) => f.rel)
    expect(modeFiles).toEqual([])
  })

  it('no source reads a console mode', () => {
    const hits = files
      .filter((f) => /\b(useAdminMode|AdminMode|isQuickstart|isAdvanced)\b/.test(f.text))
      .map((f) => f.rel)
    expect(hits).toEqual([])
  })
})
