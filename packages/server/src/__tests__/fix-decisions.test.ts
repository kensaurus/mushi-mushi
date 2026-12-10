/**
 * FILE: packages/server/src/__tests__/fix-decisions.test.ts
 * PURPOSE: Who decided a fix PR (ADR 0124, phase 0).
 *          - A GitHub account is Mushi's App, another bot, or a person; an
 *            automated console is never a person.
 *          - A fix that shipped inside another PR is a fold agent's decision,
 *            whoever merged that PR; Decide for me and the queue on their own
 *            are Mushi's policy.
 *          - finalizeFixMerge and finalizeFixClosedUnmerged record through
 *            record_fix_decision: a new decision inserts, a late one may only
 *            improve the row, and a failing record never fails the merge.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries } from './__stubs__/fake-query-recorder.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))

import {
  closeDecision,
  consoleAutomationOf,
  consoleSignalsOf,
  deciderFromConsole,
  deciderFromConsoleSignals,
  deciderFromGithub,
  mergeDecision,
  recordFixDecision,
} from '../../supabase/functions/_shared/fix-decisions.ts'
import { finalizeFixClosedUnmerged, finalizeFixMerge } from '../../supabase/functions/_shared/fix-merge.ts'

const ATTEMPT = {
  id: 'fa-1',
  project_id: 'proj-1',
  report_id: 'rep-1',
  agent: 'claude_code',
  branch: 'bugfix/x',
  commit_sha: 'abc1234',
  pr_url: 'https://github.com/acme/app/pull/12',
  pr_number: 12,
  merged_at: null,
}

describe('deciderFromGithub', () => {
  it("is Mushi's policy for Mushi's own App", () => {
    expect(deciderFromGithub({ login: 'mushi-mushi[bot]', type: 'Bot' }, 'mushi-mushi')).toEqual({ kind: 'mushi_policy', evidence: 'mushi_app', login: 'mushi-mushi[bot]' })
  })
  it('is external for any other bot', () => {
    expect(deciderFromGithub({ login: 'dependabot[bot]', type: 'Bot' }, 'mushi-mushi')).toMatchObject({ kind: 'external', evidence: 'github_bot' })
    expect(deciderFromGithub({ login: 'cursor[bot]' }, null)).toMatchObject({ kind: 'external', evidence: 'github_bot' })
  })
  it('is a person by login only: weak evidence the baseline does not count alone', () => {
    expect(deciderFromGithub({ login: 'someone', type: 'User' }, 'mushi-mushi')).toEqual({ kind: 'person', evidence: 'github_login', login: 'someone' })
  })
  it('is external with no evidence when GitHub named nobody', () => {
    expect(deciderFromGithub(null, 'mushi-mushi')).toEqual({ kind: 'external', evidence: 'none' })
    expect(deciderFromGithub({ login: '  ' }, 'mushi-mushi')).toEqual({ kind: 'external', evidence: 'none' })
  })
})

describe('deciderFromConsole', () => {
  // R4-2 (2026-12-10): a console session alone is no evidence of a person; only a proof is.
  it('is unverified for a console session with nothing else, and an agent for an automated one', () => {
    expect(deciderFromConsole('u1', false)).toEqual({ kind: 'external', evidence: 'console_unverified', userId: 'u1' })
    expect(deciderFromConsole('u1', true)).toEqual({ kind: 'external', evidence: 'console_automation', userId: 'u1' })
  })
})

// Release 9 (lead, 2026-12-06): on 2026-12-06 an agent's browser hid navigator.webdriver and 86 agent
// closes were recorded as a person's. Every signal counts now; conflicting ones are unverified.
describe('deciderFromConsoleSignals', () => {
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
  const HEADLESS = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36'
  const decide = (body: unknown, ua: string | null) => deciderFromConsoleSignals('u1', consoleSignalsOf(body, ua))

  // R4-2: on 2026-12-09 an agent in the owner's signed-in browser showed no signal at all.
  it('a plain browser with no signal and no proof is unverified, never a person', () => {
    expect(decide({}, CHROME)).toEqual({ kind: 'external', evidence: 'console_unverified', userId: 'u1' })
  })

  it('a plain browser with a person\'s proof is a verified person, with the proof id', () => {
    expect(deciderFromConsoleSignals('u1', consoleSignalsOf({}, CHROME), 'proof-1')).toEqual({ kind: 'person', evidence: 'person_verified', userId: 'u1', proofId: 'proof-1' })
  })

  it('automation wins over a proof: a driven or conflicting browser is never a verified person', () => {
    expect(deciderFromConsoleSignals('u1', consoleSignalsOf({ automationSignals: { webdriver: true, headless: false } }, CHROME), 'proof-1')).toMatchObject({ evidence: 'console_automation' })
    expect(deciderFromConsoleSignals('u1', consoleSignalsOf({}, HEADLESS), 'proof-1')).toMatchObject({ kind: 'external', evidence: 'console_unverified' })
  })

  it('consoleAutomationOf reads automation apart from proof', () => {
    expect(consoleAutomationOf(consoleSignalsOf({}, CHROME))).toBeNull()
    expect(consoleAutomationOf(consoleSignalsOf({ automated: true }, CHROME))).toBe('declared')
    expect(consoleAutomationOf(consoleSignalsOf({}, HEADLESS))).toBe('conflict')
  })

  it('declared automation or navigator.webdriver is an agent, whatever the user agent', () => {
    expect(decide({ automated: true }, CHROME)).toMatchObject({ kind: 'external', evidence: 'console_automation' })
    expect(decide({ automationSignals: { webdriver: true, headless: false } }, CHROME)).toMatchObject({ kind: 'external', evidence: 'console_automation' })
    expect(decide({ automated: true }, HEADLESS)).toMatchObject({ evidence: 'console_automation' })
  })

  it('a headless or driver user agent while the browser says it is not driven is unverified, never a person', () => {
    expect(decide({}, HEADLESS)).toEqual({ kind: 'external', evidence: 'console_unverified', userId: 'u1' })
    expect(decide({ automationSignals: { webdriver: false, headless: true } }, CHROME)).toMatchObject({ evidence: 'console_unverified' })
    expect(decide({}, 'Mozilla/5.0 Playwright/1.58')).toMatchObject({ evidence: 'console_unverified' })
  })

  it('both console decision paths (Close PR and Merge) read the signals and the request User-Agent', () => {
    const fn = (rel: string) => readFileSync(resolve(__dirname, '../../supabase/functions', rel), 'utf8')
    expect(fn('api/routes/pipeline.ts')).toContain("deciderFromConsoleSignals(userId, consoleSignalsOf(body, c.req.header('User-Agent')), proof?.ok ? proof.proofId : null)")
    expect(fn('api/routes/query-fixes-repo.ts')).toContain("consoleSignals: consoleSignalsOf(body, c.req.header('User-Agent'))")
    expect(fn('api/routes/fix-merge-run.ts')).toContain('deciderFromConsoleSignals(req.userId, req.consoleSignals')
  })

  it('reads only true booleans as signals, and survives junk', () => {
    expect(consoleSignalsOf({ automated: 'yes', automationSignals: { webdriver: 'true' } }, null)).toEqual({ declared: false, reported: { webdriver: false, headless: false }, userAgent: null })
    expect(consoleSignalsOf(null, undefined)).toEqual({ declared: false, reported: null, userAgent: null })
    expect(decide('not an object', null)).toMatchObject({ evidence: 'console_unverified' })
  })
})

describe('mergeDecision', () => {
  it('is a fold for a fix shipped inside another PR, even when a person merged that PR', () => {
    const d = mergeDecision({ shippedVia: { number: 7, url: 'u' }, decider: deciderFromConsole('u1', false), source: 'release_train' })
    expect(d).toEqual({ decision: 'folded', decider: { kind: 'fold_agent', evidence: 'fold_listing' }, source: 'release_scan' })
  })
  it("is Mushi's policy for the queue on its own, and the person's when they queued it", () => {
    expect(mergeDecision({ source: 'merge_queue' }).decider).toEqual({ kind: 'mushi_policy', evidence: 'mushi_app' })
    // R4-2: queued by someone in the console, with no proof: unverified, never a person.
    expect(mergeDecision({ source: 'merge_queue', actorUserId: 'u1' }).decider).toMatchObject({ kind: 'external', evidence: 'console_unverified' })
  })
  it('takes the caller\'s decider, and has no evidence for a sweep', () => {
    expect(mergeDecision({ source: 'github_webhook', decider: { kind: 'person', evidence: 'github_login', login: 'x' } })).toMatchObject({ decision: 'merged', source: 'webhook', decider: { kind: 'person' } })
    expect(mergeDecision({ source: 'ci_sync' })).toEqual({ decision: 'merged', decider: { kind: 'external', evidence: 'none' }, source: 'ci_sync' })
  })
})

describe('closeDecision', () => {
  it('is a fold when the PR was closed into a batch', () => {
    expect(closeDecision({ source: 'webhook', foldedInto: { number: 9 }, decider: { kind: 'person', evidence: 'github_login' } })).toMatchObject({ decision: 'folded', decider: { kind: 'fold_agent' } })
    expect(closeDecision({ source: 'ci_sync', foldedInto: { number: 9 } })).toMatchObject({ decision: 'folded', decider: { kind: 'fold_agent', evidence: 'fold_listing' } })
  })
  // The trust numbers count a person's decisions: a console "Folded into #N" is the person's.
  it('is the console user\'s fold when they closed it as folded in the console; an automated console stays external', () => {
    expect(closeDecision({ source: 'console', foldedInto: { number: 9 }, decider: deciderFromConsole('user-7', false) })).toEqual({
      decision: 'folded',
      decider: { kind: 'external', evidence: 'console_unverified', userId: 'user-7' },
      source: 'console',
    })
    const verified = deciderFromConsoleSignals('user-7', { declared: false, reported: null, userAgent: null }, 'proof-9')
    expect(closeDecision({ source: 'console', foldedInto: { number: 9 }, decider: verified })).toMatchObject({
      decision: 'folded',
      decider: { kind: 'person', evidence: 'person_verified', proofId: 'proof-9' },
    })
    expect(closeDecision({ source: 'console', foldedInto: { number: 9 }, decider: deciderFromConsole('user-7', true) })).toMatchObject({
      decision: 'folded',
      decider: { kind: 'external', evidence: 'console_automation', userId: 'user-7' },
    })
  })
  it("is closed by policy when Mushi's App closed it, rejected when anyone else did", () => {
    expect(closeDecision({ source: 'webhook', decider: { kind: 'mushi_policy', evidence: 'mushi_app' } }).decision).toBe('closed_by_policy')
    expect(closeDecision({ source: 'webhook', decider: { kind: 'person', evidence: 'github_login' } }).decision).toBe('rejected')
  })
  it('is superseded by Mushi for a newer fix, and unattributed for a sweep', () => {
    expect(closeDecision({ source: 'superseded' })).toEqual({ decision: 'superseded', decider: { kind: 'mushi_policy', evidence: 'mushi_app' }, source: 'supersede' })
    expect(closeDecision({ source: 'ci_sync' })).toEqual({ decision: 'rejected', decider: { kind: 'external', evidence: 'none' }, source: 'ci_sync' })
  })
})

describe('recordFixDecision', () => {
  it('sends every field to record_fix_decision', async () => {
    const { db, queries } = createFakeDb(() => ({ data: 'inserted' }))
    const out = await recordFixDecision(db, 'fa-1', { decision: 'rejected', decider: { kind: 'person', evidence: 'github_login', login: 'x' }, source: 'webhook' }, { decidedAt: '2026-12-07T00:00:00Z', prNumber: 12 })
    expect(out).toBe('inserted')
    expect(findQueries(queries, 'record_fix_decision', 'rpc')[0]!.payload).toEqual({
      p_fix_attempt_id: 'fa-1',
      p_decision: 'rejected',
      p_kind: 'person',
      p_evidence: 'github_login',
      p_source: 'webhook',
      p_decided_at: '2026-12-07T00:00:00Z',
      p_login: 'x',
      p_user: null,
      p_pr_number: 12,
      p_upgrade_only: false,
    })
  })
  it('R4-2: a verified person\'s decision carries its proof id', async () => {
    const { db, queries } = createFakeDb(() => ({ data: 'inserted' }))
    await recordFixDecision(db, 'fa-1', { decision: 'rejected', decider: { kind: 'person', evidence: 'person_verified', userId: 'u1', proofId: 'proof-1' }, source: 'console' })
    expect(findQueries(queries, 'record_fix_decision', 'rpc')[0]!.payload).toMatchObject({ p_kind: 'person', p_evidence: 'person_verified', p_user: 'u1', p_proof_id: 'proof-1' })
  })
  it('never throws: an rpc error or a missing function is "not recorded"', async () => {
    const { db } = createFakeDb(() => ({ data: null, error: { message: 'function public.record_fix_decision does not exist' } }))
    await expect(recordFixDecision(db, 'fa-1', closeDecision({ source: 'ci_sync' }))).resolves.toBeNull()
    await expect(recordFixDecision({}, 'fa-1', closeDecision({ source: 'ci_sync' }))).resolves.toBeNull()
  })
})

function scripted(opts: { attemptUpdated: boolean }) {
  return createFakeDb((q) => {
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: opts.attemptUpdated ? { id: ATTEMPT.id } : null }
    if (q.table === 'reports' && q.op === 'select') return { data: { id: ATTEMPT.report_id, status: 'fixed', reporter_token_hash: null } }
    if (q.op === 'rpc' && q.table === 'record_fix_decision') return { data: 'inserted' }
    return { data: null }
  })
}

const rpcArgs = (queries: ReturnType<typeof scripted>['queries']) =>
  findQueries(queries, 'record_fix_decision', 'rpc').map((q) => q.payload as Record<string, unknown>)

describe('the merge and close paths record who decided', () => {
  it('a webhook merge records the merged_by account', async () => {
    const { db, queries } = scripted({ attemptUpdated: true })
    await finalizeFixMerge(db as never, ATTEMPT, {
      prUrl: ATTEMPT.pr_url,
      prNumber: 12,
      source: 'github_webhook',
      mergedAt: '2026-12-07T01:00:00Z',
      decider: deciderFromGithub({ login: 'someone', type: 'User' }, 'mushi-mushi'),
    })
    expect(rpcArgs(queries)).toEqual([expect.objectContaining({ p_decision: 'merged', p_kind: 'person', p_evidence: 'github_login', p_login: 'someone', p_upgrade_only: false })])
  })

  it('a fold ship records the fold agent, never the person who merged the batch', async () => {
    const { db, queries } = scripted({ attemptUpdated: true })
    await finalizeFixMerge(db as never, ATTEMPT, {
      prUrl: ATTEMPT.pr_url,
      source: 'release_train',
      shippedVia: { number: 40, url: 'https://github.com/acme/app/pull/40', evidence: 'commit' },
      decider: deciderFromConsole('u1', false),
    })
    expect(rpcArgs(queries)).toEqual([expect.objectContaining({ p_decision: 'folded', p_kind: 'fold_agent', p_evidence: 'fold_listing', p_pr_number: 40 })])
  })

  it('a merge this path did not make (already merged) may only improve the row', async () => {
    const { db, queries } = scripted({ attemptUpdated: false })
    await finalizeFixMerge(db as never, { ...ATTEMPT, merged_at: '2026-12-06T00:00:00Z' }, { prUrl: ATTEMPT.pr_url, source: 'ci_sync' })
    expect(rpcArgs(queries)).toEqual([expect.objectContaining({ p_decision: 'merged', p_kind: 'external', p_evidence: 'none', p_upgrade_only: true })])
  })

  it("a webhook close by Mushi's App records Mushi's policy", async () => {
    const { db, queries } = scripted({ attemptUpdated: true })
    await finalizeFixClosedUnmerged(db as never, ATTEMPT, {
      prNumber: 12,
      closedAt: '2026-12-07T02:00:00Z',
      source: 'webhook',
      decider: deciderFromGithub({ login: 'mushi-mushi[bot]', type: 'Bot' }, 'mushi-mushi'),
    })
    expect(rpcArgs(queries)).toEqual([expect.objectContaining({ p_decision: 'closed_by_policy', p_kind: 'mushi_policy', p_evidence: 'mushi_app', p_upgrade_only: false })])
  })

  it('a failing record never fails the merge', async () => {
    const { db } = createFakeDb((q) => {
      if (q.op === 'rpc') throw new Error('boom')
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
      return { data: null }
    })
    await expect(finalizeFixMerge(db as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, source: 'ci_sync' })).resolves.toMatchObject({ justMerged: true })
  })
})

describe('agent accounts (MUSHI_AGENT_USER_IDS, owner 2026-12-10)', () => {
  const AGENT = '9000000a-0000-4000-8000-000000000002'
  const withAgents = <T,>(fn: () => T): T => {
    const prev = process.env.MUSHI_AGENT_USER_IDS
    process.env.MUSHI_AGENT_USER_IDS = AGENT
    try { return fn() } finally { if (prev === undefined) delete process.env.MUSHI_AGENT_USER_IDS; else process.env.MUSHI_AGENT_USER_IDS = prev }
  }
  it('an agent\'s account is an agent, whatever the browser says and whatever it proved', () => withAgents(() => {
    const plain = consoleSignalsOf({}, 'Mozilla/5.0 Chrome/141')
    expect(deciderFromConsoleSignals(AGENT, plain, 'proof-1')).toEqual({ kind: 'agent', evidence: 'agent_account', userId: AGENT })
    expect(deciderFromConsoleSignals(AGENT, consoleSignalsOf({ automated: true }, null))).toMatchObject({ kind: 'agent', evidence: 'agent_account' })
    expect(deciderFromConsole(AGENT, false)).toMatchObject({ kind: 'agent', evidence: 'agent_account' })
    expect(mergeDecision({ source: 'merge_queue', actorUserId: AGENT }).decider).toMatchObject({ kind: 'agent' })
    expect(closeDecision({ source: 'console', decider: deciderFromConsole(AGENT, false) })).toMatchObject({ decision: 'rejected', decider: { kind: 'agent' } })
  }))
  it('anyone else is unchanged; an unset list means no agents', () => {
    expect(deciderFromConsoleSignals(AGENT, consoleSignalsOf({}, null), 'proof-1')).toMatchObject({ kind: 'person', evidence: 'person_verified' })
  })
})
