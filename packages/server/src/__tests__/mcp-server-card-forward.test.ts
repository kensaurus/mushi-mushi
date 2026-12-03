/**
 * FILE: mcp-server-card-forward.test.ts
 * PURPOSE: `api` forwards GET /.well-known/mcp/server-card.json to the mcp
 *          function (api/routes/discovery.ts), so the tool catalog is not
 *          bundled into `api`. The forwarded answer must be the mcp
 *          function's own answer: same card, status, content type, CORS and
 *          cache headers. Behind CloudFront the card's oauth2 block names the
 *          public MCP base (MCP_PUBLIC_BASE_URL); called directly it names the
 *          Supabase function URL.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { cors } from 'hono/cors'

const SUPABASE_URL = 'https://ref.supabase.co'
const PUBLIC_MCP = 'https://example.com/hosted-mcp'
const MCP_TARGET = `${SUPABASE_URL}/functions/v1/mcp/v1/.well-known/mcp/server-card.json`
// mcp's own CORS set (mcp/index.ts CORS_HEADERS) is wider than the card's.
const MCP_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Max-Age': '600',
}
const CLOUDFRONT = { 'x-amz-cf-id': 'cf-request-id', via: '1.1 abc.cloudfront.net (CloudFront)' }

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))

const env: Record<string, string | undefined> = { SUPABASE_URL, MCP_PUBLIC_BASE_URL: PUBLIC_MCP }

let api: Hono
let mcpServerCardResponse: typeof import('../../supabase/functions/_shared/mcp-server-card-response.ts').mcpServerCardResponse
let forwarded: Request[] = []

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env[k] } }
  ;({ mcpServerCardResponse } = await import('../../supabase/functions/_shared/mcp-server-card-response.ts'))
  const discovery = await import('../../supabase/functions/api/routes/discovery.ts')
  api = new Hono()
  // The same CORS layer api/index.ts puts on /.well-known/* (asserted below).
  api.use('/.well-known/*', cors({ origin: '*' }))
  discovery.registerPostRegionDiscoveryRoutes(api as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
  forwarded = []
})

/** Stand in for the mcp function at its Supabase URL. */
function serveMcp(): void {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(String(input instanceof Request ? input.url : input), init)
    forwarded.push(req)
    if (req.url !== MCP_TARGET) return new Response('not found', { status: 404 })
    return mcpServerCardResponse(req, MCP_CORS)
  })
}

async function viaApi(headers: Record<string, string>): Promise<Response> {
  return api.request('https://ref.supabase.co/.well-known/mcp/server-card.json', { headers })
}

function direct(headers: Record<string, string>): Response {
  return mcpServerCardResponse(new Request(MCP_TARGET, { headers }), MCP_CORS)
}

type Card = { authentication: { schemes: string[]; oauth2?: { authorizationServer: string; resourceMetadata: string } } }

describe('api forwards the MCP server card to the mcp function', () => {
  it('api/index.ts serves /.well-known/* with open CORS, as this test assumes', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/index.ts'), 'utf8')
    expect(src).toContain("app.use('/.well-known/*', cors({ origin: '*' }));")
  })

  for (const [label, headers] of [
    ['behind CloudFront', { ...CLOUDFRONT, origin: 'https://scanner.example' }],
    ['called directly', { origin: 'https://scanner.example' }],
  ] as const) {
    it(`returns the mcp function's own card, ${label}`, async () => {
      serveMcp()
      const res = await viaApi(headers)
      const mine = direct(headers)

      expect(forwarded).toHaveLength(1)
      expect(forwarded[0].url).toBe(MCP_TARGET)
      expect(res.status).toBe(200)
      expect(res.status).toBe(mine.status)
      for (const h of ['content-type', 'cache-control', 'vary', 'access-control-allow-origin']) {
        expect(res.headers.get(h), h).toBe(mine.headers.get(h))
      }
      expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
      expect(res.headers.get('cache-control')).toBe('public, max-age=3600, s-maxage=3600')
      expect(res.headers.get('access-control-allow-origin')).toBe('*')
      expect(await res.json()).toEqual(await mine.json())
    })
  }

  it('behind CloudFront the oauth2 block names the public MCP base', async () => {
    serveMcp()
    const card = (await (await viaApi(CLOUDFRONT)).json()) as Card
    // The proxy passes CloudFront's request headers on, so mcp sees the proxy.
    expect(forwarded[0].headers.get('x-amz-cf-id')).toBe('cf-request-id')
    expect(card.authentication.schemes).toEqual(['oauth2', 'apiKey'])
    expect(card.authentication.oauth2).toMatchObject({
      authorizationServer: PUBLIC_MCP,
      resourceMetadata: `${PUBLIC_MCP}/.well-known/oauth-protected-resource`,
    })
  })

  it('called directly the oauth2 block names the Supabase function URL', async () => {
    serveMcp()
    const card = (await (await viaApi({})).json()) as Card
    expect(card.authentication.oauth2).toMatchObject({
      authorizationServer: `${SUPABASE_URL}/functions/v1/mcp`,
      resourceMetadata: `${SUPABASE_URL}/functions/v1/mcp/.well-known/oauth-protected-resource`,
    })
  })
})
