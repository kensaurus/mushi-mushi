/**
 * FILE: packages/server/src/__tests__/bug-guards-ship.test.ts
 * PURPOSE: ADR 0129 §4, from a real sequence (lead, 2026-12-07). yen-yen report 57c9cffe, a drift
 *          finding (security_check:live_only:drift:objects), shipped inside release PR #698 on
 *          2026-12-05 23:14Z. The ship set it `fixed`; the drift scan of 2026-12-06 05:42-05:43Z
 *          still listed 334 objects and could only note `live: still_open` under a report that read
 *          "Fixed". A merge or a release ship must never mark a finding fixed while the newest
 *          deterministic scan still finds it: the ship marks it "merged, still open", leaves it open,
 *          and re-tests; only the re-scan closes it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
// An operators' feature (operator-flags.ts): the app in these tests is an operator's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({ invokeSecurityCheck: vi.fn(), invokeAiScan: vi.fn() }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({ fetchPullRequest: vi.fn(), markPullRequestReady: vi.fn(async () => ({ ok: true })), parseGithubRepoUrl: vi.fn(), updatePullRequestBranch: vi.fn() }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/security-check/invoke.ts', () => ({ invokeSecurityCheck: (...a: unknown[]) => mocks.invokeSecurityCheck(...a) }))
vi.mock('../../supabase/functions/_shared/ai-scan/invoke.ts', () => ({ invokeAiScan: (...a: unknown[]) => mocks.invokeAiScan(...a) }))

import { finalizeFixMerge } from '../../supabase/functions/_shared/fix-merge.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'
import { findingState } from '../../supabase/functions/_shared/security-check/read.ts'
import { mergedFixOf, shipLeavesOpen } from '../../supabase/functions/_shared/bug-guards-ship.ts'

const REPORT = '57c9cffe-c863-4253-8aa9-251249ab687f'
const ATTEMPT = { id: 'e3253254-5e6c-4e45-b4d8-ce07e57b635c', project_id: 'proj-yen', report_id: REPORT, agent: 'mushi_drift', branch: 'mushi/record-live-objects', commit_sha: 'abc1234', pr_url: 'https://github.com/kensaurus/yen-yen/pull/686', pr_number: 686, merged_at: null }
const SHIPPED_VIA = { number: 698, url: 'https://github.com/kensaurus/yen-yen/pull/698', evidence: 'release PR contains the draft' }

function db(opts: { ring: 0 | 1; source?: string; status?: string }) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'release_flags') return { data: [] }
    if (q.table === 'project_settings' && q.op === 'select') return { data: { release_ring: opts.ring } }
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
    if (q.table === 'reports' && q.op === 'select') {
      return {
        data: {
          id: REPORT,
          status: opts.status ?? 'classified',
          reporter_token_hash: null,
          source: opts.source ?? 'security_check',
          pattern_key: 'security_check:live_only:drift:objects',
          custom_metadata: { security_check: { live: 'still_open', runId: '308765dc', checkedAt: '2026-12-05T20:00:00Z' } },
        },
      }
    }
    return { data: null }
  })
}

const reportUpdates = (queries: FakeQuery[]) => findQueries(queries, 'reports', 'update').map((q) => q.payload as Record<string, unknown>)

beforeEach(() => {
  resetRolloutCache()
  mocks.invokeSecurityCheck.mockReset()
  mocks.invokeAiScan.mockReset()
})

describe('a ship never marks a scanned finding fixed (yen-yen 57c9cffe)', () => {
  it('release ship of the drift finding: left open as "merged, still open", re-tested', async () => {
    const { db: d, queries } = db({ ring: 0 })
    const res = await finalizeFixMerge(d as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 686, shippedVia: SHIPPED_VIA, source: 'release_train' })
    const updates = reportUpdates(queries)
    expect(updates.some((u) => u.status === 'fixed')).toBe(false)
    const marked = updates.find((u) => (u.custom_metadata as { merged_fix?: unknown } | undefined)?.merged_fix)
    expect((marked!.custom_metadata as { merged_fix: unknown; security_check: unknown })).toMatchObject({
      merged_fix: { prUrl: SHIPPED_VIA.url, attemptId: ATTEMPT.id, via: 'release' },
      security_check: { live: 'still_open' },
    })
    expect(res.reportStatus).toBe('classified')
    expect(mocks.invokeSecurityCheck).toHaveBeenCalledWith('proj-yen', 'fix_merged')
  })

  it('its own merge of an AI scan finding: left open too, and the repo is re-scanned', async () => {
    const { db: d, queries } = db({ ring: 0, source: 'ai_scan' })
    await finalizeFixMerge(d as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 686 })
    expect(reportUpdates(queries).some((u) => u.status === 'fixed')).toBe(false)
  })

  it('outside the ring (flag off): today\'s behaviour, the ship marks it fixed', async () => {
    const { db: d, queries } = db({ ring: 1 })
    await finalizeFixMerge(d as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 686, shippedVia: SHIPPED_VIA })
    expect(reportUpdates(queries).some((u) => u.status === 'fixed')).toBe(true)
  })

  it('a person-reported bug still ships as fixed: only re-scanned sources stay open', async () => {
    const { db: d, queries } = db({ ring: 0, source: 'widget' })
    await finalizeFixMerge(d as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 686, shippedVia: SHIPPED_VIA })
    expect(reportUpdates(queries).some((u) => u.status === 'fixed')).toBe(true)
    expect(shipLeavesOpen('widget')).toBe(false)
  })
})

describe('the Security page reads the open report as merged', () => {
  const merged = { at: '2026-12-05T23:14:13Z', prUrl: SHIPPED_VIA.url, attemptId: ATTEMPT.id, via: 'release' }
  it('merged and the scan still finds it: "merged, not live yet"; before a re-scan: "re-test pending"', () => {
    expect(findingState({ status: 'classified', closed_reason: null, custom_metadata: { merged_fix: merged, security_check: { live: 'still_open' } } })).toBe('merged_not_live')
    expect(findingState({ status: 'classified', closed_reason: null, custom_metadata: { merged_fix: merged } })).toBe('merged_retest_pending')
  })
  it('a marker older than a later reopen is history: the report reads open', () => {
    const meta = { merged_fix: merged, regressed: { at: '2026-12-06T18:49:55Z' } }
    expect(mergedFixOf(meta)).toBeNull()
    expect(findingState({ status: 'reopened', closed_reason: null, custom_metadata: meta })).toBe('open')
  })
})
