/**
 * FILE: packages/server/src/__tests__/openapi-spec.test.ts
 * PURPOSE: The public OpenAPI document (/openapi.json) must describe the
 *          SDK-less ingest surface an integrator needs, and its report schema
 *          must stay in step with the two Zod validators POST /v1/reports runs
 *          (ApiReportBodySchema, then reportSubmissionSchema inside
 *          ingestReport). Until 2026-11-18 the spec had 34 paths and no
 *          POST /v1/reports at all.
 *
 *          Behavioural, not regex: the route is mounted on a real Hono app
 *          and the served JSON is inspected.
 */

import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { proxyToFunction } from '../../supabase/functions/_shared/edge-proxy.ts'
import { buildSpec, registerOpenApiRoute, REPORT_REQUEST_EXAMPLE } from '../../supabase/functions/api/routes/openapi.ts'
import { reportSubmissionSchema } from '../../supabase/functions/_shared/schemas.ts'
import { ApiReportBodySchema } from '../../supabase/functions/_shared/validate.ts'
import { schemaProblems, undeclaredKeys } from './json-schema-check.ts'
import { normalizeReportCategory, REPORT_CATEGORY_UNION } from '../../supabase/functions/_shared/report-category.ts'

type Json = Record<string, any>

async function fetchSpec(path = '/openapi.json'): Promise<Json> {
  const app = new Hono()
  registerOpenApiRoute(app as never)
  const res = await app.request(path)
  expect(res.status).toBe(200)
  return (await res.json()) as Json
}

/** Keys of a Zod object shape that are not optional. */
function requiredKeys(shape: Record<string, { isOptional(): boolean }>): string[] {
  return Object.entries(shape)
    .filter(([, s]) => !s.isOptional())
    .map(([k]) => k)
    .sort()
}

/** Resolve a local `#/components/...` $ref against the spec. */
function resolveRef(spec: Json, ref: string): Json {
  expect(ref.startsWith('#/')).toBe(true)
  return ref
    .slice(2)
    .split('/')
    .reduce<Json>((node, key) => {
      expect(node[key], `dangling $ref ${ref}`).toBeDefined()
      return node[key]
    }, spec)
}

function collectRefs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => collectRefs(n, out))
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.push(v)
      else collectRefs(v, out)
    }
  }
  return out
}

/** The server address the document advertises to a caller at `url`. */
async function serverUrl(url: string, headers: Record<string, string> = {}): Promise<string> {
  const app = new Hono()
  registerOpenApiRoute(app as never)
  const res = await app.request(new Request(url, { headers }))
  return ((await res.json()) as Json).servers[0].url as string
}

// A generated client sends its API key to servers[0].url, and the gateway hands
// every function an http:// request (found on the live document, 2026-12-22).
describe('OpenAPI spec: the server address', () => {
  const HOSTED = 'http://project-ref.supabase.co/functions/v1/api'

  it.each(['/openapi.json', '/v1/openapi.json'])('is https behind a gateway that sends no header (%s)', async (path) => {
    expect(await serverUrl(`http://project-ref.supabase.co${path}`)).toBe(HOSTED.replace('http:', 'https:'))
  })

  it('follows X-Forwarded-Proto, first hop first', async () => {
    const at = 'http://project-ref.supabase.co/openapi.json'
    expect(await serverUrl(at, { 'x-forwarded-proto': 'https' })).toBe(HOSTED.replace('http:', 'https:'))
    expect(await serverUrl(at, { 'x-forwarded-proto': 'https, http' })).toBe(HOSTED.replace('http:', 'https:'))
    // A self-hoster on a plain-http LAN address, behind a proxy that says so.
    expect(await serverUrl('http://192.168.0.10:8000/openapi.json', { 'x-forwarded-proto': 'http' })).toBe('http://192.168.0.10:8000/functions/v1/api')
  })

  it.each(['localhost:54321', '127.0.0.1:54321', '[::1]:54321'])('stays http on loopback (%s)', async (host) => {
    expect(await serverUrl(`http://${host}/openapi.json`)).toBe(`http://${host}/functions/v1/api`)
  })

  // Self-hosted, `api` forwards the document to api-repo through the internal gateway, which
  // drops the caller's Host: the spec must still name the address people use.
  it('names the public address, not the internal gateway, through the forward', async () => {
    const env: Record<string, string> = { SUPABASE_URL: 'http://caddy:8000', SUPABASE_PUBLIC_URL: 'http://localhost' }
    vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } })
    try {
      const app = new Hono().basePath('/functions/v1/api-repo')
      registerOpenApiRoute(app as never)
      const forward = (headers: Record<string, string>) =>
        proxyToFunction(new Request('http://localhost/functions/v1/api/openapi.json', { headers }), 'api-repo', '/openapi.json', {
          supabaseUrl: env.SUPABASE_URL as string,
          fetchImpl: (async (url: string, init: RequestInit) => app.request(new Request(url, init))) as unknown as typeof fetch,
        })
      for (const headers of [{}, { 'x-forwarded-proto': 'http' }]) {
        const res = await forward(headers)
        expect(((await res.json()) as Json).servers[0].url).toBe('http://localhost/functions/v1/api')
      }
      env.SUPABASE_PUBLIC_URL = 'https://bugs.example.com'
      expect(((await (await forward({})).json()) as Json).servers[0].url).toBe('https://bugs.example.com/functions/v1/api')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('does not take a host that only starts like loopback for loopback', async () => {
    expect(await serverUrl('http://localhost.example.com/openapi.json')).toBe('https://localhost.example.com/functions/v1/api')
  })
})

