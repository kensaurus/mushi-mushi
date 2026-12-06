import { describe, expect, it } from 'vitest'
import { firstJsonObject, parseInferTarget, runInfer, validateLocalModels, type InferTarget } from './infer.js'
import { parseClaim, validateWorkerConfig } from './protocol.js'

// Local models P0: this machine answers the app's shadow runs on its own model server.

const P1 = '67a6453c-375d-41d7-833a-b33471159442'
const JOB = '9000000a-0000-4000-8000-000000000000'
const TARGET: InferTarget = {
  task: 'fast-filter:stage1',
  model: 'qwen3:8b',
  system: 'You are a triage assistant.',
  user: 'The save button does nothing.',
  schema: { type: 'object', required: ['category', 'severity'], properties: { category: { type: 'string' }, severity: { type: 'string' } } },
  maxTokens: 800,
}
const LOCAL = { baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b'] }

describe('validateLocalModels', () => {
  it('accepts a loopback server and the tags it serves', () => {
    expect(validateLocalModels({ baseUrl: 'http://127.0.0.1:11434/v1/', models: ['qwen3:8b', 'qwen/qwen3.6-35b-a3b'] }))
      .toEqual({ baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b', 'qwen/qwen3.6-35b-a3b'] })
  })

  it('refuses another machine unless allowNetwork says so', () => {
    expect(() => validateLocalModels({ baseUrl: 'http://192.168.1.20:8000/v1', models: ['qwen3:8b'] })).toThrow(/allowNetwork/)
    expect(validateLocalModels({ baseUrl: 'http://192.168.1.20:8000/v1', models: ['qwen3:8b'], allowNetwork: true }).allowNetwork).toBe(true)
  })

  it('refuses a key or password in the URL, a bad tag, an unknown field and a key in place of an env name', () => {
    expect(() => validateLocalModels({ baseUrl: 'http://u:p@127.0.0.1:11434/v1', models: ['qwen3:8b'] })).toThrow()
    expect(() => validateLocalModels({ baseUrl: 'http://127.0.0.1:11434/v1?key=x', models: ['qwen3:8b'] })).toThrow()
    expect(() => validateLocalModels({ baseUrl: 'http://127.0.0.1:11434/v1', models: ['http://evil'] })).toThrow()
    expect(() => validateLocalModels({ baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b'], command: 'x' })).toThrow(/unknown field/)
    expect(() => validateLocalModels({ baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b'], apiKeyEnv: 'sk-live-123' })).toThrow(/apiKeyEnv/)
  })

  it('is part of worker.json', () => {
    const cfg = validateWorkerConfig({ version: 1, localModels: LOCAL, lanes: [{ name: 'glot', projectId: P1, repoDir: '/home/u/glot' }] })
    expect(cfg.localModels).toEqual(LOCAL)
  })
})

describe('the infer claim', () => {
  it('parses a valid infer claim into its exact shape', () => {
    const r = parseClaim({ id: JOB, kind: 'infer', laneId: 'x', model: null, infer: TARGET })
    expect(r).toEqual({ ok: true, value: { agent: null, kind: 'infer', id: JOB, model: null, infer: TARGET } })
  })

  it('refuses a task a local model may never run, a URL as a model, and an oversized prompt', () => {
    expect(parseInferTarget({ ...TARGET, task: 'fix-worker:fix' }).ok).toBe(false)
    expect(parseInferTarget({ ...TARGET, model: 'http://10.0.0.2/x' }).ok).toBe(false)
    expect(parseInferTarget({ ...TARGET, user: 'x'.repeat(40_001) }).ok).toBe(false)
    expect(parseInferTarget({ ...TARGET, maxTokens: 100_000 }).ok).toBe(false)
  })
})

function fakeServer(answers: Array<{ status: number; body?: unknown }>, tags?: unknown) {
  const seen: Array<{ url: string; body: Record<string, unknown> | null; auth: string | null }> = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.endsWith('/api/tags')) return new Response(JSON.stringify(tags ?? { models: [] }), { status: tags ? 200 : 404 })
    const headers = (init?.headers ?? {}) as Record<string, string>
    seen.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : null, auth: headers.authorization ?? null })
    const a = answers.shift() ?? { status: 500 }
    return new Response(a.body === undefined ? '' : JSON.stringify(a.body), { status: a.status })
  }) as typeof fetch
  return { fetchImpl, seen }
}

const reply = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 30 } })

describe('runInfer', () => {
  it('asks the local server once with the JSON schema and returns the answer, tokens and digest', async () => {
    const { fetchImpl, seen } = fakeServer([{ status: 200, body: reply('{"category":"bug","severity":"low"}') }], { models: [{ name: 'qwen3:8b', digest: 'sha256:abc' }] })
    const r = await runInfer(TARGET, LOCAL, { fetchImpl })
    expect(r).toMatchObject({ model: 'qwen3:8b', output: { category: 'bug', severity: 'low' }, error: null, inputTokens: 120, outputTokens: 30, digest: 'sha256:abc' })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe('http://127.0.0.1:11434/v1/chat/completions')
    expect(seen[0]!.body).toMatchObject({ model: 'qwen3:8b', temperature: 0, response_format: { type: 'json_schema' } })
  })

  it('falls back to plain JSON on a server without schema output, and checks the required fields', async () => {
    const { fetchImpl, seen } = fakeServer([{ status: 400 }, { status: 200, body: reply('```json\n{"category":"bug"}\n```') }])
    const r = await runInfer(TARGET, LOCAL, { fetchImpl })
    expect(seen.map((s) => (s.body?.response_format as { type: string }).type)).toEqual(['json_schema', 'json_object'])
    expect(r).toMatchObject({ output: { category: 'bug' }, error: 'the answer lacks severity' })
  })

  it('never asks for a model this machine does not list', async () => {
    const { fetchImpl, seen } = fakeServer([])
    const r = await runInfer({ ...TARGET, model: 'llama3:70b' }, LOCAL, { fetchImpl })
    expect(seen).toHaveLength(0)
    expect(r.error).toMatch(/does not serve llama3:70b/)
  })

  it('sends the key from the named variable, never from the config', async () => {
    const { fetchImpl, seen } = fakeServer([{ status: 200, body: reply('{"category":"bug","severity":"low"}') }])
    await runInfer(TARGET, { ...LOCAL, apiKeyEnv: 'LOCAL_LLM_KEY' }, { fetchImpl, env: { LOCAL_LLM_KEY: 'k-123' } })
    expect(seen[0]!.auth).toBe('Bearer k-123')
  })

  it('turns an unreachable server into an answer with an error, never a throw or an address', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed: connect ECONNREFUSED 127.0.0.1:11434')
    }) as typeof fetch
    const r = await runInfer(TARGET, LOCAL, { fetchImpl })
    expect(r).toMatchObject({ output: null, error: 'the model server could not be reached' })
  })

  it('reads the first JSON object out of a wrapped answer', () => {
    expect(firstJsonObject('Sure! {"a":1} done')).toEqual({ a: 1 })
    expect(firstJsonObject('no json here')).toBeNull()
    expect(firstJsonObject('[1,2]')).toBeNull()
  })
})
