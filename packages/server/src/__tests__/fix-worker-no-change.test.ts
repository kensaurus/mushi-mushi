/**
 * FILE: fix-worker-no-change.test.ts
 * PURPOSE: The LLM fix path (fix-worker) no longer forces "the smallest
 *          defensive null-guard" when the model finds no cause, and its
 *          prompt says what the code does (Q5, 2026-12-02). Read as text: the
 *          worker is one Deno entry point.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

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
    expect(firstCheck).toBeLessThan(src.indexOf('validateFixProposal(fix, repo.pathGlobs)'))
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
})
