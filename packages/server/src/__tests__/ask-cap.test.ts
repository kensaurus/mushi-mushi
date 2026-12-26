/**
 * The per-source drafting floor and the ask cap (autofix-brakes.ts §7,
 * ask-cap-db.ts; owner decision (b),
 * 2026-12-05): a source whose fixes rarely ship is diagnosed, not drafted
 * unasked; at most 2 fixes Mushi started on its own wait on a person across
 * the owner's apps; a person's report, a security source and a person's
 * "Fix it" are never held. Fixtures are synthetic.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  AI_ASK_CAP,
  askCapFor,
  countAiAsks,
  decideAskCap,
  decideSourceDraft,
  SOURCE_DRAFT_YIELD_FLOOR,
  type AskRow,
} from '../../supabase/functions/_shared/autofix-brakes.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({ emitFirstFixDispatched: () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {} }))

type Dispatch = typeof import('../../supabase/functions/_shared/dispatch.ts')
type AskDb = typeof import('../../supabase/functions/_shared/ask-cap-db.ts')
type Rollout = typeof import('../../supabase/functions/_shared/rollout.ts')
type Safety = typeof import('../../supabase/functions/_shared/safety-stops.ts')
let dispatch: Dispatch
let askDb: AskDb
let rollout: Rollout
let safety: Safety

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  dispatch = await import('../../supabase/functions/_shared/dispatch.ts')
  askDb = await import('../../supabase/functions/_shared/ask-cap-db.ts')
  rollout = await import('../../supabase/functions/_shared/rollout.ts')
  safety = await import('../../supabase/functions/_shared/safety-stops.ts')
})

beforeEach(() => {
  askDb?.resetAskCountCache()
  rollout?.resetRolloutCache()
  safety?.resetLlmSwitchCache()
})

const OWNER = '00000000-0000-4000-8000-0000000000aa'
const P = '10000000-0000-4000-8000-000000000001'
const P2 = '10000000-0000-4000-8000-000000000002'
const NEW = '20000000-0000-4000-8000-000000000001'
/** An ask opened after the flag's start (option (c)); the start is the flag's `added` date. */
const AFTER_START = '2026-12-06T12:00:00Z'
const BEFORE_START = '2026-12-05T09:00:00Z'

const pr = (id: string, report: AskRow['report'], url = `https://github.com/acme/app/pull/${id}`): AskRow => ({ id, pr_url: url, pr_state: 'open', merged_at: null, status: 'completed', report })
const machine = (source: string) => ({ source })
const person = { source: 'widget', proactive_trigger: null }

describe('decideSourceDraft: the per-source floor', () => {
  it('a source whose fixes rarely ship is diagnosed, not drafted (sentry 0.11)', () => {
    const v = decideSourceDraft(machine('sentry'))
    expect(v).toMatchObject({ allowed: false, brake: 'source_floor' })
    expect(v.allowed === false && v.reason).toBe("Diagnosed, not drafted: measured across Mushi Mushi's own apps, few fixes it drafted on its own for sentry reports shipped, so it drafts one when you click Fix it.")
    expect(decideSourceDraft(machine('library_modernizer')).allowed).toBe(false)
    expect(decideSourceDraft(machine('ai_scan')).allowed).toBe(false)
  })

  it('a source that ships drafts (ux_scorecard, code_audit); a source with no measured yield drafts as before', () => {
    expect(decideSourceDraft(machine('ux_scorecard')).allowed).toBe(true)
    expect(decideSourceDraft(machine('code_audit')).allowed).toBe(true)
    expect(decideSourceDraft(machine('site_audit')).allowed).toBe(true)
  })

  it('skill_run (0.06, n = 6) is below the floor too: diagnosed, not drafted', () => {
    expect(decideSourceDraft(machine('skill_run'))).toMatchObject({ allowed: false, brake: 'source_floor' })
  })

  it('security sources and a person\'s report are exempt, whatever their yield', () => {
    expect(decideSourceDraft(machine('security_check')).allowed).toBe(true)
    expect(decideSourceDraft(person).allowed).toBe(true)
  })

  it('exactly at the floor drafts; just below it does not', () => {
    expect(decideSourceDraft(machine('sentry'), { sentry: SOURCE_DRAFT_YIELD_FLOOR }).allowed).toBe(true)
    expect(decideSourceDraft(machine('sentry'), { sentry: SOURCE_DRAFT_YIELD_FLOOR - 0.001 }).allowed).toBe(false)
  })
})

