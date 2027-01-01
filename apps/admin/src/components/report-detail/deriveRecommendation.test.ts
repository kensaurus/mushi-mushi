/**
 * FILE: apps/admin/src/components/report-detail/deriveRecommendation.test.ts
 * PURPOSE: Test every recovery branch in deriveRecommendation — the classifier
 *          that drives the "Recommended action" card on the report detail page.
 *
 *          Coverage targets:
 *          - Happy path: completed PR ready, in-progress statuses
 *          - Skipped paths: no_context, no_sandbox, unsupported_agent
 *          - failure_category enum branches: context_assembly, LLM, GitHub, sandbox
 *          - Meta chip shape: started-at, model, agent, files
 *          - Action target correctness: to vs href
 *          - nowMs injection for live-ticking elapsed time
 */

import { describe, it, expect, vi } from 'vitest'
import { attemptEnded, deriveRecommendation, formatElapsed, prReadyToMerge } from './deriveRecommendation'
import type { ReportDetail, FixAttemptFailureCategory } from './types'
import type { DispatchState } from '../../lib/dispatchFix'
import { KNOWN_ISSUES_SEARCH_HREF } from '../../lib/settingsTabs'

// ── Minimal factories ────────────────────────────────────────────────────────

function makeReport(overrides: Partial<ReportDetail> = {}): ReportDetail {
  return {
    id: 'rep-1',
    project_id: 'proj-1',
    description: 'Something broke',
    status: 'classified',
    severity: 'high',
    category: 'bug',
    confidence: 0.8,
    created_at: new Date().toISOString(),
    fix_attempts: [],
    ...overrides,
  } as ReportDetail
}

function makeDispatchState(overrides: Partial<DispatchState> = {}): DispatchState {
  return {
    status: 'idle',
    prUrl: null,
    error: null,
    jobId: null,
    ...overrides,
  } as DispatchState
}

function makeFixAttempt(
  overrides: {
    status?: string
    failure_category?: FixAttemptFailureCategory | null
    started_at?: string | null
    error?: string | null
    llm_model?: string | null
    agent?: string | null
    files_changed?: string[]
    completed_at?: string | null
    pr_url?: string | null
    pr_number?: number | null
    pr_state?: 'open' | 'closed' | 'merged' | 'draft' | null
    check_run_conclusion?: string | null
  } = {},
) {
  return {
    id: 'attempt-1',
    status: 'failed',
    failure_category: null,
    started_at: null,
    completed_at: null,
    created_at: new Date(0).toISOString(),
    error: null,
    llm_model: null,
    agent: null,
    files_changed: [] as string[],
    pr_url: null,
    pr_number: null,
    branch: null,
    commit_sha: null,
    lines_changed: null,
    review_passed: null,
    check_run_status: null,
    check_run_conclusion: null,
    pr_state: null as 'open' | 'closed' | 'merged' | 'draft' | null,
    ...overrides,
  }
}

// ── formatElapsed ────────────────────────────────────────────────────────────

describe('formatElapsed', () => {
  it('returns "0s" for negative values', () => {
    expect(formatElapsed(-1000)).toBe('0s')
  })
  it('formats seconds only', () => {
    expect(formatElapsed(47_000)).toBe('47s')
  })
  it('formats minutes and seconds', () => {
    expect(formatElapsed(3 * 60 * 1000 + 12 * 1000)).toBe('3m 12s')
  })
  it('formats whole minutes', () => {
    expect(formatElapsed(5 * 60 * 1000)).toBe('5m')
  })
})

// ── deriveRecommendation ─────────────────────────────────────────────────────

