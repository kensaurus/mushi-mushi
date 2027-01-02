/**
 * FILE: packages/server/src/__tests__/looked-again.test.ts
 * PURPOSE: The shipped fixes nobody confirmed, in three (owner recheck 2026-12-16: "5 of 74" read as
 *          69 failures). The first version had no page-check route and called 68 of them "no chance
 *          yet"; live data had page checks that had looked at most of them again.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { pageCheckOutcome, pageKey, readLookedAgain } from '../../supabase/functions/_shared/looked-again.ts'
import { loadPromiseHealthInputs } from '../../supabase/functions/_shared/promise-health-db.ts'
import { buildPromiseHealth } from '../../supabase/functions/_shared/promise-health.ts'

const P = '20000000-0000-4000-8000-000000000001'
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
const LIVE = day(5)
const FIRST = '20261121-first'

const repair = (report_id: string, over: Record<string, unknown> = {}) => ({ project_id: P, report_id, initiator: 'user', path: 'agent_fix', visibility: 'notified', repaired_at: LIVE, shipped_at: LIVE, live_at: LIVE, told_fixed_at: null, ...over })
const report = (id: string, over: Record<string, unknown> = {}) => ({ id, project_id: P, status: 'fixed', source: 'widget', pattern_key: null, verified_at: null, reopened_at: null, regression_count: 0, custom_metadata: null, ...over })
const fromCheck = (id: string, pattern_key: string) => report(id, { source: 'ux_scorecard', pattern_key, custom_metadata: { run: FIRST } })
const found = (patternKey: string, ...keys: string[]) => ({ patternKey, pages: keys.map((key) => ({ key })) })
const run = (id: string, at: string, findings: unknown[], over: Record<string, unknown> = {}) => ({ id, project_id: P, kind: 'scorecard', status: 'done', local_run_id: id, started_at: at, captured_at: null, findings, ...over })
const scored = (run_id: string, path: string, score: unknown = { total: 80 }) => ({ id: `${run_id}:${path}`, run_id, project_id: P, path, surface_key: path, score })

const ids = {
  asked: 'asked', notLive: 'not-live', back: 'back', oldReopen: 'old-reopen', saidNo: 'said-no', failed: 'failed', passed: 'passed', ranBefore: 'ran-before', seen: 'seen', quiet: 'quiet',
  again: 'pc-again', elsewhere: 'pc-elsewhere', clean: 'pc-clean', partly: 'pc-partly', unscored: 'pc-unscored',
}
const seed = () => ({
  report_repair: ['ok', ...Object.values(ids)].map((id) => repair(id, id === ids.asked ? { told_fixed_at: day(4) } : id === ids.notLive ? { live_at: null } : {})),
  reports: [
    report('ok', { status: 'verified' }), report(ids.back, { reopened_at: day(2) }), report(ids.oldReopen, { reopened_at: day(9) }), report(ids.saidNo, { regression_count: 1 }),
    ...[ids.asked, ids.notLive, ids.failed, ids.passed, ids.ranBefore, ids.seen, ids.quiet].map((id) => report(id)),
    fromCheck(ids.again, 'k:again'), fromCheck(ids.elsewhere, 'k:elsewhere'), fromCheck(ids.clean, 'k:clean'), fromCheck(ids.partly, 'k:partly'), fromCheck(ids.unscored, 'k:unscored'),
  ],
  qa_stories: [{ id: 's1', project_id: P, origin_report_id: ids.failed }, { id: 's2', project_id: P, origin_report_id: ids.passed }, { id: 's3', project_id: P, origin_report_id: ids.ranBefore }],
  qa_story_runs: [{ story_id: 's1', status: 'failed', finished_at: day(3) }, { story_id: 's2', status: 'passed', finished_at: day(3) }, { story_id: 's3', status: 'passed', finished_at: day(8) }],
  report_external_issues: [{ report_id: ids.seen, project_id: P, system: 'sentry', last_seen_at: day(1) }, { report_id: ids.quiet, project_id: P, system: 'sentry', last_seen_at: day(7) }],
  ux_runs: [
    run(FIRST, day(20), [found('k:again', '/team?view=audit'), found('k:elsewhere', '/credits'), found('k:clean', '/fixes', '/reports'), found('k:partly', '/fixes', '/voice'), found('k:unscored', '/ops')]),
    // Captured before the fix went live, though it was read after: it saw the old page.
    run('stale', day(4), [found('k:clean', '/fixes')], { captured_at: day(6) }),
    run('later', day(2), [found('k:again', '/team_view_audit'), found('k:elsewhere', '/settings')]),
    run('stopped', day(1), [found('k:clean', '/fixes')], { status: 'stopped' }),
  ],
  ux_surfaces: [scored('later', '/team?view=audit'), scored('later', '/credits'), scored('later', '/fixes'), scored('later', '/reports'), scored('later', '/ops', null), scored('stale', '/voice')],
})
const confirmed = (inputs: Parameters<typeof buildPromiseHealth>[0]) => buildPromiseHealth(inputs, new Date(), 'users').promises.find((p) => p.promise === 'N4')!.metrics.find((x) => x.id === 'confirmed_after_ship')!

describe('what looked at a live fix again', () => {
  it('counts only what looked after the fix went live, by every route', async () => {
    const inputs = await loadPromiseHealthInputs(makeFakeDb(seed()) as never, P, new Date())
    expect(Object.fromEntries(inputs.lookedAgain!)).toEqual({
      [ids.back]: 'came_back', [ids.saidNo]: 'came_back', [ids.failed]: 'came_back', [ids.seen]: 'came_back', [ids.again]: 'came_back',
      [ids.passed]: 'not_seen', [ids.elsewhere]: 'not_seen', [ids.clean]: 'not_seen',
    })
    expect(confirmed(inputs).detail).toEqual({ confirmed: 1, confirmed_quiet: 0, shipped: 16, came_back: 5, not_seen: 3, no_chance: 7, asked: 1 })
  })

  it('leaves the split out when any part of the second look was not read', async () => {
    for (const table of ['qa_stories', 'ux_runs', 'ux_surfaces', 'report_external_issues']) {
      const inputs = await loadPromiseHealthInputs(makeFakeDb(seed(), { failRead: (t) => (t === table ? 'boom' : null) }) as never, P, new Date())
      expect(inputs.lookedAgain, table).toBeNull()
      expect(confirmed(inputs).detail, table).toEqual({ confirmed: 1, confirmed_quiet: 0, shipped: 16 })
    }
  })

  it('reads no page checks for an app with none to compare', async () => {
    const asked: string[] = []
    const db = makeFakeDb({ ...seed(), reports: [report('a')] }, { failRead: (t) => { asked.push(t); return null } })
    await readLookedAgain(db as never, P, new Map([['a', LIVE]]))
    expect(asked).not.toContain('ux_runs')
  })
})

describe('a page check compared with an earlier one', () => {
  const run = (findings: unknown, ...pages: string[]) => ({ findings, scored: new Set(pages.map(pageKey)) })

  it('reads one page under its three spellings', () => {
    expect(new Set(['/team?view=audit', '/team_view_audit', 'team-view-audit'].map(pageKey)).size).toBe(1)
    expect(pageKey('/')).toBe('home')
    expect(pageKey('/team')).not.toBe(pageKey('/team?view=audit'))
  })

  it('the same pattern on another page is another problem', () => {
    const pages = new Set([pageKey('/credits')])
    expect(pageCheckOutcome('k', pages, [run([found('k', '/settings')], '/settings')])).toBeNull()
    expect(pageCheckOutcome('k', pages, [run([found('k', '/settings')], '/credits')])).toBe('not_seen')
    expect(pageCheckOutcome('k', pages, [run([found('k', '/credits')], '/credits')])).toBe('came_back')
  })

  it('needs every page looked at, over one check or several', () => {
    const pages = new Set([pageKey('/a'), pageKey('/b')])
    expect(pageCheckOutcome('k', pages, [run([], '/a')])).toBeNull()
    expect(pageCheckOutcome('k', pages, [run([], '/a'), run(null, '/b')])).toBe('not_seen')
    expect(pageCheckOutcome('k', new Set(), [run([], '/a')])).toBeNull()
  })
})
