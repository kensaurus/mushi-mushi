/**
 * Supervision debt and the attention budget (ADR 0142; attention-budget.ts, attention-budget-db.ts,
 * release flag attention_budget). The throttle, end to end through dispatchFixForReport and a lane's
 * claim, on a fake database (the SQL of the week is budget-flow.runtime.test.ts):
 *   - an unset budget throttles nothing;
 *   - the week is compared with what was started this week, never with the pile that already waits: a
 *     pile of 29 hours does not stop the first fix of the week;
 *   - while anything waits, half of the week is kept for it;
 *   - a checked high or critical security fix may start although the week is full, at most two open;
 *     a suspected one, or one nobody graded, never;
 *   - the more urgent fix takes the free place first;
 *   - a low-risk fix never waits where such fixes rarely need a person, and a person's own dispatch
 *     never does; a high-risk one, or one whose files are not known, always counts as needing one;
 *   - with the flag off nothing changes;
 *   - a week that cannot be read waits, and says why; a debt that cannot be read keeps the share.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
// An operators' feature (operator-flags.ts): the app in these tests is an operator's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  attentionVerdict,
  likelyNeedsPerson,
  minutesWords,
  newWorkMinutes,
  parseBacklogShare,
  parseBudgetMinutes,
} from '../../supabase/functions/_shared/attention-budget.ts'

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
// The floor and the ask cap run first and have their own tests (ask-cap.test.ts).
vi.mock('../../supabase/functions/_shared/ask-cap-db.ts', async (orig) => ({ ...(await orig<object>()), askBrakeForReport: async () => ({ allowed: true }) }))

type Dispatch = typeof import('../../supabase/functions/_shared/dispatch.ts')
type AttnDb = typeof import('../../supabase/functions/_shared/attention-budget-db.ts')
type Gate = typeof import('../../supabase/functions/_shared/attention-gate.ts')
type AskDb = typeof import('../../supabase/functions/_shared/ask-cap-db.ts')
type Rollout = typeof import('../../supabase/functions/_shared/rollout.ts')
type Safety = typeof import('../../supabase/functions/_shared/safety-stops.ts')
let dispatch: Dispatch
let attn: AttnDb
let gate: Gate
let askDb: AskDb
let rollout: Rollout
let safety: Safety

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  dispatch = await import('../../supabase/functions/_shared/dispatch.ts')
  attn = await import('../../supabase/functions/_shared/attention-budget-db.ts')
  gate = await import('../../supabase/functions/_shared/attention-gate.ts')
  // api-repo answers the gate in production; here the same computation runs in-process.
  gate.setAttentionAsk((b) => attn.gateAnswer(state.db as never, b), (b) => attn.gateAnswers(state.db as never, b))
  askDb = await import('../../supabase/functions/_shared/ask-cap-db.ts')
  rollout = await import('../../supabase/functions/_shared/rollout.ts')
  safety = await import('../../supabase/functions/_shared/safety-stops.ts')
})

beforeEach(() => {
  attn?.resetAttentionCache()
  askDb?.resetAskCountCache()
  rollout?.resetRolloutCache()
  safety?.resetLlmSwitchCache()
})

describe('the rule (pure)', () => {
  const likely = { likely: true, basis: '3 of the last 4 reviewed fixes needed a person', needed: 3, of: 4 }

  it('an unset budget throttles nothing; an unlikely fix never waits', () => {
    expect(attentionVerdict({ budget: null, room: null, likely })).toEqual({ allowed: true, why: 'no_budget' })
    expect(attentionVerdict({ budget: 30, room: null, likely: { ...likely, likely: false } })).toEqual({ allowed: true, why: 'unlikely' })
  })

  const room = (over: Partial<{ budget: number; forNew: number; used: number; securityExtraOpen: number }> = {}) => ({ budget: 60, forNew: 30, used: 0, securityExtraOpen: 0, ...over })

  it('a likely fix starts while the week has room for it, and waits once it does not', () => {
    expect(attentionVerdict({ budget: 60, room: room({ used: 20 }), likely })).toEqual({ allowed: true, why: 'within' })
    const v = attentionVerdict({ budget: 60, room: room({ used: 21 }), likely })
    expect(v.allowed === false && v.reason).toBe(
      'Waiting for your time: the fixes started in the last 7 days already take at least 21 minutes to read, and 30 minutes a week are for new ones (the other 30 minutes are kept for fixes that already wait for you). This one is likely to need you too (3 of the last 4 reviewed fixes needed a person). It starts when an earlier one is 7 days old.',
    )
  })

  it('half of the week is kept while anything waits, all of it is for new work when nothing does', () => {
    expect(newWorkMinutes(60, 50, true)).toBe(30)
    expect(newWorkMinutes(60, 50, false)).toBe(60)
    expect(newWorkMinutes(60, 100, true)).toBe(0)
    expect(newWorkMinutes(60, 0, true)).toBe(60)
    // Too little is left for even one fix: it says so instead of naming fixes nobody started.
    const v = attentionVerdict({ budget: 15, room: room({ budget: 15, forNew: 7 }), likely })
    expect(v.allowed === false && v.reason).toMatch(/7 minutes a week are left for new fixes .*less than the 10 minutes one takes to read/)
  })

  it('a checked security fix starts in a full week while fewer than two are open', () => {
    const full = { budget: 60, likely, checkedSecurity: true }
    expect(attentionVerdict({ ...full, room: room({ used: 30, securityExtraOpen: 1 }) })).toEqual({ allowed: true, why: 'security_extra' })
    expect(attentionVerdict({ ...full, room: room({ used: 30, securityExtraOpen: 2 }) }).allowed).toBe(false)
    expect(attentionVerdict({ ...full, checkedSecurity: false, room: room({ used: 30 }) }).allowed).toBe(false)
  })

  it('more urgent fixes that wait take the free places first', () => {
    expect(attentionVerdict({ budget: 60, room: room({ used: 10 }), likely, ahead: 1 }).allowed).toBe(true)
    const v = attentionVerdict({ budget: 60, room: room({ used: 10 }), likely, ahead: 2 })
    expect(v.allowed === false && v.reason).toMatch(/^Waiting for your time: 2 more urgent fixes go first this week/)
  })

  it('a week it could not read waits, with why: never a made-up 0', () => {
    const v = attentionVerdict({ budget: 120, room: null, likely })
    expect(v).toMatchObject({ allowed: false, brake: 'attention_budget' })
    expect(v.allowed === false && v.reason).toMatch(/could not add up what it started/)
  })

  it("the app's record: at or over half needing a person is likely; no record is likely (unknown is never low)", () => {
    const rows = (needed: number, of: number) => Array.from({ length: of }, (_, i) => ({ neededPerson: i < needed }))
    expect(likelyNeedsPerson(rows(5, 10)).likely).toBe(true)
    // Under half is not enough: the whole 95% interval must be (Wilson, as the console judges shares).
    expect(likelyNeedsPerson(rows(4, 10))).toMatchObject({ likely: true, basis: '4 of the last 10 reviewed low-risk fixes needed a person; too close to call' })
    expect(likelyNeedsPerson(rows(14, 30))).toMatchObject({ likely: true, basis: '14 of the last 30 reviewed low-risk fixes needed a person; too close to call' })
    expect(likelyNeedsPerson(rows(7, 30))).toMatchObject({ likely: false, basis: '7 of the last 30 reviewed low-risk fixes needed a person' })
    expect(likelyNeedsPerson(rows(0, 12)).likely).toBe(false)
    // Too few to tell is no record.
    expect(likelyNeedsPerson(rows(0, 9))).toMatchObject({ likely: true, basis: 'only 9 low-risk fixes were reviewed so far, too few to tell' })
    expect(likelyNeedsPerson([])).toMatchObject({ likely: true, of: 0 })
  })

  it('the owner sets whole minutes from 15 to a week, or clears it; nothing else is saved', () => {
    expect(parseBudgetMinutes(120)).toEqual({ ok: true, minutes: 120 })
    expect(parseBudgetMinutes(null)).toEqual({ ok: true, minutes: null })
    for (const bad of [14, 10_081, 30.5, '120', undefined, 'missing']) expect(parseBudgetMinutes(bad).ok).toBe(false)
    expect(minutesWords(510)).toBe('8½ hours')
    expect(minutesWords(45)).toBe('45 minutes')
    expect(parseBacklogShare(0.5)).toEqual({ ok: true, percent: 50 })
    for (const bad of [-0.1, 1.1, '0.5', null, Number.NaN]) expect(parseBacklogShare(bad).ok).toBe(false)
  })
})

const OWNER = '00000000-0000-4000-8000-0000000000aa'
const P = '10000000-0000-4000-8000-000000000001'
const NEW = '20000000-0000-4000-8000-000000000001'
const NOW_ISO = new Date().toISOString()

/** An open fix PR the AI review held, "more than 30 minutes" to read: 30 minutes of debt. */
const openHeld = (i: number) => ({
  id: `fa-held-${i}`,
  project_id: P,
  report_id: `r-held-${i}`,
  pr_url: `https://github.com/acme/app/pull/${200 + i}`,
  pr_state: 'open',
  merged_at: null,
  status: 'completed',
  commit_sha: `head-${i}`,
  files_changed: ['supabase/functions/api/index.ts'],
  expectation: { version: 1, bucket: 'gt30' },
  lines_changed: 40,
  created_at: NOW_ISO,
})

