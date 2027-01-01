/**
 * Runs migration 20261202230000 (ADR 0092, automatic safety stops) on PGlite.
 *
 * The rules live in SQL so every path that starts or merges work reads the
 * same answer, and the insert triggers hold even for a path that forgets to
 * ask. Each case seeds the real column shapes it reads.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261202230000_automatic_safety_stops.sql'),
  'utf8',
)

// A merge counts once (2026-12-09): the live body, applied over the first one.
const MERGES_ONCE = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261216100000_safety_stop_counts_merges.sql'),
  'utf8',
)

// A lane's run counts once (2027-01-01): the newest body.
const RUNS_ONCE = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20270101093000_lane_stop_counts_runs.sql'),
  'utf8',
)

const P1 = '10000000-0000-4000-8000-000000000001'
const P2 = '10000000-0000-4000-8000-000000000002'
const LANE_A = '30000000-0000-4000-8000-00000000000a'
const LANE_B = '30000000-0000-4000-8000-00000000000b'
const OWNER = '40000000-0000-4000-8000-000000000001'

let db: PGlite

const STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create table public.projects (id uuid primary key, name text);
  create table public.project_settings (project_id uuid primary key references public.projects(id), monthly_llm_budget_usd numeric);
  create table public.audit_logs (
    id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id),
    actor_id uuid not null, actor_email text, actor_type text not null, action text not null,
    resource_type text not null, resource_id text, metadata jsonb, ip_address text, user_agent text,
    created_at timestamptz not null default now());
  create table public.fix_attempts (id uuid primary key default gen_random_uuid(), project_id uuid, merged_at timestamptz);
  create table public.fix_regressions (id uuid primary key default gen_random_uuid(), fix_attempt_id uuid, project_id uuid,
    signal text, merge_sha text, created_at timestamptz not null default now());
  create table public.llm_invocations (id uuid primary key default gen_random_uuid(), project_id uuid, function_name text,
    cost_usd numeric, created_at timestamptz not null default now());
  create table public.fix_dispatch_jobs (id uuid primary key default gen_random_uuid(), project_id uuid not null, report_id uuid,
    status text, created_at timestamptz not null default now());
  create table public.work_lanes (id uuid primary key, project_id uuid, name text);
  create table public.work_claims (id uuid primary key default gen_random_uuid(), lane_id uuid, project_id uuid, kind text,
    status text default 'done', outcome text, claimed_at timestamptz not null default now(), finished_at timestamptz, combined_into uuid);
  create table public.fix_reviews (id uuid primary key default gen_random_uuid(), project_id uuid, status text, verdict text,
    completed_at timestamptz);
`

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows
}

async function err(sql: string, params: unknown[] = []): Promise<string> {
  try {
    await db.query(sql, params)
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
  return ''
}

async function check(project: string, action: string, lane: string | null = null) {
  // safety_check evaluates at now(); the cases seed rows relative to now() for that reason.
  const [row] = await q<{ v: { allowed: boolean; code?: string; reason?: string; tripped: Array<{ scope: string; cause: string }> } }>(
    `select public.safety_check($1::uuid, $2, $3::uuid) as v`,
    [project, action, lane],
  )
  return row.v
}

async function gate(project: string, action: string, lane: string | null = null) {
  const [row] = await q<{ v: { allowed: boolean; code?: string; reason?: string } }>(
    `select public.safety_gate($1::uuid, $2, $3::uuid) as v`,
    [project, action, lane],
  )
  return row.v
}

async function regressions(project: string, n: number, ago = '1 hour') {
  for (let i = 0; i < n; i++) {
    await q(`insert into public.fix_regressions (fix_attempt_id, project_id, signal, created_at)
             values (gen_random_uuid(), $1, 'ci_failed_on_merge', now() - $2::interval)`, [project, ago])
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(STUB)
  await db.exec(`insert into public.projects values ('${P1}', 'one'), ('${P2}', 'two');
                 insert into public.project_settings (project_id) values ('${P1}'), ('${P2}');`)
  await db.exec(MIGRATION)
  await db.exec(MERGES_ONCE)
  await db.exec(RUNS_ONCE)
})

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  await db.exec(`
    truncate public.safety_events, public.automation_switches, public.fix_regressions, public.llm_invocations,
             public.fix_dispatch_jobs, public.work_claims, public.work_lanes, public.audit_logs, public.fix_reviews,
             public.fix_attempts, public.agent_behaviour_daily;
    delete from public.safety_stops;
    update public.project_settings set safety_regressions_max = 5, safety_window_hours = 24, safety_failure_streak = 8,
      safety_spend_multiplier = 3, safety_spend_floor_usd = 5, safety_spend_ceiling_usd = 25;
  `)
})

describe('regression and revert stop', () => {
  it('trips at 5 regressed fixes in 24 h, not at 4, and old ones never count', async () => {
    await regressions(P1, 30, '3 days') // history from an old incident: outside the window
    await regressions(P1, 4)
    expect((await check(P1, 'dispatch')).allowed).toBe(true)
    await regressions(P1, 1)
    const v = await check(P1, 'dispatch')
    expect(v.allowed).toBe(false)
    expect(v.code).toBe('SAFETY_STOP')
    expect(v.tripped).toEqual([expect.objectContaining({ scope: 'project', cause: 'regressions' })])
    expect(v.reason).toContain('5 merges of fixes broke something in the last 24 hours')
    expect(v.reason).toContain('reset it in Health > Safety stops')
    // The second call reports the open stop but trips nothing new.
    expect((await check(P1, 'dispatch')).tripped).toEqual([])
    // The other app is untouched.
    expect((await check(P2, 'dispatch')).allowed).toBe(true)
  })

  it('counts a merge once: five fixes shipped in one combined PR are one bad merge, not five', async () => {
    // glot.it 2026-12-07: PR #1710 carried five fixes; its merge raised five regression rows.
    for (let i = 0; i < 5; i++) {
      await q(`insert into public.fix_regressions (fix_attempt_id, project_id, signal, merge_sha, created_at)
               values (gen_random_uuid(), $1, 'report_reopened', '592404d5b', now() - interval '1 hour')`, [P1])
    }
    expect((await check(P1, 'dispatch')).allowed).toBe(true)
    // Four more distinct bad merges make five: then it trips.
    for (let i = 0; i < 4; i++) {
      await q(`insert into public.fix_regressions (fix_attempt_id, project_id, signal, merge_sha, created_at)
               values (gen_random_uuid(), $1, 'ci_failed_on_merge', $2, now() - interval '1 hour')`, [P1, `sha${i}`])
    }
    const v = await check(P1, 'dispatch')
    expect(v.allowed).toBe(false)
    expect(v.reason).toContain('5 merges of fixes broke something')
    expect(v.reason).toContain('Mushi Mushi paused')
  })

  it('pauses fixes, lanes and automatic merges, never a person\'s merge or AI calls', async () => {
    await regressions(P1, 5)
    await check(P1, 'fix')
    for (const action of ['dispatch', 'fix', 'lane', 'merge_auto']) {
      expect((await gate(P1, action, action === 'lane' ? LANE_A : null)).allowed).toBe(false)
    }
    expect((await gate(P1, 'merge')).allowed).toBe(true)
    expect((await gate(P1, 'llm')).allowed).toBe(true)
  })

  it('writes an audit row and an event when it trips', async () => {
    await regressions(P1, 5)
    await check(P1, 'dispatch')
    const audit = await q<{ action: string; actor_type: string; actor_id: string }>(`select action, actor_type, actor_id from public.audit_logs`)
    expect(audit).toEqual([{ action: 'safety_stop.tripped', actor_type: 'system', actor_id: '00000000-0000-0000-0000-000000000000' }])
    expect(await q(`select kind from public.safety_events`)).toEqual([{ kind: 'stop_tripped' }])
  })

  it('resets only with a person and a reason, and the same events never re-trip it', async () => {
    await regressions(P1, 5)
    await check(P1, 'dispatch')
    const [{ id }] = await q<{ id: string }>(`select id from public.safety_stops where reset_at is null`)
    expect(await err(`select public.safety_reset($1, null, 'reviewed it')`, [id])).toContain('a person must reset')
    expect(await err(`select public.safety_reset($1, $2, 'ok')`, [id, OWNER])).toContain('say why')
    await q(`select public.safety_reset($1, $2, 'CI was flaky; fixed the runner')`, [id, OWNER])
    expect(await err(`select public.safety_reset($1, $2, 'again please')`, [id, OWNER])).toContain('no open safety stop')
    const v = await check(P1, 'dispatch')
    expect(v.allowed).toBe(true)
    expect(v.tripped).toEqual([])
    // The reset's audit row is written by the API first (requireAudit, ADR 0090);
    // the SQL records who reset it as an event and adds no second audit row.
    const audit = await q<{ action: string }>(`select action from public.audit_logs`)
    expect(audit.map((a) => a.action)).toEqual(['safety_stop.tripped'])
    expect(await q(`select actor_id, reason from public.safety_events where kind = 'stop_reset'`)).toEqual([{ actor_id: OWNER, reason: 'CI was flaky; fixed the runner' }])
  })

  it('a regression threshold outside 2..100 is refused', async () => {
    expect(await err(`update public.project_settings set safety_regressions_max = 1 where project_id = $1`, [P1])).toContain('project_settings_safety_bounds')
    expect(await err(`update public.project_settings set safety_window_hours = 1000 where project_id = $1`, [P1])).toContain('project_settings_safety_bounds')
  })
})

describe('spend stop', () => {
  async function spend(project: string, usd: number, ago: string) {
    await q(`insert into public.llm_invocations (project_id, function_name, cost_usd, created_at) values ($1, 'api', $2, now() - $3::interval)`, [project, usd, ago])
  }

  it('a spike under the $5 floor does not trip, one over 3x the average and the floor does', async () => {
    // Seven days of $0.70, inside the baseline (the 7 days before the 24 h window).
    for (let d = 1; d <= 7; d++) await spend(P1, 0.7, `${d} days 12 hours`)
    await spend(P1, 4, '2 hours')
    expect((await check(P1, 'dispatch')).allowed).toBe(true)
    await spend(P1, 2, '1 hour')
    const v = await check(P1, 'dispatch')
    expect(v.tripped).toEqual([expect.objectContaining({ cause: 'spend_spike' })])
    expect(v.reason).toContain('spent $6.00 on AI in the last 24 hours, more than 3 times its usual $0.70')
  })

  it('the ceiling trips even when the average is high', async () => {
    for (let d = 1; d <= 7; d++) await spend(P1, 20, `${d} days 12 hours`)
    await spend(P1, 26, '1 hour')
    const v = await check(P1, 'dispatch')
    expect(v.tripped).toEqual([expect.objectContaining({ cause: 'spend_ceiling' })])
    expect(v.reason).toContain('over its $25.00 safety ceiling')
  })
})

describe('failure streaks', () => {
  it('8 failed cloud jobs in a row pause cloud fixes, not local lanes', async () => {
    await q(`insert into public.fix_dispatch_jobs (project_id, status, created_at) values ($1, 'completed', now() - interval '3 hours')`, [P1])
    for (let i = 0; i < 7; i++) await q(`insert into public.fix_dispatch_jobs (project_id, status, created_at) values ($1, 'failed', now() - interval '2 hours' + $2::interval)`, [P1, `${i} minutes`])
    expect((await check(P1, 'fix')).allowed).toBe(true)
    await q(`insert into public.fix_dispatch_jobs (project_id, status, created_at) values ($1, 'failed', now() - interval '1 hour')`, [P1])
    // That insert was allowed: the stop is not open until something evaluates.
    const v = await check(P1, 'fix')
    expect(v.tripped).toEqual([expect.objectContaining({ scope: 'cloud', cause: 'failure_streak' })])
    expect(v.reason).toContain('Cloud fixes failed 8 times in a row')
    expect((await gate(P1, 'dispatch')).allowed).toBe(false)
    expect((await gate(P1, 'lane', LANE_A)).allowed).toBe(true)
    expect((await gate(P1, 'merge_auto')).allowed).toBe(true)
  })

  it('8 failed runs in a row pause that lane only; skipped runs do not break or extend the streak', async () => {
    await q(`insert into public.work_lanes values ($1, $3, 'claude main'), ($2, $3, 'cursor')`, [LANE_A, LANE_B, P1])
    for (let i = 0; i < 8; i++) {
      await q(`insert into public.work_claims (lane_id, project_id, kind, outcome, claimed_at, finished_at)
               values ($1, $2, 'fix', 'failed', now() - $3::interval, now() - $3::interval)`, [LANE_A, P1, `${60 - i * 5} minutes`])
      await q(`insert into public.work_claims (lane_id, project_id, kind, outcome, claimed_at, finished_at)
               values ($1, $2, 'fix', 'skipped', now() - $3::interval, now() - $3::interval)`, [LANE_A, P1, `${58 - i * 5} minutes`])
    }
    await q(`insert into public.work_claims (lane_id, project_id, kind, outcome, claimed_at, finished_at)
             values ($1, $2, 'fix', 'failed', now() - interval '10 minutes', now())`, [LANE_B, P1])
    const v = await check(P1, 'lane', LANE_A)
    expect(v.allowed).toBe(false)
    expect(v.reason).toContain('Local lane "claude main" failed 8 times in a row')
    expect((await gate(P1, 'lane', LANE_B)).allowed).toBe(true)
    expect((await gate(P1, 'dispatch')).allowed).toBe(true)
  })

  it('a run that fixes five bugs together counts once: two failed runs do not pause the lane, eight do', async () => {
    await q(`insert into public.work_lanes values ($1, $2, 'together')`, [LANE_A, P1])
    const failedRun = async (ago: string) => {
      const [lead] = await q<{ id: string }>(`insert into public.work_claims (lane_id, project_id, kind, outcome, claimed_at, finished_at)
        values ($1, $2, 'fix', 'failed', now() - $3::interval, now()) returning id`, [LANE_A, P1, ago])
      await q(`insert into public.work_claims (lane_id, project_id, kind, outcome, claimed_at, finished_at, combined_into)
        select $1, $2, 'fix', 'failed', now() - $3::interval, now(), $4 from generate_series(1, 4)`, [LANE_A, P1, ago, lead.id])
    }
    await failedRun('60 minutes')
    await failedRun('55 minutes')
    expect((await check(P1, 'lane', LANE_A)).allowed).toBe(true)
    for (let i = 0; i < 6; i++) await failedRun(`${50 - i * 5} minutes`)
    const v = await check(P1, 'lane', LANE_A)
    expect(v.allowed).toBe(false)
    expect(v.reason).toContain('failed 8 times in a row')
  })

  it('a failure streak older than 7 days never trips', async () => {
    await q(`insert into public.work_lanes values ($1, $2, 'old')`, [LANE_A, P1])
    for (let i = 0; i < 20; i++) {
      await q(`insert into public.work_claims (lane_id, project_id, kind, outcome, claimed_at, finished_at)
               values ($1, $2, 'fix', 'failed', now() - interval '9 days', now() - interval '9 days')`, [LANE_A, P1])
    }
    expect((await check(P1, 'lane', LANE_A)).allowed).toBe(true)
  })
})

describe('kill switches', () => {
  it('the platform switch pauses AI calls for every app; a project switch pauses only its app', async () => {
    await q(`select public.safety_set_switches(null, $1, false, false, false, true, 'provider incident')`, [OWNER])
    expect(await gate(P1, 'llm')).toMatchObject({ allowed: false, code: 'PLATFORM_PAUSED' })
    expect((await gate(P2, 'llm')).reason).toContain('paused for every app by the Mushi operator: provider incident')
    expect((await gate(P1, 'dispatch')).allowed).toBe(true)

    await q(`select public.safety_set_switches($1, $2, false, false, true, false, 'release freeze')`, [P1, OWNER])
    expect(await gate(P1, 'merge')).toMatchObject({ allowed: false, code: 'PROJECT_PAUSED' })
    expect((await gate(P2, 'merge')).allowed).toBe(true)
    // Turning it back on is a change with a reason too.
    await q(`select public.safety_set_switches($1, $2, false, false, false, false, 'freeze over')`, [P1, OWNER])
    expect((await gate(P1, 'merge')).allowed).toBe(true)
    expect(await q(`select count(*)::int n from public.safety_events where kind = 'switch_changed'`)).toEqual([{ n: 3 }])
    // Switch audit rows are written by the API before the call (requireAudit), not here.
    expect(await q(`select count(*)::int n from public.audit_logs where action = 'safety_switch.changed'`)).toEqual([{ n: 0 }])
  })

  it('a switch needs a person and a reason', async () => {
    expect(await err(`select public.safety_set_switches($1, null, true, true, true, true, 'because')`, [P1])).toContain('a person must')
    expect(await err(`select public.safety_set_switches($1, $2, true, true, true, true, '')`, [P1, OWNER])).toContain('say why')
  })
})

describe('the database refuses work while a stop or switch says no', () => {
  it('a fix job cannot be inserted by any path', async () => {
    await regressions(P1, 5)
    await check(P1, 'dispatch')
    const msg = await err(`insert into public.fix_dispatch_jobs (project_id, status) values ($1, 'queued')`, [P1])
    expect(msg).toContain('safety_stop: 5 merges of fixes broke something')
    expect(await err(`insert into public.fix_dispatch_jobs (project_id, status) values ($1, 'queued')`, [P2])).toBe('')
  })

  it('a lane claim cannot be inserted, but a Screens capture can', async () => {
    await q(`select public.safety_set_switches($1, $2, true, false, false, false, 'stop all agents')`, [P1, OWNER])
    expect(await err(`insert into public.work_claims (lane_id, project_id, kind, status) values ($1, $2, 'fix', 'active')`, [LANE_A, P1])).toContain('Local lanes are paused for this app: stop all agents')
    expect(await err(`insert into public.work_claims (lane_id, project_id, kind, status) values ($1, $2, 'capture', 'active')`, [LANE_A, P1])).toBe('')
  })

  it('only the service role may call the rules', async () => {
    const rows = await q<{ anon: boolean; auth: boolean; svc: boolean }>(`
      select has_function_privilege('anon', 'public.safety_check(uuid, text, uuid)', 'execute') anon,
             has_function_privilege('authenticated', 'public.safety_reset(uuid, uuid, text)', 'execute') auth,
             has_function_privilege('service_role', 'public.safety_check(uuid, text, uuid)', 'execute') svc`)
    expect(rows).toEqual([{ anon: false, auth: false, svc: true }])
  })
})

describe('behaviour drift', () => {
  it('rolls up a day and flags a sustained drop in acceptance and a rise in holds', async () => {
    const day = (n: number) => `now() - interval '${n} days'`
    // Baseline (days 8..35): 30 reviews, 24 merge, 3 hold.
    for (let i = 0; i < 30; i++) {
      await q(`insert into public.fix_reviews (project_id, status, verdict, completed_at) values ($1, 'completed', $2, ${day(10 + (i % 20))})`, [P1, i < 24 ? 'merge' : i < 27 ? 'hold' : 'fix_first'])
    }
    // Last 7 days: 12 reviews, 4 merge, 7 hold.
    for (let i = 0; i < 12; i++) {
      await q(`insert into public.fix_reviews (project_id, status, verdict, completed_at) values ($1, 'completed', $2, ${day(1 + (i % 6))})`, [P1, i < 4 ? 'merge' : i < 11 ? 'hold' : 'fix_first'])
    }
    for (let d = 1; d <= 35; d++) await q(`select public.rollup_agent_behaviour(((now() at time zone 'utc')::date - $1::int))`, [d])
    const [{ v }] = await q<{ v: { signals: Array<{ id: string }>; recent: { reviews: number }; baseline: { reviews: number } } }>(
      `select public.agent_behaviour_drift($1, (now() at time zone 'utc')::date - 1) v`, [P1])
    expect(v.recent.reviews + v.baseline.reviews).toBe(42)
    expect(v.signals.map((s) => s.id).sort()).toEqual(['acceptance_drop', 'hold_rise'])
    const [{ v: quiet }] = await q<{ v: { signals: unknown[] } }>(`select public.agent_behaviour_drift($1, (now() at time zone 'utc')::date - 1) v`, [P2])
    expect(quiet.signals).toEqual([])
  })
})

