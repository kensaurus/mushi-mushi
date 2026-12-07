/**
 * FILE: packages/mcp/src/__tests__/hosted-oauth-discovery.test.ts
 * PURPOSE: Runs the official MCP SDK's OAuth orchestrator — the code path
 *          `claude mcp login` and other SDK clients take — against the hosted
 *          server's real discovery documents
 *          (packages/server/supabase/functions/_shared/mcp-oauth-metadata.ts).
 *
 *          Live, both published URLs used to abort inside the SDK before
 *          client registration: the openid-configuration document failed the
 *          SDK's OpenID provider schema, and the Supabase URL's Protected
 *          Resource Metadata named the kensaur.us proxy as its resource. This
 *          test fails if either comes back.
 *
 *          The fake network models production as it is deployed today:
 *            - the Supabase origin serves only /functions/v1/mcp/*, so every
 *              RFC 8414 / RFC 9728 path-inserted URL at its root 404s;
 *            - the CloudFront proxy strips /mushi-mushi/hosted-mcp, forwards to
 *              the same function and stamps X-Amz-Cf-Id + Via;
 *            - kensaur.us serves the path-inserted PRM and AS metadata at its
 *              host root from a CloudFront function whose values are
 *              scripts/hosted-mcp-oauth-metadata.json (the path-inserted
 *              openid-configuration 404s).
 *
 *          The SDK lives here (devDependency), the documents live in the
 *          server package; the module is loaded by computed path so this
 *          package's tsc never type-checks a Deno file.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  selectResourceURL,
  type OAuthClientProvider,
} from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'

interface HostedOAuthMetadata {
  mcpOAuthDiscoveryDocument(url: URL, headers: Headers): string | null
  mcpProtectedResourceMetadataUrl(url: URL, headers: Headers): string
  bearerWwwAuthenticateResourceMetadata(metadataUrl: string): string
}

const SUPABASE_URL = 'https://dxptnwrhwsqckaftyymj.supabase.co'
const FN_BASE = `${SUPABASE_URL}/functions/v1/mcp`
const PUBLIC_BASE = 'https://kensaur.us/mushi-mushi/hosted-mcp'
const RUNTIME_ORIGIN = 'http://edge-runtime.internal'
const CLOUDFRONT_HEADERS: Record<string, string> = {
  'x-amz-cf-id': 'fixture-cf-request-id',
  via: '1.1 0123456789abcdef.cloudfront.net (CloudFront)',
}

const env = new Map<string, string>([
  ['SUPABASE_URL', SUPABASE_URL],
  ['MCP_PUBLIC_BASE_URL', PUBLIC_BASE],
])

let hosted: HostedOAuthMetadata
/** Documents the kensaur.us CloudFront function serves at the host root. */
let rootWellKnown: Map<string, string>

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env.get(k) } }
  const here = dirname(fileURLToPath(import.meta.url))
  const modulePath = resolve(here, '../../../server/supabase/functions/_shared/mcp-oauth-metadata.ts')
  hosted = (await import(/* @vite-ignore */ pathToFileURL(modulePath).href)) as HostedOAuthMetadata
  const pinned = JSON.parse(readFileSync(resolve(here, '../../../../scripts/hosted-mcp-oauth-metadata.json'), 'utf8')) as {
    protectedResourceMetadata: unknown
    readOnlyProtectedResourceMetadata: unknown
    authorizationServerMetadata: unknown
  }
  rootWellKnown = new Map([
    ['https://kensaur.us/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp', JSON.stringify(pinned.protectedResourceMetadata)],
    ['https://kensaur.us/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp/read-only', JSON.stringify(pinned.readOnlyProtectedResourceMetadata)],
    ['https://kensaur.us/.well-known/oauth-authorization-server/mushi-mushi/hosted-mcp', JSON.stringify(pinned.authorizationServerMetadata)],
  ])
})

/** Map a public URL to what the edge function receives, or null when nothing serves it. */
function toFunctionRequest(publicUrl: URL): { url: URL; headers: Headers } | null {
  const href = publicUrl.href.split('?')[0]
  for (const [base, headers] of [
    [FN_BASE, {}],
    [PUBLIC_BASE, CLOUDFRONT_HEADERS],
  ] as const) {
    if (href === base || href.startsWith(`${base}/`)) {
      // Inside the edge runtime req.url carries /mcp, not /functions/v1/mcp.
      return { url: new URL(`${RUNTIME_ORIGIN}/mcp${href.slice(base.length)}`), headers: new Headers(headers) }
    }
  }
  return null
}

interface FakeNetwork {
  fetchFn: (input: string | URL, init?: RequestInit) => Promise<Response>
  requests: string[]
  tokenRequests: URLSearchParams[]
}

