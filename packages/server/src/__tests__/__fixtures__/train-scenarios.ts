/**
 * Release trains and the queue's conflict step against a recording database and GitHub. What a scenario
 * returns is everything the outside sees: every write in order, every GitHub and agent call, and the tick's answer.
 * `trains-without-upkeep.json` holds these answers from before upkeep could ride (ADR 0161).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { runTrainTick } from '../../../supabase/functions/merge-queue/train.ts'
import { runMergeQueue } from '../../../supabase/functions/merge-queue/worker.ts'

type Row = Record<string, unknown>
type Check = { pending: number; failed: string[]; ran?: string[] }
const NOW = new Date('2026-10-24T06:00:00Z')

/** Filters eq and in, applies writes, and notes them. `broken` tables answer an error. */
function recordingDb(tables: Record<string, Row[]>, broken: Record<string, { code?: string; message: string; times?: number }> = {}) {
  const log: unknown[] = []
  /** Every table that was asked, in order; not part of the recorded answers. */
  const asked: string[] = []
  const fails = (table: string) => { const b = broken[table]; if (!b || b.times === 0) return false; if (b.times) b.times--; return true }
  let seq = 0
  const from = (table: string) => {
    tables[table] ??= []
    let rows = [...tables[table]!]
    let act: (() => Row[]) | null = null
    let lim = Infinity
    const b: Record<string, unknown> = {}
    for (const same of ['select', 'order', 'or', 'not', 'gte', 'lt', 'is', 'range', 'contains']) b[same] = () => b
    b.limit = (n: number) => ((lim = n), b)
    b.eq = (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), b)
    b.neq = (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] !== v)), b)
    b.in = (c: string, vs: unknown[]) => ((rows = rows.filter((r) => vs.includes(r[c]))), b)
    b.update = (p: Row) => ((act = () => (log.push([table, 'update', rows.map((r) => r.id), p]), rows.map((r) => Object.assign(r, p)))), b)
    const insert = (op: string) => (p: Row) => ((act = () => { const row = { id: `${table}-${++seq}`, created_at: NOW.toISOString(), ...p }; log.push([table, op, p]); tables[table]!.push(row); return [row] }), b)
    b.insert = insert('insert')
    b.upsert = insert('upsert')
    const done = () => (asked.push(table), !act && fails(table) ? { data: null, error: broken[table] } : { data: act ? act() : rows.slice(0, lim), error: null, count: rows.length })
    const one = () => { const r = done(); return Promise.resolve({ ...r, data: (r.data as Row[] | null)?.[0] ?? null }) }
    b.maybeSingle = one
    b.single = one
    b.then = (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(done).then(ok, no)
    return b
  }
  return { db: { from, rpc: () => Promise.resolve({ data: null, error: null }) } as unknown as SupabaseClient, tables, log, asked }
}

