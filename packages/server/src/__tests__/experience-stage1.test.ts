/**
 * FILE: packages/server/src/__tests__/experience-stage1.test.ts
 * PURPOSE: Stage 1's provisional experience breakdown (ADR 0131, P0-1 of the 2026-12-09 review):
 *          - the Stage 1 schema with the breakdown, tolerant of an off-list code;
 *          - its prompt block uses Stage 2's code list, decision order and border rules word for word;
 *          - the write-back: source `stage1`, never above E1, no picture as a sign, Stage 1's own
 *            confidence not taken as the breakdown's;
 *          - Stage 2 refining it is kept as a relabel that names who set the replaced code;
 *          - the golden set scores Stage 1's flat `eb_primary`;
 *          - the backfill's request rules and which reports it skips; it reads the report itself
 *            (live Stage 1's input), marks the first read `first_read_input: 'body'`, and its redo
 *            rewrites only extract-only first reads, only while they are still there;
 *          - Mushi Mushi's own check findings get `none` by fixed rule (no model), ai_scan none at all.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import {
  stage1Schema,
  stage1SchemaWithExperience,
  STAGE1_DEFAULT_PROMPT,
  STAGE1_EXPERIENCE_BLOCK,
  withStage1Experience,
} from '../../supabase/functions/_shared/stage1-prompt.ts'
import { STAGE2_EXPERIENCE_BLOCK } from '../../supabase/functions/_shared/stage2-prompt.ts'
import {
  CHECK_RULE_EVIDENCE,
  checkFindingExperienceColumns,
  experienceColumns,
  intentFromExtraction,
  stage1ExperienceColumns,
  stage2ExperienceInput,
  STAGE1_MAX_LEVEL,
  stampCheckFindingBreakdown,
  writeExperience,
} from '../../supabase/functions/_shared/experience-writeback.ts'
import { breakdownForCheckFinding, EB_FAMILY, FIX_FIRST_CODES, firstReadNeedsCheck } from '../../supabase/functions/_shared/experience-breakdown.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'
import { aggregateBreakdownCoverage } from '../../supabase/functions/_shared/experience-read.ts'
import { scoreGoldenCase } from '../../supabase/functions/_shared/prompt-golden.ts'
import { evalSchema, evalUserPrompt, goldenSet, productionSystemPrompt } from '../../supabase/functions/_shared/prompt-eval.ts'
import {
  parseStage1BackfillRequest,
  stage1BackfillSkip,
  stage1RedoSkip,
  STAGE1_BACKFILL_COLUMNS,
  STAGE1_BACKFILL_FUNCTION,
  STAGE1_BACKFILL_LIMIT_MAX,
  STAGE1_BACKFILL_MODE,
  STAGE1_EXTRACT_BACKFILL_FUNCTION,
} from '../../supabase/functions/_shared/stage1-breakdown-backfill.ts'

const QUICK_SORT = {
  symptom: 'Save shows Saved but the note is gone after reload',
  action: 'Saving a note',
  expected: 'The note stays saved',
  actual: 'The note is gone after reload',
  category: 'bug',
  severity: 'high',
  confidence: 0.95,
}

/** A person's widget report with words, a screenshot and a failing request: E2 for Stage 2. */
const WIDGET_REPORT = {
  source: 'widget',
  description: 'I saved my note and it vanished',
  screenshot_path: 'p/r/shot.png',
  network_logs: [{ method: 'POST', url: '/api/notes', status: 500 }],
}

