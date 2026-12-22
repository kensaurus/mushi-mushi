/**
 * FILE: fix-worker-no-change.test.ts
 * PURPOSE: The LLM fix path (fix-worker) no longer forces "the smallest
 *          defensive null-guard" when the model finds no cause, and its
 *          prompt says what the code does (Q5, 2026-12-02). Read as text: the
 *          worker is one Deno entry point.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import type { FixOutput } from '../../supabase/functions/_shared/fix-schema.ts'

const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
const prompt = src.slice(src.indexOf('const SYSTEM_PROMPT = `'), src.indexOf('`;', src.indexOf('const SYSTEM_PROMPT = `')))

describe('fix-worker prompt', () => {
  it('never asks for a defensive guard to fill an empty answer', () => {
    expect(prompt).not.toMatch(/null-guard|defensive code change|MUST include at least one file|can NEVER be an empty array/i)
    expect(prompt).toContain('return files: [] with needsHumanReview=true')
  })

  it('says what the code does with a flagged change: a draft PR, not a stopped attempt', () => {
    expect(prompt).not.toContain('the review gate stops this attempt before any PR is opened')
    expect(prompt).toContain('draft pull request labelled needs-review')
  })
})

describe('fix-worker wiring for "no cause found"', () => {
  it('records a needs_human verdict before any validation, GitHub read or PR', () => {
    const firstCheck = src.indexOf('if (fix.files.length === 0) {')
    expect(firstCheck).toBeGreaterThan(src.indexOf('await generateFix(null)'))
    expect(firstCheck).toBeLessThan(src.indexOf('validateFixProposal(fix, repo.pathGlobs, ownFixPaths(report))'))
    // After the edit retry too, before the comment-only stop would call it "comments".
    const retryCheck = src.indexOf('if (fix.files.length === 0) return await noChange(fix);')
    expect(retryCheck).toBeGreaterThan(src.indexOf('const retried = await generateFix('))
    expect(retryCheck).toBeLessThan(src.indexOf('if (isCommentOnlyFix(fix.files))'))
  })

  it('the verdict is needs_human, the job is skipped and the verdict reaches Sentry like a cloud agent', () => {
    const fn = src.slice(src.indexOf('async function recordNoChangeVerdict('), src.indexOf('async function completeAttempt('))
    expect(fn).toContain("failure_category: 'needs_human'")
    expect(fn).toContain("status: 'skipped'")
    expect(fn).toContain("applyNoPrVerdict(db as never")
  })

  // mushi-report: 818d37be-b55d-4dac-ae8e-18cf29cdbc73
  it('keeps the full rationale in the notes, including a finding that contradicts the report', async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => {} })
    const { recordNoChangeVerdict } = await import('../../supabase/functions/fix-worker/index.ts')
    const db = makeFakeDb({
      fix_attempts: [{ id: 'attempt-1' }],
      fix_dispatch_jobs: [{ id: 'd1' }],
    })
    const fix: FixOutput = {
      summary: 'No cause found',
      rationale: 'The handler never returns 500 when it throws.',
      files: [],
      needsHumanReview: true,
      request: null,
    }
    const res = await recordNoChangeVerdict(
      db as never,
      { end: async () => {} },
      { id: 'd1', report_id: 'r1', project_id: 'p1' },
      'attempt-1',
      'claude',
      fix,
      {},
    )
    expect(res.status).toBe(200)
    const row = db.table('fix_attempts')[0]
    expect(row?.failure_category).toBe('needs_human')
    expect(String(row?.error)).toContain('Request: none.')
    expect(String(row?.error)).toContain('The handler never returns 500 when it throws.')
    expect(String(row?.rationale)).toBe('The handler never returns 500 when it throws.')
  })

  it('stores the request ahead of a paraphrased echo, so the question is the request', async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => {} })
    const { recordNoChangeVerdict } = await import('../../supabase/functions/fix-worker/index.ts')
    const db = makeFakeDb({
      fix_attempts: [{ id: 'attempt-1' }],
      fix_dispatch_jobs: [{ id: 'd1' }],
    })
    const fix: FixOutput = {
      summary: 'No cause found',
      rationale: 'An exception in the handler produces an HTTP 500. I checked api/orders.ts.',
      files: [],
      needsHumanReview: true,
      request: 'Send the server log.',
    }
    const res = await recordNoChangeVerdict(
      db as never,
      { end: async () => {} },
      { id: 'd1', report_id: 'r1', project_id: 'p1' },
      'attempt-1',
      'claude',
      fix,
      {},
    )
    expect(res.status).toBe(200)
    const row = db.table('fix_attempts')[0]
    expect(String(row?.error)).toContain('Request: Send the server log.')
    expect(String(row?.error)).toContain('An exception in the handler produces an HTTP 500.')
    expect(String(row?.error)).toContain('I checked api/orders.ts.')
  })

  it('a null request with a symptom that starts with Add is stored as no request', async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => {} })
    const { recordNoChangeVerdict } = await import('../../supabase/functions/fix-worker/index.ts')
    const db = makeFakeDb({
      fix_attempts: [{ id: 'attempt-1' }],
      fix_dispatch_jobs: [{ id: 'd1' }],
    })
    const fix: FixOutput = {
      summary: 'No cause found',
      rationale: 'Add to cart returns 500.',
      files: [],
      needsHumanReview: true,
      request: null,
    }
    await recordNoChangeVerdict(db as never, { end: async () => {} }, { id: 'd1', report_id: 'r1', project_id: 'p1' }, 'attempt-1', 'claude', fix, {})
    const row = db.table('fix_attempts')[0]
    expect(String(row?.error)).toContain('Request: none.')
    expect(String(row?.error)).toContain('Add to cart returns 500.')
  })

  // mushi-report c87a84a3
  it('a dispatch cancelled while it ran stops before anything is pushed', async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => {} })
    const { stoppedByPerson } = await import('../../supabase/functions/fix-worker/index.ts')
    const db = makeFakeDb({
      fix_attempts: [{ id: 'a1', status: 'running' }, { id: 'a2', status: 'running' }],
      fix_dispatch_jobs: [{ id: 'd1', status: 'cancelled' }, { id: 'd2', status: 'running' }],
    })
    expect(await stoppedByPerson(db as never, 'd2', 'a2')).toBe(false)
    expect(await stoppedByPerson(db as never, 'd1', 'a1')).toBe(true)
    expect(db.table('fix_attempts').map((a) => a.status)).toEqual(['cancelled', 'running'])
    expect(src.indexOf('await stoppedByPerson(')).toBeGreaterThan(0)
    expect(src.indexOf('await stoppedByPerson(')).toBeLessThan(src.indexOf('await commitFixToBranch({'))
  })
})

// Plan Q7: the LLM path's PR body is the shared template, with no banner or marketing footer.
describe('fix-worker PR body', () => {
  it('uses the shared template and keeps the rationale in the commit', () => {
    const fn = src.slice(src.indexOf('function buildPrBody('), src.indexOf('function reportConsoleLink('))
    expect(fn).toContain('fixPrBody({')
    expect(fn).not.toMatch(/⚠️|Mushi Mushi Auto-Fix|This PR was generated by Mushi Mushi/)
    expect(src).toMatch(/sentryFixesTrailers\(await sentryShortIdsForReport\([^)]*\)\),\s*fix\.rationale,/)
  })
})