function fakeNetwork(): FakeNetwork {
  const requests: string[] = []
  const tokenRequests: URLSearchParams[] = []
  const fetchFn = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    requests.push(`${method} ${url.href}`)
    if (method === 'POST' && url.href === `${FN_BASE}/oauth/token`) {
      // Stand-in for the token endpoint: echo what the client sent.
      const form = new URLSearchParams(String(init?.body))
      tokenRequests.push(form)
      return Response.json({ access_token: 'mushi_fixture', token_type: 'bearer' }, { status: 200 })
    }
    if (method === 'POST' && url.href === `${FN_BASE}/oauth/register`) {
      // Stand-in for api/routes/mcp-oauth.ts — reaching it is the point.
      const body = JSON.parse(String(init?.body)) as OAuthClientMetadata
      return Response.json({ ...body, client_id: 'fixture-client-id', client_id_issued_at: 0 }, { status: 201 })
    }
    const target = toFunctionRequest(url)
    const document =
      rootWellKnown.get(url.href.split('?')[0].replace(/\/$/, '')) ??
      (target ? hosted.mcpOAuthDiscoveryDocument(target.url, target.headers) : null)
    if (document === null) return new Response('not found', { status: 404 })
    return new Response(document, { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  return { fetchFn, requests, tokenRequests }
}

/** The WWW-Authenticate challenge the function sends on an unauthenticated POST. */
function challengeFor(serverUrl: string): URL {
  const target = toFunctionRequest(new URL(serverUrl))
  if (!target) throw new Error(`no route for ${serverUrl}`)
  const metadataUrl = hosted.mcpProtectedResourceMetadataUrl(target.url, target.headers)
  const res = new Response(null, {
    status: 401,
    headers: { 'WWW-Authenticate': hosted.bearerWwwAuthenticateResourceMetadata(metadataUrl) },
  })
  const { resourceMetadataUrl } = extractWWWAuthenticateParams(res)
  if (!resourceMetadataUrl) throw new Error('401 challenge carries no resource_metadata')
  return resourceMetadataUrl
}

class RecordingProvider implements OAuthClientProvider {
  client: OAuthClientInformationMixed | undefined
  authorizationUrl: URL | undefined
  verifier = ''
  readonly redirectUrl = 'http://localhost:33418/callback'
  readonly clientMetadata: OAuthClientMetadata = {
    redirect_uris: ['http://localhost:33418/callback'],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code'],
    response_types: ['code'],
    client_name: 'hosted-oauth-discovery.test',
  }
  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.client
  }
  saveClientInformation(info: OAuthClientInformationMixed): void {
    this.client = info
  }
  tokens(): OAuthTokens | undefined {
    return undefined
  }
  saveTokens(): void {}
  redirectToAuthorization(url: URL): void {
    this.authorizationUrl = url
  }
  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier
  }
  codeVerifier(): string {
    return this.verifier
  }
}

// Every URL a published config or listing points at, with and without the
// trailing slash a client may have stored.
const SERVER_URLS: Array<[label: string, serverUrl: string, expectedResource: string]> = [
  ['Supabase function URL', FN_BASE, FN_BASE],
  ['Supabase function URL, trailing slash', `${FN_BASE}/`, FN_BASE],
  ['kensaur.us proxy URL', PUBLIC_BASE, PUBLIC_BASE],
  ['kensaur.us proxy URL, trailing slash', `${PUBLIC_BASE}/`, PUBLIC_BASE],
  // Published configs add ?features= to widen the tool set. The query is not
  // part of the protected resource: discovery, the resource match and the
  // authorize redirect must behave exactly as without it.
  ['Supabase function URL with ?features=all', `${FN_BASE}?features=all`, FN_BASE],
  [
    'Supabase function URL with a features list',
    `${FN_BASE}?features=triage,fixes,inventory,setup,docs`,
    FN_BASE,
  ],
  ['kensaur.us proxy URL with ?features=all', `${PUBLIC_BASE}?features=all`, PUBLIC_BASE],
  ['kensaur.us read-only URL', `${PUBLIC_BASE}/read-only`, `${PUBLIC_BASE}/read-only`],
  ['kensaur.us read-only URL, trailing slash', `${PUBLIC_BASE}/read-only/`, `${PUBLIC_BASE}/read-only`],
  ['Supabase read-only URL', `${FN_BASE}/read-only`, `${FN_BASE}/read-only`],
]