describe('deriveRecommendation', () => {
  const noOp = vi.fn()

  describe('completed + PR ready', () => {
    it('returns success tone with View PR CTA', () => {
      const rec = deriveRecommendation(
        makeReport(),
        makeDispatchState({ status: 'completed', prUrl: 'https://github.com/test/pr/1' }),
        0,
        noOp,
      )
      expect(rec.tone).toBe('success')
      expect(rec.cta?.href).toBe('https://github.com/test/pr/1')
      expect(rec.cta?.label).toBe('View PR')
    })
  })

  describe('never "ready" against the server status (live bug page 2026-12-01)', () => {
    const pr = (over: Record<string, unknown>) =>
      ({ ...makeFixAttempt({ status: 'completed' }), pr_url: 'https://github.com/o/r/pull/1613', pr_number: 1613, pr_state: 'open', check_run_conclusion: 'success', ...over }) as never

    it('a closed PR with red CI is not "Draft PR is ready"', () => {
      const rec = deriveRecommendation(makeReport({ fix_attempts: [pr({ pr_state: 'closed', check_run_conclusion: 'failure' })] }), makeDispatchState(), 0, noOp)
      expect(rec.title).not.toMatch(/ready/i)
      expect(rec.description).not.toMatch(/merge anyway/i)
    })

    it('an open PR with red CI is not ready either', () => {
      const rec = deriveRecommendation(makeReport({ fix_attempts: [pr({ check_run_conclusion: 'failure' })] }), makeDispatchState(), 0, noOp)
      expect(rec.title).not.toMatch(/ready/i)
    })

    it('the server saying Needs you (a held review) wins over a green open PR', () => {
      const report = makeReport({
        fix_attempts: [pr({})],
        bug_state: { state: 'needs_you', label: 'Needs you', line: 'The review says not to merge PR #1613.', action: { kind: 'review_pr', label: 'Open PR #1613' }, fix_offered: true },
      } as never)
      expect(deriveRecommendation(report, makeDispatchState(), 0, noOp).title).not.toMatch(/ready/i)
      expect(prReadyToMerge(report, pr({}))).toBe(false)
    })

    it('a green open PR the server calls Ready to review is ready', () => {
      const report = makeReport({ fix_attempts: [pr({})], bug_state: { state: 'ready_to_review', label: 'Ready to review', line: '', action: { kind: 'review_pr', label: 'Review PR #1613' }, fix_offered: true } } as never)
      expect(deriveRecommendation(report, makeDispatchState(), 0, noOp).title).toBe('Draft PR is ready — merge when satisfied')
    })
  })

  describe('in-progress dispatch statuses', () => {
    it.each(['queueing', 'queued', 'running'] as const)(
      'returns info tone for status=%s',
      (status) => {
        const rec = deriveRecommendation(
          makeReport(),
          makeDispatchState({ status }),
          0,
          noOp,
        )
        expect(rec.tone).toBe('info')
        expect(rec.title).toContain('fix')
      },
    )

    it('includes elapsed time chip when fix_attempt has started_at', () => {
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'running', started_at: tenMinutesAgo })],
        status: 'fixing',
      })
      const rec = deriveRecommendation(
        report,
        makeDispatchState({ status: 'running' }),
        0,
        noOp,
        Date.now(), // nowMs
      )
      const startedChip = rec.meta?.find((m) => m.label === 'Started')
      expect(startedChip).toBeDefined()
      expect(startedChip?.value).toMatch(/10m|9m/) // ±1 minute tolerance
    })

    it('live-ticking: different nowMs produces different elapsed values', () => {
      const fixedStart = 1_000_000_000_000 // fixed epoch
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'running', started_at: new Date(fixedStart).toISOString() })],
        status: 'fixing',
      })
      const rec1 = deriveRecommendation(
        report,
        makeDispatchState({ status: 'running' }),
        0,
        noOp,
        fixedStart + 60_000, // 1 minute later
      )
      const rec2 = deriveRecommendation(
        report,
        makeDispatchState({ status: 'running' }),
        0,
        noOp,
        fixedStart + 120_000, // 2 minutes later
      )
      const started1 = rec1.meta?.find((m) => m.label === 'Started')?.value ?? ''
      const started2 = rec2.meta?.find((m) => m.label === 'Started')?.value ?? ''
      expect(started1).not.toBe(started2)
    })
  })

  describe('report terminal statuses', () => {
    it('fixed report → verify and close out', () => {
      const rec = deriveRecommendation(makeReport({ status: 'fixed' }), makeDispatchState(), 0, noOp)
      expect(rec.title).toContain('fix')
      expect(rec.tone).toBe('success')
    })

    it('dismissed report → neutral tone', () => {
      const rec = deriveRecommendation(makeReport({ status: 'dismissed' }), makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('neutral')
    })
  })

  describe('skipped_no_context', () => {
    it('recommends configuring codebase indexing', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'skipped_no_context' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('urgent')
      expect(rec.title).toContain('index')
      const actions = rec.actions ?? []
      const indexAction = actions.find((a) => a.to === '/integrations/config#integrations-codebase')
      expect(indexAction).toBeDefined()
    })

    it('links to the web search setting when the worker says it is off', () => {
      const report = makeReport({
        fix_attempts: [
          makeFixAttempt({
            status: 'skipped_no_context',
            error:
              'No code context. Turning on "Search the web for known fixes" in Settings → Web tools can help: the agent then also reads how others fixed this error.',
          }),
        ],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.actions?.some((a) => a.to === KNOWN_ISSUES_SEARCH_HREF)).toBe(true)
      expect(rec.description).toContain('web search')
      // Without the hint, no link: the setting may already be on.
      const plain = deriveRecommendation(
        makeReport({ fix_attempts: [makeFixAttempt({ status: 'skipped_no_context', error: 'No code context.' })] }),
        makeDispatchState(),
        0,
        noOp,
      )
      expect(plain.actions?.some((a) => a.to === KNOWN_ISSUES_SEARCH_HREF)).toBe(false)
    })

    it('no_relevant_code failure_category triggers the same branch', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'failed', failure_category: 'no_relevant_code' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('urgent')
      expect(rec.title).toContain('index')
    })
  })

  describe('context_assembly_failed', () => {
    it('wins over skipped_no_context \u2014 the shape the worker emits for a revoked embedding key', () => {
      // glot.it, 2026-09-23: status skipped_no_context, failure_category
      // context_assembly_failed, error "RAG embedding call failed (401 ...)".
      // The status-first ordering used to route this to "no relevant code".
      const report = makeReport({
        fix_attempts: [
          makeFixAttempt({ status: 'skipped_no_context', failure_category: 'context_assembly_failed' }),
        ],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.title).toContain('context assembly')
      expect(rec.actions?.some((a) => a.to === '/settings?tab=byok')).toBe(true)
    })

    it('recommends pipeline log + retry', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ failure_category: 'context_assembly_failed' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.title).toContain('context')
      const retryAction = rec.actions?.find((a) => a.label?.toLowerCase() === 'retry')
      expect(retryAction).toBeDefined()
    })
  })

  describe('skipped_no_sandbox', () => {
    it('says which setting of the server is missing, and never sends anybody to a plan', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'skipped_no_sandbox' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('urgent')
      expect(rec.title).toBe('Fix skipped: this server is not set up to draft fixes')
      expect(rec.description).toContain('MUSHI_ALLOW_LOCAL_SANDBOX=1')
      expect(rec.actions?.[0]?.href).toMatch(/self-hosting\/operate#what-runs-your-fixes$/)
      expect(JSON.stringify(rec)).not.toMatch(/pricing|paid plan/)
    })
  })

  describe('skipped_unsupported_agent', () => {
    it('links to integrations', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'skipped_unsupported_agent' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('urgent')
      const settingsLink = rec.actions?.find((a) => a.to === '/integrations/config')
      expect(settingsLink).toBeDefined()
    })
  })

  describe('LLM failure_category branches', () => {
    it.each([
      'llm_invalid_json',
      'llm_no_object',
      'llm_other_error',
    ] as FixAttemptFailureCategory[])('non-rate-limit LLM error %s → retry CTA', (cat) => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ failure_category: cat })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('urgent')
      const retryAction = rec.actions?.find((a) => a.label?.toLowerCase() === 'retry')
      expect(retryAction).toBeDefined()
    })

    it('llm_rate_limit → Anthropic rate limit title', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ failure_category: 'llm_rate_limit' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.title).toContain('rate limit')
      const anthropicLink = rec.actions?.find((a) => a.href?.includes('anthropic.com'))
      expect(anthropicLink).toBeDefined()
    })
  })

  describe('GitHub failure_category branches', () => {
    // A fix from before 2026-12-30 has GitHub's limit under the AI provider's category.
    it.each([
      ['github_other_error', 'GitHub PUT https://api.github.com/repos/acme/app/contents/a.ts → 403: {"message":"API rate limit exceeded for installation ID 1."}'],
      ['github_other_error', 'GitHub GET https://api.github.com/repos/acme/app → 429: {"message":"Too many requests"}'],
      ['github_other_error', 'GitHub Agent Tasks 429: Too many requests'],
      ['github_rate_limit', 'API rate limit exceeded'],
      ['llm_rate_limit', 'GitHub POST https://api.github.com/repos/acme/app/git/refs → 403: {"message":"You have exceeded a secondary rate limit."}'],
    ] as Array<[FixAttemptFailureCategory, string]>)('a GitHub limit (%s, %s) → wait, with Retry as the main button', (failure_category, error) => {
      const onRetry = vi.fn()
      const rec = deriveRecommendation(makeReport({ fix_attempts: [makeFixAttempt({ status: 'failed', failure_category, error })] }), makeDispatchState(), 0, onRetry)
      expect(rec.title).toBe('Fix stopped: GitHub is limiting requests')
      expect(rec.description).toBe('Try again in a few minutes.')
      expect(rec.actions?.filter((a) => a.tone === 'primary').map((a) => a.label)).toEqual(['Retry'])
      rec.actions?.[0]?.onClick?.()
      expect(onRetry).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(rec)).not.toMatch(/Anthropic|Re-connect/)
    })

    it('another GitHub error keeps the way to reconnect', () => {
      const error = 'GitHub GET https://api.github.com/repos/acme/app/pulls/429 → 500: {"message":"Server Error"}'
      const rec = deriveRecommendation(makeReport({ fix_attempts: [makeFixAttempt({ status: 'failed', failure_category: 'github_other_error', error })] }), makeDispatchState(), 0, noOp)
      expect(rec.title).toBe('Fix failed — GitHub integration error')
    })

    it('github_403 → reconnect GitHub action', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ failure_category: 'github_403' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.title).toContain('GitHub')
      const ghAction = rec.actions?.find((a) => a.to === '/integrations/config#platform-card-github')
      expect(ghAction).toBeDefined()
    })

    it('github_404 → "repo not found" description', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ failure_category: 'github_404' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.description.toLowerCase()).toContain('not found')
    })
  })

  describe('sandbox / validation failure_category branches', () => {
    it.each([
      'sandbox_timeout',
      'sandbox_error',
      'validation_rejected',
      'spec_violation',
      'scope_blocked',
    ] as FixAttemptFailureCategory[])('%s → pipeline log action', (cat) => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ failure_category: cat })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('urgent')
      const pipelineAction = rec.actions?.find((a) => a.to === '/fixes')
      expect(pipelineAction).toBeDefined()
    })
  })

  describe('generic failed (unknown failure_category)', () => {
    it('returns urgent tone with retry action', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'failed', failure_category: 'unknown' })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.tone).toBe('urgent')
      const retryAction = rec.actions?.find((a) => a.label?.toLowerCase() === 'retry')
      expect(retryAction).toBeDefined()
    })

    it('surfaces the error field from the attempt when present', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'failed', error: 'OOM in sandbox', failure_category: null })],
      })
      const rec = deriveRecommendation(report, makeDispatchState(), 0, noOp)
      expect(rec.description).toContain('OOM in sandbox')
    })
  })

  describe('meta chip shape', () => {
    it('includes model chip when llm_model is set', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({ status: 'running', started_at: new Date().toISOString(), llm_model: 'claude-sonnet-4' })],
        status: 'fixing',
      })
      const rec = deriveRecommendation(report, makeDispatchState({ status: 'running' }), 0, noOp)
      const modelChip = rec.meta?.find((m) => m.label === 'Model')
      expect(modelChip?.value).toBe('claude-sonnet-4')
    })

    it('includes truncated files chip when multiple files changed', () => {
      const report = makeReport({
        fix_attempts: [makeFixAttempt({
          status: 'running',
          started_at: new Date().toISOString(),
          files_changed: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        })],
        status: 'fixing',
      })
      const rec = deriveRecommendation(report, makeDispatchState({ status: 'running' }), 0, noOp)
      const filesChip = rec.meta?.find((m) => m.label === 'Files')
      expect(filesChip?.value).toContain('+2 more')
    })
  })
})

