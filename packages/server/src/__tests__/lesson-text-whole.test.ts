/**
 * A lesson's text ends where a sentence ends. The clusterer asked for a rule of
 * at most 200 characters and the model stopped at the 200th, so an agent read
 * "ensure screen readers can announce" and no more (seen live, 2026-12-30).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ZodTypeAny } from 'zod'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const FIRST = 'Whenever an item can be selected, expose its selected state through the matching accessibility API.'
const RULE = `${FIRST} Do not only store or style the selection visually; ensure screen readers can announce the change, also after the list was filtered or sorted again.`

const h = vi.hoisted(() => {
  const state = {
    db: null as unknown,
    served: [] as Array<(req: Request) => Promise<Response>>,
    answer: {} as Record<string, unknown>,
    text: { text: '', finishReason: 'stop' },
  }
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: (fn: (req: Request) => Promise<Response>) => { state.served.push(fn) } }
  return state
})

/** What a model does with a length limit: it writes until the limit, then stops. */
function stopAtLimits(schema: ZodTypeAny, answer: Record<string, unknown>): Record<string, unknown> {
  const shape = (schema as unknown as { shape: Record<string, { maxLength?: number | null }> }).shape
  return Object.fromEntries(Object.entries(answer).map(([k, v]) => {
    const max = shape[k]?.maxLength
    return [k, typeof v === 'string' && max ? v.slice(0, max) : v]
  }))
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (fn: unknown) => fn }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (original) => ({ ...(await original<object>()), requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/llm-usage.ts', () => ({ recordLlmUsage: vi.fn(async () => ({ error: null })) }))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', async (original) => ({
  ...(await original<object>()),
  claudeGenerateObject: vi.fn(async (o: { schema: ZodTypeAny }) => ({ object: o.schema.parse(stopAtLimits(o.schema, h.answer)) })),
  claudeGenerateText: vi.fn(async () => ({ ...h.text, usage: { promptTokens: 1, completionTokens: 1 } })),
}))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', async (original) => ({
  ...(await original<object>()),
  withAnthropicOrOpenAi: async (_db: unknown, _p: string, claude: (key: unknown) => Promise<unknown>) => ({ result: await claude({ key: 'fake', source: 'byok', model: 'claude-test' }) }),
}))

await import('../../supabase/functions/mistake-clusterer/index.ts')
await import('../../supabase/functions/mistake-summarizer/index.ts')
const [clusterer, summarizer] = h.served
const post = (body: unknown) => new Request('https://api.test/fn', { method: 'POST', body: JSON.stringify(body) })

let db: FakeDb
const lessons = (): Row[] => db.tables.lessons ?? []
const cluster = (): Row => db.tables.mistake_clusters![0]!

beforeEach(() => {
  h.answer = { coherence_score: 1, cluster_name: 'Selection is silent', cluster_summary: 'Selecting is silent.', suggested_rule: RULE, severity: 'warn' }
  const report = { title: 'Selection is silent', description: 'Nothing is announced.', category: 'bug', severity: 'high', restricted_at: null }
  h.db = db = makeFakeDb({
    lessons: [],
    reports: [],
    mistake_clusters: [{ id: 'cluster-1', project_id: PROJECT, status: 'candidate', cluster_size: 3, severity_distribution: {}, name: null }],
    report_cluster_membership: [1, 2, 3].map((n) => ({ report_id: `report-${n}`, cluster_id: 'cluster-1', distance: 0.1, reports: report })),
  }, { autoId: true, rpc: () => [] })
})

describe('the clusterer files whole sentences', () => {
  it('keeps a rule longer than 200 characters whole, in the lesson and on its cluster', async () => {
    expect(RULE.length).toBeGreaterThan(200)
    expect((await clusterer!(post({ runCoherence: true }))).status).toBe(200)
    expect(lessons()).toMatchObject([{ rule_text: RULE }])
    expect(cluster().suggested_rule).toBe(RULE)
  })

  it('keeps a summary longer than 400 characters whole', async () => {
    const summary = `${'Selecting a row in the list says nothing to a screen reader. '.repeat(7)}It came back after every redesign.`
    expect(summary.length).toBeGreaterThan(400)
    h.answer.cluster_summary = summary
    await clusterer!(post({ runCoherence: true }))
    expect(lessons()).toMatchObject([{ summary_paragraph: summary }])
  })

  it('ends an endless rule at its last whole sentence', async () => {
    h.answer.suggested_rule = `${FIRST} ${'and also check this and that '.repeat(40)}`
    await clusterer!(post({ runCoherence: true }))
    expect(lessons()).toMatchObject([{ rule_text: FIRST }])
  })

  it('files nothing when there is no whole sentence to keep, and asks again next time', async () => {
    h.answer.suggested_rule = 'and also check this and that '.repeat(40)
    await clusterer!(post({ runCoherence: true }))
    expect(lessons()).toEqual([])
    expect(cluster()).toMatchObject({ status: 'candidate' })
    expect(cluster().suggested_rule ?? null).toBeNull()
  })
})

describe('the summarizer stores whole sentences', () => {
  const lesson = { id: 'lesson-1', project_id: PROJECT, rule_text: 'The rule as it was.', severity: 'warn', sample_report_ids: [], mistake_clusters: { name: 'Selection is silent', summary: 'Silent.' } }
  const essay = async (text: string, finishReason: string) => {
    db.tables.lessons = [{ ...lesson, full_essay: 'The guide as it was.' }]
    h.text = { text, finishReason }
    return summarizer!(post({ lesson_id: 'lesson-1', views: ['essay'] }))
  }

  it.each(['max_tokens', 'length'])('drops the half sentence of an answer that ran out of room (%s)', async (reason) => {
    expect((await essay('Announce the change. Then test it with a scr', reason)).status).toBe(200)
    expect(lessons()[0]!.full_essay).toBe('Announce the change.')
  })

  it('keeps what was stored when the answer has no whole sentence', async () => {
    expect((await essay('Announce the change to every scr', 'max_tokens')).status).toBe(200)
    expect(lessons()[0]!.full_essay).toBe('The guide as it was.')
  })

  it('leaves a finished answer as it is, full stop or not', async () => {
    await essay('Announce the change. Test it with a screen reader', 'end_turn')
    expect(lessons()[0]!.full_essay).toBe('Announce the change. Test it with a screen reader')
  })
})
