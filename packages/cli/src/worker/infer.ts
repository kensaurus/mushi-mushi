/**
 * FILE: packages/cli/src/worker/infer.ts
 * PURPOSE: Shadow runs on this machine's own model server (local models P0,
 *          release 9). The console lets an app's owner pick a local model for
 *          a small task (the quick check, classify); after the cloud model has
 *          decided, the server queues the same prompt, and this worker answers
 *          it with the local model. The answer is only compared; it decides
 *          nothing.
 *
 *          The model server's address lives only in worker.json
 *          (`localModels.baseUrl`, loopback by default). The server never
 *          sends an address, a path or a command: an infer claim carries a
 *          task, a model tag this config lists, two prompts and a JSON schema.
 *          Any OpenAI-compatible server works (Ollama, vLLM, LM Studio,
 *          llama.cpp); nothing here names a model.
 *
 *          Report text reaches this machine only for apps it has a lane for,
 *          the same data its fix lanes already receive.
 */
import { MushiCliError } from '../errors.js'

/** A local model server's tag: `qwen3:8b`, `qwen/qwen3.6-35b-a3b`. Mirrors the server's LOCAL_MODEL_TAG_RE. */
export const LOCAL_MODEL_TAG_RE = /^(?!.*\.\.)(?!.*:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TASKS = ['fast-filter:stage1', 'classify-report:stage2', 'mistake-clusterer:cluster-coherence', 'intelligence-report:digest'] as const
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/
/** A local answer that takes longer than this is dropped (the job goes back after its lease). */
const INFER_TIMEOUT_MS = 120_000

export interface LocalModelsConfig {
  /** The OpenAI-compatible base URL, e.g. http://127.0.0.1:11434/v1 (Ollama). */
  baseUrl: string
  /** The tags this machine serves and may run. A claim for any other tag is answered with an error. */
  models: string[]
  /** Name of the environment variable holding the server's key (vLLM --api-key), never the key. */
  apiKeyEnv?: string
  /** true: the server may be another machine on your network. Default: this machine only. */
  allowNetwork?: boolean
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/** Check worker.json `localModels`. Throws with a sentence a person can act on. */
export function validateLocalModels(raw: unknown): LocalModelsConfig {
  const fail = (m: string): never => {
    throw new MushiCliError('E_INVALID_INPUT', `Worker config: localModels: ${m}`, 'mushi worker install --help')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('must be an object with baseUrl and models')
  const c = raw as Record<string, unknown>
  for (const k of Object.keys(c)) if (!['baseUrl', 'models', 'apiKeyEnv', 'allowNetwork'].includes(k)) fail(`unknown field "${k.slice(0, 30)}"`)
  if (c.allowNetwork !== undefined && typeof c.allowNetwork !== 'boolean') fail('allowNetwork must be true or false')
  let url: URL | null = null
  try {
    url = new URL(String(c.baseUrl ?? ''))
  } catch {
    fail('baseUrl must be a URL such as http://127.0.0.1:11434/v1')
  }
  const u = url as URL
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail('baseUrl must use http or https')
  if (u.username || u.password || u.search || u.hash) fail('baseUrl must not hold a user, password, query or fragment (use apiKeyEnv for a key)')
  if (!LOOPBACK.has(u.hostname) && c.allowNetwork !== true) fail(`baseUrl ${u.hostname} is not this machine; set "allowNetwork": true to use a model server elsewhere on your network`)
  if (!Array.isArray(c.models) || c.models.length === 0 || c.models.length > 20) fail('list 1 to 20 model tags in models, e.g. ["qwen3:8b"]')
  const models = (c.models as unknown[]).map((m) => (typeof m === 'string' ? m.trim() : ''))
  for (const m of models) if (!LOCAL_MODEL_TAG_RE.test(m)) fail(`"${m.slice(0, 40)}" is not a model tag such as qwen3:8b`)
  if (c.apiKeyEnv !== undefined && (typeof c.apiKeyEnv !== 'string' || !ENV_NAME_RE.test(c.apiKeyEnv))) fail('apiKeyEnv must name an environment variable, e.g. LOCAL_LLM_KEY')
  return {
    baseUrl: u.toString().replace(/\/+$/, ''),
    models: [...new Set(models)],
    ...(typeof c.apiKeyEnv === 'string' ? { apiKeyEnv: c.apiKeyEnv } : {}),
    ...(c.allowNetwork === true ? { allowNetwork: true } : {}),
  }
}

export interface InferTarget {
  task: (typeof TASKS)[number]
  model: string
  system: string
  user: string
  schema: Record<string, unknown>
  maxTokens: number
}

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

/** An infer claim's target, parsed closed. */
export function parseInferTarget(raw: unknown): Parsed<InferTarget> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'the infer claim has no target' }
  const t = raw as Record<string, unknown>
  if (typeof t.task !== 'string' || !(TASKS as readonly string[]).includes(t.task)) return { ok: false, message: 'the infer claim names a task a local model may not run' }
  if (typeof t.model !== 'string' || !LOCAL_MODEL_TAG_RE.test(t.model)) return { ok: false, message: 'the infer claim\'s model is not a model tag' }
  if (typeof t.system !== 'string' || t.system.length > 20_000) return { ok: false, message: 'the infer claim\'s system prompt is missing or too long' }
  if (typeof t.user !== 'string' || t.user.length > 40_000) return { ok: false, message: 'the infer claim\'s prompt is missing or too long' }
  if (!t.schema || typeof t.schema !== 'object' || Array.isArray(t.schema) || JSON.stringify(t.schema).length > 16_384) return { ok: false, message: 'the infer claim\'s schema is missing or too large' }
  const maxTokens = typeof t.maxTokens === 'number' && Number.isInteger(t.maxTokens) && t.maxTokens >= 16 && t.maxTokens <= 4096 ? t.maxTokens : null
  if (maxTokens === null) return { ok: false, message: 'the infer claim\'s token cap is not 16 to 4096' }
  return { ok: true, value: { task: t.task as InferTarget['task'], model: t.model, system: t.system, user: t.user, schema: t.schema as Record<string, unknown>, maxTokens } }
}

/** Is this an infer claim id? (A claim id is a job id for infer claims.) */
export function isInferJobId(id: unknown): id is string {
  return typeof id === 'string' && UUID_RE.test(id)
}

export interface InferResult {
  model: string
  output: Record<string, unknown> | null
  error: string | null
  latencyMs: number
  inputTokens: number | null
  outputTokens: number | null
  digest: string | null
}

/** The required top-level keys of a JSON schema, if it lists them. */
function requiredKeys(schema: Record<string, unknown>): string[] {
  return Array.isArray(schema.required) ? (schema.required as unknown[]).filter((k): k is string => typeof k === 'string') : []
}

/** The first JSON object in a model's text (some servers wrap it in a code fence). */
export function firstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const v = JSON.parse(text.slice(start, end + 1)) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const digests = new Map<string, { at: number; digest: string | null }>()

/** Ollama's digest of a model's weights (GET /api/tags), cached 10 minutes; null on any other server. */
async function modelDigest(cfg: LocalModelsConfig, model: string, fetchImpl: typeof fetch, now: number): Promise<string | null> {
  const hit = digests.get(model)
  if (hit && now - hit.at < 600_000) return hit.digest
  let digest: string | null = null
  try {
    const origin = new URL(cfg.baseUrl).origin
    const res = await fetchImpl(`${origin}/api/tags`, { signal: AbortSignal.timeout(2_000) })
    if (res.ok) {
      const body = (await res.json()) as { models?: Array<{ name?: unknown; model?: unknown; digest?: unknown }> }
      const row = (body.models ?? []).find((m) => m.name === model || m.model === model)
      if (typeof row?.digest === 'string' && /^[A-Za-z0-9:._-]{1,100}$/.test(row.digest)) digest = row.digest
    }
  } catch {
    digest = null
  }
  digests.set(model, { at: now, digest })
  return digest
}

/**
 * Ask the local model server once. Never throws: a failure is an answer with
 * `error` set, which the server stores as an invalid shadow run.
 */
export async function runInfer(
  t: InferTarget,
  cfg: LocalModelsConfig,
  o: { signal?: AbortSignal; fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; now?: () => number } = {},
): Promise<InferResult> {
  const fetchImpl = o.fetchImpl ?? fetch
  const now = o.now ?? Date.now
  const t0 = now()
  const fail = (error: string): InferResult => ({ model: t.model, output: null, error: error.slice(0, 300), latencyMs: Math.max(0, now() - t0), inputTokens: null, outputTokens: null, digest: null })
  if (!cfg.models.includes(t.model)) return fail(`this worker does not serve ${t.model} (worker.json localModels.models)`)
  const key = cfg.apiKeyEnv ? (o.env ?? process.env)[cfg.apiKeyEnv] : undefined
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }
  const body = (format: Record<string, unknown>) => JSON.stringify({
    model: t.model,
    messages: [
      { role: 'system', content: t.system },
      { role: 'user', content: t.user },
    ],
    temperature: 0,
    max_tokens: t.maxTokens,
    stream: false,
    response_format: format,
  })
  const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(INFER_TIMEOUT_MS)]) : AbortSignal.timeout(INFER_TIMEOUT_MS)
  try {
    let res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, { method: 'POST', headers, signal, body: body({ type: 'json_schema', json_schema: { name: 'answer', schema: t.schema } }) })
    // A server without JSON-schema output: ask for plain JSON once; the schema is checked after either way.
    if (res.status === 400 || res.status === 422) {
      res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, { method: 'POST', headers, signal, body: body({ type: 'json_object' }) })
    }
    if (!res.ok) return fail(`the model server answered HTTP ${res.status}`)
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: unknown } }>; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } }
    const text = data.choices?.[0]?.message?.content
    const latencyMs = Math.max(0, now() - t0)
    const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null)
    const digest = await modelDigest(cfg, t.model, fetchImpl, now())
    const output = typeof text === 'string' ? firstJsonObject(text) : null
    const missing = output ? requiredKeys(t.schema).filter((k) => !(k in output)) : []
    const error = !output ? 'the answer was not a JSON object' : missing.length ? `the answer lacks ${missing.slice(0, 5).join(', ')}` : null
    return { model: t.model, output, error, latencyMs, inputTokens: count(data.usage?.prompt_tokens), outputTokens: count(data.usage?.completion_tokens), digest }
  } catch (err) {
    const name = (err as { name?: string } | null)?.name
    return fail(name === 'TimeoutError' || name === 'AbortError' ? 'the model server did not answer in time' : 'the model server could not be reached')
  }
}