// REPORT A2 (2026-10-04): the "Send test report" row has status 'classified'
// and a Stage-2 diagnosis but no Stage-1 object. The card said
// "Classification pending… Refresh" next to the 72% diagnosis.
// Live walk 2026-12-01 (W6): a report left in `fixing` after its attempt failed
// read "A fix is in progress · 2326m 38s elapsed · Typical ETA 2-6 min".
describe('never "in progress" after the attempt ended', () => {
  const noop = vi.fn()
  const longAgo = new Date(Date.now() - 2326 * 60_000).toISOString()

  it('attemptEnded: failed, completed, skipped, cancelled or an end time', () => {
    expect(attemptEnded(makeFixAttempt({ status: 'failed' }))).toBe(true)
    expect(attemptEnded(makeFixAttempt({ status: 'completed' }))).toBe(true)
    expect(attemptEnded(makeFixAttempt({ status: 'skipped_no_context' }))).toBe(true)
    expect(attemptEnded(makeFixAttempt({ status: 'running', completed_at: longAgo }))).toBe(true)
    expect(attemptEnded(makeFixAttempt({ status: 'running' }))).toBe(false)
    expect(attemptEnded(null)).toBe(true)
  })

  it('a fixing report whose attempt failed long ago shows the failure, no elapsed or ETA', () => {
    const report = makeReport({
      status: 'fixing',
      fix_attempts: [makeFixAttempt({ status: 'failed', started_at: longAgo, error: 'git commit failed', failure_category: null })],
    })
    const rec = deriveRecommendation(report, makeDispatchState(), 0, noop, Date.now())
    expect(rec.title).not.toContain('in progress')
    expect(rec.title).toBe('Fix attempt failed')
    expect(rec.meta?.some((m) => m.label === 'Started' || m.label === 'Typical ETA')).toBe(false)
  })

  it('a fixing report whose PR checks failed says the PR needs a look, not "in progress"', () => {
    const report = makeReport({
      status: 'fixing',
      bug_state: { state: 'fix_failed', label: 'Fix failed', line: 'The checks failed on PR #7.', action: { kind: 'review_pr', label: 'Open PR #7', url: 'https://example.test/pr/7' }, fix_offered: true },
      fix_attempts: [makeFixAttempt({ status: 'completed', started_at: longAgo, pr_url: 'https://example.test/pr/7', pr_number: 7, pr_state: 'open', check_run_conclusion: 'failure' })],
    })
    const rec = deriveRecommendation(report, makeDispatchState(), 0, noop, Date.now())
    expect(rec.title).toBe('The fix PR needs a look')
    expect(rec.meta).toBeUndefined()
  })
})

