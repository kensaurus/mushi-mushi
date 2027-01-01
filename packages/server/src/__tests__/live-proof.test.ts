/**
 * FILE: packages/server/src/__tests__/live-proof.test.ts
 * PURPOSE: ADR 0139's owed write. A report whose page says Confirmed (an acceptance check passed in
 *          production, or its Sentry issues stayed quiet 72 h after the fix went live) still had
 *          status `fixed`, so the Bugs tabs counted it under Live. fix-verifier's sweep
 *          (_shared/live-proof.ts) now writes `verified` with resolution.kind acceptance / signal,
 *          once, through the bug page's own reads, never over a reopen or a reporter's "not fixed".
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'
import {
  earliestLiveAt,
  liveProofInput,
  readAcceptanceRuns,
  readSentryLinks,
  sweepLiveConfirmations,
} from '../../supabase/functions/_shared/live-proof.ts'
import { liveConfirmation, SIGNAL_QUIET_MS } from '../../supabase/functions/_shared/assessment.ts'

const NOW = new Date('2026-12-09T12:00:00.000Z')
const HOUR = 3_600_000
const ago = (h: number) => new Date(NOW.getTime() - h * HOUR).toISOString()
const P = 'p1'

const report = (id: string, over: Row = {}): Row => ({
  id,
  project_id: P,
  status: 'fixed',
  verified_at: null,
  reopened_at: null,
  regression_count: 0,
  reporter_token_hash: `rk1_${id}`,
  custom_metadata: { source: 'sdk' },
  ...over,
})
const attempt = (id: string, reportId: string, liveAt: string | null): Row => ({ id, report_id: reportId, project_id: P, live_at: liveAt })
const story = (id: string, reportId: string, over: Row = {}): Row => ({ id, project_id: P, origin_report_id: reportId, browser_provider: 'browserbase', target_url: 'https://app.example.com/checkout', ...over })
const run = (storyId: string, status: string, finishedAt: string): Row => ({ story_id: storyId, status, finished_at: finishedAt })
const sentry = (reportId: string, lastSeen: string | null): Row => ({ report_id: reportId, project_id: P, system: 'sentry', external_id: `S-${reportId}`, created_at: ago(500), last_seen_at: lastSeen })

const visit = (startedAt: string, over: Row = {}): Row => ({ project_id: P, started_at: startedAt, is_bot: false, ...over })

/** r-acc: acceptance passed after live. r-sig: Sentry quiet for 4 days after live. */
function world(extra: Record<string, Row[]> = {}) {
  return makeFakeDb({
    reports: [report('r-acc'), report('r-sig'), ...(extra.reports ?? [])],
    fix_attempts: [attempt('a-acc', 'r-acc', ago(48)), attempt('a-sig', 'r-sig', ago(96)), ...(extra.fix_attempts ?? [])],
    qa_stories: [story('s-acc', 'r-acc'), ...(extra.qa_stories ?? [])],
    qa_story_runs: [run('s-acc', 'failed', ago(50)), run('s-acc', 'passed', ago(40)), run('s-acc', 'passed', ago(30)), ...(extra.qa_story_runs ?? [])],
    report_external_issues: [sentry('r-sig', ago(100)), ...(extra.report_external_issues ?? [])],
    end_user_sessions: extra.end_user_sessions ?? [visit(ago(90))],
    reporter_notifications: [],
    notification_deliveries: [],
    end_user_activity: [],
  })
}

const sweep = (db: ReturnType<typeof makeFakeDb>, afterVerified = vi.fn()) =>
  sweepLiveConfirmations(db as never, { now: NOW, afterVerified }).then((summary) => ({ summary, afterVerified }))

const row = (db: ReturnType<typeof makeFakeDb>, id: string) => db.table('reports').find((r) => r.id === id) as Row