describe('hosted MCP OAuth discovery under the official SDK', () => {
  it.each(SERVER_URLS)('%s: discovery resolves AS metadata with a registration endpoint', async (_l, serverUrl) => {
    const { fetchFn } = fakeNetwork()
    const info = await discoverOAuthServerInfo(serverUrl, { resourceMetadataUrl: challengeFor(serverUrl), fetchFn })
    expect(info.resourceMetadata).toBeDefined()
    expect(info.authorizationServerMetadata?.registration_endpoint).toBe(`${FN_BASE}/oauth/register`)
    expect(info.authorizationServerMetadata?.code_challenge_methods_supported).toContain('S256')
  })

  it.each(SERVER_URLS)('%s: selectResourceURL accepts the advertised resource', async (_l, serverUrl, expected) => {
    const { fetchFn } = fakeNetwork()
    const info = await discoverOAuthServerInfo(serverUrl, { resourceMetadataUrl: challengeFor(serverUrl), fetchFn })
    const resource = await selectResourceURL(serverUrl, new RecordingProvider(), info.resourceMetadata)
    expect(resource?.href.replace(/\/$/, '')).toBe(expected)
  })

  it.each(SERVER_URLS)('%s: auth() registers a client and redirects to authorize', async (_l, serverUrl, expected) => {
    const { fetchFn, requests } = fakeNetwork()
    const provider = new RecordingProvider()
    const result = await auth(provider, { serverUrl, resourceMetadataUrl: challengeFor(serverUrl), fetchFn })
    expect(result).toBe('REDIRECT')
    expect(requests).toContain(`POST ${FN_BASE}/oauth/register`)
    const authorize = provider.authorizationUrl
    expect(authorize?.origin + (authorize?.pathname ?? '')).toBe(`${FN_BASE}/oauth/authorize`)
    expect(authorize?.searchParams.get('client_id')).toBe('fixture-client-id')
    expect(authorize?.searchParams.get('resource')?.replace(/\/$/, '')).toBe(expected)
  })

  it.each(SERVER_URLS)('%s: the code exchange reaches the token endpoint with the same resource', async (_l, serverUrl, expected) => {
    const { fetchFn, tokenRequests } = fakeNetwork()
    const provider = new RecordingProvider()
    provider.client = { client_id: 'fixture-client-id' }
    provider.verifier = 'fixture-verifier'
    const result = await auth(provider, {
      serverUrl,
      authorizationCode: 'fixture-code',
      resourceMetadataUrl: challengeFor(serverUrl),
      fetchFn,
    })
    expect(result).toBe('AUTHORIZED')
    expect(tokenRequests).toHaveLength(1)
    expect(tokenRequests[0].get('grant_type')).toBe('authorization_code')
    expect(tokenRequests[0].get('resource')?.replace(/\/$/, '')).toBe(expected)
  })

  // 2026-10-02: Claude Code reported "HTTP 404 dialing …/mcp?features=…". Its
  // log showed a CACHED discovery state naming the supabase.co origin root as
  // the authorization server. That state is what the SDK derives when it runs
  // discovery WITHOUT the 401's resource_metadata hint: the Supabase origin
  // cannot serve path-inserted or root well-known URLs, so it falls back to
  // the origin and registers at /register, which 404s.
  // 2026-10-12: a first sign-in has no hint at all. Claude Code 2.1.296's
  // `/mcp` → Authenticate and `claude mcp login` pass only a resource_metadata
  // URL cached from an earlier flow, so they fail with "Dynamic Client
  // Registration rejected (HTTP 404): {"error":"requested path is invalid"}".
  // Nothing on the server can correct that; key-less configs use the
  // kensaur.us URL (next test) or Claude Code's oauth.authServerMetadataUrl.
  // This pins the mechanism so nobody "fixes" the query instead.
  it('without the resource_metadata hint, discovery on the Supabase origin falls back to its root', async () => {
    const { fetchFn, requests } = fakeNetwork()
    const provider = new RecordingProvider()
    // The same error Claude Code surfaced as "HTTP 404 dialing …".
    await expect(auth(provider, { serverUrl: `${FN_BASE}?features=all`, fetchFn })).rejects.toThrow(/HTTP 404/)
    expect(requests).toContain(`POST ${SUPABASE_URL}/register`)
    expect(provider.client).toBeUndefined()
  })

  it.each([PUBLIC_BASE, `${PUBLIC_BASE}/`, `${PUBLIC_BASE}/?features=triage,fixes,inventory,setup,docs`])(
    'without the resource_metadata hint, %s still registers and redirects (Claude Code first sign-in)',
    async (serverUrl) => {
      const { fetchFn, requests } = fakeNetwork()
      const provider = new RecordingProvider()
      expect(await auth(provider, { serverUrl, fetchFn })).toBe('REDIRECT')
      // The SDK keeps ?features= on the path-inserted URL; the edge serves it either way.
      expect(
        requests.some((r) => r.startsWith('GET https://kensaur.us/.well-known/oauth-protected-resource/mushi-mushi/hosted-mcp')),
      ).toBe(true)
      expect(requests).toContain(`POST ${FN_BASE}/oauth/register`)
      expect(requests.some((r) => r.startsWith('POST https://kensaur.us/register'))).toBe(false)
      expect(provider.authorizationUrl?.searchParams.get('resource')).toBe(PUBLIC_BASE)
    },
  )

  it('every 401 challenge names the protected-resource document, with or without ?features=', () => {
    expect(challengeFor(`${FN_BASE}?features=all`).href).toBe(`${FN_BASE}/.well-known/oauth-protected-resource`)
    expect(challengeFor(FN_BASE).href).toBe(`${FN_BASE}/.well-known/oauth-protected-resource`)
  })

  it('reaches the AS metadata through the path-appended openid-configuration the Supabase origin can serve', async () => {
    const { fetchFn, requests } = fakeNetwork()
    await discoverOAuthServerInfo(FN_BASE, { resourceMetadataUrl: challengeFor(FN_BASE), fetchFn })
    expect(requests).toContain(`GET ${FN_BASE}/.well-known/openid-configuration`)
  })
})