/** The week's SQL, as the gate needs it here: every start counts 10 minutes. */
function weekRpc(d: FakeDb, fn: string, args: Record<string, unknown>): unknown {
  const starts = d.table('attention_starts')
  if (fn === 'held_ship_marks') return []
  if (fn === 'attention_week') return starts.map((s) => ({ ...s, report_id: (s.report_ids as string[])[0], minutes: 10, in_week: true, is_open: true }))
  if (fn !== 'attention_reserve') return null
  const ids = args.p_report_ids as string[]
  if (starts.some((s) => (s.report_ids as string[]).some((r) => ids.includes(r)))) return 'counted'
  const of = (kind: string) => starts.filter((s) => s.kind === kind).length
  const kind = of('week') * 10 + 10 <= Number(args.p_limit) ? 'week' : args.p_security && of('security_extra') < Number(args.p_security_max) ? 'security_extra' : args.p_force ? 'week' : null
  if (!kind) return 'full'
  starts.push({ project_id: args.p_project, report_ids: ids, tier: args.p_tier, kind })
  return kind
}
const started = (n: number, kind = 'week') => Array.from({ length: n }, (_, i) => ({ project_id: P, report_ids: [`r-started-${kind}-${i}`], tier: 'high', kind }))

function db(opts: { budget?: number | null; held?: number; record?: 'held' | 'clean'; flag?: 'ring0' | 'off'; failReviews?: boolean; failWeek?: boolean; report?: Record<string, unknown>; names?: string | null; heldRisk?: string; pastCount?: number } = {}): FakeDb {
  const held = Array.from({ length: opts.held ?? 0 }, (_, i) => openHeld(i))
  // The app's record: past reviewed fixes of low-risk reports, held (likely to need a person) or clean merges of small files.
  const past = Array.from({ length: opts.pastCount ?? 12 }, (_, i) => ({ id: `fa-past-${i}`, project_id: P, report_id: `r-past-${i}`, files_changed: ['src/components/Button.tsx'], created_at: NOW_ISO }))
  const reviews = [
    ...held.map((a) => ({ id: `rv-${a.id}`, fix_attempt_id: a.id, project_id: P, status: 'completed', verdict: 'hold', risk: opts.heldRisk ?? 'med', completed_at: NOW_ISO })),
    ...past.map((a) => ({ id: `rv-${a.id}`, fix_attempt_id: a.id, project_id: P, report_id: a.report_id, status: 'completed', verdict: (opts.record ?? 'held') === 'held' ? 'hold' : 'merge', risk: (opts.record ?? 'held') === 'held' ? 'med' : 'low', completed_at: NOW_ISO })),
  ]
  const d: FakeDb = makeFakeDb(
    {
      projects: [{ id: P, owner_id: OWNER }],
      project_settings: [{ project_id: P, autofix_enabled: true, release_ring: 0 }],
      release_flags: [
        { name: 'attention_budget', stage: opts.flag ?? 'ring0' },
      ],
      owner_attention_budgets: opts.budget === undefined ? [] : [{ user_id: OWNER, weekly_minutes: opts.budget }],
      reports: [
        { id: NEW, project_id: P, status: 'classified', category: 'bug', lane: 'bug', source: 'ux_scorecard', description: opts.names === null ? 'It looks odd.' : `Seen in ${opts.names ?? 'src/components/Card.tsx'}:12`, ...opts.report },
        ...past.map((a) => ({ id: a.report_id, project_id: P, status: 'fixed', source: 'ux_scorecard', component: 'src/components/Button.tsx' })),
        ...held.map((a) => ({ id: a.report_id, project_id: P, status: 'fixing', source: 'ux_scorecard' })),
      ],
      fix_attempts: [...held, ...past],
      fix_reviews: reviews,
      fix_hold_decisions: [],
      fix_regressions: [],
      attention_waits: [],
      attention_starts: [],
    },
    { autoId: true, rpc: (fn, args) => weekRpc(d, fn, args), rpcError: (fn) => (opts.failWeek && fn === 'attention_week' ? { code: 'XX000', message: 'timeout' } : null), ...(opts.failReviews ? { failRead: (t: string) => (t === 'fix_reviews' ? 'timeout' : null) } : {}) },
  )
  state.db = d
  return d
}
const run = (trigger: 'manual' | 'automatic') => dispatch.dispatchFixForReport({ projectId: P, reportId: NEW, skipMembershipCheck: true, trigger })