describe('sweepLiveConfirmations: Live becomes Confirmed (ADR 0139)', () => {
  it('an acceptance check that passed in production after the fix went live writes verified once, keeping the metadata', async () => {
    const db = world()
    const { summary, afterVerified } = await sweep(db)
    const r = row(db, 'r-acc')
    expect(r.status).toBe('verified')
    expect(r.custom_metadata).toEqual({
      source: 'sdk',
      resolution: { kind: 'acceptance', proof: 'Its acceptance check passed in production after the fix went live.', at: ago(40), live_at: ago(48), by: 'fix-verifier' },
    })
    // verified_at is the person route's stamp: left alone.
    expect(r.verified_at).toBeNull()
    expect(summary).toMatchObject({ acceptance: 1, signal: 1, raced: 0 })
    expect(afterVerified).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-acc' }), 'fixed', { by: 'acceptance', at: ago(40) })
  })

  it('a report whose Sentry issues stayed quiet 72 h after the fix went live writes verified with kind signal', async () => {
    const db = world()
    await sweep(db)
    const r = row(db, 'r-sig')
    expect(r.status).toBe('verified')
    expect((r.custom_metadata as { resolution: unknown }).resolution).toEqual({
      kind: 'signal', proof: 'Sentry has not seen it since the fix went live, three days or more, and people used the app.', at: new Date(Date.parse(ago(96)) + SIGNAL_QUIET_MS).toISOString(), live_at: ago(96), by: 'fix-verifier',
    })
  })

  it('a quiet signal proves nothing while nobody has used the app since the fix went live', async () => {
    // No visit, only a bot, only a visit that began before the deploy, or another app's visit.
    for (const end_user_sessions of [[], [visit(ago(50), { is_bot: true })], [visit(ago(97))], [visit(ago(50), { project_id: 'p2' })]]) {
      const db = world({ end_user_sessions })
      await sweep(db)
      expect(row(db, 'r-sig').status).toBe('fixed')
      // An acceptance check ran in production itself: it needs no visitor.
      expect(row(db, 'r-acc').status).toBe('verified')
    }
  })

  it('the first visit after the three days confirms it then, not earlier', async () => {
    const db = world({ end_user_sessions: [visit(ago(2)), visit(ago(1))] })
    await sweep(db)
    expect((row(db, 'r-sig').custom_metadata as { resolution: { at: string } }).resolution.at).toBe(ago(2))
  })

  it('the reporter hears nothing and earns nothing from this write', async () => {
    const db = world()
    await sweep(db)
    expect(db.table('reporter_notifications')).toEqual([])
    expect(db.table('notification_deliveries')).toEqual([])
    expect(db.table('end_user_activity')).toEqual([])
  })

  it('the page reads the same proof after the write: the acceptance check or the signal, never a person', async () => {
    const db = world()
    await sweep(db)
    for (const [id, by] of [['r-acc', 'acceptance'], ['r-sig', 'signal']] as const) {
      const r = row(db, id)
      const c = liveConfirmation(liveProofInput(r as never, { liveAt: null, acceptanceRuns: [], sentryLinks: null, firstVisitAt: null }))
      expect(c?.by).toBe(by)
    }
  })

  it('a second tick changes nothing', async () => {
    const db = world()
    await sweep(db)
    const before = JSON.stringify(db.table('reports'))
    const { summary, afterVerified } = await sweep(db)
    expect(JSON.stringify(db.table('reports'))).toBe(before)
    expect(summary).toMatchObject({ candidates: 0, checked: 0, acceptance: 0, signal: 0 })
    expect(afterVerified).not.toHaveBeenCalled()
  })

  it('a reopen after the fix went live, or any reporter "not fixed", leaves the report alone', async () => {
    const db = world({
      reports: [report('r-reopen', { reopened_at: ago(45) }), report('r-notfixed', { regression_count: 1 })],
      fix_attempts: [attempt('a-ro', 'r-reopen', ago(48)), attempt('a-nf', 'r-notfixed', ago(96))],
      qa_stories: [story('s-ro', 'r-reopen')],
      qa_story_runs: [run('s-ro', 'passed', ago(30))],
      report_external_issues: [sentry('r-notfixed', ago(100))],
    })
    const { afterVerified } = await sweep(db)
    expect(row(db, 'r-reopen').status).toBe('fixed')
    expect(row(db, 'r-notfixed').status).toBe('fixed')
    expect(afterVerified.mock.calls.map((c) => (c[0] as Row).id).sort()).toEqual(['r-acc', 'r-sig'])
  })

  it('verified and dismissed reports are never touched', async () => {
    const meta = { resolution: { kind: 'ai_rescan', at: ago(10) } }
    const db = world({
      reports: [report('r-ver', { status: 'verified', verified_at: ago(20), custom_metadata: meta }), report('r-dis', { status: 'dismissed' })],
      fix_attempts: [attempt('a-ver', 'r-ver', ago(48)), attempt('a-dis', 'r-dis', ago(48))],
      qa_stories: [story('s-ver', 'r-ver'), story('s-dis', 'r-dis')],
      qa_story_runs: [run('s-ver', 'passed', ago(30)), run('s-dis', 'passed', ago(30))],
    })
    const { afterVerified } = await sweep(db)
    expect(row(db, 'r-ver')).toMatchObject({ status: 'verified', verified_at: ago(20), custom_metadata: meta })
    expect(row(db, 'r-dis').status).toBe('dismissed')
    expect(afterVerified.mock.calls.map((c) => (c[0] as Row).id)).not.toContain('r-ver')
  })

  it('no proof, no write: a failure after the pass, a dev-machine run, a signal too fresh, no live deploy', async () => {
    const db = world({
      reports: [report('r-fail'), report('r-local'), report('r-fresh'), report('r-notlive')],
      fix_attempts: [attempt('a-f', 'r-fail', ago(48)), attempt('a-l', 'r-local', ago(48)), attempt('a-fr', 'r-fresh', ago(10)), attempt('a-nl', 'r-notlive', null)],
      qa_stories: [story('s-f', 'r-fail'), story('s-l', 'r-local', { browser_provider: 'local' }), story('s-nl', 'r-notlive')],
      qa_story_runs: [run('s-f', 'passed', ago(40)), run('s-f', 'failed', ago(20)), run('s-l', 'passed', ago(40)), run('s-nl', 'passed', ago(40))],
      report_external_issues: [sentry('r-fresh', ago(100))],
    })
    await sweep(db)
    for (const id of ['r-fail', 'r-local', 'r-fresh', 'r-notlive']) expect(row(db, id).status, id).toBe('fixed')
  })

  it('the earliest live deploy of every attempt counts, as on the page', async () => {
    // An older attempt went live first: a pass between the two deploys still counts.
    const db = world({
      reports: [report('r-two')],
      fix_attempts: [attempt('a-new', 'r-two', ago(5)), attempt('a-old', 'r-two', ago(60 * 24))],
      qa_stories: [story('s-two', 'r-two')],
      qa_story_runs: [run('s-two', 'passed', ago(24))],
    })
    await sweep(db)
    expect(row(db, 'r-two').status).toBe('verified')
    expect(earliestLiveAt([{ live_at: ago(5) }, { live_at: null }, { live_at: ago(9) }])).toBe(ago(9))
  })
})