describe('OpenAPI spec: SDK-less ingest', () => {
  it('is OpenAPI 3.1 and serves the same document at /v1/openapi.json', async () => {
    const spec = await fetchSpec()
    expect(spec.openapi).toBe('3.1.0')
    expect(await fetchSpec('/v1/openapi.json')).toEqual(spec)
  })

  it('documents every public ingest and API-key read route an integrator needs', async () => {
    const { paths } = await fetchSpec()
    const expected: Array<[string, string]> = [
      ['/v1/reports', 'post'],
      ['/v1/reports/batch', 'post'],
      ['/v1/reports/{id}/status', 'get'],
      ['/v1/reports/by-trace', 'get'],
      ['/v1/ingest/spans', 'post'],
      ['/v1/ingest/metrics', 'post'],
      ['/v1/ingest/runner', 'post'],
      ['/v1/sdk/config', 'get'],
      ['/v1/health', 'get'],
      ['/v1/sync/whoami', 'get'],
      ['/v1/sync/ingest-setup', 'get'],
      ['/v1/sync/stats', 'get'],
      ['/v1/sync/reports', 'get'],
      ['/v1/sync/reports/{id}', 'get'],
      ['/v1/sync/reports/{id}/timeline', 'get'],
      ['/v1/sync/reports/{id}/reply', 'post'],
      ['/v1/sync/lessons', 'get'],
      ['/v1/sync/lessons/{id}', 'get'],
      ['/v1/sync/two-way-health', 'get'],
    ]
    for (const [path, method] of expected) {
      expect(paths[path]?.[method], `${method.toUpperCase()} ${path}`).toBeDefined()
    }
  })

  it('puts ingest and sync routes behind the API key only, with the right scope', async () => {
    const { paths } = await fetchSpec()
    for (const [path, ops] of Object.entries<Json>(paths)) {
      if (!path.startsWith('/v1/reports') && !path.startsWith('/v1/ingest/') && !path.startsWith('/v1/sync/') && path !== '/v1/sdk/config') continue
      for (const op of Object.values<Json>(ops)) {
        expect(op.security, path).toBeDefined()
        expect(op.security.every((s: Json) => 'mushiApiKey' in s), `${path} must not accept a console JWT`).toBe(true)
      }
    }
    expect(paths['/v1/reports'].post.security).toEqual([{ mushiApiKey: ['report:write'] }])
    expect(paths['/v1/sync/reports'].get.security).toEqual([{ mushiApiKey: ['mcp:read'] }])
    expect(paths['/v1/sync/reports/{id}/reply'].post.security).toEqual([{ mushiApiKey: ['mcp:write'] }])
    expect(paths['/v1/health'].get.security).toEqual([])
  })

  it('gives every rate-limited and quota response a Retry-After header', async () => {
    const spec = await fetchSpec()
    for (const [path, ops] of Object.entries<Json>(spec.paths)) {
      if (!path.startsWith('/v1/reports') && !path.startsWith('/v1/ingest/spans') && !path.startsWith('/v1/ingest/metrics')) continue
      for (const op of Object.values<Json>(ops)) {
        for (const code of ['429', '402']) {
          const raw = op.responses?.[code]
          if (!raw) continue
          const res = raw.$ref ? resolveRef(spec, raw.$ref) : raw
          expect(res.headers?.['Retry-After'], `${code} on ${path}`).toBeDefined()
        }
      }
    }
    expect(spec.paths['/v1/reports'].post.responses['429']).toBeDefined()
    expect(spec.paths['/v1/reports/batch'].post.responses['429']).toBeDefined()
  })

  it('has no dangling $ref', async () => {
    const spec = await fetchSpec()
    for (const ref of collectRefs(spec)) resolveRef(spec, ref)
  })
})