describe('classification state agrees with the rest of the page', () => {
  const noop = vi.fn()
  it('a classified report with a stage-2 diagnosis and no stage-1 object is not pending', () => {
    const rec = deriveRecommendation(
      makeReport({
        status: 'classified',
        stage1_classification: null,
        stage2_analysis: { rootCause: 'Safari drops the cookie', suggestedFix: 'Set SameSite=None' },
      }),
      makeDispatchState(),
      0,
      noop,
    )
    expect(rec.title).not.toMatch(/pending/i)
    expect(rec.title).toBe('Triage this report')
    // The triage bar right below holds the same Dispatch fix: the page shows the bar alone.
    expect(rec.repeatsTriageBar).toBe(true)
  })

  it('a new report with nothing classified yet is still pending', () => {
    const rec = deriveRecommendation(
      makeReport({ status: 'new', stage1_classification: null, stage2_analysis: null, processing_error: null }),
      makeDispatchState(),
      0,
      noop,
    )
    expect(rec.title).toBe('Classification pending')
  })

  it('an auto-fix block stamp on a classified report is not "Classification failed"', () => {
    const rec = deriveRecommendation(
      makeReport({ status: 'classified', stage1_classification: { category: 'bug' }, processing_error: 'autofix_blocked: feature request' }),
      makeDispatchState(),
      0,
      noop,
    )
    expect(rec.title).not.toMatch(/Classification failed/)
  })

  it('a report over the plan limit waits: no failure, no fix to start, the way to Billing', () => {
    const rec = deriveRecommendation(
      makeReport({ status: 'new', stage1_classification: { category: 'bug' }, stage2_analysis: null, processing_error: 'quota_exceeded:SPEND_CAP_REACHED' }),
      makeDispatchState(),
      0,
      noop,
    )
    expect(rec.title).toBe('Not diagnosed yet: limit reached')
    expect(rec.description).not.toContain('SPEND_CAP_REACHED')
    expect(rec.actions).toEqual([{ label: 'Open Billing', to: '/billing', tone: 'primary' }])
  })
})

