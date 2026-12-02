/**
 * FILE: packages/server/src/__tests__/fine-tune-openai-file-delete.test.ts
 * PURPOSE: The training file uploaded to OpenAI is deleted once the fine-tune
 *          job ends (succeeded, failed or cancelled), once, and a failed
 *          delete never fails the poll. OpenAI keeps `/v1/files` until
 *          deleted, outside zero data retention.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[level] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: vi.fn(async () => ({ key: 'sk-test', source: 'byok', hint: 'test' })),
}))

const fetchMock = vi.fn()
beforeEach(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const baseJob = {
  id: 'job-1', project_id: 'p1', base_model: 'openai:gpt-4o-mini', export_storage_path: 'x.jsonl',
  metrics: { vendor: 'openai', vendor_job_id: 'ftjob-1', vendor_file_id: 'file-abc' }, fine_tuned_model_id: null,
}

function fakeDb() {
  const updates: Array<Record<string, unknown>> = []
  const db = { from: () => ({ update: (p: Record<string, unknown>) => { updates.push(p); return { eq: async () => ({ error: null }) } } }) }
  return { db: db as never, updates }
}

function answer(status: string, deleteStatus = 200) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response('{"deleted":true}', { status: deleteStatus })
    return new Response(JSON.stringify({ status, fine_tuned_model: status === 'succeeded' ? 'ft:m' : null }), { status: 200 })
  })
}

const deletes = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE').map(([url]) => String(url))

describe('OpenAI fine-tune training file', () => {
  for (const status of ['succeeded', 'failed', 'cancelled']) {
    it(`is deleted when the job has ${status}, and the time is kept on the job`, async () => {
      const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
      answer(status)
      const { db, updates } = fakeDb()
      await getAdapter('openai').poll(db, baseJob as never)
      expect(deletes()).toEqual(['https://api.openai.com/v1/files/file-abc'])
      expect((updates[0].metrics as Record<string, unknown>).vendor_file_deleted_at).toEqual(expect.any(String))
      expect((updates[0].metrics as Record<string, unknown>).vendor_job_id).toBe('ftjob-1')
    })
  }

  it('is kept while the job still runs, and never deleted twice', async () => {
    const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
    answer('running')
    await getAdapter('openai').poll(fakeDb().db, baseJob as never)
    answer('succeeded')
    await getAdapter('openai').poll(fakeDb().db, { ...baseJob, metrics: { ...baseJob.metrics, vendor_file_deleted_at: '2026-12-02T00:00:00Z' } } as never)
    expect(deletes()).toEqual([])
  })

  it('a failed delete is recorded and the poll still answers', async () => {
    const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
    answer('succeeded', 500)
    const { db, updates } = fakeDb()
    const out = await getAdapter('openai').poll(db, baseJob as never)
    expect(out.status).toBe('succeeded')
    expect((updates[0].metrics as Record<string, unknown>).vendor_file_delete_error).toBe('HTTP 500')
    answer('failed', 404)
    const second = fakeDb()
    await getAdapter('openai').poll(second.db, baseJob as never)
    expect((second.updates[0].metrics as Record<string, unknown>).vendor_file_deleted_at).toEqual(expect.any(String))
  })

  it('the classifier call keeps nothing at OpenAI (store:false)', async () => {
    const { getAdapter } = await import('../../supabase/functions/_shared/fine-tune-vendor.ts')
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: '{"category":"bug"}' } }] }), { status: 200 }))
    await getAdapter('openai').predict({} as never, { ...baseJob, fine_tuned_model_id: 'ft:m' } as never, { description: 'd', user_category: 'bug' } as never)
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)).store).toBe(false)
  })
})
