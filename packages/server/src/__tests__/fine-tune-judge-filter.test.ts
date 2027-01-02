// A fine-tuning set of "judge-agreed only" holds the reports whose newest verdict agrees, of its own app.
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.stubGlobal('Deno', { env: { get: () => undefined } })

const DAY = 86_400_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const report = (id: string, project_id = 'p1') => ({
  id, project_id, description: `bug ${id}`, user_category: 'bug', user_intent: null, category: 'bug', severity: 'low', summary: 's', component: 'c',
  confidence: 0.9, restricted_at: null, status: 'new', created_at: ago(3),
})
const verdict = (id: string, report_id: string, classification_agreed: boolean | null, days: number, project_id = 'p1') => ({ id, report_id, classification_agreed, created_at: ago(days), project_id })

const TABLES = {
  reports: ['agreed', 'refused', 'agreed-then-refused', 'refused-then-agreed', 'agreed-then-unsure', 'never-judged', 'judged-elsewhere'].map((id) => report(id)).concat(report('other-app', 'p2')),
  classification_evaluations: [
    verdict('e1', 'agreed', true, 2),
    verdict('e2', 'refused', false, 2),
    // The later one counts, whatever the order of the ids.
    verdict('e9', 'agreed-then-refused', true, 2), verdict('e3', 'agreed-then-refused', false, 1),
    verdict('e8', 'refused-then-agreed', false, 2), verdict('e4', 'refused-then-agreed', true, 1),
    verdict('e5', 'agreed-then-unsure', true, 2), verdict('e6', 'agreed-then-unsure', null, 1),
    verdict('e7', 'judged-elsewhere', true, 1, 'p2'), verdict('e10', 'other-app', true, 1, 'p2'),
  ],
}
const job = { id: 'j', project_id: 'p1', sample_window_days: 30, min_confidence: 0.5, labelled_judge_only: true } as never
const gather = async (db: unknown, over: object = {}) => {
  const { gatherTrainingSamples } = await import('../../supabase/functions/_shared/fine-tune.ts')
  return (await gatherTrainingSamples(db as never, { ...(job as object), ...over } as never)).map((s) => s.id).sort()
}

describe('judge-agreed training samples', () => {
  it('takes only reports whose newest verdict agrees, of this app', async () => {
    expect(await gather(makeFakeDb(TABLES as never))).toEqual(['agreed', 'refused-then-agreed'])
  })

  it('reads no verdict when the job takes every report', async () => {
    const db = makeFakeDb(TABLES as never, { failRead: (t) => (t === 'classification_evaluations' ? 'down' : null) })
    expect(await gather(db, { labelled_judge_only: false })).toHaveLength(7)
  })

  it('stops when the verdicts cannot be read', async () => {
    await expect(gather(makeFakeDb(TABLES as never, { failRead: (t) => (t === 'classification_evaluations' ? 'down' : null) }))).rejects.toThrow('judge filter')
  })
})