// ── One dispatch path (group B #19) ──────────────────────────────────────────
// The card's "Start a fix" and "Retry dispatch" used to call dispatch
// directly. They now call the page's confirm-and-preflight request, and the
// shared gate disables them with the reason shown.
describe('dispatch controls go through the page request and gate', () => {
  const classifiedNew = () =>
    makeReport({ status: 'new', severity: 'critical', stage1_classification: { category: 'bug' } })

  it('the CTA calls the request it was given, nothing else', () => {
    const request = vi.fn()
    const rec = deriveRecommendation(classifiedNew(), makeDispatchState(), 0, request)
    expect(rec.cta?.label).toBe('Start a fix')
    rec.cta?.onClick?.()
    expect(request).toHaveBeenCalledTimes(1)
    expect(rec.cta?.disabled).toBeFalsy()
  })

  it('a blocked gate disables the CTA and shows the reason', () => {
    const request = vi.fn()
    const rec = deriveRecommendation(classifiedNew(), makeDispatchState(), 0, request, Date.now(), {
      blocked: true,
      reason: 'Set up first: Autofix enabled.',
    })
    expect(rec.cta?.disabled).toBe(true)
    expect(rec.cta?.title).toBe('Set up first: Autofix enabled.')
    expect(rec.meta).toContainEqual({ label: 'Cannot start a fix', value: 'Set up first: Autofix enabled.', tone: 'warn' })
    expect(rec.setupSteps).toBeUndefined()
  })

  // A new user's first report: two disabled Dispatch fix buttons, one tooltip (feedback 2026-11-22).
  it('a setup-only block carries the steps for the visible line instead of the chip', () => {
    const setup = { steps: [{ key: 'autofix', label: 'Turn on Autofix', href: '/integrations/config#integrations-codebase' }], done: 3, total: 4 }
    const rec = deriveRecommendation(classifiedNew(), makeDispatchState(), 0, vi.fn(), Date.now(), {
      blocked: true,
      reason: 'Set up first: Autofix enabled.',
      setup,
    })
    expect(rec.cta?.disabled).toBe(true)
    expect(rec.cta?.title).toBe('Set up first: Autofix enabled.')
    expect(rec.setupSteps).toBe(setup)
    expect(rec.meta?.some((m) => m.label === 'Cannot start a fix')).not.toBe(true)

    // Only a dispatch CTA gets the line under it; a disabled "Retry dispatch" keeps the chip.
    const retryCard = deriveRecommendation(
      makeReport({ fix_attempts: [makeFixAttempt({ status: 'failed', failure_category: 'llm_rate_limit' })] } as Partial<ReportDetail>),
      makeDispatchState(),
      0,
      vi.fn(),
      Date.now(),
      { blocked: true, reason: 'Set up first: Autofix enabled.', setup },
    )
    expect(retryCard.actions?.find((a) => a.label === 'Retry')?.disabled).toBe(true)
    expect(retryCard.cta?.onClick).toBeUndefined()
    expect(retryCard.setupSteps).toBeUndefined()
    expect(retryCard.meta).toContainEqual({ label: 'Cannot start a fix', value: 'Set up first: Autofix enabled.', tone: 'warn' })
  })

  it('a blocked gate disables "Retry dispatch" and leaves links alone', () => {
    const request = vi.fn()
    const report = makeReport({
      fix_attempts: [makeFixAttempt({ status: 'failed', failure_category: 'llm_rate_limit' })],
    } as Partial<ReportDetail>)
    const rec = deriveRecommendation(report, makeDispatchState(), 0, request, Date.now(), { blocked: true, reason: 'x' })
    const retry = rec.actions?.find((a) => a.label === 'Retry')
    expect(retry?.disabled).toBe(true)
    expect(rec.actions?.find((a) => a.href)?.disabled).toBeUndefined()
  })

  it('a gate with nothing to dispatch leaves the card unchanged', () => {
    const rec = deriveRecommendation(makeReport({ status: 'fixed' }), makeDispatchState(), 0, vi.fn(), Date.now(), {
      blocked: true,
      reason: 'This report is fixed; reopen it to start a fix.',
    })
    expect(rec.meta).toBeUndefined()
  })
})