describe('Stage 1 schema with the breakdown', () => {
  it('parses the flat breakdown fields beside the quick sort', () => {
    const out = stage1SchemaWithExperience.parse({ ...QUICK_SORT, eb_primary: 'mis', eb_secondary: 'reg', eb_evidence: 'said Saved, note gone' })
    expect(out).toMatchObject({ category: 'bug', eb_primary: 'mis', eb_secondary: 'reg', eb_evidence: 'said Saved, note gone' })
  })

  it('drops an off-list code, never the paid quick sort', () => {
    const out = stage1SchemaWithExperience.parse({ ...QUICK_SORT, eb_primary: 'Nothing happened', eb_secondary: 7, eb_evidence: { x: 1 } })
    expect(out.category).toBe('bug')
    expect(out.eb_primary).toBeUndefined()
    expect(out.eb_secondary).toBeUndefined()
    expect(out.eb_evidence).toBeUndefined()
  })

  it('leaves the plain Stage 1 schema unchanged when the flag is off', () => {
    expect(Object.keys(stage1Schema.shape)).not.toContain('eb_primary')
  })
})

describe('Stage 1 prompt block', () => {
  it("uses Stage 2's code line and border rules word for word", () => {
    const lines = STAGE2_EXPERIENCE_BLOCK.split('\n')
    const codeLine = lines.find((l) => l.startsWith('none no one affected'))!
    const borderLine = lines.find((l) => l.startsWith('R1 '))!
    expect(STAGE1_EXPERIENCE_BLOCK).toContain(codeLine)
    expect(STAGE1_EXPERIENCE_BLOCK).toContain(borderLine)
    expect(STAGE1_EXPERIENCE_BLOCK).not.toContain('layer_trace')
  })

  it('is appended once, after any prompt (an A/B row included)', () => {
    const once = withStage1Experience('An A/B prompt.')
    expect(once.endsWith(STAGE1_EXPERIENCE_BLOCK)).toBe(true)
    expect(withStage1Experience(once)).toBe(once)
    expect(STAGE1_DEFAULT_PROMPT).not.toContain(STAGE1_EXPERIENCE_BLOCK)
  })

  it('live Stage 1 and the backfill build their input in one place (review r3 P0-1)', () => {
    const fn = (rel: string) => readFileSync(join(__dirname, '../../supabase/functions', rel), 'utf8')
    const live = fn('fast-filter/index.ts')
    const backfill = fn('fast-filter/stage1-breakdown-backfill.ts')
    expect(live).toMatch(/await buildStage1Input\(db, projectId, scrubbedReport, \{/)
    expect(backfill).toMatch(/await buildStage1Input\(db, row\.project_id, reportForModel\(row\), \{ breakdown: true, reporterFeeling: row\.reporter_feeling \}\)/)
    // The extract-only prompt is gone: nothing sends a model the stored extract as a first read.
    expect(backfill).not.toMatch(/extracted_symptoms/)
    expect(fn('_shared/stage1-prompt.ts')).not.toMatch(/STAGE1_BREAKDOWN_SYSTEM|buildStage1BreakdownUserPrompt|stage1BreakdownSchema/)
  })
})

describe('Stage 1 write-back', () => {
  it('writes source stage1, the family from the code, and no p_raw from the quick sort', () => {
    const cols = stage1ExperienceColumns({ ...QUICK_SORT, eb_primary: 'mis', eb_secondary: 'reg', eb_evidence: 'said Saved, note gone' }, WIDGET_REPORT)!
    expect(cols.eb_primary).toBe('mis')
    expect(EB_FAMILY[cols.eb_primary]).toBe('R')
    expect(cols.eb_secondary).toBe('reg')
    expect(cols.experience.source).toBe('stage1')
    expect(cols.experience.p_raw).toBeNull()
    expect(cols.experience.p_method).toBeNull()
    expect(cols.experience.p).toBeNull()
    expect(cols.experience.confidence).not.toBe(0.95)
    expect(cols.experience.evidence).toEqual(['Quick sort: said Saved, note gone'])
    expect(cols.experience.status).toBe('known')
  })

  it('holds the grade at E1 and never counts a picture as a sign', () => {
    // Stage 2 would grade this report E2: words, a picture, a failing trace.
    expect(experienceColumns({ primary: 'mis' }, 'stage2', WIDGET_REPORT)!.experience.grade!.level).toBe('E2')
    const cols = stage1ExperienceColumns({ eb_primary: 'mis' }, WIDGET_REPORT)!
    expect(STAGE1_MAX_LEVEL).toBe('E1')
    expect(cols.experience.grade).toEqual({ level: 'E1', signs: ['symbol', 'index'] })
    expect(cols.experience.provisional).toBe(true)
    // A picture alone is nothing Stage 1 saw: a guess.
    const pictureOnly = stage1ExperienceColumns({ eb_primary: 'body' }, { source: 'sentry', screenshot_path: 'x.png' })!
    expect(pictureOnly.experience.grade).toEqual({ level: 'E0', signs: [] })
  })

  it('writes nothing without a known code, and no second code beside none', () => {
    expect(stage1ExperienceColumns({ ...QUICK_SORT }, WIDGET_REPORT)).toBeNull()
    expect(stage1ExperienceColumns({ eb_primary: 'oops' }, WIDGET_REPORT)).toBeNull()
    expect(stage1ExperienceColumns({ eb_primary: 'none', eb_secondary: 'body' }, WIDGET_REPORT)!.eb_secondary).toBeNull()
  })

  it("stores the intent from the quick sort's action and expected result, as Stage 2 does (N1, 2026-12-09)", () => {
    const cols = stage1ExperienceColumns({ ...QUICK_SORT, eb_primary: 'mis' }, WIDGET_REPORT)!
    expect(cols.experience.intent).toBe('Saving a note (expected: The note stays saved)')
    // One helper for both stages: the same extract gives the same intent.
    expect(stage2ExperienceInput({ primary: 'mis' }, QUICK_SORT)!.intent).toBe(cols.experience.intent)
    expect(intentFromExtraction({ action: ' Paying ', expected: 'unknown' })).toBe('Paying')
    expect(intentFromExtraction({ action: 'Unknown', expected: 'A receipt' })).toBe('A receipt')
    expect(intentFromExtraction({ action: '', expected: '  ' })).toBeNull()
    expect(intentFromExtraction(null)).toBeNull()
  })

  it('takes the intent from a given extraction, and never invents one', () => {
    const cols = stage1ExperienceColumns({ eb_primary: 'mis', eb_evidence: 'said Saved' }, WIDGET_REPORT, { action: 'Saving a note', expected: 'The note stays saved', symptom: 'x' })!
    expect(cols.experience.intent).toBe('Saving a note (expected: The note stays saved)')
    // No extract: no intent, never an invented one.
    expect(stage1ExperienceColumns({ eb_primary: 'mis' }, WIDGET_REPORT)!.experience.intent).toBeNull()
  })

  it("marks every first read as read from the report itself, and no other writer's breakdown carries the mark", () => {
    const first = stage1ExperienceColumns({ ...QUICK_SORT, eb_primary: 'mis' }, WIDGET_REPORT)!
    expect(first.experience.first_read_input).toBe('body')
    // A stored extract-only first read refined by Stage 2: the mark goes with the first read.
    const stored = { ...WIDGET_REPORT, eb_primary: 'exp', experience: { ...first.experience, first_read_input: 'extract', sys1: { choice: 'mis' } } }
    const s2 = experienceColumns({ primary: 'mis', evidence: ['x'] }, 'stage2', stored)!
    expect('first_read_input' in s2.experience).toBe(false)
    expect((s2.experience as unknown as { sys1: unknown }).sys1).toEqual({ choice: 'mis' })
    // Read again from the body: the new first read says so, over the old mark.
    expect(stage1ExperienceColumns({ ...QUICK_SORT, eb_primary: 'reg' }, stored)!.experience.first_read_input).toBe('body')
    // An off-list mark is dropped, and only a first read may carry one.
    expect('first_read_input' in experienceColumns({ primary: 'ack', first_read_input: 'guess' }, 'stage1')!.experience).toBe(false)
    expect('first_read_input' in experienceColumns({ primary: 'ack', first_read_input: 'body' }, 'person')!.experience).toBe(false)
  })

  it('keeps an evidence line short', () => {
    const cols = stage1ExperienceColumns({ eb_primary: 'ack', eb_evidence: 'x'.repeat(500) }, WIDGET_REPORT)!
    expect(cols.experience.evidence[0]!.length).toBe('Quick sort: '.length + 160)
  })
})

describe('Stage 2 refines a Stage 1 breakdown', () => {
  const stage1 = stage1ExperienceColumns({ eb_primary: 'exp', eb_evidence: 'result surprised them' }, WIDGET_REPORT)!
  const afterStage1 = { ...WIDGET_REPORT, eb_primary: stage1.eb_primary, experience: { ...stage1.experience, sys1: { choice: 'mis' } } }

  it('records the change as a stage 2 relabel naming Stage 1 as the source it replaced', () => {
    const cols = experienceColumns({ primary: 'mis', confidence: 0.8, evidence: ['toast vs reload'] }, 'stage2', afterStage1)!
    expect(cols.eb_primary).toBe('mis')
    expect(cols.experience.source).toBe('stage2')
    expect(cols.experience.grade!.level).toBe('E2')
    expect(cols.experience.relabels).toHaveLength(1)
    expect(cols.experience.relabels![0]).toMatchObject({ from: 'exp', to: 'mis', by: 'stage2', from_source: 'stage1' })
    // Keys the writer does not own (the System One shadow answer) are kept.
    expect((cols.experience as unknown as { sys1: unknown }).sys1).toEqual({ choice: 'mis' })
  })

  it('adds no relabel when Stage 2 agrees with the first read', () => {
    const cols = experienceColumns({ primary: 'exp', evidence: ['same'] }, 'stage2', afterStage1)!
    expect(cols.experience.relabels ?? []).toHaveLength(0)
  })
})

describe('golden set scores the Stage 1 breakdown (ADR 0089)', () => {
  const set = goldenSet('stage1')
  const labelled = set.cases.filter((c) => c.expected.eb_primary)

  it('labels at least ten cases and composes the prompt and schema as production does with ebt_v1 on', () => {
    expect(labelled.length).toBeGreaterThanOrEqual(10)
    expect(productionSystemPrompt('stage1', null)).toContain(STAGE1_EXPERIENCE_BLOCK)
    expect(productionSystemPrompt('stage1', 'A managed prompt.')).toContain(STAGE1_EXPERIENCE_BLOCK)
    expect(evalSchema('stage1')).toBe(stage1SchemaWithExperience)
    expect(evalUserPrompt('stage1', { description: 'x', reporterFeeling: 'nothing_happened' })).toContain('nothing happened')
  })

  it("reads Stage 1's flat eb_primary", () => {
    const c = labelled.find((x) => x.id === 's1-double-charge')!
    const ok = scoreGoldenCase('stage1', c, { category: 'bug', severity: 'high', eb_primary: 'dup' })
    expect(ok).toMatchObject({ score: 1, passed: true, got: { eb_primary: 'dup' } })
    const miss = scoreGoldenCase('stage1', c, { category: 'bug', severity: 'high', eb_primary: 'exp' })
    expect(miss.passed).toBe(false)
    expect(miss.score).toBeCloseTo(2 / 3)
  })
})

describe('the Stage 1 breakdown backfill', () => {
  it('accepts only its own mode, a week at most and 40 reports a call', () => {
    expect(parseStage1BackfillRequest({ mode: 'x' }).ok).toBe(false)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE })).toEqual({
      ok: true,
      value: { projectId: null, days: 7, limit: 25, before: null, dryRun: false, redo: false, redoDead: false },
    })
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, days: 8 }).ok).toBe(false)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, limit: STAGE1_BACKFILL_LIMIT_MAX + 1 }).ok).toBe(false)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, projectId: 'nope' }).ok).toBe(false)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, before: 'yesterday-ish' }).ok).toBe(false)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, dryRun: 'yes' }).ok).toBe(false)
  })

  it('a redo reaches back 30 days and is asked for by name only', () => {
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, redo: true })).toMatchObject({ ok: true, value: { redo: true, days: 30 } })
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, redo: true, days: 30 }).ok).toBe(true)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, redo: true, days: 31 }).ok).toBe(false)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, redo: 'yes' }).ok).toBe(false)
  })

  it("reads what live Stage 1's prompt reads, and logs its cost apart from the extract-only run", () => {
    for (const col of ['description', 'user_intent', 'user_category', 'environment', 'console_logs', 'network_logs', 'custom_metadata', 'reporter_feeling']) {
      expect(STAGE1_BACKFILL_COLUMNS.split(', ')).toContain(col)
    }
    // No summary: live Stage 1 runs before any summary exists.
    expect(STAGE1_BACKFILL_COLUMNS.split(', ')).not.toContain('summary')
    expect(STAGE1_BACKFILL_FUNCTION).not.toBe(STAGE1_EXTRACT_BACKFILL_FUNCTION)
    expect(STAGE1_EXTRACT_BACKFILL_FUNCTION).toBe('fast-filter:breakdown-backfill')
  })

  const row = (over: Record<string, unknown> = {}) => ({
    id: 'r1',
    project_id: 'p1',
    created_at: '2026-12-08T00:00:00Z',
    status: 'classified',
    source: 'widget',
    stage1_model: 'gpt-6.1-luna',
    description: 'I press Pay and nothing happens',
    extracted_symptoms: { symptom: 'Pay does nothing', action: 'Paying', expected: 'Order placed', actual: 'Nothing' },
    ...over,
  })

  it('skips what fast-filter itself would not label', () => {
    expect(stage1BackfillSkip(row(), 'heuristic')).toBeNull()
    expect(stage1BackfillSkip(row({ eb_primary: 'ack' }), 'heuristic')).toBe('has_breakdown')
    expect(stage1BackfillSkip(row({ status: 'dismissed' }), 'heuristic')).toBe('dismissed')
    expect(stage1BackfillSkip(row({ restricted_at: '2026-12-08T00:00:00Z' }), 'heuristic')).toBe('restricted')
    expect(stage1BackfillSkip(row({ lane: 'signal' }), 'heuristic')).toBe('signal')
    expect(stage1BackfillSkip(row({ signal_promoted_at: '2026-12-08T00:00:00Z' }), 'heuristic')).toBe('signal')
    expect(stage1BackfillSkip(row({ stage1_model: 'heuristic' }), 'heuristic')).toBe('no_model')
    // The report itself is read now, so an empty extract is no reason to skip; no words at all is.
    expect(stage1BackfillSkip(row({ extracted_symptoms: { symptom: 'unknown' } }), 'heuristic')).toBeNull()
    expect(stage1BackfillSkip(row({ description: ' ', user_intent: null }), 'heuristic')).toBe('no_text')
    expect(stage1BackfillSkip(row({ description: '', user_intent: 'Paying for an order' }), 'heuristic')).toBeNull()
  })

  it('a redo reads again only first reads that came from the extract alone', () => {
    const first = (input?: string) => ({ eb_primary: 'dead', experience: { source: 'stage1', ...(input ? { first_read_input: input } : {}) } })
    // Unmarked, with the extract-only backfill's line: read again.
    expect(stage1RedoSkip(row(first()), 'heuristic', true)).toBeNull()
    expect(stage1RedoSkip(row(first('extract')), 'heuristic', false)).toBeNull()
    // Unmarked with no such line was live Stage 1's: already a body read. Marked body: done.
    expect(stage1RedoSkip(row(first()), 'heuristic', false)).toBe('read_body')
    expect(stage1RedoSkip(row(first('body')), 'heuristic', true)).toBe('read_body')
    // A diagnosis, a person's, a rule's label, or none at all: never touched.
    for (const source of ['stage2', 'person', 'signal_rule', 'check_rule', 'reporter']) {
      expect(stage1RedoSkip(row({ eb_primary: 'dead', experience: { source } }), 'heuristic', true)).toBe('not_first_read')
    }
    expect(stage1RedoSkip(row(), 'heuristic', true)).toBe('not_first_read')
    // The same exclusions as the backfill.
    expect(stage1RedoSkip(row({ ...first(), status: 'dismissed' }), 'heuristic', true)).toBe('dismissed')
    expect(stage1RedoSkip(row({ ...first(), restricted_at: '2026-12-08T00:00:00Z' }), 'heuristic', true)).toBe('restricted')
    expect(stage1RedoSkip(row({ ...first(), stage1_model: 'heuristic' }), 'heuristic', true)).toBe('no_model')
  })

  it("a redo's write lands only while the report still carries that same first read", async () => {
    const seed = (exp: Record<string, unknown>, code = 'dead') => makeFakeDb({ reports: [{ id: 'r1', eb_primary: code, experience: exp }] })
    const cols = stage1ExperienceColumns({ ...QUICK_SORT, eb_primary: 'exp' }, { ...WIDGET_REPORT, eb_primary: 'dead', experience: { source: 'stage1' } })!
    const still = seed({ source: 'stage1' })
    expect(await writeExperience(still as never, 'r1', cols, vi.fn(), { onlyIfFirstRead: 'dead' })).toBe(true)
    expect(still.tables.reports[0]).toMatchObject({ eb_primary: 'exp', experience: { source: 'stage1', first_read_input: 'body' } })
    // Stage 2 or a person wrote in between: nothing changes, and the call says so.
    for (const db of [seed({ source: 'stage2' }), seed({ source: 'stage1' }, 'mis')]) {
      expect(await writeExperience(db as never, 'r1', cols, vi.fn(), { onlyIfFirstRead: 'dead' })).toBe(false)
      expect(db.tables.reports[0]!.eb_primary).not.toBe('exp')
    }
  })
})