describe('askCapFor: a raise that lapses on its own (owner, 2026-12-14)', () => {
  const now = new Date('2026-12-14T03:00:00Z')
  it('raises the cap until its time, then gives AI_ASK_CAP back with no one to undo it', () => {
    expect(askCapFor(now, '8 until 2026-12-21T10:05:00Z')).toBe(8)
    expect(askCapFor(new Date('2026-12-21T10:05:00Z'), '8 until 2026-12-21T10:05:00Z')).toBe(AI_ASK_CAP)
    expect(decideAskCap(5, askCapFor(now, '8 until 2026-12-21T10:05:00Z')).allowed).toBe(true)
    expect(decideAskCap(8, askCapFor(now, '8 until 2026-12-21T10:05:00Z')).allowed).toBe(false)
  })
  it('never lowers the cap, never passes the ceiling, and ignores anything unreadable', () => {
    expect(askCapFor(now, '0 until 2026-12-21T10:05:00Z')).toBe(AI_ASK_CAP)
    expect(askCapFor(now, '99 until 2026-12-21T10:05:00Z')).toBe(10)
    for (const bad of [undefined, null, '', '8', '8 until never', 'eight until 2026-12-21T10:05:00Z']) expect(askCapFor(now, bad)).toBe(AI_ASK_CAP)
  })
})

describe('countAiAsks and decideAskCap', () => {
  it('the cap is 2: a third AI ask is held as ready to draft', () => {
    expect(AI_ASK_CAP).toBe(2)
    expect(decideAskCap(1).allowed).toBe(true)
    const v = decideAskCap(2)
    expect(v).toMatchObject({ allowed: false, brake: 'ask_cap' })
    expect(v.allowed === false && v.reason).toMatch(/^2 fixes Mushi Mushi started on its own wait for your OK/)
  })

  it('a combined or retried PR is one ask (rows sharing one PR count once)', () => {
    const url = 'https://github.com/acme/app/pull/9'
    expect(countAiAsks([pr('a', machine('ux_scorecard'), url), pr('b', machine('ux_scorecard'), `${url}/`), pr('c', machine('code_audit'), url.toUpperCase())], new Set())).toBe(1)
  })

  it('reads decisions, not rows: a decided PR no longer waits on a person', () => {
    expect(countAiAsks([pr('a', machine('ux_scorecard')), pr('b', machine('code_audit'))], new Set(['a']))).toBe(1)
  })

  it("a person's or a security report's PR is not an AI ask; a closed or merged PR is not waiting", () => {
    expect(countAiAsks([pr('a', person), pr('b', machine('security_check')), { ...pr('c', machine('sentry')), pr_state: 'closed' }, { ...pr('d', machine('sentry')), merged_at: '2026-12-05T00:00:00Z' }], new Set())).toBe(0)
  })

  it('a fix with no PR yet (a queued job, a lane pick) counts, so a burst cannot pass the cap', () => {
    expect(countAiAsks([pr('a', machine('ux_scorecard'))], new Set(), [{ key: 'job:1', report: machine('code_audit') }, { key: 'claim:2', report: person }])).toBe(2)
  })
})