// BL-061: with no code location the card stops leading with "Start a fix".
describe('a report with no code location', () => {
  const triageable = [
    ['new + critical', { status: 'new', severity: 'critical', stage1_classification: { category: 'bug' } }],
    ['classified, no comments', { status: 'classified', stage1_classification: { category: 'bug' } }],
    ['new + low', { status: 'new', severity: 'low', stage1_classification: { category: 'bug' } }],
  ] as const

  it.each(triageable)('%s: no dispatch CTA, the reason, and "Dispatch anyway" as a ghost action', (label, overrides) => {
    const request = vi.fn()
    const rec = deriveRecommendation(makeReport(overrides), makeDispatchState(), 0, request, Date.now(), undefined, false)
    expect(rec.cta).toBeUndefined()
    expect(rec.description).toContain("This report has no stack trace or file to change, so a fix agent usually can't act on it.")
    expect(rec.description).toContain('Not a code bug')
    const anyway = rec.actions?.find((a) => a.label === 'Start a fix anyway')
    expect(anyway?.tone).toBe('ghost')
    anyway?.onClick?.()
    expect(request).toHaveBeenCalledTimes(1)
    // The triage bar says and does the same; the page shows the bar alone (sweep 2026-11-18).
    expect(rec.repeatsTriageBar).toBe(true)
    const withCode = deriveRecommendation(makeReport(overrides), makeDispatchState(), 0, request, Date.now(), undefined, true)
    // With a code location only the urgent "Confirm priority" card adds anything; the two
    // info cards were a second "Start a fix" above the bar's own (2026-11-24).
    expect(withCode.repeatsTriageBar).toBe(label === 'new + critical' ? undefined : true)
  })

  // ADR 0069: a "No suggested action" card only pointed at the triage row; the page leaves it out.
  it('a triaged report with notes has no card of its own', () => {
    const rec = deriveRecommendation(
      makeReport({ status: 'classified', stage1_classification: { category: 'bug' } }),
      makeDispatchState(),
      2,
      vi.fn(),
    )
    expect(rec.title).toBe('No suggested action')
    expect(rec.cta).toBeUndefined()
    expect(rec.repeatsTriageBar).toBe(true)
  })

  it('"Dispatch anyway" is disabled while the gate blocks', () => {
    const rec = deriveRecommendation(
      makeReport({ status: 'classified', stage1_classification: { category: 'bug' } }),
      makeDispatchState(),
      0,
      vi.fn(),
      Date.now(),
      { blocked: true, reason: 'Set up first: Autofix enabled.' },
      false,
    )
    expect(rec.actions?.find((a) => a.label === 'Start a fix anyway')?.disabled).toBe(true)
  })

  it('a refused attempt does not offer "Retry dispatch" as the primary', () => {
    const rec = deriveRecommendation(
      makeReport({ fix_attempts: [makeFixAttempt({ status: 'failed', failure_category: null, error: 'review_failed: comments only' })] }),
      makeDispatchState(),
      0,
      vi.fn(),
      Date.now(),
      undefined,
      false,
    )
    expect(rec.actions?.find((a) => a.label === 'Retry')?.tone).toBe('ghost')
  })

  it('with a code location the CTA is unchanged', () => {
    const rec = deriveRecommendation(
      makeReport({ status: 'classified', stage1_classification: { category: 'bug' } }),
      makeDispatchState(),
      0,
      vi.fn(),
      Date.now(),
      undefined,
      true,
    )
    expect(rec.cta?.label).toBe('Start a fix')
    expect(rec.actions).toBeUndefined()
  })
})