describe("Mushi Mushi's own check findings: none by fixed rule", () => {
  const OWNER = '9000000a-0000-4000-8000-000000000000'
  const P = '2000000b-0000-4000-8000-000000000000'
  beforeAll(() => vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OWNER : undefined) } }))
  afterAll(() => vi.unstubAllGlobals())

  it('names none for a security check, an advisory and a library update; ai_scan and the rest get no rule', () => {
    for (const source of ['security_check', 'security_advisory', 'library_modernizer']) {
      expect(breakdownForCheckFinding(source)).toBe('none')
      const cols = checkFindingExperienceColumns({ source })!
      expect(cols.eb_primary).toBe('none')
      expect(cols.eb_secondary).toBeNull()
      expect(cols.experience).toMatchObject({ source: 'check_rule', p_method: 'rule', status: 'predicted', evidence: [CHECK_RULE_EVIDENCE] })
      expect(cols.experience.grade!.level).toBe('E0')
    }
    for (const source of ['ai_scan', 'code_audit', 'widget', 'sentry', null]) {
      expect(breakdownForCheckFinding(source)).toBeNull()
      expect(checkFindingExperienceColumns({ source })).toBeNull()
    }
    expect(CHECK_RULE_EVIDENCE).toBe('A check found this; nobody ran into it')
  })

  it('counts as a breakdown by rule in the coverage, never as a diagnosis', () => {
    const cols = checkFindingExperienceColumns({ source: 'security_check' })!
    expect(aggregateBreakdownCoverage([{ eb_primary: cols.eb_primary, experience: cols.experience }])).toEqual({ total: 1, diagnosed: 0, provisional: 0, other: 1, missing: 0 })
  })

  const seed = (ring: 0 | 1, eb: string | null = null) => makeFakeDb({
    reports: [{ id: 'r1', project_id: P, source: 'security_check', eb_primary: eb, experience: {} }],
    release_flags: [],
    project_settings: [{ project_id: P, release_ring: ring }],
    projects: [{ id: P, owner_id: OWNER }],
  })

  it('stamps a filed finding while ebt_v1 is on, only when it has no breakdown, and never throws', async () => {
    resetRolloutCache()
    const on = seed(0)
    expect(await stampCheckFindingBreakdown(on as never, P, 'r1', { source: 'security_check' }, vi.fn())).toBe(true)
    expect(on.tables.reports[0]).toMatchObject({ eb_primary: 'none' })
    resetRolloutCache()
    const kept = seed(0, 'mis')
    await stampCheckFindingBreakdown(kept as never, P, 'r1', { source: 'security_check' }, vi.fn())
    expect(kept.tables.reports[0]!.eb_primary).toBe('mis')
    resetRolloutCache()
    const off = seed(1)
    expect(await stampCheckFindingBreakdown(off as never, P, 'r1', { source: 'security_check' }, vi.fn())).toBe(false)
    expect(off.tables.reports[0]!.eb_primary).toBeNull()
    expect(await stampCheckFindingBreakdown(on as never, P, 'r1', { source: 'ai_scan' }, vi.fn())).toBe(false)
    const broken = { from: () => { throw new Error('db down') } }
    await expect(stampCheckFindingBreakdown(broken as never, P, 'r1', { source: 'security_check' }, vi.fn())).resolves.toBe(false)
  })
})

