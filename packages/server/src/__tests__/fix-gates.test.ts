/**
 * FILE: packages/server/src/__tests__/fix-gates.test.ts
 * PURPOSE: fix-worker's gates (fix-worker/fix-gates.ts, steps 1b–1d) as one function: the verdict
 *          and the writes each stop leaves on the job. Moved out of the Deno.serve handler on
 *          2026-12-14; the spend-down purpose (#1486) must still reach the automatic-fix dial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = 'proj-1'
const R = 'report-1'

const safety = { verdict: { allowed: true } as Record<string, unknown> }
/** What the lease reads answer; `asked` keeps the reports of each read. */
const held = { value: false as boolean | null, asked: [] as string[][] }
const dial = vi.fn((_input: { purpose?: string }) => ({ allowed: false, brake: 'autonomy', reason: 'Skipped: the dial is off.' }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/work-claims.ts', () => ({
  activeWorkClaims: async (_db: unknown, ids: string[]) => {
    held.asked.push(ids)
    return held.value === null ? { error: 'timeout' } : { ids: new Set(held.value ? ids.slice(-1) : []) }
  },
  localWorkClaims: async () => ({ ids: new Set<string>() }),
}))
vi.mock('../../supabase/functions/_shared/person-changes-db.ts', () => ({ askForDispatch: async () => null }))
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: async () => safety.verdict }))
vi.mock('../../supabase/functions/_shared/health-gate.ts', () => ({
  createHealthGate: async () => ({ check: async () => ({ withhold: false, pausing: [] }) }),
  pauseReason: () => 'paused',
}))
vi.mock('../../supabase/functions/_shared/rollout.ts', () => ({ releaseFlagOn: async () => false }))
vi.mock('../../supabase/functions/_shared/fix-outcome-strata-db.ts', () => ({ loadFixOutcomeStrata: async () => null, spendDownPurposeFor: async () => 'spend_down' }))
vi.mock('../../supabase/functions/_shared/report-auto-budget-db.ts', () => ({ storeAutoPause: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/autofix-brakes.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  decideAutomaticFixGate: (input: { purpose?: string }) => dial(input),
}))

const { runFixGates, spendDownPurpose, stampReportAutofixBlocked } = await import('../../supabase/functions/fix-worker/fix-gates.ts')
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => log } as never

let db: FakeDb
const job = (meta: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id: 'job-1',
  project_id: P,
  report_id: R,
  coordination_id: null,
  dispatch_metadata: meta,
  ...over,
})

beforeEach(() => {
  safety.verdict = { allowed: true }
  held.value = false
  held.asked = []
  dial.mockClear()
  db = makeFakeDb({
    fix_dispatch_jobs: [{ id: 'job-1', project_id: P, status: 'running', error: null }],
    project_settings: [{ project_id: P, autofix_mode: 'draft_confident', autofix_enabled: true }],
    reports: [{ id: R, project_id: P, source: 'widget', processing_error: null }],
    fix_attempts: [],
  })
})

