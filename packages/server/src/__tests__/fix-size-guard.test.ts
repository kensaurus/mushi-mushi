/**
 * The size guard (ADR 0075 §6, _shared/fix-size-guard.ts): a draft over the
 * bar opens no PR and comes back as a plan to split it.
 */
import { describe, expect, it } from 'vitest'
import {
  decideFixSize,
  isTooLargeFixError,
  MAX_FIX_FILES,
  MAX_FIX_LINES,
  splitFixFiles,
  TOO_LARGE_PREFIX,
} from '../../supabase/functions/_shared/fix-size-guard.ts'

const f = (path: string, lines: number) => ({ path, lines })

describe('decideFixSize', () => {
  it('lets a draft at the bar through', () => {
    expect(MAX_FIX_FILES).toBe(8)
    expect(MAX_FIX_LINES).toBe(400)
    const eight = Array.from({ length: 8 }, (_, i) => f(`src/a${i}.ts`, 50))
    expect(decideFixSize(eight)).toEqual({ ok: true })
    expect(decideFixSize([f('src/a.ts', 400)])).toEqual({ ok: true })
  })

  it('stops a draft over the file bar with a plan to split it', () => {
    const nine = Array.from({ length: 9 }, (_, i) => f(`src/a${i}.ts`, 5))
    const v = decideFixSize(nine)
    expect(v.ok).toBe(false)
    if (v.ok) return
    expect(v.files).toBe(9)
    expect(v.parts).toHaveLength(2)
    expect(v.error.startsWith(TOO_LARGE_PREFIX)).toBe(true)
    expect(isTooLargeFixError(v.error)).toBe(true)
    expect(v.plan).toMatch(/^This draft changes 9 files and 45 lines/)
    expect(v.plan).toMatch(/No pull request was opened/)
    expect(v.plan).toMatch(/Split it into 2 smaller fixes/)
  })

  it('stops a draft over the line bar', () => {
    const v = decideFixSize([f('src/a.ts', 250), f('lib/b.ts', 200)])
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.parts.map((p) => p.files.map((x) => x.path))).toEqual([['lib/b.ts'], ['src/a.ts']])
  })

  it('says when one file is too big on its own', () => {
    const v = decideFixSize([f('src/huge.ts', 900)])
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.plan).toMatch(/this file alone is over the bar/)
  })
})

describe('splitFixFiles', () => {
  it('keeps a folder together and packs small folders into one part', () => {
    const parts = splitFixFiles(
      [f('app/x/a.ts', 10), f('app/x/b.ts', 10), f('app/y/c.ts', 10), f('docs/d.md', 5)],
      { maxFiles: 3, maxLines: 400 },
    )
    expect(parts.map((p) => p.files.map((x) => x.path))).toEqual([['app/x/a.ts', 'app/x/b.ts', 'app/y/c.ts'], ['docs/d.md']])
    expect(parts[0]!.area).toBe('app')
  })

  it('every part is within the bar unless one file alone is over it', () => {
    const files = Array.from({ length: 30 }, (_, i) => f(`pkg${i % 4}/file${i}.ts`, 37))
    for (const p of splitFixFiles(files)) {
      expect(p.files.length).toBeLessThanOrEqual(MAX_FIX_FILES)
      expect(p.lines).toBeLessThanOrEqual(MAX_FIX_LINES)
    }
    expect(splitFixFiles(files).flatMap((p) => p.files)).toHaveLength(30)
  })
})