describe('the shared readers (the bug page uses the same ones)', () => {
  it('acceptance runs carry their story runner and address, only since the fix went live', async () => {
    const db = world()
    const runs = await readAcceptanceRuns(db as never, P, 'r-acc', ago(48))
    expect(runs.map((r) => r.status)).toEqual(['passed', 'passed'])
    expect(runs[0]).toMatchObject({ provider: 'browserbase', target_url: 'https://app.example.com/checkout' })
    expect(await readAcceptanceRuns(db as never, P, 'r-sig', ago(48))).toEqual([])
  })

  it('Sentry links are read without last_seen_at while its migration is pending', async () => {
    let first = true
    const db = makeFakeDb({ report_external_issues: [sentry('r1', ago(1))] }, {
      failRead: (t) => {
        if (t !== 'report_external_issues' || !first) return null
        first = false
        return { code: '42703', message: 'column last_seen_at does not exist' }
      },
    })
    const res = await readSentryLinks(db as never, P, 'r1')
    expect(res.error).toBeNull()
    expect((res.data as unknown[]).length).toBe(1)
  })
})

// D20 (owner's reviewer, 2026-12-09): a check made at triage from the report's acceptance criteria
// confirms only when its first result, before the fix went live, was a failure.
describe('a check made at triage must have failed before the fix went live', () => {
  // approvedAt: when a person approved the check; a check triage made on its own has none.
  const triage = (id: string, reportId: string, baseline: { status: string; at: string } | null, approvedAt: string | null = ago(70)): Row =>
    story(id, reportId, {
      acceptance_check: true, acceptance_baseline_status: baseline?.status ?? null, acceptance_baseline_at: baseline?.at ?? null, acceptance_approved_at: approvedAt,
    })
  const only = (stories: Row[], runs: Row[]) => makeFakeDb({
    reports: [report('r-t')],
    fix_attempts: [attempt('a-t', 'r-t', ago(48))],
    qa_stories: stories,
    qa_story_runs: runs,
    report_external_issues: [],
    end_user_sessions: [visit(ago(90))],
    reporter_notifications: [],
    notification_deliveries: [],
    end_user_activity: [],
  })

  it('failed first, before the deploy, then passed: verified', async () => {
    const db = only([triage('s-t', 'r-t', { status: 'failed', at: ago(60) })], [run('s-t', 'passed', ago(40))])
    await sweep(db)
    expect(row(db, 'r-t').status).toBe('verified')
  })

  it('failed first and passed after, but no person approved it: stays Live (fail closed)', async () => {
    const db = only([triage('s-t', 'r-t', { status: 'failed', at: ago(60) }, null)], [run('s-t', 'passed', ago(40))])
    await sweep(db)
    expect(row(db, 'r-t').status).toBe('fixed')
  })

  it('passed first, no first result yet, or first result after the deploy: stays Live', async () => {
    for (const baseline of [{ status: 'passed', at: ago(60) }, null, { status: 'failed', at: ago(47) }]) {
      const db = only([triage('s-t', 'r-t', baseline)], [run('s-t', 'passed', ago(40))])
      await sweep(db)
      expect(row(db, 'r-t').status).toBe('fixed')
    }
  })

  it('the reader carries the first result only on a triage check', async () => {
    const db = only([triage('s-t', 'r-t', { status: 'failed', at: ago(60) }), story('s-old', 'r-t')], [run('s-t', 'passed', ago(40)), run('s-old', 'passed', ago(30))])
    const runs = await readAcceptanceRuns(db as never, P, 'r-t', ago(48))
    expect(runs.find((r) => r.finished_at === ago(40))?.baseline).toEqual({ status: 'failed', at: ago(60), approved_at: ago(70) })
    expect(runs.find((r) => r.finished_at === ago(30))).not.toHaveProperty('baseline')
  })

  it('while the migration is pending the stories are read without its columns, and keep the older rule', async () => {
    let first = true
    const db = makeFakeDb({ qa_stories: [story('s-old', 'r-t')], qa_story_runs: [run('s-old', 'passed', ago(30))] }, {
      failRead: (t) => {
        if (t !== 'qa_stories' || !first) return null
        first = false
        return { code: '42703', message: 'column acceptance_check does not exist' }
      },
    })
    const runs = await readAcceptanceRuns(db as never, P, 'r-t', ago(48))
    expect(runs).toHaveLength(1)
    expect(runs[0]).not.toHaveProperty('baseline')
  })
})