describe('runFixGates', () => {
  it('reads a spend-down dispatch (it names the key it bills) as spend_down, and any other as auto', async () => {
    expect(spendDownPurpose({ spend_down_key_id: 'k1' })).toBe('spend_down')
    expect(spendDownPurpose({ trigger: 'automatic' })).toBe('auto')
    expect(spendDownPurpose(null)).toBe('auto')

    await runFixGates(db as never, job({ trigger: 'automatic', spend_down_key_id: 'k1' }), log)
    expect(dial).toHaveBeenCalledTimes(1)
    expect(dial.mock.calls[0][0].purpose).toBe('spend_down')

    await runFixGates(db as never, job({ trigger: 'automatic' }), log)
    expect(dial.mock.calls[1][0].purpose).toBe('auto')
  })

  it('a dial that says no skips the job, says why on the job and on the report', async () => {
    const v = await runFixGates(db as never, job({ trigger: 'automatic', spend_down_key_id: 'k1' }), log)
    expect(v).toEqual({ run: false, outcome: 'skipped', reason: 'Skipped: the dial is off.' })
    expect(db.tables.fix_dispatch_jobs[0]).toMatchObject({ status: 'skipped', error: 'Skipped: the dial is off.' })
    expect(db.tables.reports[0].processing_error).toBe('autofix_blocked: Skipped: the dial is off.')
  })

  it("writes the reason on a report of the job's own app only", async () => {
    db.tables.reports.push({ id: 'report-2', project_id: 'proj-2', source: 'widget', processing_error: null })
    await stampReportAutofixBlocked(db as never, job({}, { report_id: 'report-2' }), 'no')
    await stampReportAutofixBlocked(db as never, job({}), 'no')
    expect(db.tables.reports.map((r) => r.processing_error)).toEqual(['autofix_blocked: no', null])
  })

  it("a planted auto-run script stops every fix in that app, a person's too, until it is gone", async () => {
    const planted = { id: 'worm', project_id: P, source: 'ai_scan', pattern_key: 'ai_scan:agent_autorun_planted:.github/setup.js:auto-run', status: 'classified' }
    db.tables.reports.push(planted)
    const v = await runFixGates(db as never, job({ trigger: 'manual' }), log)
    expect(v).toMatchObject({ run: false, outcome: 'skipped' })
    expect(db.tables.fix_dispatch_jobs[0].error).toMatch(/no agent may open the repo/)

    // A person said it is meant to be this way: that key only.
    const accept = (key: string) => { db.tables.ai_scan_settings = [{ project_id: P, overrides: { accepted: [{ key, reason: 'our setup script', at: '2026-12-22' }] } }] }
    db.tables.fix_dispatch_jobs[0].status = 'running'
    accept('ai_scan:agent_autorun_planted:.github/other.js:auto-run')
    expect(await runFixGates(db as never, job({ trigger: 'manual' }), log)).toMatchObject({ run: false })
    db.tables.fix_dispatch_jobs[0].status = 'running'
    accept(planted.pattern_key)
    expect(await runFixGates(db as never, job({ trigger: 'manual' }), log)).toEqual({ run: true, ask: null })

    db.tables.ai_scan_settings = []
    planted.status = 'verified'
    expect(await runFixGates(db as never, job({ trigger: 'manual' }), log)).toEqual({ run: true, ask: null })

    // A skill with packed code runs when an agent loads it: the same stop.
    db.tables.reports.push({ ...planted, id: 'skill', pattern_key: 'ai_scan:skill_packed_code:.claude/skills/x/run.mjs:packed code', status: 'new' })
    db.tables.fix_dispatch_jobs[0].status = 'running'
    expect(await runFixGates(db as never, job({ trigger: 'manual' }), log)).toMatchObject({ run: false, outcome: 'skipped' })
  })

  it("a person's dispatch skips the dial and the brakes, and runs", async () => {
    expect(await runFixGates(db as never, job({ trigger: 'manual', spend_down_key_id: 'k1' }), log)).toEqual({ run: true, ask: null })
    expect(dial).not.toHaveBeenCalled()
    expect(db.tables.fix_dispatch_jobs[0].status).toBe('running')
  })

  it('a sibling repo job skips the dial (its fix already passed it)', async () => {
    await runFixGates(db as never, job({ trigger: 'automatic', target_repo_id: 'r2' }), log)
    expect(dial).not.toHaveBeenCalled()
  })

  it('an unreadable safety check puts the job back in the queue; a stop skips it', async () => {
    safety.verdict = { allowed: false, code: 'SAFETY_UNAVAILABLE', reason: 'could not read the stops' }
    expect(await runFixGates(db as never, job({ trigger: 'manual' }), log)).toEqual({ run: false, outcome: 'requeued', reason: 'could not read the stops' })
    expect(db.tables.fix_dispatch_jobs[0]).toMatchObject({ status: 'queued', started_at: null })

    db.tables.fix_dispatch_jobs[0].status = 'running'
    safety.verdict = { allowed: false, code: 'SAFETY_STOP', reason: 'a stop is open' }
    expect(await runFixGates(db as never, job({ trigger: 'manual' }), log)).toEqual({ run: false, outcome: 'skipped', reason: 'Skipped: a stop is open' })
    expect(db.tables.fix_dispatch_jobs[0]).toMatchObject({ status: 'skipped', error: 'Skipped: a stop is open' })
  })

  it('a held report, or an unreadable lease, skips before the safety check', async () => {
    held.value = null
    const v = await runFixGates(db as never, job({ trigger: 'manual' }), log)
    expect(v).toMatchObject({ run: false, outcome: 'skipped' })
    expect(db.tables.fix_dispatch_jobs[0].error).toMatch(/could not read the local worker lease/)
  })

  it('a combined fix waits for a claim on any of its reports, and looks a second time before it is skipped', async () => {
    vi.useFakeTimers()
    try {
      held.value = true
      const gate = runFixGates(db as never, job({ trigger: 'manual', together: { report_ids: [R, 'report-2'] } }), log)
      await vi.advanceTimersByTimeAsync(5000)
      expect(await gate).toMatchObject({ run: false, outcome: 'skipped', reason: expect.stringMatching(/working on one of these reports right now/) })
      expect(held.asked).toEqual([[R, 'report-2'], [R, 'report-2']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a job on the report of an upkeep run starts nothing, whoever wrote the job and also as one of several', async () => {
    db.table('skill_runs').push({ id: R, kind: 'upkeep' })
    for (const j of [job({ trigger: 'manual' }), job({ source: 'ask_for_changes', agent_override: 'claude_code' }), job({ together: { report_ids: ['other', R] } }, { report_id: 'other' })]) {
      db.tables.fix_dispatch_jobs[0].status = 'running'
      const v = await runFixGates(db as never, j, log)
      expect(v).toMatchObject({ run: false, outcome: 'skipped', reason: expect.stringMatching(/^Skipped: this is an upkeep pull request, and no agent changes it or does it again\./) })
      expect(db.tables.fix_dispatch_jobs[0]).toMatchObject({ status: 'skipped' })
    }
  })
})
