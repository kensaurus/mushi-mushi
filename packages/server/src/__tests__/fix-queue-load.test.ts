/**
 * FILE: fix-queue-load.test.ts
 * PURPOSE: An undecided fix never ages out of the Fixes queue (lead, 2026-12-05). loadFixQueue
 *          read only fix attempts from the 30-day window, so a bug whose fix failed (or whose PR
 *          was still open) 60 days ago dropped out of "Needs you" with nobody having decided.
 *          Now an unmerged attempt from before the window whose bug is still open is read too;
 *          a decided one (merged, fixed, dismissed) keeps the 30-day limit.
 */
import { describe, expect, it, vi } from 'vitest'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const routeState = vi.hoisted(() => ({ db: null as unknown, ids: [] as string[] }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => routeState.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u1')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ enumerateAccessibleProjectIds: async () => routeState.ids }))

const { loadFixQueue, loadFixQueues } = await import('../../supabase/functions/_shared/fix-queue-load.ts')

type Row = Record<string, unknown>

const ORG = '0a000000-0000-4000-8000-000000000001'
const P = '10000000-0000-4000-8000-000000000001'
const OLD_OPEN = '20000000-0000-4000-8000-000000000001'
const OLD_MERGED = '20000000-0000-4000-8000-000000000002'
const OLD_DISMISSED = '20000000-0000-4000-8000-000000000003'
const NOW = new Date('2026-12-05T04:00:00.000Z')
const DAYS_AGO_60 = '2026-10-06T10:00:00.000Z'

function tables(): Record<string, Row[]> {
  const attempt = (id: string, report_id: string, extra: Row = {}) => ({
    id,
    report_id,
    project_id: P,
    status: 'failed',
    summary: null,
    rationale: null,
    files_changed: null,
    lines_changed: null,
    pr_url: null,
    pr_number: null,
    pr_state: null,
    merged_at: null,
    shipped_at: null,
    merged_via_pr_number: null,
    check_run_conclusion: null,
    ci_infra: null,
    failure_category: 'tests',
    error: 'tests failed on the fix branch',
    created_at: DAYS_AGO_60,
    started_at: DAYS_AGO_60,
    live_at: null,
    updated_at: DAYS_AGO_60,
    ...extra,
  })
  const report = (id: string, status: string) => ({
    id,
    project_id: P,
    status,
    summary: `Bug ${id.slice(-1)}`,
    description: null,
    severity: 'high',
    diagnosed: true,
    processing_error: null,
    sentry_issue_url: null,
    component: null,
    created_at: DAYS_AGO_60,
  })
  return {
    fix_attempts: [
      attempt('30000000-0000-4000-8000-000000000001', OLD_OPEN),
      attempt('30000000-0000-4000-8000-000000000002', OLD_MERGED, {
        status: 'completed',
        failure_category: null,
        error: null,
        pr_url: 'https://example.test/pr/12',
        pr_number: 12,
        pr_state: 'merged',
        merged_at: '2026-10-07T10:00:00.000Z',
      }),
      attempt('30000000-0000-4000-8000-000000000003', OLD_DISMISSED),
    ],
    reports: [report(OLD_OPEN, 'classified'), report(OLD_MERGED, 'fixed'), report(OLD_DISMISSED, 'dismissed')],
    projects: [{ id: P, organization_id: ORG }],
    organization_members: [],
    byok_keys: [],
    fix_reviews: [],
  }
}

/** A PostgREST stand-in that applies the filters the loaders use, embedded reports!inner included. */
function fakeDb(t: Record<string, Row[]>) {
  const builder = (table: string) => {
    let rows = [...(t[table] ?? [])]
    const embedReports = { on: false }
    const field = (r: Row, col: string) => (col.startsWith('reports.') ? (t.reports ?? []).find((x) => x.id === r.report_id)?.[col.slice(8)] : r[col])
    const b: Record<string, unknown> = {
      select: (cols: string) => {
        embedReports.on = /reports!inner/.test(cols)
        return b
      },
      in: (col: string, values: unknown[]) => ((rows = rows.filter((r) => values.includes(r[col]))), b),
      eq: (col: string, v: unknown) => ((rows = rows.filter((r) => r[col] === v)), b),
      neq: (col: string, v: unknown) => ((rows = rows.filter((r) => r[col] !== v)), b),
      gte: (col: string, v: string) => ((rows = rows.filter((r) => String(r[col]) >= v)), b),
      lt: (col: string, v: string) => ((rows = rows.filter((r) => String(r[col]) < v)), b),
      // Only the loaders' own filters: an attempt started or shipped in the window; or a diagnosis that stopped, or a serious report from a person (or from nobody stored).
      or: (f: string) => {
        const [, since] = /^created_at\.gte\.([^,]+),shipped_at\.gte\.\1$/.exec(f) ?? []
        if (since) {
          rows = rows.filter((r) => String(r.created_at) >= since || (r.shipped_at != null && String(r.shipped_at) >= since))
          return b
        }
        const list = (col: string) => new RegExp(`${col}\\.in\\.\\(([^)]*)\\)`).exec(f)![1]!.split(',')
        const [severities, kinds] = [list('severity'), list('reporter_kind')]
        rows = rows.filter((r) => r.processing_error != null || (severities.includes(String(r.severity)) && (r.reporter_kind == null || kinds.includes(String(r.reporter_kind)))))
        return b
      },
      is: (col: string, v: null) => ((rows = rows.filter((r) => (r[col] ?? null) === v)), b),
      not: (col: string, op: string, v: unknown) => {
        if (op === 'is') rows = rows.filter((r) => (r[col] ?? null) !== v)
        if (op === 'in') {
          const list = String(v).replace(/^\(|\)$/g, '').split(',')
          rows = rows.filter((r) => !list.includes(String(field(r, col))))
        }
        return b
      },
      order: () => b,
      limit: () => b,
      range: (from: number, to: number) => ((rows = rows.slice(from, to + 1)), b),
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => {
        // An inner embed drops rows whose report is missing, as PostgREST does.
        const data = embedReports.on ? rows.filter((r) => (t.reports ?? []).some((x) => x.id === r.report_id)) : rows
        return Promise.resolve({ data, error: null }).then(ok, fail)
      },
    }
    return b
  }
  return { from: builder } as never
}

describe('loadFixQueue: undecided fixes never age out', () => {
  it('a 60-day-old fix that failed on a still-open bug is in Needs you', async () => {
    const q = await loadFixQueue(fakeDb(tables()), P, { now: NOW })
    expect(q.needs_you.map((r) => r.report_id)).toEqual([OLD_OPEN])
    expect(q.counts.needs_you).toBe(1)
  })

  it('a 60-day-old merged fix, or a dismissed bug, is not in the queue at all', async () => {
    const q = await loadFixQueue(fakeDb(tables()), P, { now: NOW })
    const all = [...q.needs_you, ...q.working, ...q.done].map((r) => r.report_id)
    expect(all).not.toContain(OLD_MERGED)
    expect(all).not.toContain(OLD_DISMISSED)
  })

  // Fixes said 43 fixed bugs where 52 had shipped (2026-12-28): the others were started before the window.
  it('a fix started 60 days ago that shipped in a batch last week is Done, in the list and in the count', async () => {
    const t = tables()
    t.fix_attempts = t.fix_attempts.map((a) => (a.report_id === OLD_MERGED ? { ...a, pr_state: 'closed', merged_at: null, shipped_at: '2026-11-28T10:00:00.000Z', merged_via_pr_number: 90 } : a))
    const q = await loadFixQueue(fakeDb(t), P, { now: NOW })
    expect(q.done.map((r) => r.report_id)).toEqual([OLD_MERGED])
    expect((await loadFixQueue(fakeDb(t), P, { now: NOW, countsOnly: true })).counts.done).toBe(1)
  })

  it('the sidebar badge and Home count it too (counts only)', async () => {
    const q = await loadFixQueue(fakeDb(tables()), P, { now: NOW, countsOnly: true })
    expect(q.counts.needs_you).toBe(1)
  })
})

// 2027-01-01: Fixes named a bug by its summary, Bugs by its title.
describe('loadFixQueue: a bug keeps the name it has on Bugs', () => {
  it('reads the title with the summary, and shows the title', async () => {
    const t = tables()
    t.reports = t.reports.map((r) => ({ ...r, title: 'The cart forgets a voucher' }))
    const db = fakeDb(t) as { from: (table: string) => { select: (cols: string) => unknown } }
    const asked: string[] = []
    const q = await loadFixQueue({ from: (table: string) => {
      const b = db.from(table)
      const select = b.select
      b.select = (cols: string) => (asked.push(`${table}: ${cols}`), select(cols))
      return b
    } } as never, P, { now: NOW })
    expect(q.needs_you[0]).toMatchObject({ title: 'The cart forgets a voucher', title_by_ai: true })
    const named = asked.filter((s) => s.startsWith('reports:') && /\bsummary\b/.test(s))
    expect(named.length).toBeGreaterThan(0)
    for (const s of named) expect(s).toMatch(/\btitle\b/)
  })
})

// Home waited for the older undecided fixes to load on their own after the window's (2026-12-26).
describe('loadFixQueue: older undecided fixes load with the window', () => {
  const reads = async (withOlder: boolean) => {
    const t = tables()
    const recent = { ...t.fix_attempts[0]!, id: '30000000-0000-4000-8000-000000000009', report_id: '20000000-0000-4000-8000-000000000009', created_at: '2026-12-01T10:00:00.000Z', started_at: '2026-12-01T10:00:00.000Z' }
    t.reports = [...t.reports, { ...t.reports[0]!, id: recent.report_id, created_at: recent.created_at }]
    t.fix_attempts = withOlder ? [...t.fix_attempts, recent] : [recent]
    const db = fakeDb(t) as { from: (table: string) => unknown }
    const asked: string[] = []
    const q = await loadFixQueue({ from: (table: string) => (asked.push(table), db.from(table)) } as never, P, { now: NOW })
    return { asked: asked.sort(), needsYou: q.needs_you.map((r) => r.report_id).sort() }
  }

  it('costs no more requests than the window alone, and lists both', async () => {
    const [both, windowOnly] = [await reads(true), await reads(false)]
    expect(windowOnly.needsYou).toEqual(['20000000-0000-4000-8000-000000000009'])
    expect(both.needsYou).toEqual([OLD_OPEN, '20000000-0000-4000-8000-000000000009'])
    expect(both.asked).toEqual(windowOnly.asked)
  })
})

// Review r7 (lead, on the owner's delegation): "from a person" reads the stored reporter_kind; the
// source rules decide only when nothing is stored (rows from before 20261207140000).
describe('loadFixQueue: from_person reads who wrote the report', () => {
  const fromPerson = async (over: Row) => {
    const t = tables()
    t.reports = t.reports.map((r) => (r.id === OLD_OPEN ? { ...r, source: 'widget', ...over } : r))
    const q = await loadFixQueue(fakeDb(t), P, { now: NOW })
    expect(q.needs_you.map((r) => r.report_id)).toEqual([OLD_OPEN])
    return q.needs_you[0]!.from_person
  }

  it("an AI agent's own account through the widget is not a person's report", async () => {
    expect(await fromPerson({ reporter_kind: 'agent' })).toBe(false)
  })

  it("the team's own report is still a person's", async () => {
    expect(await fromPerson({ reporter_kind: 'operator' })).toBe(true)
    expect(await fromPerson({ reporter_kind: 'end_user' })).toBe(true)
  })

  it('a machine kind wins over a widget source', async () => {
    expect(await fromPerson({ reporter_kind: 'machine' })).toBe(false)
  })

  it('nothing stored: the source rules decide', async () => {
    expect(await fromPerson({ reporter_kind: null })).toBe(true)
    expect(await fromPerson({ reporter_kind: null, source: 'ux_scorecard' })).toBe(false)
  })
})

// Lead agent on the owner's behalf, 2026-12-24: a serious bug with a diagnosis needs you before anybody asked for a fix.
describe('loadFixQueue: a serious bug from a person', () => {
  const BUG = '60000000-0000-4000-8000-000000000001'
  const load = async (over: Row, countsOnly = false) => {
    const t = tables()
    const bug = { ...t.reports[0]!, id: BUG, status: 'classified', severity: 'high', source: 'widget', reporter_kind: 'end_user', stage1_category: 'bug', stage2_category: 'bug', stage2_confidence: 0.9, created_at: '2026-12-01T10:00:00.000Z', ...over }
    return loadFixQueue(fakeDb({ ...t, reports: [...t.reports, bug] }), P, { now: NOW, countsOnly })
  }
  const listed = async (over: Row) => {
    const rows = await load(over)
    const here = rows.needs_you.some((r) => r.report_id === BUG)
    // The badge and Home count what the list shows.
    expect((await load(over, true)).counts.needs_you).toBe(rows.counts.needs_you)
    return here
  }

  it('is in Needs you, critical and high, in the list and in the count', async () => {
    expect(await listed({})).toBe(true)
    expect(await listed({ severity: 'critical', reporter_kind: 'operator' })).toBe(true)
  })

  it('stays on Bugs when it is less severe, a machine or an agent filed it, or its cause is not known', async () => {
    expect(await listed({ severity: 'medium' })).toBe(false)
    expect(await listed({ reporter_kind: 'machine' })).toBe(false)
    expect(await listed({ reporter_kind: 'agent' })).toBe(false)
    expect(await listed({ stage2_category: null, stage2_confidence: null })).toBe(false)
  })

  it('leaves once somebody decided', async () => {
    expect(await listed({ status: 'dismissed' })).toBe(false)
    expect(await listed({ status: 'fixed' })).toBe(false)
  })
})

// Fixes said "Nothing needs you" beside two bugs whose fixes were closed and that nothing would try again (2027-01-01).
describe('loadFixQueue: a bug Mushi stopped trying on', () => {
  const BUG = '70000000-0000-4000-8000-000000000001'
  const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString()
  const closed = (n: number, days: number, over: Row = {}) => ({
    ...tables().fix_attempts[0]!, id: `71000000-0000-4000-8000-00000000000${n}`, report_id: BUG, status: 'completed', failure_category: null, error: null,
    pr_url: `https://example.test/pr/${n}`, pr_number: n, pr_state: 'closed', created_at: at(days), started_at: at(days), updated_at: at(days), ...over,
  })
  const load = async (attempts: Row[], over: Row = {}, queue: Row[] = []) => {
    const t = tables()
    const bug = { ...t.reports[0]!, id: BUG, status: 'classified', severity: 'medium', source: 'api', reporter_kind: 'agent', stage1_category: 'bug', stage2_category: 'bug', stage2_confidence: 0.9, created_at: at(20), ...over }
    const asked: string[] = []
    const db = fakeDb({ ...t, reports: [bug], fix_attempts: attempts, work_queue: queue }) as { from: (table: string) => unknown }
    const read = { from: (table: string) => (asked.push(table), db.from(table)) } as never
    const q = await loadFixQueue(read, P, { now: NOW })
    const badge = await loadFixQueue(read, P, { now: NOW, countsOnly: true })
    // The badge and Home count what the list shows.
    expect(badge.counts).toEqual(q.counts)
    return { row: q.needs_you[0], asked }
  }

  it('is in Needs you once its two tries are closed, or three days after one, whoever reported it', async () => {
    expect((await load([closed(1, 9), closed(2, 1)])).row).toMatchObject({ report_id: BUG, stopped_trying: true, bug_state: { state: 'diagnosed', close_offered: true } })
    expect((await load([closed(1, 4)])).row?.report_id).toBe(BUG)
  })

  it('stays out while a retry may still come, waits in a worker queue, or its fix shipped in another pull request', async () => {
    expect((await load([closed(1, 1)])).row).toBeUndefined()
    expect((await load([closed(1, 9), closed(2, 8)], {}, [{ report_id: BUG }])).row).toBeUndefined()
    expect((await load([closed(1, 9, { shipped_at: at(8), merged_via_pr_number: 90 }), closed(2, 7)])).row).toBeUndefined()
  })

  it('a bug nobody has tried stays on Bugs, and so does a machine guess; neither asks for the queue', async () => {
    const untried = await load([])
    expect(untried.row).toBeUndefined()
    const guess = await load([closed(1, 9), closed(2, 8)], { lane: 'signal' })
    expect(guess.row).toBeUndefined()
    expect([...untried.asked, ...guess.asked]).not.toContain('work_queue')
  })
})

describe('loadFixQueue: one row per combined pull request', () => {
  const LEAD = '40000000-0000-4000-8000-000000000001'
  const M1 = '40000000-0000-4000-8000-000000000002'
  const M2 = '40000000-0000-4000-8000-000000000003'
  const RECENT = '2026-12-01T10:00:00.000Z'

  function combinedTables(): Record<string, Row[]> {
    const t = tables()
    const base = t.fix_attempts[0]!
    const attempt = (n: number, report_id: string, combined_into: string | null) => ({
      ...base,
      id: `50000000-0000-4000-8000-00000000000${n}`,
      report_id,
      combined_into,
      created_at: RECENT,
      started_at: RECENT,
      updated_at: RECENT,
    })
    const leadAttempt = '50000000-0000-4000-8000-000000000001'
    const report = (id: string, source: string) => ({ ...t.reports[0]!, id, source, created_at: RECENT })
    return {
      ...t,
      fix_attempts: [attempt(1, LEAD, null), attempt(2, M1, leadAttempt), attempt(3, M2, leadAttempt)],
      reports: [report(LEAD, 'ux_scorecard'), report(M1, 'ux_scorecard'), report(M2, 'widget')],
    }
  }

  it('the three reports of one PR are one row, and the badge counts it once', async () => {
    const q = await loadFixQueue(fakeDb(combinedTables()), P, { now: NOW })
    expect(q.needs_you).toHaveLength(1)
    expect(q.needs_you[0]!.combined?.line).toBe('3 fixes in this PR')
    expect(q.needs_you[0]!.from_person).toBe(true)
    const badge = await loadFixQueue(fakeDb(combinedTables()), P, { now: NOW, countsOnly: true })
    expect(badge.counts.needs_you).toBe(1)
  })
})

// r9 (lead): the app switcher shows each app's Needs-you count, from one batch with the sidebar's rule.
describe('loadFixQueues and GET /v1/admin/needs-you/counts', () => {
  const Q = '10000000-0000-4000-8000-000000000002'
  const twoApps = () => {
    const t = tables()
    const moved = (r: Row) => ({ ...r, id: String(r.id).replace(/^2/, '4'), project_id: Q })
    const movedAttempt = (a: Row) => ({ ...a, id: String(a.id).replace(/^3/, '5'), report_id: String(a.report_id).replace(/^2/, '4'), project_id: Q })
    // App Q: the same open, failed fix twice over, so its count differs from P's.
    const extra = { ...t.reports[0]!, id: '40000000-0000-4000-8000-000000000009', project_id: Q }
    const extraAttempt = { ...t.fix_attempts[0]!, id: '50000000-0000-4000-8000-000000000009', report_id: extra.id, project_id: Q }
    return {
      ...t,
      reports: [...t.reports, ...t.reports.map(moved), extra],
      fix_attempts: [...t.fix_attempts, ...t.fix_attempts.map(movedAttempt), extraAttempt],
      projects: [...t.projects, { id: Q, organization_id: ORG }],
    }
  }

  it("each app's count from the batch equals its own queue's (what the sidebar and nav-meta read)", async () => {
    const db = fakeDb(twoApps())
    const batch = await loadFixQueues(db, [P, Q], { now: NOW, countsOnly: true })
    const p = await loadFixQueue(db, P, { now: NOW, countsOnly: true })
    const q = await loadFixQueue(db, Q, { now: NOW, countsOnly: true })
    expect(batch.get(P)!.counts.needs_you).toBe(p.counts.needs_you)
    expect(batch.get(Q)!.counts.needs_you).toBe(q.counts.needs_you)
    expect([p.counts.needs_you, q.counts.needs_you]).toEqual([1, 2])
  })

  it('the list says when a read inside the loader failed, though the loader goes on without its rows', async () => {
    const { Hono } = await import('hono')
    const { registerNeedsYouCountsRoutes } = await import('../../supabase/functions/api/routes/needs-you-counts.ts')
    const app = new Hono()
    registerNeedsYouCountsRoutes(app as never)
    routeState.ids = [P, Q]
    const list = async () => (await (await app.request('/v1/admin/needs-you')).json()) as { ok: boolean; data: { needs_you: Array<{ project_id: string }>; look_only: Array<{ project_id: string }>; incomplete: boolean } }
    // P is this person's own; in Q they can only read.
    const t = twoApps()
    routeState.db = fakeDb({ ...t, projects: t.projects.map((p) => (p.id === P ? { ...p, owner_id: 'u1' } : p)) })
    const whole = await list()
    expect(whole.data.incomplete).toBe(false)
    expect(whole.data.needs_you.map((r) => r.project_id)).toEqual([P])
    expect(whole.data.look_only.map((r) => r.project_id)).toEqual([Q, Q])
    const good = fakeDb(twoApps()) as { from: (t: string) => unknown }
    const broken = (): unknown => new Proxy({}, { get: (_, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok) : broken) })
    routeState.db = { from: (t: string) => (t === 'reports' ? broken() : good.from(t)) } as never
    const cut = await list()
    expect(cut.ok).toBe(true)
    expect(cut.data.incomplete).toBe(true)
  })

  it('the route returns every accessible app with its count', async () => {
    const { Hono } = await import('hono')
    const { registerNeedsYouCountsRoutes } = await import('../../supabase/functions/api/routes/needs-you-counts.ts')
    const app = new Hono()
    registerNeedsYouCountsRoutes(app as never)
    // P is this person's own; in Q they can only read.
    const t = twoApps()
    routeState.db = fakeDb({ ...t, projects: t.projects.map((p) => (p.id === P ? { ...p, owner_id: 'u1' } : p)) })
    routeState.ids = [P, Q]
    const res = await app.request('/v1/admin/needs-you/counts')
    const body = (await res.json()) as { data: { counts: Record<string, number>; read_only: string[] } }
    expect(res.status).toBe(200)
    // NOW is fixed in the loader tests; the route uses the real clock, so compare with the loader at that clock.
    const p = await loadFixQueue(fakeDb(twoApps()), P, { countsOnly: true })
    const q = await loadFixQueue(fakeDb(twoApps()), Q, { countsOnly: true })
    expect(body.data.counts).toEqual({ [P]: p.counts.needs_you, [Q]: q.counts.needs_you })
    expect(body.data.read_only).toEqual([Q])
  })
})

// MB-007: a pull request someone asked to change is being worked on, not waiting for a review.
describe('loadFixQueue: a person asked for changes', () => {
  const LEAD = '30000000-0000-4000-8000-000000000001'
  const load = (ask: Row | null, opts: { countsOnly?: boolean; member?: boolean; reviews?: Row[] } = {}) => {
    const t = tables()
    const open = { status: 'completed', failure_category: null, error: null, pr_url: 'https://github.com/o/r/pull/7', pr_number: 7, pr_state: 'open' }
    t.fix_attempts = [{ ...t.fix_attempts[0]!, ...open, ...(opts.member ? { id: '30000000-0000-4000-8000-00000000000a', combined_into: LEAD } : {}) }]
    t.fix_change_requests = ask ? [{ fix_attempt_id: LEAD, runner: 'cursor_cloud', model: 'grok-4.7', reason: null, created_at: new Date().toISOString(), ...ask }] : []
    t.fix_reviews = opts.reviews ?? []
    return loadFixQueue(fakeDb(t), P, { now: NOW, countsOnly: opts.countsOnly })
  }
  it('moves it to Working on it while an agent makes them, in the counts too', async () => {
    expect((await load(null)).counts).toMatchObject({ needs_you: 1, working: 0 })
    for (const opts of [{}, { countsOnly: true }, { member: true }]) {
      expect((await load({ status: 'running' }, opts)).counts, JSON.stringify(opts)).toMatchObject({ needs_you: 0, working: 1 })
    }
  })
  it('needs you with the reason when they were not made', async () => {
    const q = await load({ status: 'needs_person', reason: 'The agent failed twice. The pull request is still open.' })
    expect(q.needs_you[0]!.bug_state).toMatchObject({ state: 'needs_you', action: { kind: 'review_pr', url: 'https://github.com/o/r/pull/7' } })
    expect(q.needs_you[0]!.bug_state.line).toContain('The agent failed twice. The pull request is still open.')
  })
  it('is ready to review when someone pushed after the failed ask, unless the review of that commit blocks it', async () => {
    const ask = { status: 'needs_person', reason: 'It failed.', head_sha_before: 'h1', head_sha_after: null, finished_at: '2026-12-07T10:00:00Z' }
    const review = (verdict: string | null) => [{ fix_attempt_id: LEAD, head_sha: 'h2', created_at: '2026-12-07T10:30:00Z', verdict }]
    expect((await load(ask, { reviews: review(null) })).needs_you[0]!.bug_state).toMatchObject({ state: 'ready_to_review', line: 'Someone pushed a change after this. Ready to review?' })
    expect((await load(ask, { reviews: review('hold') })).needs_you[0]!.bug_state.line).toContain('The review says not to merge')
  })
  it('is ready to review again once they are made', async () => {
    expect((await load({ status: 'completed' })).needs_you[0]!.bug_state.state).toBe('ready_to_review')
  })
})

// Owner walk 2026-12-09 (F8): a "not actionable" report whose Sentry issue was archived and has not
// been seen since stays for a person (ADR 0076, 0082), but its row says so and leads with the close.
describe('loadFixQueue: a verdict row whose Sentry issue went quiet', () => {
  const withVerdict = (links: Row[]) => {
    const t = tables()
    t.fix_attempts[0] = { ...t.fix_attempts[0]!, failure_category: 'not_actionable', error: 'Mushi verdict: not_actionable Nothing in the code ties to it.' }
    t.report_external_issues = links
    return t
  }

  it('marks it archived in Sentry and keeps it in Needs you', async () => {
    const q = await loadFixQueue(fakeDb(withVerdict([{ report_id: OLD_OPEN, system: 'sentry', archived_at: '2026-12-04T10:25:57.000Z', resolved_at: null, last_seen_at: '2026-12-04T09:01:43.000Z' }])), P, { now: NOW })
    const row = q.needs_you.find((r) => r.report_id === OLD_OPEN)!
    expect(row.bug_state.agent_verdict).toBe('not_actionable')
    expect(row.bug_state.sentry_quiet).toEqual({ state: 'archived', since: '2026-12-04T10:25:57.000Z' })
    expect(q.counts.needs_you).toBe(1)
  })

  it('seen again after the archive: no mark, the agent\'s question stays', async () => {
    const q = await loadFixQueue(fakeDb(withVerdict([{ report_id: OLD_OPEN, system: 'sentry', archived_at: '2026-12-04T10:25:57.000Z', resolved_at: null, last_seen_at: '2026-12-05T01:00:00.000Z' }])), P, { now: NOW })
    expect(q.needs_you.find((r) => r.report_id === OLD_OPEN)!.bug_state.sentry_quiet).toBeUndefined()
  })
})
