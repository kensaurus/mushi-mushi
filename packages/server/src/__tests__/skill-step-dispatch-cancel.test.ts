/**
 * FILE: skill-step-dispatch-cancel.test.ts
 * PURPOSE: Console QA #24, the dispatch side. A skill pipeline cancelled from
 *          the console must not start a Cursor Cloud agent, and an agent
 *          created while the cancel landed is stopped at once. A late
 *          dispatch never reopens a step the cancel closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

import { dispatchPluginEvent } from '../../supabase/functions/_shared/plugins.ts'

const P = '1000000a-0000-4000-8000-0000000000c1'
const RUN = '4000000a-0000-4000-8000-0000000000c1'

let db: FakeDb
const calls: Array<{ url: string; method: string }> = []

function seed(runStatus: string) {
  db = makeFakeDb({
    project_plugins: [],
    project_settings: [{ project_id: P, cursor_api_key_ref: 'crsr_test_key', cursor_default_model: 'grok-4.7', github_repo_url: 'https://github.com/o/r' }],
    skill_pipeline_runs: [{ id: RUN, project_id: P, status: runStatus }],
    skill_pipeline_step_runs: [{ id: 's0', run_id: RUN, step_index: 0, status: 'running' }],
    plugin_dispatch_log: [],
  })
}

const payload = { runId: RUN, stepIndex: 0, skillSlug: 'debug-error', contextPacket: '# packet', projectId: P }

beforeEach(() => {
  calls.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    if (url.endsWith('/v1/agents') && init?.method === 'POST') {
      return new Response(JSON.stringify({ agent: { id: 'bc-new' }, run: { id: 'run_1', agentId: 'bc-new', status: 'CREATING' } }), { status: 201 })
    }
    return new Response(JSON.stringify({ id: 'run_1' }), { status: 200 })
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('skill pipeline step dispatch after Cancel', () => {
  it('does not create an agent for a cancelled run', async () => {
    seed('aborted')
    await dispatchPluginEvent(db as never, P, 'skill_pipeline.step.dispatched', payload)
    expect(calls.filter((c) => c.url.includes('api.cursor.com'))).toEqual([])
  })

  it('creates the agent and records it while the run is open', async () => {
    seed('running')
    await dispatchPluginEvent(db as never, P, 'skill_pipeline.step.dispatched', payload)
    expect(calls.some((c) => c.url.endsWith('/v1/agents') && c.method === 'POST')).toBe(true)
    expect(db.tables.skill_pipeline_step_runs[0]).toMatchObject({ status: 'running', agent_ref: 'bc-new' })
  })

  it('a repo a person must clean first: no agent, the step says why, and one line in the delivery log', async () => {
    seed('running')
    await db.from('reports').insert({ id: 'ai1', project_id: P, source: 'ai_scan', pattern_key: 'ai_scan:agent_autorun_planted:x', status: 'new' })
    await dispatchPluginEvent(db as never, P, 'skill_pipeline.step.dispatched', payload)
    expect(calls.filter((c) => c.url.includes('api.cursor.com'))).toEqual([])
    expect(db.tables.skill_pipeline_step_runs[0]).toMatchObject({ status: 'failed', notes: expect.stringContaining('Remove it by hand first') })
    expect(db.tables.plugin_dispatch_log).toEqual([
      expect.objectContaining({ event: 'skill_pipeline.step.dispatched', status: 'error', next_retry_at: null, response_excerpt: expect.stringMatching(/^Not started: .*Remove it by hand first/) }),
    ])
  })

  it('one lost read does not lose the step; a lasting outage starts nothing and says so', async () => {
    const quickRetries = () => {
      const real = globalThis.setTimeout
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => (ms === 1_000 || ms === 3_000 ? (fn(), 0) : real(fn, ms))) as never)
    }
    let failures = 1
    const failRead = (t: string) => (t === 'reports' && failures-- > 0 ? { code: '', message: 'TypeError: fetch failed' } : null)
    quickRetries()
    seed('running')
    db.options.failRead = failRead
    await dispatchPluginEvent(db as never, P, 'skill_pipeline.step.dispatched', payload)
    expect(db.tables.skill_pipeline_step_runs[0]).toMatchObject({ status: 'running', agent_ref: 'bc-new' })

    calls.length = 0
    seed('running')
    failures = Infinity
    db.options.failRead = failRead
    await dispatchPluginEvent(db as never, P, 'skill_pipeline.step.dispatched', payload)
    expect(calls.filter((c) => c.url.includes('api.cursor.com'))).toEqual([])
    expect(db.tables.skill_pipeline_step_runs[0]).toMatchObject({ status: 'failed', notes: expect.stringContaining('could not read') })
    expect(db.tables.plugin_dispatch_log).toHaveLength(1)
    vi.restoreAllMocks()
  })

  it('stops an agent created while the cancel landed, and keeps the step closed', async () => {
    seed('running')
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET' })
      if (url.endsWith('/v1/agents') && init?.method === 'POST') {
        // The console cancel lands while Cursor creates the agent.
        db.tables.skill_pipeline_runs[0]!.status = 'aborted'
        db.tables.skill_pipeline_step_runs[0]!.status = 'skipped'
        return new Response(JSON.stringify({ agent: { id: 'bc-new' }, run: { id: 'run_1', agentId: 'bc-new' } }), { status: 201 })
      }
      return new Response(JSON.stringify({ id: 'run_1' }), { status: 200 })
    }))
    await dispatchPluginEvent(db as never, P, 'skill_pipeline.step.dispatched', payload)
    expect(calls.some((c) => c.url.endsWith('/v1/agents/bc-new/runs/run_1/cancel') && c.method === 'POST')).toBe(true)
    expect(db.tables.skill_pipeline_step_runs[0]?.status).toBe('skipped')
  })
})
