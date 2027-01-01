/**
 * ADR 0121 (2026-12-05): every path that starts a coding agent asks
 * "Pause: Coding agents" and the app's safety stops first, refuses a model
 * nobody chose, and never sends a content claim on its own.
 *
 *   - The Cursor plugin's refusal (report.classified, fix.requested, skill steps).
 *   - An invariant over the edge functions: each file that starts a Cursor or
 *     GitHub agent is mapped to the file that asks the safety check before it,
 *     so a new launch path fails here until it asks too.
 *   - The same for a repo a person must clean first (ADR 0101).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[level] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})

const { cursorPluginRefusal } = await import('../../supabase/functions/_shared/plugins.ts')

const P = '1000000a-0000-4000-8000-000000000000'
const ALLOWED = async () => ({ allowed: true as const, tripped: [] })
const PAUSED = async () => ({ allowed: false as const, code: 'PROJECT_PAUSED' as const, reason: 'Coding agents are paused for this app.', stopId: null, tripped: [] })

/** The waits before another read (retryTransientRead) pass at once. */
const quickRetries = () => {
  const real = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => (ms === 1_000 || ms === 3_000 ? (fn(), 0) : real(fn, ms))) as never)
}
const GONE = { code: '', message: 'TypeError: fetch failed' }
afterEach(() => vi.restoreAllMocks())

const report = (id: string, over: Record<string, unknown> = {}) => ({ id, project_id: P, source: 'api', confidence: 0.95, summary: 'Checkout button does nothing', ...over })
const classified = (id: string) => ({ report: { id }, classification: { severity: 'critical' } })

describe('cursorPluginRefusal', () => {
  it('refuses with no model, before anything else is read', async () => {
    const safety = vi.fn(ALLOWED)
    const r = await cursorPluginRefusal(makeFakeDb() as never, P, 'fix.requested', {}, '  ', { safety })
    expect(r).toMatch(/No Cursor model is chosen/)
    expect(safety).not.toHaveBeenCalled()
  })

  it('refuses while coding agents are paused, for every event', async () => {
    for (const event of ['report.classified', 'fix.requested', 'qa_story.failed', 'skill_pipeline.step.dispatched']) {
      expect(await cursorPluginRefusal(makeFakeDb() as never, P, event, classified('r1'), 'grok-4.7', { safety: PAUSED })).toBe('Coding agents are paused for this app.')
    }
  })

  it('refuses for a repo a person must clean first, for every event, and when that cannot be read', async () => {
    const open = { reports: [{ id: 'ai1', project_id: P, source: 'ai_scan', pattern_key: 'ai_scan:agent_autorun_planted:x', status: 'new' }] }
    for (const event of ['report.classified', 'fix.requested', 'skill_pipeline.step.dispatched']) {
      expect(await cursorPluginRefusal(makeFakeDb(open) as never, P, event, classified('r1'), 'grok-4.7', { safety: ALLOWED })).toMatch(/Remove it by hand first/)
      expect(await cursorPluginRefusal(makeFakeDb({}, { failRead: () => 'timeout' }) as never, P, event, classified('r1'), 'grok-4.7', { safety: ALLOWED })).toMatch(/could not read .* no agent started/)
    }
  })

  // A plugin event comes once: one lost read must not lose the start, and a lasting outage must not start it.
  it.each([
    ['the findings', 'reports'],
    ['the safety stops', 'rpc'],
  ])('reads %s again before it gives up: one lost read starts, a lasting outage starts nothing and says so', async (_what, source) => {
    quickRetries()
    let failures = 1
    const failing = () => (failures-- > 0 ? GONE : null)
    const db = makeFakeDb({}, source === 'rpc' ? { rpcError: failing } : { failRead: (t) => (t === 'reports' ? failing() : null) })
    expect(await cursorPluginRefusal(db as never, P, 'fix.requested', {}, 'grok-4.7')).toBeNull()
    failures = Infinity
    expect(await cursorPluginRefusal(db as never, P, 'fix.requested', {}, 'grok-4.7')).toMatch(/could not (read|check) .* did not start|no agent started\. Try again/)
  })

  // ADR 0134: a certified kind of report, never the model's own number.
  it('on report.classified, starts only a code bug of a certified kind: not a content claim, not an ambiguous or uncertified one', async () => {
    const db = makeFakeDb({
      reports: [
        report('ok'),
        report('public', { source: 'widget' }),
        report('price', { summary: 'Wrong price', description: 'The price of Plus is wrong.' }),
        report('labelled', { stage2_content_claim: 'legal' }),
        report('unsure', { stage2_model: 'claude', stage2_confidence: 0.4 }),
        report('sentry', { source: 'sentry', stage1_model: 'claude' }),
      ],
      fix_outcome_strata: [
        { method: 'rule', source_kind: 'api', n: 50, shipped_ok: 40, look_first: false, auto_certified: true, spend_certified: true },
        { method: 'stage2', source_kind: 'api', n: 50, shipped_ok: 40, look_first: false, auto_certified: true, spend_certified: true },
      ],
    })
    const ask = (id: string) => cursorPluginRefusal(db as never, P, 'report.classified', classified(id), 'grok-4.7', { safety: ALLOWED })
    expect(await ask('ok')).toBeNull()
    // Anyone who loads the app can send one, so it waits for the team (ADR 0075).
    expect(await ask('public')).toMatch(/^Waits for your team/)
    expect(await ask('price')).toMatch(/^Needs you: this report says a price is wrong/)
    expect(await ask('labelled')).toMatch(/legal or tax wording/)
    expect(await ask('unsure')).toMatch(/not shipped often enough/)
    expect(await ask('sentry')).toMatch(/not shipped often enough/)
    expect(await ask('missing')).toMatch(/could not be read/)
  })

  it('a person-requested fix (fix.requested) is not second-guessed on content', async () => {
    const db = makeFakeDb({ reports: [report('price', { summary: 'Wrong price', description: 'The price is wrong.' })] })
    expect(await cursorPluginRefusal(db as never, P, 'fix.requested', classified('price'), 'grok-4.7', { safety: ALLOWED })).toBeNull()
  })
})

