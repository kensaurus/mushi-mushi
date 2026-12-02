/**
 * FILE: already-fixed-proof.test.ts
 * PURPOSE: ADR 0082. An "already fixed" verdict closes nothing on the agent's
 *          word. These pin what a named commit must show: on the default
 *          branch, newer than the report, and changing a file the report
 *          names. The CLI keeps a copy (packages/cli work-recheck.ts) with the
 *          same cases.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { filesNamedByReport, judgeNamedCommit, namedCommits, touchesNamedFile } from '../../supabase/functions/_shared/already-fixed-proof.ts'

describe('namedCommits', () => {
  it('reads commit ids, not words or numbers', () => {
    expect(namedCommits('Fixed in 4f1e2d3c and 9a8b7c6d5e4f; see #1234 and 20261202.')).toEqual(['4f1e2d3c', '9a8b7c6d5e4f'])
    expect(namedCommits('deadbeef accepted facade')).toEqual([])
    expect(namedCommits(null)).toEqual([])
  })
})

describe('filesNamedByReport', () => {
  it('finds paths in the text, the component and the diagnosis, without URL or ./ prefixes', () => {
    const named = filesNamedByReport({
      description: 'TypeError at webpack:///./src/cart/total.ts:42:7 (see https://example.com/app.js)',
      component: 'CartSummary.tsx',
      stage2_analysis: { rootCause: 'lib/price.ts rounds before summing', suggestedFix: null },
    })
    expect(named).toEqual(expect.arrayContaining(['src/cart/total.ts', 'CartSummary.tsx', 'lib/price.ts']))
    expect(named.some((n) => n.includes('example.com'))).toBe(false)
  })
})

describe('touchesNamedFile', () => {
  it('matches a path, a path suffix, or a distinctive bare file name', () => {
    expect(touchesNamedFile(['apps/web/src/cart/total.ts'], ['src/cart/total.ts'])).toBe('apps/web/src/cart/total.ts')
    expect(touchesNamedFile(['src/components/CartSummary.tsx'], ['CartSummary.tsx'])).toBe('src/components/CartSummary.tsx')
    expect(touchesNamedFile(['src/other/index.ts'], ['index.ts'])).toBeNull()
    expect(touchesNamedFile(['src/total.ts'], ['src/cart/total.ts'])).toBeNull()
  })
})

describe('judgeNamedCommit', () => {
  const report = { createdAt: '2026-12-01T09:00:00Z', named: ['src/cart/total.ts'] }
  const commit = { sha: '4f1e2d3c9a8b', committedAt: '2026-12-01T12:00:00Z', onDefaultBranch: true, files: ['src/cart/total.ts'] }
  it('proves the report fixed only when every condition holds', () => {
    expect(judgeNamedCommit(commit, report).ok).toBe(true)
    expect(judgeNamedCommit({ ...commit, onDefaultBranch: false }, report)).toMatchObject({ ok: false, reason: expect.stringContaining('default branch') })
    expect(judgeNamedCommit({ ...commit, committedAt: '2026-11-01T00:00:00Z' }, report)).toMatchObject({ ok: false, reason: expect.stringContaining('older than the report') })
    expect(judgeNamedCommit({ ...commit, files: ['README.md'] }, report)).toMatchObject({ ok: false })
    expect(judgeNamedCommit(commit, { ...report, named: [] })).toMatchObject({ ok: false, reason: expect.stringContaining('names no file') })
    expect(judgeNamedCommit({ ...commit, committedAt: null }, report)).toMatchObject({ ok: false })
  })
})

describe('the CLI copy (packages/cli, MIT) stays the same code', () => {
  it('is byte-identical from the first export down', () => {
    const tail = (p: string) => {
      const s = readFileSync(resolve(__dirname, p), 'utf8')
      return s.slice(s.indexOf('\nexport type AlreadyFixedProofKind'))
    }
    expect(tail('../../../cli/src/commands/already-fixed-proof.ts')).toBe(tail('../../supabase/functions/_shared/already-fixed-proof.ts'))
  })
})
