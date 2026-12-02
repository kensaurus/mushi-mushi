/**
 * FILE: packages/server/src/__tests__/fix-timeline.test.ts
 * PURPOSE: Regression guard for the fix timeline on report 469f6962
 *          (2026-10-02): "Agent started" showed twice, the dispatch row read
 *          "status: pending" after the fix had completed, and a closed PR
 *          never appeared.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ciCheckEvent,
  ciConclusionStatus,
  dispatchEventStatus,
  mergeStoredFixTimeline,
  pendingDispatchEvents,
  synthesizeFixTimeline,
  type TimelineDispatchRow,
  type TimelineFixRow,
} from '../../supabase/functions/_shared/fix-timeline.ts'

const NOW = () => '2026-10-02T03:00:00.000Z'

const DISPATCH: TimelineDispatchRow = {
  status: 'completed',
  created_at: '2026-10-02T01:40:40Z',
  started_at: '2026-10-02T01:40:44Z',
  finished_at: '2026-10-02T01:41:03Z',
}

const FIX: TimelineFixRow = {
  status: 'completed',
  created_at: '2026-10-02T01:40:45Z',
  started_at: '2026-10-02T01:40:45Z',
  completed_at: '2026-10-02T01:41:02Z',
  branch: 'bugfix/MUSHI-469f6962-visual',
  commit_sha: 'abc1234def',
  pr_url: 'https://github.com/kensaurus/mushi-mushi/pull/424',
  pr_number: 424,
  pr_state: null,
  merged_at: null,
  files_changed: ['apps/docs/app/layout.tsx'],
  lines_changed: 175,
  llm_model: 'claude-sonnet',
  check_run_status: 'completed',
  check_run_conclusion: 'failure',
  check_run_updated_at: '2026-10-02T01:56:24Z',
  error: null,
}

describe('synthesizeFixTimeline', () => {
  it('emits exactly one start event, carrying the model', () => {
    const events = synthesizeFixTimeline(DISPATCH, FIX, NOW)
    const starts = events.filter((e) => e.kind === 'started')
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({ label: 'Agent started', detail: 'claude-sonnet', status: 'ok' })
  })

  it('never leaves the dispatch event pending once a worker picked it up', () => {
    const dispatched = synthesizeFixTimeline(DISPATCH, FIX, NOW).find((e) => e.kind === 'dispatched')
    expect(dispatched?.status).toBe('ok')
    expect(dispatchEventStatus({ ...DISPATCH, started_at: null, finished_at: null, status: 'queued' }, null)).toBe(
      'pending',
    )
    expect(dispatchEventStatus({ ...DISPATCH, started_at: null, finished_at: null, status: 'failed' }, null)).toBe(
      'fail',
    )
  })

  it('falls back to the worker start when the attempt has no start time', () => {
    const events = synthesizeFixTimeline(DISPATCH, { ...FIX, started_at: null }, NOW)
    const starts = events.filter((e) => e.kind === 'started')
    expect(starts).toHaveLength(1)
    expect(starts[0].at).toBe(DISPATCH.started_at)
  })

  it('shows a closed-unmerged PR as a failed lifecycle event, and CI failure as fail', () => {
    const events = synthesizeFixTimeline(DISPATCH, { ...FIX, pr_state: 'closed' }, NOW)
    expect(events.find((e) => e.kind === 'pr_state_changed')).toMatchObject({
      label: 'PR closed without merge',
      status: 'fail',
    })
    expect(events.find((e) => e.kind === 'ci_resolved')).toMatchObject({ label: 'CI failure', status: 'fail' })
  })

  it('reads a skipped or neutral check as finished, not failed or running', () => {
    for (const conclusion of ['skipped', 'neutral']) {
      const ci = synthesizeFixTimeline(DISPATCH, { ...FIX, check_run_conclusion: conclusion }, NOW).find(
        (e) => e.kind === 'ci_resolved' || e.kind === 'ci_started',
      )
      expect(ci, conclusion).toMatchObject({ kind: 'ci_resolved', label: `CI ${conclusion}`, status: 'ok' })
    }
    expect(ciConclusionStatus('skipped')).toBe('ok')
    expect(ciConclusionStatus('failure')).toBe('fail')
    expect(ciConclusionStatus('action_required')).toBe('pending')
  })

  it('maps a check conclusion to one event kind and status on every path', () => {
    expect(ciCheckEvent('action_required', 'completed')).toEqual({
      kind: 'ci_started',
      status: 'pending',
      label: 'CI action required',
    })
    expect(ciCheckEvent('skipped')).toEqual({ kind: 'ci_resolved', status: 'ok', label: 'CI skipped' })
    expect(ciCheckEvent('failure')).toEqual({ kind: 'ci_resolved', status: 'fail', label: 'CI failure' })
    expect(ciCheckEvent('', 'in_progress')).toEqual({ kind: 'ci_started', status: 'pending', label: 'CI in progress' })
    const synth = synthesizeFixTimeline(
      DISPATCH,
      { ...FIX, check_run_status: 'completed', check_run_conclusion: 'action_required' },
      NOW,
    ).find((e) => e.kind === 'ci_resolved' || e.kind === 'ci_started')
    expect(synth).toMatchObject(ciCheckEvent('action_required', 'completed'))
  })

  it('the repo activity route and the check_run webhook use the shared check mapping', () => {
    const route = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/query-fixes-repo.ts'), 'utf8')
    const hook = readFileSync(resolve(__dirname, '../../supabase/functions/webhooks-github-indexer/index.ts'), 'utf8')
    expect(route).toContain('...ciCheckEvent(f.check_run_conclusion)')
    expect(route).not.toMatch(/kind: 'ci_resolved',\s*label: `CI \$\{concl\}`/)
    expect(hook).toContain('kind: ciEvent.kind')
    expect(hook).toContain("status: infraStop ? 'pending' : ciEvent.status")
  })

  it('is chronological', () => {
    const at = synthesizeFixTimeline(DISPATCH, FIX, NOW).map((e) => Date.parse(e.at))
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })
})

describe('mergeStoredFixTimeline', () => {
  it('keeps stored rows, fills only the stages they lack, and never duplicates a kind', () => {
    const stored = [
      { kind: 'pr_state_changed' as const, at: '2026-10-02T02:10:00Z', label: 'PR closed without merge', status: 'fail' as const },
    ]
    const events = mergeStoredFixTimeline(DISPATCH, FIX, stored, NOW)
    const kinds = events.map((e) => e.kind)
    expect(kinds.filter((k) => k === 'pr_state_changed')).toHaveLength(1)
    expect(kinds.filter((k) => k === 'started')).toHaveLength(1)
    // A late ci-sync "closed" row must not hide branch / commit / PR.
    expect(kinds).toEqual(expect.arrayContaining(['dispatched', 'branch', 'commit', 'pr_opened', 'ci_resolved']))
  })

  it('a stored "CI skipped" row is not a failure (report ea4e16cd)', () => {
    // The check_run webhook stored skipped as status fail, so the graph's
    // accessible label said "status: fail" beside the visible "CI skipped".
    const stored = [
      { kind: 'ci_resolved' as const, at: '2026-10-02T01:56:24Z', label: 'CI skipped', detail: 'CLA', status: 'fail' as const },
      { kind: 'ci_resolved' as const, at: '2026-10-02T01:56:25Z', label: 'CI neutral', status: 'fail' as const },
      { kind: 'ci_resolved' as const, at: '2026-10-02T01:56:26Z', label: 'CI failure', status: 'fail' as const },
    ]
    const ci = mergeStoredFixTimeline(DISPATCH, FIX, stored, NOW).filter((e) => e.kind === 'ci_resolved')
    expect(ci.map((e) => [e.label, e.status])).toEqual([
      ['CI skipped', 'ok'],
      ['CI neutral', 'ok'],
      ['CI failure', 'fail'],
    ])
  })

  it('a stored start suppresses the synthesised one', () => {
    const stored = [{ kind: 'started' as const, at: '2026-10-02T01:40:46Z', label: 'Agent started', status: 'ok' as const }]
    const events = mergeStoredFixTimeline(DISPATCH, FIX, stored, NOW)
    expect(events.filter((e) => e.kind === 'started')).toHaveLength(1)
  })
})

describe('pendingDispatchEvents (job id polled before the attempt exists)', () => {
  const job = (status: string, over: Partial<TimelineDispatchRow> = {}): TimelineDispatchRow => ({
    status,
    created_at: '2026-10-02T01:40:40Z',
    started_at: null,
    finished_at: null,
    error: null,
    ...over,
  })

  it('reads queued as pending, before any worker', () => {
    expect(pendingDispatchEvents(job('queued'))).toEqual([
      { kind: 'dispatched', at: '2026-10-02T01:40:40Z', label: 'Fix queued: the worker has not started yet', status: 'pending' },
    ])
  })

  it('never calls a running job "worker not started"', () => {
    const events = pendingDispatchEvents(job('running', { started_at: '2026-10-02T01:40:44Z' }))
    expect(events.map((e) => e.label).join(' ')).not.toMatch(/not started/)
    expect(events[0]).toMatchObject({ kind: 'dispatched', status: 'ok' })
    expect(events[1]).toMatchObject({ kind: 'started', at: '2026-10-02T01:40:44Z', status: 'pending' })
  })

  it('ends every terminal status instead of leaving it pending', () => {
    // Every value fix_dispatch_jobs_status_check allows besides queued/running.
    const expected: Record<string, 'ok' | 'fail'> = {
      failed: 'fail',
      cancelled: 'fail',
      skipped: 'ok',
      skipped_no_sandbox: 'ok',
      completed: 'ok',
      completed_no_pr: 'ok',
    }
    for (const [status, outcome] of Object.entries(expected)) {
      const events = pendingDispatchEvents(job(status, { error: 'boom' }))
      expect(events, status).toHaveLength(1)
      expect(events[0].status, status).toBe(outcome)
      expect(events[0].detail, status).toBe('boom')
      expect(events[0].label, status).not.toMatch(/queued/)
    }
  })
})

describe('timeline route wiring', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/query-fixes-repo.ts'), 'utf8')

  it('builds both streams through the shared module', () => {
    expect(src).toMatch(/mergeStoredFixTimeline\(/)
    expect(src).toMatch(/synthesizeFixTimeline\(/)
    expect(src).toMatch(/pendingDispatchEvents\(job\)/)
    expect(src).not.toMatch(/label: 'Worker started'/)
  })

  it('returns the real base branch instead of letting the graph guess main', () => {
    expect(src).toMatch(/base_branch: baseBranch/)
    expect(src).toMatch(/from\('project_repos'\)\.select\('default_branch'\)/)
  })
})