// Review B1 (2026-11-30): a 60% Sentry guess led with a red Fix. offerFix false
// (lib/fixOffer.ts) demotes the card's Dispatch to a ghost, as BL-061 does.
describe('a machine guess under the Fix threshold', () => {
  it('has no dispatch CTA, says why, and keeps "Dispatch anyway" as a ghost', () => {
    const request = vi.fn()
    const guess = makeReport({ status: 'new', severity: 'critical', source: 'sentry', confidence: 0.6, stage1_classification: { category: 'bug' } })
    const rec = deriveRecommendation(guess, makeDispatchState(), 0, request, Date.now(), undefined, true, undefined, false)
    expect(rec.cta).toBeUndefined()
    expect(rec.description).toContain('No person reported this. Mushi Mushi found it on its own, so read the evidence before you send a fix.')
    expect(rec.description).not.toContain('60%')
    const anyway = rec.actions?.find((a) => a.label === 'Start a fix anyway')
    expect(anyway?.tone).toBe('ghost')
    anyway?.onClick?.()
    expect(request).toHaveBeenCalledTimes(1)
    expect(rec.repeatsTriageBar).toBe(true)
    // Default (a person's report or a sure guess): unchanged.
    expect(deriveRecommendation(guess, makeDispatchState(), 0, request, Date.now(), undefined, true).cta?.label).toBe('Start a fix')
  })
})