describe('dispatchFixForReport with attention_budget on (ring 0)', () => {
  it('no budget set: nothing waits, however much is unread', async () => {
    db({ held: 5 })
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('a pile far over the weekly time does not stop the week: the first likely fix starts', async () => {
    // 59 open held PRs at 30 minutes: 29½ hours wait, against one hour a week.
    const d = db({ budget: 60, held: 59 })
    expect((await attn.ownerDebt(d as never, OWNER))?.minutes).toBe(1770)
    expect(await run('automatic')).toMatchObject({ ok: true })
    expect(d.table('attention_starts')).toMatchObject([{ report_ids: [NEW], kind: 'week' }])
  })

  it('while something waits, half the hour is for new fixes: the fourth likely one waits, writes no job and is recorded for Home', async () => {
    const d = db({ budget: 60, held: 1 })
    d.table('attention_starts').push(...started(3))
    const r = await run('automatic')
    expect(r).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME', brake: 'attention_budget' })
    expect(r.message).toMatch(/already take at least 30 minutes to read, and 30 minutes a week are for new ones/)
    expect(d.table('fix_dispatch_jobs')).toEqual([])
    expect(d.table('attention_waits')).toMatchObject([{ report_id: NEW, rank: 4 }])
    // With nothing waiting to be read, the whole hour is for new work.
    attn.resetAttentionCache()
    const none = db({ budget: 60 })
    none.table('attention_starts').push(...started(3))
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('a checked high-risk security fix starts in a full week, two open at most; a suspected or ungraded one waits', async () => {
    // `security_check` is the column alias PostgREST answers; the fake database does not rename.
    const finding = { source: 'api', severity: 'high', hold_reason: 'Security hole: fixed in private first' }
    for (const [level, open, ok] of [['verified', 0, true], ['reproduced', 1, true], ['verified', 2, false], ['suspected', 0, false], [undefined, 0, false]] as const) {
      attn.resetAttentionCache()
      const d = db({ budget: 60, held: 1, report: { ...finding, evidence_level: level } })
      d.table('attention_starts').push(...started(3), ...started(open, 'security_extra'))
      expect((await run('automatic')).ok, `${level} with ${open} open`).toBe(ok)
      expect(d.table('attention_starts').filter((s) => s.kind === 'security_extra')).toHaveLength(open + (ok ? 1 : 0))
    }
    // Checked but only medium: it waits its turn.
    attn.resetAttentionCache()
    const d = db({ budget: 60, held: 1, report: { ...finding, severity: 'medium', evidence_level: 'verified' } })
    d.table('attention_starts').push(...started(3))
    expect(await run('automatic')).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME' })
  })

  it('a hold alone is no security mark; its written reason is', async () => {
    const d = db({ budget: 60, held: 1, record: 'clean', report: { source: 'api', hold_reason: 'the fix goes to the wrong repository' } })
    d.table('attention_starts').push(...started(3))
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it.each(['security, until the fix is live', 'Verified privacy problem (account switch)', 'セキュリティの修正は手で出す', 'プライバシー: 他人のデータが見える'])(
    'a security finding an agent filed is high risk whatever files it names (%s)',
    async (hold_reason) => {
      const d = db({ budget: 60, held: 1, record: 'clean', report: { source: 'api', hold_reason } })
      d.table('attention_starts').push(...started(3))
      expect((await run('automatic')).message).toMatch(/touches high-risk code/)
    },
  )

  it('a more urgent fix waiting on another run keeps the last free place', async () => {
    const d = db({ budget: 60, held: 1 })
    d.table('attention_starts').push(...started(2))
    d.table('attention_waits').push({ project_id: P, report_id: 'r-came-back', first_at: NOW_ISO, last_at: NOW_ISO, rank: 1 })
    expect((await run('automatic')).message).toMatch(/1 more urgent fix goes first/)
    // Not seen for hours: something else stops it, so it lets the place go.
    d.table('attention_waits')[0]!.last_at = new Date(Date.now() - 3 * 3600_000).toISOString()
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('trying a fix again that already counts this week starts, and counts once', async () => {
    const d = db({ budget: 60, held: 1 })
    d.table('attention_starts').push(...started(2), { project_id: P, report_ids: [NEW], tier: 'high', kind: 'week' })
    expect(await run('automatic')).toMatchObject({ ok: true })
    expect(d.table('attention_starts')).toHaveLength(3)
  })

  it('a started fix clears its wait', async () => {
    const d = db({ budget: 600, held: 1 })
    d.table('attention_waits').push({ project_id: P, report_id: NEW, first_at: NOW_ISO, last_at: NOW_ISO })
    expect(await run('automatic')).toMatchObject({ ok: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(d.table('attention_waits')).toEqual([])
  })

  it("an app whose fixes rarely need a person never waits; a person's own dispatch never does", async () => {
    db({ budget: 30, held: 3, record: 'clean' }).table('attention_starts').push(...started(3))
    expect(await run('automatic')).toMatchObject({ ok: true })
    attn.resetAttentionCache()
    const d = db({ budget: 30, held: 3 })
    d.table('attention_starts').push(...started(3))
    expect(await run('manual')).toMatchObject({ ok: true })
    // A person's own fix uses none of the week.
    expect(d.table('attention_starts')).toHaveLength(3)
  })

  it('a high-risk fix, or one whose files are not known, waits even where low-risk fixes rarely need a person', async () => {
    for (const [names, why] of [['supabase/migrations/1_x.sql', /touches high-risk code, which always waits for you/], ['src/lib/auth/session.ts', /high-risk/], [null, /cannot tell yet which files it touches/]] as const) {
      attn.resetAttentionCache()
      const d = db({ budget: 30, held: 3, record: 'clean', names })
      d.table('attention_starts').push(...started(3))
      const r = await run('automatic')
      expect(r).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME' })
      expect(r.message).toMatch(why)
      expect(d.table('fix_dispatch_jobs')).toEqual([])
    }
  })

  it('fewer than ten reviewed low-risk fixes is no record yet: it waits', async () => {
    db({ budget: 30, held: 3, record: 'clean', pastCount: 9 }).table('attention_starts').push(...started(3))
    expect(await run('automatic')).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME' })
  })

  it('held upkeep (ADR 0161) is no debt of the fixes', async () => {
    const d = db({ budget: 60, held: 3 })
    d.table('fix_attempts').find((a) => a.id === 'fa-held-0')!.agent = 'upkeep'
    d.table('skill_runs').push({ id: 'fa-held-0', kind: 'upkeep' })
    expect(await attn.ownerDebt(state.db as never, OWNER)).toMatchObject({ openHeldMinutes: 60, openHeld: 2 })
  })

  it('a low-risk fix the review held is no debt: its findings go back to the agent', async () => {
    db({ budget: 60, held: 3, heldRisk: 'low' })
    // Their files are high risk whatever the review said, so these still count.
    expect((await attn.ownerDebt(state.db as never, OWNER))?.openHeldMinutes).toBe(90)
    attn.resetAttentionCache()
    const d = db({ budget: 60, held: 3, heldRisk: 'low' })
    for (const a of d.table('fix_attempts')) if (String(a.id).startsWith('fa-held')) a.files_changed = ['src/app/page.tsx']
    expect(await attn.ownerDebt(state.db as never, OWNER)).toMatchObject({ openHeldMinutes: 0, openHeld: 0 })
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('answers each of several separate fixes by its own risk, and records one wait for Home', async () => {
    const d = db({ budget: 30, held: 3, record: 'clean' })
    d.table('attention_starts').push(...started(3))
    const R2 = '20000000-0000-4000-8000-000000000002'
    d.table('reports').push({ id: R2, project_id: P, status: 'classified', source: 'api', component: 'package.json' })
    const waits = await gate.attentionWaits(state.db as never, P, [R2, NEW])
    expect(Object.keys(waits)).toEqual([R2])
    expect(d.table('attention_waits').map((w) => w.report_id)).toEqual([R2])
  })

  it('with the flag off nothing changes', async () => {
    db({ budget: 30, held: 3, flag: 'off' })
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('a week it could not read waits for a likely fix, and says why', async () => {
    db({ budget: 600, held: 1, failWeek: true })
    const r = await run('automatic')
    expect(r).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME' })
    expect(r.message).toMatch(/could not/)
  })

  it('a debt it could not read is not "nothing waits": the share stays kept', async () => {
    const d = db({ budget: 60, held: 1, record: 'held', names: null, failReviews: true })
    d.table('attention_starts').push(...started(3))
    expect((await run('automatic')).message).toMatch(/the other 30 minutes are kept/)
  })

  it('a burst takes no more places than there are', async () => {
    db({ budget: 40, held: 1 })
    expect(await gate.attentionWait(state.db as never, P, 'r-a')).toBeNull()
    expect(await gate.attentionWait(state.db as never, P, 'r-b')).toBeNull()
    expect(await gate.attentionWait(state.db as never, P, 'r-c')).toMatch(/^Waiting for your time/)
  })

  it('of several candidates only as many as there are places may start, the most urgent first', async () => {
    const d = db({ budget: 40, held: 1 })
    const id = (n: number) => `20000000-0000-4000-8000-0000000000b${n}`
    d.table('reports').push(
      { id: id(1), project_id: P, source: 'ux_scorecard', description: 'It looks odd.' },
      { id: id(2), project_id: P, source: 'ux_scorecard', component: 'package.json' },
      // Low risk by its files, but serious and seen again after its fix went live: first.
      { id: id(3), project_id: P, source: 'ux_scorecard', component: 'src/a.tsx', severity: 'high', reopened_at: NOW_ISO },
      // As urgent as the second one, but less severe: it waits.
      { id: id(4), project_id: P, source: 'ux_scorecard', component: 'package.json', severity: 'low' },
    )
    d.table('reports').find((r) => r.id === id(2))!.severity = 'critical'
    expect(Object.keys(await gate.attentionWaits(state.db as never, P, [id(1), id(4), id(2), id(3)])).sort()).toEqual([id(1), id(4)])
    expect(d.table('attention_waits')).toMatchObject([{ report_id: id(4), rank: 2 }])
  })
})

describe("attentionForLane: a lane's own picks", () => {
  it('over the budget every own pick waits with the reason; within it none does', async () => {
    const d = db({ budget: 30, held: 1 })
    d.table('attention_starts').push(...started(1))
    const held = await gate.attentionForLane(state.db as never, P, ['30000000-0000-4000-8000-00000000000a', '30000000-0000-4000-8000-00000000000b'])
    expect(held.reason).toMatch(/^Waiting for your time/)
    // Home counts the one pick the lane would have claimed, not every candidate of every poll.
    expect(d.table('attention_waits').map((w) => w.report_id)).toEqual(['30000000-0000-4000-8000-00000000000a'])
    attn.resetAttentionCache()
    db({ budget: 600, held: 1 })
    expect((await gate.attentionForLane(state.db as never, P, ['a'])).reason).toBeNull()
  })

  it('a pick the lane claimed counts even when another took the last place meanwhile', async () => {
    const d = db({ budget: 30, held: 1 })
    d.table('attention_starts').push(...started(1))
    ;(await gate.attentionForLane(state.db as never, P, [])).started(NEW)
    await vi.waitFor(() => expect(d.table('attention_starts')).toHaveLength(2))
    expect(d.table('attention_waits')).toEqual([])
  })
})

describe('attentionSummary: what Home and Promises show', () => {
  it("the app owner's debt, budget, waits and record; only the owner may set it", async () => {
    const d = db({ budget: 60, held: 2 })
    d.table('attention_waits').push({ project_id: P, report_id: NEW, first_at: NOW_ISO, last_at: NOW_ISO, rank: 2 })
    d.table('attention_starts').push(...started(2), ...started(1, 'security_extra'))
    const s = await attn.attentionSummary(state.db as never, OWNER, P)
    expect(s).toMatchObject({ gateOn: true, budgetMinutes: 60, waiting: 1, canSet: true })
    expect(s?.debt).toMatchObject({ minutes: 60, openHeld: 2, openHeldMinutes: 60, heldShippedMinutes: 0, apps: 1 })
    expect(s?.record).toMatchObject({ likely: true })
    expect(s?.week).toEqual({ budgetMinutes: 60, backlogShare: 0.5, forNewMinutes: 30, usedMinutes: 20, leftMinutes: 10, started: 2 })
    expect(s?.securityExtra).toMatchObject({ open: 1, max: 2, items: [{ projectId: P, reportId: 'r-started-security_extra-0' }] })
    expect(s?.waitingBy).toEqual({ security: 0, cameBack: 0, high: 1, unknown: 0, low: 0 })
    // Nothing stamped the start of the week in this fake: not read, never a made-up date.
    expect(s?.countingSince).toBeNull()
    expect(s?.startedByYou).toEqual({ count: 0, leastMinutes: 0 })
  })

  it("counts the owner's own starts of the week, once per report, and never an agent's", async () => {
    const d = db({ budget: 60, held: 1 })
    const job = (report_id: string, requested_by: string, trigger = 'manual', status = 'completed') => ({ project_id: P, report_id, requested_by, status, created_at: NOW_ISO, dispatch_metadata: { trigger } })
    d.table('fix_dispatch_jobs').push(job(NEW, OWNER), job(NEW, OWNER), job('r-past-0', OWNER), job('r-agent', 'agent-account'), job('r-auto', OWNER, 'automatic'), job('r-skipped', OWNER, 'manual', 'skipped'))
    // NEW names a file of an app whose low-risk fixes need a person; r-past-0 too: both at the floor.
    expect((await attn.attentionSummary(state.db as never, OWNER, P))?.startedByYou).toEqual({ count: 2, leastMinutes: 20 })
    expect((await attn.attentionSummary(state.db as never, '00000000-0000-4000-8000-0000000000bb', P))?.canSet).toBe(false)
  })
})

describe('the light gate (dispatch.ts in api, api-ext and api-loop)', () => {
  it('with the flag off it asks api-repo nothing', async () => {
    db({ budget: 30, held: 5, flag: 'off' })
    let asked = 0
    gate.setAttentionAsk(async () => (asked++, 'no'))
    try {
      expect(await gate.attentionWait(state.db as never, P, NEW)).toBeNull()
      expect(asked).toBe(0)
    } finally {
      gate.setAttentionAsk((b) => attn.gateAnswer(state.db as never, b), (b) => attn.gateAnswers(state.db as never, b))
    }
  })

  it('a call api-repo could not answer makes the fix wait, with the reason', async () => {
    db({ budget: 600, held: 1 })
    gate.setAttentionAsk(null)
    try {
      // No SUPABASE_URL in tests: the call cannot be made, so it fails closed.
      expect(await gate.attentionWait(state.db as never, P, NEW)).toMatch(/could not add up what it started for you/)
    } finally {
      gate.setAttentionAsk((b) => attn.gateAnswer(state.db as never, b), (b) => attn.gateAnswers(state.db as never, b))
    }
  })
})