const row = (pr: number, over: Row = {}): Row => ({
  id: `q${pr}`, fix_attempt_id: `fa${pr}`, project_id: 'p1', repo: 'o/r', pr_number: pr, state: 'queued', queued_at: `2026-10-23T0${pr % 10}:00:00Z`,
  queued_by: 'u1', train_id: null, conflict_agents: 0, detail: null, head_sha: null, updated_at: null, claimed_until: null, cursor_agent_id: null, ...over,
})
const pull = (n: number, over: Row = {}): Row => ({ state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean', headSha: n === 900 ? 'th' : `h${n}`, headRef: `fix/${n}`, baseRef: 'main', title: `fix: thing ${n}`, ...over })

export interface Scenario {
  prs: number[]
  /** An active train that holds these PRs. */
  active?: number[]
  reruns?: number
  rows?: Record<number, Row>
  pulls?: Record<number, Row>
  checks?: (sha: string) => Check
  conflicts?: string[]
  max?: number
  /** PRs that are upkeep: the fix has the id of its run. */
  upkeep?: number[]
  held?: { wait: boolean; detail: string } | null
  tables?: Record<string, Row[]>
  /** Reads that fail: always, or only the first `times`. */
  broken?: Record<string, { code?: string; message: string; times?: number }>
  mode?: 'train' | 'each'
  whole?: boolean
  /** What the whole queue is given instead, e.g. a GitHub call that fails once. */
  deps?: Record<string, unknown>
}

export async function play(s: Scenario) {
  const rows = s.prs.map((n) => row(n, { ...(s.active?.includes(n) ? { state: 'waiting', train_id: 'tr1' } : {}), ...s.rows?.[n] }))
  const { db, tables, log, asked } = recordingDb({
    fix_merge_queue: rows.map((r) => ({ ...r })),
    fix_reviews: s.prs.map((n) => ({ fix_attempt_id: `fa${n}`, verdict: 'merge', head_sha: `h${n}`, status: 'completed', created_at: '2026-10-23T00:00:00Z' })),
    fix_attempts: s.prs.map((n) => ({ id: `fa${n}`, report_id: `rep${n}`, project_id: 'p1', agent: s.upkeep?.includes(n) ? 'upkeep' : 'cursor_cloud', pr_url: `https://github.com/o/r/pull/${n}`, pr_number: n, summary: `thing ${n}` })),
    reports: s.prs.map((n) => ({ id: `rep${n}`, severity: 'medium', source: 'widget' })),
    release_trains: s.active ? [{ id: 'tr1', project_id: 'p1', repo: 'o/r', branch: 'mushi/train/a', base_ref: 'main', pr_number: 900, head_sha: 'th', state: 'testing', attempt: 1, created_at: '2026-10-24T00:00:00Z', ci_reruns: s.reruns ?? 1, members: s.active.map((n) => ({ rowId: `q${n}`, fixAttemptId: `fa${n}`, prNumber: n, headSha: `h${n}` })) }] : [],
    project_settings: [{ project_id: 'p1', release_mode: s.mode ?? 'train' }],
    skill_runs: (s.upkeep ?? []).map((n) => ({ id: `fa${n}`, kind: 'upkeep', head_sha: `h${n}` })),
    ...structuredClone(s.tables),
  }, structuredClone(s.broken))
  const call = (name: string, answer: unknown) => (...a: unknown[]) => {
    log.push([name, ...a.filter((x) => typeof x === 'string' || typeof x === 'number' || (typeof x === 'object' && x !== null && ('title' in x || 'prompt' in x)))])
    return Promise.resolve(answer)
  }
  const common = {
    now: () => NOW,
    pull: (_t: string, _r: unknown, n: number) => Promise.resolve(pull(n, s.pulls?.[n])),
    checks: (_t: string, _r: unknown, sha: string) => Promise.resolve(s.checks?.(sha) ?? { pending: 0, failed: [], ran: ['test'] }),
    updateBranch: call('updateBranch', { ok: true, conflict: false }),
    ready: call('ready', { ok: true }),
    finalize: call('finalize', { justMerged: true, reportStatus: 'fixed' }),
    requeueReview: call('requeueReview', 'requeued'),
  }
  const train = {
    branchSha: () => Promise.resolve('base1'),
    createBranch: call('createBranch', true),
    mergeInto: (_t: string, _r: unknown, branch: string, head: string, message: string) => (log.push(['mergeInto', branch, head, message]), Promise.resolve(s.conflicts?.includes(head) ? { outcome: 'conflict' } : { outcome: 'merged', sha: `t-${head}` })),
    openPr: call('openPr', { number: 901 }),
    closePr: call('closePr', true),
    rerunFailed: call('rerunFailed', 1),
    deleteBranch: call('deleteBranch', undefined),
    mergeMethod: () => Promise.resolve('merge'),
    trainMerge: call('trainMerge', { ok: true, result: { merged: true, alreadyMerged: false, sha: 'msha' } }),
    upkeepHeld: call('upkeepHeld', s.held ?? null),
  }
  const answer = s.whole
    ? await runMergeQueue(db, {
        ...common, token: () => Promise.resolve('t'), behindBy: () => Promise.resolve(0), merge: call('merge', { ok: true, result: { merged: true } }),
        cursorKey: () => Promise.resolve({ ok: true, apiKey: 'ck', model: 'm1' }), createAgent: call('createAgent', { agentId: 'a1' }), agentDone: () => Promise.resolve({ done: false, result: null }),
        safety: () => Promise.resolve({ allowed: true, tripped: [] }), noAgent: () => Promise.resolve(false), train, ...s.deps,
      } as never)
    : await runTrainTick(db, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings: { intervalMinutes: 360, maxMembers: s.max ?? 15 } }, { ...common, ...train } as never)
  return { answer, log, tables, asked }
}

export const red = (sha: string): Check => (sha === 'th' ? { pending: 0, failed: ['unit'], ran: ['unit'] } : { pending: 0, failed: [], ran: ['unit'] })

export const WITHOUT_UPKEEP: Record<string, Scenario> = {
  'a train of three starts': { prs: [1, 2, 3] },
  'more are ready than fit': { prs: [3, 1, 2], max: 2 },
  'one conflicts with the others': { prs: [1, 2, 3], conflicts: ['h2'] },
  'one conflicts with main': { prs: [1, 2], pulls: { 2: { mergeable: false, mergeableState: 'dirty' } } },
  'one is a draft, one has red checks': { prs: [1, 2, 3], pulls: { 1: { draft: true } }, checks: (sha) => ({ pending: 0, failed: sha === 'h2' ? ['unit'] : [], ran: ['unit'] }) },
  'one failed alone before': { prs: [1, 2], tables: { release_trains: [{ id: 'old', repo: 'o/r', state: 'failed', pr_number: 800, detail: 'Members failed CI: unit.', created_at: '2026-10-23T22:00:00Z', members: [{ rowId: 'q1', headSha: 'h1' }] }] } },
  'a green train merges': { prs: [1, 2], active: [1, 2] },
  'a red train runs its checks again': { prs: [1, 2], active: [1, 2], reruns: 0, checks: red },
  'a red train of four is halved': { prs: [1, 2, 3, 4], active: [1, 2, 3, 4], checks: red },
  'a red train of one': { prs: [1], active: [1], checks: red },
  'main is red too': { prs: [1, 2], active: [1, 2], checks: () => ({ pending: 0, failed: ['unit'], ran: ['unit'] }) },
  'the queue starts a train': { prs: [1, 2], whole: true },
  'the queue sends a conflict to an agent': { prs: [1], rows: { 1: { state: 'resolving' } }, pulls: { 1: { mergeable: false, mergeableState: 'dirty' } }, whole: true },
  'one by one, a conflict': { prs: [1], pulls: { 1: { mergeable: false, mergeableState: 'dirty' } }, whole: true, mode: 'each' },
  'one by one, a merge': { prs: [1], whole: true, mode: 'each' },
}