describe('a first read that moves a bug up Fix first goes on to Stage 2 (P1-B.3, 2026-12-09)', () => {
  it('names mis, reg and dup as the Fix first codes', () => {
    expect([...FIX_FIRST_CODES]).toEqual(['mis', 'reg', 'dup'])
  })

  it('checks a first read of mis, reg or dup whatever the report says about its clarity', () => {
    for (const code of ['mis', 'reg', 'dup']) {
      expect(firstReadNeedsCheck({ eb_primary: code, confidence: 0.99 }, { eb_primary: null })).toBe(true)
    }
  })

  it('lets every other first read stop at Stage 1 as before', () => {
    for (const code of ['exp', 'body', 'wait', 'none', 'lang', undefined, 'bogus']) {
      expect(firstReadNeedsCheck({ eb_primary: code }, { eb_primary: null })).toBe(false)
    }
    expect(firstReadNeedsCheck(null, { eb_primary: null })).toBe(false)
  })

  it('also checks it when the stored breakdown is an earlier first read (a retried run)', () => {
    expect(firstReadNeedsCheck({ eb_primary: 'mis' }, { eb_primary: 'exp', experience: { source: 'stage1' } })).toBe(true)
  })

  it('does not check it when a person, a rule or the reporter set the breakdown', () => {
    for (const source of ['person', 'reporter', 'signal_rule', 'check_rule', 'stage2']) {
      expect(firstReadNeedsCheck({ eb_primary: 'mis' }, { eb_primary: 'exp', experience: { source } })).toBe(false)
    }
  })

  it('fast-filter forces Stage 2 with it, before the confidence stop, only where Stage 1 was asked for a breakdown', () => {
    const src = readFileSync(join(__dirname, '../../supabase/functions/fast-filter/index.ts'), 'utf8')
    const force = src.indexOf('stage1Breakdown && !usedHeuristic && firstReadNeedsCheck(ruledFirstRead(classification)')
    const stop = src.indexOf('(classification.confidence > confidenceThreshold && !forceStage2)')
    expect(force).toBeGreaterThan(0)
    expect(stop).toBeGreaterThan(force)
    // The force waits on firstReadCheckAllowed (first-read-check.test.ts pins it): always on Mushi
    // Mushi's key, within the app's own verdict when its own key pays; a failed read answers no.
    const block = src.slice(force, stop)
    expect(block).toMatch(/if \(await firstReadCheckAllowed\(db, projectId\)\) \{\s*forceStage2 = true\s*firstReadCheck = true/)
  })

  it('Stage 2 that agrees with the first read still takes it over: the source becomes stage2', () => {
    const report = { description: 'x', eb_primary: 'mis', experience: { source: 'stage1', primary: 'mis' } }
    const cols = experienceColumns({ primary: 'mis', evidence: ['same'] }, 'stage2', report as never)!
    expect(cols.experience.source).toBe('stage2')
  })
})
