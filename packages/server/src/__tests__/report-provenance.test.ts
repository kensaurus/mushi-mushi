/**
 * How a finding is known and how sure it is (ADR 0143): what a filing caller may say, what only a stored
 * verification can say, and the counts the console reads.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { evidenceMetadata, levelOf, parseProvenanceFilter, provenanceColumns, provenanceConflict, verdictFor, verdictsOf } from '../../supabase/functions/_shared/report-provenance.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop, createLogger: () => noop }
})
let verdicts: typeof import('../../supabase/functions/_shared/audit-verdicts.ts')
let line: typeof import('../../supabase/functions/_shared/read-in-code.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
  verdicts = await import('../../supabase/functions/_shared/audit-verdicts.ts')
  line = await import('../../supabase/functions/_shared/read-in-code.ts')
})

const P = '10000000-0000-4000-8000-000000000001'
const RUN = '20000000-0000-4000-8000-000000000001'
const CHECK = '20000000-0000-4000-8000-000000000002'
const answer = (list: unknown[]) => 'Read: acme/app.\n\n```json\n' + JSON.stringify({ verdicts: list }) + '\n```'

describe('the verdict on one finding', () => {
  const list = verdictsOf(answer([
    { finding: '1. Raw error shown to the person', verdict: 'confirmed' },
    { finding: '2. Missing index', verdict: 'rejected' },
    { finding: 3, verdict: 'confirmed' },
    { finding: '4. Twice', verdict: 'confirmed' },
    { finding: 'Twice', verdict: 'rejected' },
    { finding: '5. Odd', verdict: 'maybe' },
  ]))

  it('matches by title, or by number alone', () => {
    expect(verdictFor(list, 'Raw error shown to the person')).toBe('confirmed')
    expect(verdictFor(list, '1. raw error, shown to the person!')).toBe('confirmed')
    expect(verdictFor(list, '2')).toBe('rejected')
    expect(verdictFor(list, 'Finding 3: The third one')).toBe('confirmed')
  })

  it('says nothing rather than guess: another title under that number, two answers that disagree, an unknown verdict', () => {
    expect(verdictFor(list, '1. Something else entirely')).toBeNull()
    expect(verdictFor(list, 'Twice')).toBeNull()
    expect(verdictFor(list, '5')).toBeNull()
    expect(verdictFor(list, 'Never listed')).toBeNull()
    expect(verdictsOf('I could not read the repository.')).toEqual([])
    expect(verdictsOf(null)).toEqual([])
  })
})

describe('what a filed finding gets', () => {
  const audit = (verdict: 'confirmed' | 'rejected' | null, authorModel: string | null = 'gemini-3-pro') => ({ skill: 'plan-rls-audit', verdict, verifyRunId: verdict ? CHECK : null, authorModel, checkerModel: verdict ? 'claude-opus-5-5' : null })

  it("an agent's finding is inferred and suspected until something checked it", () => {
    expect(provenanceColumns({}, { agent: true, audit: null })).toEqual({ known_by: 'inferred', evidence_level: 'suspected', evidence_checks: [] })
    expect(provenanceColumns({}, { agent: true, audit: audit(null) })).toEqual({ known_by: 'inferred', evidence_level: 'suspected', evidence_checks: [], author_model: 'gemini-3-pro', detector: 'audit:plan-rls-audit' })
    expect(provenanceColumns({}, { agent: true, audit: audit('rejected') }).evidence_level).toBe('suspected')
    expect(provenanceColumns({ riskKind: 'security' }, { agent: true, audit: audit('confirmed') })).toEqual({ known_by: 'inferred', evidence_level: 'verified', evidence_checks: ['second_model'], author_model: 'gemini-3-pro', checked_by: 'claude-opus-5-5', risk_kind: 'security', detector: 'audit:plan-rls-audit' })
  })

  it('a confirmation of a finding whose author is not recorded is no second model: it stays suspected, and says why', () => {
    const unknown = audit('confirmed', null)
    expect(provenanceColumns({}, { agent: true, audit: unknown })).toMatchObject({ evidence_level: 'suspected', evidence_checks: [] })
    expect(evidenceMetadata({ auditRun: { id: RUN, finding: '1' } }, unknown)).toMatchObject({ verdict: 'confirmed', not_counted: 'author model not recorded' })
  })

  it('reproduced does not mean a second model read it, and verified never means it happened', () => {
    expect(levelOf(['reproduced'])).toBe('reproduced')
    expect(levelOf(['second_model'])).toBe('verified')
    expect(levelOf(['fixed_rule'])).toBe('verified')
    expect(levelOf([])).toBe('suspected')
    expect(provenanceColumns({ reproduced: 'Signed in as a viewer and saved the form.' }, { agent: true, audit: null }).evidence_checks).toEqual(['reproduced'])
  })

  it('made to happen is observed and reproduced, and its steps are kept', () => {
    const input = { reproduced: 'Signed in as a viewer and saved the form.' }
    expect(provenanceColumns(input, { agent: true, audit: null })).toEqual({ known_by: 'observed', evidence_level: 'reproduced', evidence_checks: ['reproduced'] })
    expect(evidenceMetadata(input, null)).toEqual(input)
    expect(provenanceConflict({ ...input, knownBy: 'inferred' })).toMatch(/was observed, not inferred/)
  })

  it("a person's own report says nothing about evidence", () => {
    expect(provenanceColumns({}, { agent: false, audit: null })).toEqual({})
    expect(evidenceMetadata({}, null)).toBeNull()
  })

  it('the list filters take only the words there are', () => {
    const of = (q: Record<string, string>) => parseProvenanceFilter((n) => q[n])
    expect(of({ known_by: 'inferred', evidence_level: 'verified' })).toEqual({ ok: true, filter: { known_by: 'inferred', evidence_level: 'verified' } })
    expect(of({})).toEqual({ ok: true, filter: {} })
    expect(of({ evidence_level: 'certain' })).toMatchObject({ ok: false, message: expect.stringContaining('suspected, verified, reproduced') })
  })
})

function seed(over: { avoid_family?: string | null; status?: string } = {}): FakeDb {
  return makeFakeDb({
    skill_pipeline_runs: [
      { id: RUN, project_id: P, root_skill_slug: 'plan-rls-audit', verifies_run_id: null, status: 'completed' },
      { id: CHECK, project_id: P, root_skill_slug: 'plan-rls-audit', verifies_run_id: RUN, avoid_family: 'claude', status: 'completed', created_at: '2026-12-17T00:00:00Z', ...over },
    ],
    skill_pipeline_step_runs: [{ id: 's0', run_id: RUN, step_index: 0, status: 'passed', model: 'gemini-3-pro', output: 'the audit' }, { id: 's1', run_id: CHECK, status: 'passed', model: 'claude-opus-5-5', output: answer([{ finding: '1. Open table', verdict: 'confirmed' }, { finding: '2. Not real', verdict: 'rejected' }]) }],
    reports: [],
  }, { autoId: true })
}

describe('audit-verdicts', () => {
  it("reads the verdict another family gave, for this app's audit only", async () => {
    const db = seed()
    expect(await verdicts.auditVerdict(db as never, P, RUN, 'Open table')).toEqual({ skill: 'plan-rls-audit', verdict: 'confirmed', verifyRunId: CHECK, authorModel: 'gemini-3-pro', checkerModel: 'claude-opus-5-5' })
    expect(await verdicts.auditVerdict(db as never, P, RUN, 'Never checked')).toEqual({ skill: 'plan-rls-audit', verdict: null, verifyRunId: null, authorModel: 'gemini-3-pro', checkerModel: null })
    expect(await verdicts.auditVerdict(db as never, '10000000-0000-4000-8000-000000000009', RUN, 'Open table')).toBe('not_found')
    // Naming the verification itself is not naming an audit.
    expect(await verdicts.auditVerdict(db as never, P, CHECK, 'Open table')).toBe('not_found')
  })

  it('a verification that is unfinished, or that did not have to avoid a family, proves nothing', async () => {
    for (const over of [{ status: 'running' }, { avoid_family: null }]) expect(await verdicts.auditVerdict(seed(over) as never, P, RUN, 'Open table')).toMatchObject({ verdict: null })
  })

  it('a finished verification settles the reports already filed, and never lowers what was reproduced', async () => {
    const db = seed()
    const filed = (id: string, finding: string, evidence_level: string) => ({ id, project_id: P, evidence_level, evidence_checks: evidence_level === 'reproduced' ? ['reproduced'] : [], custom_metadata: { source: 'admin_file', evidence: { run_id: RUN, finding } } })
    db.table('reports').push(filed('a', '1. Open table', 'suspected'), filed('b', '2. Not real', 'suspected'), filed('c', '2. Not real', 'reproduced'), filed('d', 'Never checked', 'suspected'))
    expect(await verdicts.applyVerdicts(db as never, { id: CHECK, project_id: P, verifies_run_id: RUN })).toBe(3)
    expect(db.table('reports').map((r) => r.evidence_level)).toEqual(['verified', 'suspected', 'reproduced', 'suspected'])
    expect(db.table('reports')[0]).toMatchObject({ evidence_checks: ['second_model'], author_model: 'gemini-3-pro', checked_by: 'claude-opus-5-5' })
    expect(db.table('reports')[1]!.custom_metadata).toEqual({ source: 'admin_file', evidence: { run_id: RUN, finding: '2. Not real', verdict: 'rejected', verify_run_id: CHECK } })
    // Reproduced stays reproduced, and keeps what made it so.
    expect(db.table('reports')[2]).toMatchObject({ evidence_checks: ['reproduced'] })
  })
})

describe('read in code', () => {
  it('a read that failed is not "0 findings"', async () => {
    const db = makeFakeDb({ reports: [] }, { failRead: () => 'timeout' })
    expect(await line.readInCode(db as never, P)).toBeNull()
  })
})