describe('dispatchFixForReport: the floor and the cap on every app', () => {
  function db(opts: { asks?: number; source?: string; otherApp?: boolean; openedAt?: string } = {}): FakeDb {
    const open = Array.from({ length: opts.asks ?? 0 }, (_, i) => ({
      id: `fa-${i}`,
      project_id: opts.otherApp && i === 0 ? P2 : P,
      report_id: `r-old-${i}`,
      pr_url: `https://github.com/acme/app/pull/${100 + i}`,
      pr_state: 'open',
      merged_at: null,
      status: 'completed',
      created_at: opts.openedAt ?? AFTER_START,
    }))
    const d = makeFakeDb({
      projects: [{ id: P, owner_id: OWNER }, { id: P2, owner_id: OWNER }],
      project_settings: [{ project_id: P, autofix_enabled: true, release_ring: 1 }],
      reports: [
        { id: NEW, project_id: P, status: 'classified', category: 'bug', lane: 'bug', source: opts.source ?? 'ux_scorecard' },
        ...open.map((o) => ({ id: o.report_id, project_id: o.project_id, status: 'fixing', source: 'ux_scorecard' })),
      ],
      fix_attempts: open,
    }, { autoId: true })
    state.db = d
    return d
  }
  const run = (trigger: 'manual' | 'automatic') => dispatch.dispatchFixForReport({ projectId: P, reportId: NEW, skipMembershipCheck: true, trigger })

  it('a third AI ask is ready to draft: no fix_dispatch_jobs row, and the reason says why', async () => {
    const d = db({ asks: 2 })
    const r = await run('automatic')
    expect(r).toMatchObject({ ok: false, code: 'READY_TO_DRAFT', brake: 'ask_cap' })
    expect(r.message).toContain('wait for your OK')
    expect(d.table('fix_dispatch_jobs')).toEqual([])
  })

  it('upkeep (ADR 0161) waits for a person and takes no place of a fix', async () => {
    const upkeep = () => {
      const d = db({ asks: 2 })
      d.table('fix_attempts')[0]!.agent = 'upkeep'
      return d
    }
    // The name alone proves nothing: the run does.
    upkeep()
    expect(await run('automatic')).toMatchObject({ ok: false, code: 'READY_TO_DRAFT' })
    askDb.resetAskCountCache()
    upkeep().table('skill_runs').push({ id: 'fa-0', kind: 'upkeep' })
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('starts no fix on the report of an upkeep run, whoever asks; while runs cannot be read, the report says it', async () => {
    for (const trigger of ['manual', 'automatic'] as const) {
      const d = db()
      d.table('skill_runs').push({ id: NEW, kind: 'upkeep' })
      expect(await run(trigger)).toMatchObject({ ok: false, code: 'UPKEEP_FIX', message: expect.stringMatching(/^This is an upkeep pull request, and no agent changes it or does it again\./) })
      expect(d.table('fix_dispatch_jobs')).toEqual([])
    }
    const broken = (custom_metadata: Record<string, unknown> | null) => {
      const d = db()
      Object.assign(d.table('reports')[0]!, { custom_metadata })
      d.options.failRead = (t: string) => (t === 'skill_runs' ? 'canceling statement due to statement timeout' : null)
      return run('manual')
    }
    expect(await broken({ source: 'upkeep' })).toMatchObject({ ok: false, code: 'UPKEEP_FIX' })
    expect(await broken(null)).toMatchObject({ ok: true })
  })

  it('counts asks across every app of the owner', async () => {
    db({ asks: 2, otherApp: true })
    expect(await run('automatic')).toMatchObject({ ok: false, code: 'READY_TO_DRAFT' })
  })

  it('with one ask waiting it drafts, and the next draft inside the minute sees the reserved place', async () => {
    const d = db({ asks: 1 })
    expect(await run('automatic')).toMatchObject({ ok: true })
    expect(d.table('fix_dispatch_jobs')).toHaveLength(1)
    d.table('fix_dispatch_jobs').splice(0)
    expect(await run('automatic')).toMatchObject({ ok: false, code: 'READY_TO_DRAFT' })
  })

  it("a person's \"Fix it\" always drafts, with 2 asks open", async () => {
    const d = db({ asks: 2 })
    expect(await run('manual')).toMatchObject({ ok: true })
    expect(d.table('fix_dispatch_jobs')).toHaveLength(1)
  })

  it('a person-reported report drafts with 2 asks open; so does a security_check finding', async () => {
    db({ asks: 2, source: 'widget' })
    expect(await run('automatic')).toMatchObject({ ok: true })
    askDb.resetAskCountCache()
    db({ asks: 2, source: 'security_check' })
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('a sentry report is diagnosed, not drafted, even with no ask open', async () => {
    const d = db({ asks: 0, source: 'sentry' })
    expect(await run('automatic')).toMatchObject({ ok: false, code: 'READY_TO_DRAFT', brake: 'source_floor' })
    expect(d.table('fix_dispatch_jobs')).toEqual([])
  })

  it("option (c): asks opened before the flag's start never count, so the backlog before it holds nothing", async () => {
    expect(askDb.ASK_CAP_COUNTS_FROM).toBe('2026-12-06T00:00:00Z')
    const d = db({ asks: 5, openedAt: BEFORE_START })
    expect(await run('automatic')).toMatchObject({ ok: true })
    expect(d.table('fix_dispatch_jobs')).toHaveLength(1)
  })

  it('writes the reason on the report once, and a later try does not move it', async () => {
    const d = db({ asks: 0, source: 'sentry' })
    await run('automatic')
    const note = () => (d.table('reports').find((r) => r.id === NEW)!.custom_metadata as { kept?: string; not_drafted?: { why: string; at: string } }).not_drafted
    expect(note()).toMatchObject({ why: 'source_floor' })
    const first = note()
    askDb.resetAskCountCache()
    await run('automatic')
    expect(note()).toEqual(first)
  })

  it('a full cap is written on the report too, beside what its metadata held; a fix that starts leaves no note', async () => {
    const d = db({ asks: 2 })
    d.table('reports').find((r) => r.id === NEW)!.custom_metadata = { kept: 'yes' }
    await run('automatic')
    expect(d.table('reports').find((r) => r.id === NEW)!.custom_metadata).toMatchObject({ kept: 'yes', not_drafted: { why: 'ask_cap' } })
    askDb.resetAskCountCache()
    const free = db({ asks: 0 })
    await run('automatic')
    expect(free.table('reports').find((r) => r.id === NEW)!.custom_metadata ?? {}).not.toHaveProperty('not_drafted')
  })
})

describe('askCapForLane: a lane\'s own picks', () => {
  function db(asks: number, reads?: Record<string, number>): FakeDb {
    const d = makeFakeDb({
      projects: [{ id: P, owner_id: OWNER }],
      reports: Array.from({ length: asks }, (_, i) => ({ id: `r-old-${i}`, project_id: P, source: 'code_audit' })),
      fix_attempts: Array.from({ length: asks }, (_, i) => ({ id: `fa-${i}`, project_id: P, report_id: `r-old-${i}`, pr_url: `https://github.com/acme/app/pull/${i}`, pr_state: 'open', merged_at: null, status: 'completed', created_at: AFTER_START })),
    }, reads ? { readDelayMs: (t) => { reads[t] = (reads[t] ?? 0) + 1; return 0 } } : {})
    state.db = d
    return d
  }

  it('the cap full: every AI pick is held and the claim says ready to draft; a person\'s report is not held', async () => {
    db(2)
    const r = await askDb.askCapForLane(state.db as never, P, [{ id: 'a', source: 'ux_scorecard' }, { id: 'b', ...person }])
    expect([...r.held]).toEqual(['a'])
    expect(r.reason).toMatch(/wait for your OK before another draft/)
  })

  it('the override raises the operator\'s cap only; a tenant\'s cap never moves', async () => {
    const env = (operators: string) => {
      const vars: Record<string, string> = { MUSHI_AI_ASK_CAP_OVERRIDE: '8 until 2999-01-01T00:00:00Z', MUSHI_OPERATOR_USER_IDS: operators }
      ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => vars[k] } }
    }
    try {
      env(OWNER)
      db(2)
      expect((await askDb.askCapForLane(state.db as never, P, [{ id: 'a', source: 'ux_scorecard' }])).held.size).toBe(0)
      askDb.resetAskCountCache()
      env('00000000-0000-4000-8000-0000000000bb')
      db(2)
      expect([...(await askDb.askCapForLane(state.db as never, P, [{ id: 'a', source: 'ux_scorecard' }])).held]).toEqual(['a'])
    } finally {
      ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    }
  })

  it('a low-yield source is held by the floor with its reason, the rest pass', async () => {
    db(0)
    const r = await askDb.askCapForLane(state.db as never, P, [{ id: 's', source: 'sentry' }, { id: 'u', source: 'ux_scorecard' }])
    expect([...r.held]).toEqual(['s'])
    expect(r.reason).toContain('sentry')
  })

  it('each held pick is noted on its report, once however often the lane polls', async () => {
    const reads: Record<string, number> = {}
    const d = db(2, reads)
    d.table('reports').push({ id: 's', project_id: P, source: 'sentry' }, { id: 'u', project_id: P, source: 'ux_scorecard' })
    const picks = [{ id: 's', source: 'sentry' }, { id: 'u', source: 'ux_scorecard' }]
    await askDb.askCapForLane(state.db as never, P, picks)
    const why = (id: string) => (d.table('reports').find((r) => r.id === id)!.custom_metadata as { not_drafted: { why: string } }).not_drafted.why
    expect([why('s'), why('u')]).toEqual(['source_floor', 'ask_cap'])
    const after = reads.reports
    await askDb.askCapForLane(state.db as never, P, picks)
    expect(reads.reports).toBe(after)
  })

  it('a lane poll reads the owner once a minute, not on every poll', async () => {
    const reads: Record<string, number> = {}
    db(0, reads)
    for (let i = 0; i < 3; i++) await askDb.askCapForLane(state.db as never, P, [{ id: 'u', source: 'ux_scorecard' }])
    // The owner once (cached), and the owner's apps on the one count read (the count is cached too).
    expect(reads.projects).toBe(2)
  })

  it('a pick that is claimed reserves its place: the next claim inside the minute is held', async () => {
    db(1)
    const first = await askDb.askCapForLane(state.db as never, P, [{ id: 'u', source: 'ux_scorecard' }])
    expect(first.held.size).toBe(0)
    first.started({ source: 'ux_scorecard' })
    const second = await askDb.askCapForLane(state.db as never, P, [{ id: 'v', source: 'ux_scorecard' }])
    expect([...second.held]).toEqual(['v'])
  })
})
