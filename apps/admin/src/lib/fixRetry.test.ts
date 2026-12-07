/**
 * FILE: apps/admin/src/lib/fixRetry.test.ts
 * PURPOSE: /fixes rules from console QA group C: retry agent (241) and the
 *          Refresh-from-GitHub result (88).
 */

import { describe, expect, it } from 'vitest'
import {
  commonRetryAgent,
  describeCiRefresh,
  describeShippedIn,
  retryAgentFor,
  retryChargesCursor,
  retryDispatchBody,
} from './fixRetry'

describe('retry agent (QA 241)', () => {
  it('defaults to the failed attempt’s own agent when it can run again', () => {
    expect(retryAgentFor('cursor_cloud')).toBe('cursor_cloud')
    expect(retryAgentFor('github_cloud_agent')).toBe('github_cloud_agent')
    expect(retryAgentFor('rest_fix_worker')).toBe('claude_code')
    // The GitHub Actions workflow agent has no dispatch path.
    expect(retryAgentFor('claude_code_agent')).toBe('auto')
    expect(retryAgentFor(null)).toBe('auto')
  })

  it('uses a shared agent for a batch, else the project default', () => {
    expect(commonRetryAgent(['cursor_cloud', 'cursor_cloud'])).toBe('cursor_cloud')
    expect(commonRetryAgent(['cursor_cloud', 'claude_code'])).toBe('auto')
  })

  it('sends the override only when one was chosen', () => {
    expect(JSON.parse(retryDispatchBody('r1', 'p1', 'cursor_cloud'))).toEqual({
      reportId: 'r1',
      projectId: 'p1',
      agentOverride: 'cursor_cloud',
    })
    expect(JSON.parse(retryDispatchBody('r1', 'p1', 'auto'))).toEqual({ reportId: 'r1', projectId: 'p1' })
    expect(JSON.parse(retryDispatchBody('r1', 'p1', 'cursor_cloud', '11111111-1111-4111-8111-111111111111')).cursorKeyId).toBe('11111111-1111-4111-8111-111111111111')
    expect(JSON.parse(retryDispatchBody('r1', 'p1', 'auto', '11111111-1111-4111-8111-111111111111')).cursorKeyId).toBe('11111111-1111-4111-8111-111111111111')
    expect(retryChargesCursor('auto', true)).toBe(true)
    expect(retryChargesCursor('auto', false)).toBe(false)
    expect(retryChargesCursor('claude_code', true)).toBe(false)
  })
})

describe('describeCiRefresh (QA 88)', () => {
  it('confirms a sync with the CI state it read', () => {
    expect(describeCiRefresh({ ok: true, data: { check_run_conclusion: 'success' } })).toEqual({
      tone: 'success',
      title: 'Synced with GitHub',
      description: 'CI success.',
    })
    expect(describeCiRefresh({ ok: true, data: {} }).description).toBe('No CI run reported for this PR yet.')
  })

  it('reports a failed sync in plain English with the next step', () => {
    const failed = describeCiRefresh({ ok: false, error: { code: 'CI_SYNC_FAILED', message: 'ci-sync 401' } })
    expect(failed.tone).toBe('error')
    expect(failed.description).toMatch(/Check the GitHub connection in Integrations/)
    expect(describeCiRefresh({ ok: false, error: { code: 'CI_SYNC_TIMEOUT' } }).title).toMatch(/didn't answer in time/)
  })
})

describe('a closed fix that shipped in another PR (F1)', () => {
  it('Refresh from GitHub says where it shipped once Mushi finds it', () => {
    expect(describeCiRefresh({ ok: true, data: { merged_at: '2026-12-03T05:40:00Z', merged_via_pr_number: 1339 } })).toMatchObject({ tone: 'success', title: 'Shipped in #1339' })
    // Since 2026-12-05 the batch path records shipped_at, never merged_at.
    expect(describeCiRefresh({ ok: true, data: { merged_at: null, shipped_at: '2026-12-03T05:40:00Z', merged_via_pr_number: 1339 } })).toMatchObject({ tone: 'success', title: 'Shipped in #1339' })
  })

  it('"It shipped in PR #N" says linked, or why not and what to do', () => {
    expect(describeShippedIn(1339, { ok: true, data: { shipped: { linked: true, release: { number: 1339, url: 'u' } } } })).toEqual({ tone: 'success', title: 'Linked: shipped in #1339', description: 'The bug is marked fixed.' })
    const notNamed = describeShippedIn(1341, { ok: true, data: { shipped: { linked: false, reason: 'not_named' } } })
    expect(notNamed).toMatchObject({ tone: 'error', title: 'Not linked to #1341' })
    expect(notNamed.description).toMatch(/Mushi report: <report id>/)
    expect(describeShippedIn(9, { ok: true, data: { shipped: { linked: false, reason: 'something_new' } } }).description).toMatch(/GitHub couldn't be read/)
    expect(describeShippedIn(9, { ok: false, error: { code: 'FORBIDDEN' } }).title).toBe("You can't link this fix")
  })
})