describe('OpenAPI spec: the report schema matches the validators', () => {
  it('requires exactly the fields reportSubmissionSchema requires, except projectId', async () => {
    const { components } = await fetchSpec()
    const shape = reportSubmissionSchema.shape as unknown as Record<string, { isOptional(): boolean }>
    // `id` is optional in the schema; every non-optional key must be listed.
    // projectId is the one exception: ingestReport fills it in from the key
    // before the schema runs (reportProjectFromKey), so callers may omit it.
    expect([...components.schemas.ReportSubmission.required].sort()).toEqual(
      requiredKeys(shape).filter((k) => k !== 'projectId'),
    )
    expect(components.schemas.ReportSubmission.properties.projectId.description).toMatch(/^Optional\./)
  })

  it('requires exactly the environment fields reportSubmissionSchema requires', async () => {
    const { components } = await fetchSpec()
    const env = reportSubmissionSchema.shape.environment as unknown as { _def: { shape(): Record<string, { isOptional(): boolean }> } }
    expect([...components.schemas.ReportEnvironment.required].sort()).toEqual(requiredKeys(env._def.shape()))
  })

  it('lists the full category vocabulary the route accepts', async () => {
    const { components } = await fetchSpec()
    expect(components.schemas.ReportSubmission.properties.category.enum).toEqual([...REPORT_CATEGORY_UNION])
  })

  it('ships an example body that passes both validators', async () => {
    const spec = await fetchSpec()
    const example = spec.paths['/v1/reports'].post.requestBody.content['application/json'].example
    expect(example).toEqual(REPORT_REQUEST_EXAMPLE)
    expect(ApiReportBodySchema.safeParse(example).success).toBe(true)
    const parsed = reportSubmissionSchema.safeParse(normalizeReportCategory({ ...example }))
    expect(parsed.success, JSON.stringify(parsed.success ? null : parsed.error.issues)).toBe(true)
  })
})

// A stranger must be able to integrate from the document alone. The lists name the
// operations that have nothing to state; read the handler before you add one.
describe('OpenAPI spec: every operation is documented', () => {
  const NO_4XX = ['health', 'pushVapidPublicKey'] // no input and no auth
  const EMPTY_BODY = ['opsSlackInteraction'] // answers Slack with an empty 200

  const spec = buildSpec('https://example.com/functions/v1/api') as Json
  const deref = (node: Json): Json =>
    node?.$ref ? deref((node.$ref as string).slice(2).split('/').reduce((at: Json, key) => at[key], spec)) : node
  const operations = Object.values(spec.paths as Json).flatMap((item) => Object.values(item as Json)) as Json[]
  const statuses = (op: Json, first: string): Json[] =>
    Object.entries(op.responses as Json).filter(([code]) => code.startsWith(first)).map(([, res]) => deref(res as Json))
  const media = (holder: Json | undefined): Json[] => Object.values((holder?.content ?? {}) as Json)
  const without = (has: (op: Json) => boolean): string[] => operations.filter((op) => !has(op)).map((op) => op.operationId as string)

  it('has a summary, a description and explicit security', () => {
    expect(without((op) => Boolean(op.summary && op.description && Array.isArray(op.security)))).toEqual([])
  })

  it('states a 4xx answer, except where none exists', () => {
    expect(without((op) => statuses(op, '4').length > 0)).toEqual(NO_4XX)
  })

  it('gives every 2xx answer a schema, except an empty body', () => {
    expect(without((op) => statuses(op, '2').every((res) => media(res).some((m) => m.schema)))).toEqual(EMPTY_BODY)
  })

  it('shows an example of every 2xx answer and every JSON body', () => {
    const shown = (m: Json) => m.example !== undefined
    expect(without((op) => statuses(op, '2').every((res) => media(res).some(shown)))).toEqual(EMPTY_BODY)
    expect(without((op) => !op.requestBody?.content?.['application/json'] || shown(op.requestBody.content['application/json']))).toEqual([])
  })

  /** Every JSON example with its schema: `<operationId> body` and `<operationId> <status>`. */
  const examples = operations.flatMap((op) => {
    const holders = [['body', op.requestBody], ...Object.entries(op.responses as Json)] as Array<[string, Json | undefined]>
    return holders.flatMap(([where, holder]) => {
      const m = (deref(holder as Json)?.content as Json | undefined)?.['application/json'] as Json | undefined
      return m?.example === undefined ? [] : [{ at: `${op.operationId} ${where}`, schema: m.schema as Json, example: m.example as unknown }]
    })
  })

  it('shows only examples that fit their own schema', () => {
    expect(examples.length).toBeGreaterThan(operations.length)
    expect(examples.flatMap((e) => schemaProblems(spec, e.schema, e.example, e.at))).toEqual([])
  })

  it('declares every key its examples show', () => {
    expect(examples.flatMap((e) => undeclaredKeys(spec, e.schema, e.example, e.at))).toEqual([])
  })

  it('declares every tag it uses, and uses every tag it declares', () => {
    const used = new Set(operations.flatMap((op) => op.tags as string[]))
    expect((spec.tags as Json[]).map((t) => t.name).sort()).toEqual([...used].sort())
    expect((spec.tags as Json[]).every((t) => t.description)).toBe(true)
  })

  it('declares every path parameter', () => {
    for (const [path, item] of Object.entries(spec.paths as Json)) {
      const wanted = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1])
      for (const op of Object.values(item as Json) as Json[]) {
        const declared = ((op.parameters ?? []) as Json[]).map(deref).filter((p) => p.in === 'path').map((p) => p.name)
        expect(declared, op.operationId).toEqual(wanted)
      }
    }
  })
})