// ── Invariant: every agent launch path asks the safety check ─────────────────

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...tsFiles(p))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

/** A call that starts a coding agent (not its definition). */
const LAUNCH = /(?<!function )\b(createCursorAgentV1|createCursorAgentV0|createGithubAgentTask)\s*\(|api\.cursor\.com\/v0\/agents/

/**
 * Each launching file, and the file that asks safetyCheck(…, 'fix') or a
 * `safety` dependency before the launch runs. Add a row only with that check.
 */
const GUARDED_BY: Record<string, { file: string; asks: RegExp }> = {
  // fix-worker/index.ts runs these gates (runFixGates) before any agent starts; see safety-stops.test.ts.
  '_shared/agent-adapters.ts': { file: 'fix-worker/fix-gates.ts', asks: /safetyCheck\(db, dispatch\.project_id, 'fix'/ },
  '_shared/plugins.ts': { file: '_shared/plugins.ts', asks: /safetyCheck\(d, p, 'fix'/ },
  'api/routes/patch-runs.ts': { file: 'api/routes/patch-runs.ts', asks: /safety: safetyCheck,[\s\S]*?await deps\.safety\(o\.db, o\.projectId, 'fix'\)\n\s*if \(!safety\.allowed\) return[\s\S]*?await createCursorAgentV1\(/ },
  'merge-queue/index.ts': { file: 'merge-queue/worker.ts', asks: /const safety = await deps\.safety\(db, row\.project_id\)[\s\S]*?deps\.createAgent\(/ },
  'review-followup/index.ts': { file: 'review-followup/index.ts', asks: /const safety = await d\.safety\(db, row\.project_id\)[\s\S]*?const onHold = await held\(\)\n\s*if \(onHold\) return onHold[\s\S]*?d\.createAgent\(/ },
  'story-mapper/index.ts': { file: 'story-mapper/index.ts', asks: /safetyCheck\(db, project_id, 'fix'[\s\S]*?api\.cursor\.com\/v0\/agents/ },
  // ADR 0140: the plan step starts from fix-worker after runFixGates (fix-gates.ts, above); the
  // Cursor review asks the stops itself before it starts a reviewer.
  '_shared/cursor-readonly-agent.ts': { file: '_shared/cursor-review-db.ts', asks: /\(ask \?\? \(\(d, p\) => safetyCheck\(d, p, 'fix', [\s\S]*?await reviewerHold\(db, input\.projectId, deps\.safety\)\n\s*if \(hold\) return[\s\S]*?\(deps\.start \?\? startReadOnlyAgent\)\(/ },
}

/**
 * Every place that starts an agent in an app's repo, and the start that must come after the ADR 0101 question:
 * no agent opens a repo a person must clean first (ai-scan/no-agent.ts).
 */
const ASKS_NO_AGENT: Record<string, RegExp> = {
  'fix-worker/fix-gates.ts': /noAgentReason\(db, dispatch\.project_id\)/,
  '_shared/plugins.ts': /const noAgent = await noAgentStart\(db, projectId\)\n\s*if \(noAgent\) return noAgent\.reason/,
  'merge-queue/worker.ts': /await deps\.noAgent\(db, row\.project_id\)\n\s*if \(noAgent !== false\)[\s\S]*?deps\.createAgent\(/,
  'review-followup/index.ts': /await noAgentReason\(db, row\.project_id\)\n\s*if \(noAgent === false\) return null[\s\S]*?const onHold = await held\(\)\n\s*if \(onHold\) return onHold[\s\S]*?d\.createAgent\(/,
  'review-followup/person-changes.ts': /await noAgentReason\(db, row\.project_id\)\n\s*if \(noAgent !== false\)[\s\S]*?d\.invokeFixWorker\([\s\S]*?d\.createAgent\(/,
  'story-mapper/index.ts': /await noAgentStart\(db, project_id\)[\s\S]*?!refineSkipped\) \{[\s\S]*?api\.cursor\.com\/v0\/agents/,
  '_shared/cursor-review-db.ts': /return noAgentStart\(db, projectId\)\n\}[\s\S]*?await reviewerHold\(db, input\.projectId, deps\.safety\)\n\s*if \(hold\) return[\s\S]*?\(deps\.start \?\? startReadOnlyAgent\)\(/,
  '_shared/fix-plan-phase-db.ts': /await noAgentStart\(db, w\.projectId\)\n\s*if \(noAgent\) throw[\s\S]*?await startCloudWriter\(db, \{/,
  // The first bug's agent starts in fix-worker after its gates; each later one asks again.
  '_shared/fix-per-bug-db.ts': /await safetyCheck\(db, row\.project_id, 'fix', \{ tryAgain: true \}\)\n\s*const refused = safety\.allowed \? \(await noAgentStart\(db, row\.project_id\)\)\?\.reason : safety\.reason[\s\S]*?if \(!why\) \{\n\s*try \{\n\s*return \(await startStep\(/,
  '_shared/skill-audit-steps-db.ts': /await safetyCheck\(db, run\.project_id, 'fix'[\s\S]*?if \(!safety\.allowed\) return[\s\S]*?await noAgentStart\(db, run\.project_id\)\n\s*if \(noAgent\) return[\s\S]*?await deps\.start\(\{/,
  'api/routes/patch-runs.ts': /noAgent: noAgentStart,[\s\S]*?await deps\.noAgent\(o\.db, o\.projectId\)\n\s*if \(noAgent\) return[\s\S]*?await createCursorAgentV1\(/,
  'api/routes/work.ts': /noAgentReason\(db, /,
  'api/routes/local-followups.ts': /noAgentReason\(db, attempt\.project_id\)/,
}

describe('every edge function path that starts a coding agent asks the safety stops (ADR 0121)', () => {
  const launching = tsFiles(FUNCTIONS)
    .map((p) => ({ rel: relative(FUNCTIONS, p).replaceAll('\\', '/'), src: readFileSync(p, 'utf8') }))
    // The clients that define the calls.
    .filter((f) => f.rel !== '_shared/cursor-cloud.ts' && f.rel !== '_shared/github-agent-tasks.ts')
    .filter((f) => LAUNCH.test(f.src))
    .map((f) => f.rel)
    .sort()

  it('knows every launching file', () => {
    expect(launching).toEqual(Object.keys(GUARDED_BY).sort())
  })

  it.each(Object.entries(GUARDED_BY))('%s is guarded in %s', (_launcher, guard) => {
    expect(readFileSync(join(FUNCTIONS, guard.file), 'utf8')).toMatch(guard.asks)
  })

  it.each(Object.entries(ASKS_NO_AGENT))('ADR 0101: %s asks whether a person must clean the repo first', (file, asks) => {
    expect(readFileSync(join(FUNCTIONS, file), 'utf8')).toMatch(asks)
  })

  it('ADR 0101: knows every file that starts one, and the merge queue is wired to the real answer', () => {
    const START = /(?<!function )\b(startReadOnlyAgent|startCloudWriter|createAgent)\)?\(|\bdeps\.start\(|api\.cursor\.com\/v0\/agents/
    const starts = tsFiles(FUNCTIONS)
      .map((p) => ({ rel: relative(FUNCTIONS, p).replaceAll('\\', '/'), src: readFileSync(p, 'utf8') }))
      .filter((f) => START.test(f.src))
      .map((f) => f.rel)
    // fix-worker starts after its own gates (fix-gates.ts, below); the clients only define the calls.
    const elsewhere = ['_shared/cursor-cloud.ts', '_shared/cursor-readonly-agent.ts', '_shared/cloud-writer-start.ts', 'fix-worker/index.ts']
    expect(starts.filter((f) => !elsewhere.includes(f) && !(f in ASKS_NO_AGENT))).toEqual([])
    expect(readFileSync(join(FUNCTIONS, 'merge-queue/index.ts'), 'utf8')).toMatch(/noAgent: noAgentReason,/)
  })

  it('ADR 0140: the plan step starts only in fix-worker after its gates, and the writer after a plan asks the stops again', () => {
    const fw = readFileSync(join(FUNCTIONS, 'fix-worker/index.ts'), 'utf8')
    expect(fw.indexOf('const gate = await runFixGates(db, dispatch, log);')).toBeGreaterThan(-1)
    expect(fw.indexOf('await startPlanStep(db, {')).toBeGreaterThan(fw.indexOf('const gate = await runFixGates(db, dispatch, log);'))
    expect(readFileSync(join(FUNCTIONS, '_shared/fix-plan-phase-db.ts'), 'utf8')).toMatch(/const safety = await safetyCheck\(db, w\.projectId, 'fix', \{ tryAgain: true \}\)[\s\S]*?await startCloudWriter\(db, \{/)
  })

  it('ADR 0111: a combined fix starts its first agent only after the gates', () => {
    const fw = readFileSync(join(FUNCTIONS, 'fix-worker/index.ts'), 'utf8')
    expect(fw.indexOf('await startPerBug(db, {')).toBeGreaterThan(fw.indexOf('const gate = await runFixGates(db, dispatch, log);'))
  })

  it('fix-worker asks the stops, then the budget, before it hands a fix to a paid agent', () => {
    const fw = readFileSync(join(FUNCTIONS, 'fix-worker/index.ts'), 'utf8')
    const order = ['const gate = await runFixGates(db, dispatch, log);', 'await checkAutofixBudget(db, dispatch.project_id, {', 'if (!budget.allowed) {', 'if (isDispatchableCloudAgent(requestedAgent)'].map((x) => fw.indexOf(x))
    expect(order[0]).toBeGreaterThan(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('the merge queue wires the live safety check to the same pause as fixes', () => {
    expect(readFileSync(join(FUNCTIONS, 'merge-queue/index.ts'), 'utf8')).toMatch(/safety: \(db, projectId\) => safetyCheck\(db as never, projectId, 'fix'/)
  })

  it('the local follow-up round asks before it claims a round', () => {
    expect(readFileSync(join(FUNCTIONS, 'api/routes/local-followups.ts'), 'utf8')).toMatch(
      /const safety = await safetyCheck\(db, attempt\.project_id, 'fix'[\s\S]{0,300}?if \(!safety\.allowed\) return c\.json/,
    )
  })

  it('no edge function falls back to a built-in Cursor model', () => {
    for (const p of tsFiles(FUNCTIONS)) {
      const src = readFileSync(p, 'utf8')
      expect(src, relative(FUNCTIONS, p)).not.toMatch(/(\?\?|\|\|)\s*['"]composer-|CURSOR_DEFAULT_MODEL|model: settings\?\.cursor_default_model \?\? 'default'/)
    }
  })
})
