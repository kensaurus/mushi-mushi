/**
 * FILE: packages/server/src/__tests__/first-read-r7.test.ts
 * PURPOSE: Review r7 S4 (2026-12-11, lead, on the owner's delegation), the first read:
 *          - border rule R1 checked after the model: Stage 1 answers `eb_workaround`, and a `dead`
 *            whose goal is still reachable is refused in code (its secondary, else `exp`);
 *          - the eval scores what production would store (R1 applied), and the golden set has R1
 *            cases next to a real dead end that must stay `dead`;
 *          - a first read replaced by another first read is kept in `experience.history` (at most
 *            5), and the history survives a diagnosis taking over and a dedup copy does not take it;
 *          - the committed agreement record the console reads is the same file on both sides.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { firstReadNeedsCheck } from '../../supabase/functions/_shared/experience-breakdown.ts'
import {
  FIRST_READ_HISTORY_MAX,
  normalizeFirstReadHistory,
  refuseDeadWithWorkaround,
  ruledFirstRead,
} from '../../supabase/functions/_shared/first-read-rules.ts'
import { experienceColumns, R1_REFUSED_EVIDENCE, stage1ExperienceColumns } from '../../supabase/functions/_shared/experience-writeback.ts'
import { STAGE1_EXPERIENCE_BLOCK, stage1SchemaWithExperience } from '../../supabase/functions/_shared/stage1-prompt.ts'
import { asStored, goldenSet } from '../../supabase/functions/_shared/prompt-eval.ts'
import { scoreGoldenCase } from '../../supabase/functions/_shared/prompt-golden.ts'
import { gateMeasurement, speciesWordsAllowed } from '../../../../apps/admin/src/lib/firstReadAgreement.ts'
import { parseStage1BackfillRequest, STAGE1_BACKFILL_COLUMNS, STAGE1_BACKFILL_MODE, stage1RedoDeadSkip, type Stage1BackfillRow } from '../../supabase/functions/_shared/stage1-breakdown-backfill.ts'

const WIDGET_REPORT = { source: 'widget', description: 'The list sits below a big panel' }

describe('R1 after the model', () => {
  it('refuses dead when the goal is still reachable, taking the secondary or exp', () => {
    expect(refuseDeadWithWorkaround('dead', 'body', true)).toEqual({ primary: 'body', secondary: null, refused: true })
    expect(refuseDeadWithWorkaround('dead', null, true)).toEqual({ primary: 'exp', secondary: null, refused: true })
    // A secondary that is no breakdown is not a replacement.
    expect(refuseDeadWithWorkaround('dead', 'none', true).primary).toBe('exp')
  })

  it('leaves everything else alone: no workaround, an unknown answer, or another code', () => {
    expect(refuseDeadWithWorkaround('dead', 'body', false)).toEqual({ primary: 'dead', secondary: 'body', refused: false })
    expect(refuseDeadWithWorkaround('dead', 'body', undefined).refused).toBe(false)
    expect(refuseDeadWithWorkaround('dead', 'body', 'true').refused).toBe(false)
    expect(refuseDeadWithWorkaround('body', 'dead', true)).toEqual({ primary: 'body', secondary: 'dead', refused: false })
  })

  it('asks Stage 1 for the workaround through one tolerant schema field only, never a prompt line', () => {
    // Lead, 2026-12-11: a prompt line asking every report for a workaround moved the model's own
    // breakdown on unrelated golden cases (stage 1 15/18 on the old set); the schema field alone
    // scored 19/20 with both R1 cases passing (eval-record.json).
    expect(STAGE1_EXPERIENCE_BLOCK).not.toContain('eb_workaround')
    const out = stage1SchemaWithExperience.parse({
      symptom: 's', action: 'a', expected: 'e', actual: 'x', category: 'visual', severity: 'low', confidence: 0.8,
      eb_primary: 'dead', eb_workaround: 'yes',
    })
    // An off-type answer drops the field, never the quick sort.
    expect(out.eb_workaround).toBeUndefined()
    expect(out.eb_primary).toBe('dead')
  })

  it('stores the ruled code, the answer and why, never the refused dead', () => {
    const cols = stage1ExperienceColumns({ eb_primary: 'dead', eb_secondary: 'body', eb_workaround: true, eb_evidence: 'must scroll past a panel' }, WIDGET_REPORT)!
    expect(cols.eb_primary).toBe('body')
    expect(cols.eb_secondary).toBeNull()
    expect(cols.experience.workaround).toBe(true)
    expect(cols.experience.evidence).toEqual(['Quick sort: must scroll past a panel', R1_REFUSED_EVIDENCE])
  })

  it('keeps a real dead end dead', () => {
    const cols = stage1ExperienceColumns({ eb_primary: 'dead', eb_workaround: false }, WIDGET_REPORT)!
    expect(cols.eb_primary).toBe('dead')
    expect(cols.experience.workaround).toBe(false)
    expect(stage1ExperienceColumns({ eb_primary: 'dead' }, WIDGET_REPORT)!.experience).not.toHaveProperty('workaround')
  })

  it('only a first read carries the workaround answer, and a later writer drops it', () => {
    expect(experienceColumns({ primary: 'dead', workaround: true }, 'stage2')!.experience).not.toHaveProperty('workaround')
    const first = stage1ExperienceColumns({ eb_primary: 'body', eb_workaround: true }, WIDGET_REPORT)!
    const diagnosed = experienceColumns({ primary: 'body', evidence: ['x'] }, 'stage2', { ...WIDGET_REPORT, eb_primary: 'body', experience: first.experience })!
    expect(diagnosed.experience).not.toHaveProperty('workaround')
  })

  it('decides the Fix first check on the code that will be stored', () => {
    // dead refused into its secondary mis: that first read moves the bug up Fix first, so it is checked.
    expect(firstReadNeedsCheck(ruledFirstRead({ eb_primary: 'dead', eb_secondary: 'mis', eb_workaround: true }), {})).toBe(true)
    expect(firstReadNeedsCheck(ruledFirstRead({ eb_primary: 'dead', eb_secondary: 'mis', eb_workaround: false }), {})).toBe(false)
    expect(ruledFirstRead(null)).toBeNull()
    const kept = { eb_primary: 'mis', eb_workaround: true }
    expect(ruledFirstRead(kept)).toBe(kept)
  })

  it('keeps the R1 rules out of the experience module api loads (upload budget)', () => {
    const src = readFileSync(join(__dirname, '../../supabase/functions/_shared/experience-breakdown.ts'), 'utf8')
    expect(src).not.toContain('function refuseDeadWithWorkaround')
    expect(src).not.toContain('function normalizeFirstReadHistory')
  })
})

describe('the eval scores what production stores', () => {
  const set = goldenSet('stage1')
  const panel = set.cases.find((c) => c.id === 's1-r1-panel-above-list')!
  const exportCase = set.cases.find((c) => c.id === 's1-r1-export-fails-copy-by-hand')!

  it('has the two R1 cases, synthetic, not accepting dead, beside a crash that stays dead', () => {
    expect(panel.expected.eb_primary).not.toContain('dead')
    expect(exportCase.expected.eb_primary).toEqual(['exp'])
    expect(set.cases.find((c) => c.id === 's1-sentry-checkout-crash-dead')!.expected.eb_primary).toEqual(['dead'])
    for (const c of [panel, exportCase]) expect(String(c.input.url)).toMatch(/\.example\.test\//)
  })

  it('applies R1 to a Stage 1 answer before scoring it', () => {
    const raw = { category: 'confusing', severity: 'low', eb_primary: 'dead', eb_secondary: 'body', eb_workaround: true }
    expect(asStored('stage1', raw)).toMatchObject({ eb_primary: 'body', eb_secondary: null })
    expect(scoreGoldenCase('stage1', panel, asStored('stage1', raw)).passed).toBe(true)
    // Without the workaround the model's dead is what would be stored, and it misses.
    expect(scoreGoldenCase('stage1', panel, asStored('stage1', { ...raw, eb_workaround: false })).passed).toBe(false)
  })

  it('passes other stages and empty answers through', () => {
    const stage2 = { category: 'bug', experience: { primary: 'dead' }, eb_primary: 'dead', eb_workaround: true }
    expect(asStored('stage2', stage2)).toBe(stage2)
    expect(asStored('stage1', null)).toBeNull()
  })
})

describe('first-read history', () => {
  const first = stage1ExperienceColumns({ eb_primary: 'exp', eb_evidence: 'list hard to review' }, WIDGET_REPORT)!
  const stored = { ...WIDGET_REPORT, eb_primary: first.eb_primary, experience: first.experience }

  it('keeps the replaced first read with its own reason when another first read changes the code', () => {
    const redo = stage1ExperienceColumns({ eb_primary: 'body', eb_evidence: 'panel in the way' }, stored)!
    expect(redo.eb_primary).toBe('body')
    expect(redo.experience.history).toHaveLength(1)
    expect(redo.experience.history![0]).toMatchObject({ code: 'exp', why: 'Quick sort: list hard to review' })
    expect(Date.parse(redo.experience.history![0]!.at)).not.toBeNaN()
  })

  it('adds nothing on a first write or when the code stays the same', () => {
    expect(first.experience).not.toHaveProperty('history')
    expect(stage1ExperienceColumns({ eb_primary: 'exp' }, stored)!.experience).not.toHaveProperty('history')
  })

  it('keeps at most five, the newest', () => {
    let report: Record<string, unknown> = stored
    const codes = ['body', 'exp', 'body', 'exp', 'body', 'exp', 'body'] as const
    for (const code of codes) {
      const cols = stage1ExperienceColumns({ eb_primary: code }, report as never)!
      report = { ...WIDGET_REPORT, eb_primary: cols.eb_primary, experience: cols.experience }
    }
    const history = (report.experience as { history: Array<{ code: string }> }).history
    expect(history).toHaveLength(FIRST_READ_HISTORY_MAX)
    expect(history.map((h) => h.code)).toEqual(['exp', 'body', 'exp', 'body', 'exp'])
  })

  it('stays when the diagnosis takes over, and is not recorded as a first-read change', () => {
    const redo = stage1ExperienceColumns({ eb_primary: 'body' }, stored)!
    const afterRedo = { ...WIDGET_REPORT, eb_primary: redo.eb_primary, experience: redo.experience }
    const diagnosed = experienceColumns({ primary: 'mis', evidence: ['toast vs reload'] }, 'stage2', afterRedo)!
    expect(diagnosed.experience.history).toEqual(redo.experience.history)
    expect(diagnosed.experience.relabels![0]).toMatchObject({ from: 'body', to: 'mis', by: 'stage2' })
  })

  it('drops malformed entries when read back', () => {
    expect(normalizeFirstReadHistory([{ code: 'dead', at: 'not a date' }, { code: 'nope', at: '2026-12-10T00:00:00Z' }, null])).toEqual([])
    expect(normalizeFirstReadHistory([{ code: 'dead', at: '2026-12-10T00:00:00Z', why: '  ' }])).toEqual([{ code: 'dead', at: '2026-12-10T00:00:00Z', why: null }])
  })

  it('the dedup copy does not carry the head history to the repeat', () => {
    const src = readFileSync(join(__dirname, '../../supabase/functions/_shared/experience-writeback.ts'), 'utf8')
    expect(src).toMatch(/delete headExp\.relabels\s+\/\/[^\n]*\n\s+delete headExp\.history/)
  })
})

describe('the dead redo: R1 checked on first reads written before it', () => {
  const row = (over: Partial<Stage1BackfillRow>): Stage1BackfillRow => ({ id: 'r', project_id: 'p', created_at: '2026-12-10T00:00:00Z', stage1_model: 'gpt-6-luna', description: 'panel in the way', ...over })

  it('is its own run, over the redo window', () => {
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, redoDead: true })).toMatchObject({ ok: true, value: { redoDead: true, redo: false, days: 30 } })
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, redoDead: true, redo: true }).ok).toBe(false)
    expect(parseStage1BackfillRequest({ mode: STAGE1_BACKFILL_MODE, redoDead: 'yes' }).ok).toBe(false)
  })

  it('reads again only a first read that still names dead, whatever it was read from', () => {
    expect(stage1RedoDeadSkip(row({ eb_primary: 'dead', experience: { source: 'stage1', first_read_input: 'body' } }), 'heuristic')).toBeNull()
    expect(stage1RedoDeadSkip(row({ eb_primary: 'dead', experience: { source: 'stage2' } }), 'heuristic')).toBe('not_first_read')
    expect(stage1RedoDeadSkip(row({ eb_primary: 'exp', experience: { source: 'stage1' } }), 'heuristic')).toBe('not_first_read')
    expect(stage1RedoDeadSkip(row({ eb_primary: 'dead', experience: { source: 'stage1' }, status: 'dismissed' }), 'heuristic')).toBe('dismissed')
  })

  it('selects dead first reads, rewrites only while they are there, and passes the stored breakdown so history is kept', () => {
    expect(STAGE1_BACKFILL_COLUMNS).toContain('experience')
    const src = readFileSync(join(__dirname, '../../supabase/functions/fast-filter/stage1-breakdown-backfill.ts'), 'utf8')
    expect(src).toContain(`q.eq('experience->>source', 'stage1').eq('eb_primary', 'dead')`)
    expect(src).toMatch(/const rewrite = req\.redo \|\| req\.redoDead\s+const landed = rewrite && previous\s+\? await writeExperience\(db, row\.id, cols, warn, \{ onlyIfFirstRead: previous \}\)/)
    expect(src).toContain('stage1ExperienceColumns(object, row)')
  })
})

describe('the committed first-read agreement record', () => {
  const server = readFileSync(join(__dirname, '../../supabase/functions/_shared/first-read-agreement.json'), 'utf8')
  const admin = readFileSync(join(__dirname, '../../../../apps/admin/src/lib/firstReadAgreement.json'), 'utf8')
  const record = JSON.parse(server)

  it('is the same file in the console', () => {
    expect(admin.replace(/\r\n/g, '\n')).toBe(server.replace(/\r\n/g, '\n'))
  })

  it('gates on stored first reads, 30 person-written reports and κ 0.6, and says where each number comes from', () => {
    expect(record).toMatchObject({ bar: 0.6, minN: 30, gatePath: 'stored' })
    expect(gateMeasurement(record)).toMatchObject({ path: 'stored', n: 8, familiesKappa: null, codesKappa: 0.2 })
    for (const m of record.measurements) {
      expect(m.source).toMatch(/^docs\/experience\/(validation|review-2026-12-10-r4-answers)\.md/)
      if (m.familiesKappa !== null) {
        expect(m.familiesKappa).toBeGreaterThanOrEqual(-1)
        expect(m.familiesKappa).toBeLessThanOrEqual(1)
      }
      expect(Number.isInteger(m.n)).toBe(true)
    }
    // Today: not measured on the gate path (n 8 < 30), so first reads show their family only.
    expect(speciesWordsAllowed(record)).toBe(false)
  })

  it('opens the full words only with 30+ reports at or above the bar on the gate path, never on a replay', () => {
    const at = (familiesKappa: number | null, n = 40, path = 'stored') => ({ bar: 0.6, minN: 30, gatePath: 'stored', measurements: [{ path, measuredOn: '2026-12-11', n, familiesKappa }] })
    expect(speciesWordsAllowed(at(0.6))).toBe(true)
    expect(speciesWordsAllowed(at(0.6, 30))).toBe(true)
    expect(speciesWordsAllowed(at(0.59))).toBe(false)
    // Thin evidence fails closed, however high the number.
    expect(speciesWordsAllowed(at(0.95, 29))).toBe(false)
    expect(speciesWordsAllowed(at(null))).toBe(false)
    expect(speciesWordsAllowed(at(0.9, 100, 'body_replay'))).toBe(false)
    expect(speciesWordsAllowed({ bar: 0.6, minN: 30, gatePath: 'stored', measurements: [] })).toBe(false)
    // The newest measurement on the path decides.
    expect(speciesWordsAllowed({
      bar: 0.6,
      minN: 30,
      gatePath: 'stored',
      measurements: [
        { path: 'stored', measuredOn: '2026-12-20', n: 40, familiesKappa: 0.4 },
        { path: 'stored', measuredOn: '2026-12-09', n: 50, familiesKappa: 0.7 },
      ],
    })).toBe(false)
  })
})