describe('agent verdicts are answers, not breakages (sweep 2026-10-29)', () => {
  const dispatch = vi.fn()
  const run = (attempt: Parameters<typeof makeFixAttempt>[0], onClose = vi.fn()) => ({
    rec: deriveRecommendation(makeReport({ fix_attempts: [makeFixAttempt(attempt)] }), makeDispatchState(), 0, dispatch, Date.now(), undefined, true, onClose),
    onClose,
  })

  it('already fixed: close it as fixed, or send again; no "Retry dispatch"', () => {
    const { rec, onClose } = run({ failure_category: 'already_fixed', error: 'Agent found nothing to change: Mushi verdict: already_fixed The tile no longer shows 4/0.' })
    expect(rec.title).toBe('The agent says this is already fixed')
    expect(rec.description).toContain('The agent wrote: “The tile no longer shows 4/0.”')
    expect(rec.actions?.map((a) => a.label)).toEqual(['It is fixed: close it', 'Still broken: send again'])
    rec.actions?.[0]?.onClick?.()
    expect(onClose).toHaveBeenCalledWith({ status: 'fixed' })
  })

  it('reads the verdict from the error line when an older run has no category', () => {
    const { rec, onClose } = run({ failure_category: null, error: 'Agent found nothing it can tie to code: The event names no query.' })
    expect(rec.title).toBe('The agent found nothing in the code to change')
    expect(rec.description).toContain('“The event names no query.”')
    rec.actions?.[0]?.onClick?.()
    expect(onClose).toHaveBeenCalledWith({ status: 'dismissed', closed_reason: 'working_as_intended' })
  })

  it('another repo: connect it and send again, never "Not a code bug"', () => {
    const { rec } = run({ failure_category: 'wrong_repo', error: 'Agent says the code is in another repo: the API lives in backend.' })
    expect(rec.title).toBe('The agent says the code is in another repo')
    expect(rec.actions?.map((a) => a.label)).toEqual(['Connect the repo →', 'Still broken: send again'])
  })

  it('needs a person: no close button, a decision first', () => {
    const { rec } = run({ failure_category: 'needs_human', error: 'Agent says this needs a person: pick a plan name.' })
    expect(rec.title).toBe('The agent says a person must decide this')
    expect(rec.actions?.map((a) => a.label)).toEqual(['Still broken: send again'])
  })

  it('without a close handler it still offers sending again', () => {
    const rec = deriveRecommendation(makeReport({ fix_attempts: [makeFixAttempt({ failure_category: 'already_fixed' })] }), makeDispatchState(), 0, dispatch)
    expect(rec.actions?.map((a) => a.label)).toEqual(['Still broken: send again'])
  })
})
