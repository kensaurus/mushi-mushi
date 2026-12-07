/**
 * The last step of "How Mushi reached this diagnosis": a closed report ends on
 * the close decision and a "needs a person" stop never says "retry"
 * (report f5575c9e: bee1a206 was dismissed as an ops task, yet read "Check the
 * weak spots, then retry · your move").
 */

import { describe, expect, it } from 'vitest'
import type { ReportDetail, ReportFixAttempt } from '../components/report-detail/types'
import { fixNodes } from './reportDiagnosisNodes'

const failedAttempt = (over: Partial<ReportFixAttempt> = {}) =>
  ({
    id: 'a1',
    status: 'failed',
    agent: 'cursor_cloud',
    pr_url: null,
    pr_number: null,
    pr_state: null,
    merged_at: null,
    files_changed: null,
    llm_model: null,
    error: 'Mushi verdict: needs_human. An owner or ops task.',
    failure_category: null,
    ...over,
  }) as unknown as ReportFixAttempt

const report = (status: string, attempt: ReportFixAttempt, closed_reason: string | null = null) =>
  ({ id: 'r1', status, closed_reason, fix_attempts: [attempt] }) as unknown as ReportDetail

const nextStep = (r: ReportDetail) => fixNodes(r, true).find((n) => n.id === 'next')

describe('fixNodes: the next step', () => {
  it('a dismissed report ends on its close decision, not on retry', () => {
    const step = nextStep(report('dismissed', failedAttempt({ failure_category: 'needs_human' }), 'wont_fix'))
    expect(step?.title).toBe("Closed: Won't fix")
    expect(step?.state).toBe('done')
    expect(`${step?.title} ${step?.why}`).not.toMatch(/retry/i)
  })

  it('a report an expiry set aside says so, and where to put it back', () => {
    const step = nextStep(report('dismissed', failedAttempt({ failure_category: null }), 'expired_no_progress'))
    expect(step?.title).toBe('Set aside: no progress in 30 days')
    expect(step?.why).toContain("What's stuck")
  })

  it('a Security drift report whose objects moved says moved, not that someone closed it', () => {
    const step = nextStep(report('dismissed', failedAttempt({ failure_category: null }), 'moved_to_other_app'))
    expect(step?.title).toBe('Moved: these objects belong to another app')
    expect(step?.why).toContain('Nothing was fixed or dropped.')
    expect(step?.why).not.toContain('Someone closed')
  })

  it('an open report the agent handed to a person says a person decides', () => {
    const step = nextStep(report('classified', failedAttempt({ failure_category: 'needs_human' })))
    expect(step?.title).toBe('A person decides this one')
    expect(step?.title).not.toMatch(/retry/i)
  })

  it('a local-lane run that said needs_human only in its error line also says a person decides', () => {
    // 87 `mushi work` runs in 30 days (2026-10-29) had no failure_category.
    const step = nextStep(report('classified', failedAttempt({ agent: 'mcp', failure_category: null, error: 'Agent says this needs a person: Mushi verdict: needs_human. Pick a query budget.' })))
    expect(step?.title).toBe('A person decides this one')
  })

  it('an agent error on an open report still points at the weak spots', () => {
    const step = nextStep(report('classified', failedAttempt({ failure_category: 'sandbox_timeout', error: 'timed out' })))
    expect(step?.title).toBe('Check the weak spots, then retry')
  })
})

describe('fixNodes: a fix shipped inside a batch PR (2026-12-05)', () => {
  it('names the batch PR, never "Fix merged" for its own closed PR', () => {
    const shipped = failedAttempt({ status: 'completed', error: null, pr_url: 'https://github.com/o/r/pull/1695', pr_number: 1695, pr_state: 'closed', merged_at: null, shipped_at: '2026-12-04T08:11:59Z', merged_via_pr_number: 1698, merged_via_pr_url: 'https://github.com/o/r/pull/1698' })
    const node = fixNodes(report('fixed', shipped), true).find((n) => n.id === 'attempt')
    expect(node).toMatchObject({ title: 'Fix shipped in PR #1698', state: 'done', href: 'https://github.com/o/r/pull/1698' })
  })
})
