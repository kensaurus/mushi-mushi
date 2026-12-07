/**
 * FILE: mcp-oauth-metadata.test.ts
 * PURPOSE: Pins the hosted MCP OAuth discovery documents
 *          (_shared/mcp-oauth-metadata.ts) to what the MCP SDK's discovery
 *          accepts. Two defects aborted `claude mcp login` before client
 *          registration on both published URLs:
 *            1. the openid-configuration document lacked
 *               subject_types_supported / id_token_signing_alg_values_supported,
 *               so the SDK's OpenID provider schema threw a ZodError;
 *            2. Protected Resource Metadata fetched from the Supabase URL named
 *               the kensaur.us proxy as its `resource`, which the SDK's
 *               selectResourceURL rejects (origin mismatch).
 *          The same documents are run through the real SDK discovery in
 *          packages/mcp/src/__tests__/hosted-oauth-discovery.test.ts; this file
 *          pins the fields so the server package catches a regression on its
 *          own. (The Deno test beside the module is excluded from CI by
 *          deno-check.yml's `! -path './_shared/*'`, so it cannot be the gate.)
 */

import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

type MetadataModule = typeof import('../../supabase/functions/_shared/mcp-oauth-metadata.ts')
let meta: MetadataModule

const env = new Map<string, string>()

const SUPABASE_URL = 'https://dxptnwrhwsqckaftyymj.supabase.co'
const FN_BASE = `${SUPABASE_URL}/functions/v1/mcp`
const PUBLIC_BASE = 'https://kensaur.us/mushi-mushi/hosted-mcp'
// Inside the Supabase edge runtime req.url carries the function name but not
// the /functions/v1 gateway prefix.
const RUNTIME_ORIGIN = 'http://edge-runtime.internal'

function runtimeUrl(path: string): URL {
  return new URL(`${RUNTIME_ORIGIN}/mcp${path}`)
}

const DIRECT = new Headers()
const VIA_CLOUDFRONT = new Headers({
  'x-amz-cf-id': 'fixture-cf-request-id',
  via: '1.1 0123456789abcdef.cloudfront.net (CloudFront)',
})
const FORWARDED_PUBLIC_HOST = new Headers({ 'x-forwarded-host': 'kensaur.us' })

function parse(body: string | null): Record<string, unknown> {
  expect(body).not.toBeNull()
  return JSON.parse(body as string) as Record<string, unknown>
}

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env.get(k) } }
  meta = await import('../../supabase/functions/_shared/mcp-oauth-metadata.ts')
})

afterEach(() => {
  env.clear()
})

function productionEnv(): void {
  env.set('SUPABASE_URL', SUPABASE_URL)
  env.set('MCP_PUBLIC_BASE_URL', `${PUBLIC_BASE}/`)
}

describe('direct requests to the Supabase function URL', () => {
  it('describe the Supabase URL, not the proxy, even when MCP_PUBLIC_BASE_URL is set', () => {
    productionEnv()
    const prm = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource'), DIRECT))
    expect(prm.resource).toBe(FN_BASE)
    expect(prm.authorization_servers).toEqual([FN_BASE])
    expect(meta.mcpProtectedResourceMetadataUrl(runtimeUrl(''), DIRECT)).toBe(
      `${FN_BASE}/.well-known/oauth-protected-resource`,
    )
  })

  it('never double the /functions/v1 prefix (regression: /functions/v1/functions/v1/mcp)', () => {
    env.set('SUPABASE_URL', SUPABASE_URL)
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server']) {
      const doc = meta.mcpOAuthDiscoveryDocument(runtimeUrl(path), DIRECT)
      expect(doc).not.toContain('/functions/v1/functions/v1')
    }
    const as = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-authorization-server'), DIRECT))
    expect(as.issuer).toBe(FN_BASE)
    expect(as.jwks_uri).toBe(`${FN_BASE}/.well-known/jwks.json`)
  })

  it('ignore an X-Forwarded-Host that names some other host (e.g. the Supabase gateway)', () => {
    productionEnv()
    const headers = new Headers({ 'x-forwarded-host': 'dxptnwrhwsqckaftyymj.supabase.co' })
    expect(meta.isPublicProxyRequest(headers)).toBe(false)
    const prm = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource'), headers))
    expect(prm.resource).toBe(FN_BASE)
  })
})

describe('requests through the CloudFront proxy', () => {
  it.each([
    ['CloudFront origin-request headers', VIA_CLOUDFRONT],
    ['X-Forwarded-Host naming the public host', FORWARDED_PUBLIC_HOST],
  ])('describe MCP_PUBLIC_BASE_URL when identified by %s', (_label, headers) => {
    productionEnv()
    expect(meta.isPublicProxyRequest(headers)).toBe(true)
    const prm = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource'), headers))
    expect(prm.resource).toBe(PUBLIC_BASE)
    expect(prm.authorization_servers).toEqual([PUBLIC_BASE])
    expect(meta.mcpProtectedResourceMetadataUrl(runtimeUrl(''), headers)).toBe(
      `${PUBLIC_BASE}/.well-known/oauth-protected-resource`,
    )
  })

  it('still identify the proxy when a gateway rewrote X-Forwarded-Host to the Supabase host', () => {
    productionEnv()
    const headers = new Headers({
      'x-forwarded-host': 'dxptnwrhwsqckaftyymj.supabase.co',
      'x-amz-cf-id': 'fixture-cf-request-id',
      via: '1.1 0123456789abcdef.cloudfront.net (CloudFront)',
    })
    expect(meta.isPublicProxyRequest(headers)).toBe(true)
    const prm = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource'), headers))
    expect(prm.resource).toBe(PUBLIC_BASE)
    // Either CloudFront header alone is enough.
    expect(meta.isPublicProxyRequest(new Headers({ 'x-forwarded-host': 'dxptnwrhwsqckaftyymj.supabase.co', 'x-amz-cf-id': 'x' }))).toBe(true)
    expect(
      meta.isPublicProxyRequest(
        new Headers({ 'x-forwarded-host': 'dxptnwrhwsqckaftyymj.supabase.co', via: '1.1 abc.cloudfront.net (CloudFront)' }),
      ),
    ).toBe(true)
  })

  it('still fall back to the Supabase URL when no public base is configured', () => {
    env.set('SUPABASE_URL', SUPABASE_URL)
    expect(meta.isPublicProxyRequest(VIA_CLOUDFRONT)).toBe(false)
    const prm = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource'), VIA_CLOUDFRONT))
    expect(prm.resource).toBe(FN_BASE)
  })

  it('keep operational OAuth endpoints on the Supabase origin', () => {
    productionEnv()
    const as = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-authorization-server'), VIA_CLOUDFRONT))
    expect(as.issuer).toBe(PUBLIC_BASE)
    expect(as.authorization_endpoint).toBe(`${FN_BASE}/oauth/authorize`)
    expect(as.token_endpoint).toBe(`${FN_BASE}/oauth/token`)
    expect(as.registration_endpoint).toBe(`${FN_BASE}/oauth/register`)
  })
})

describe('trailing slashes', () => {
  it('well-known PRM never ends in a slash (the SDK prefix check rejects /mcp/ for a client on /mcp)', () => {
    productionEnv()
    for (const headers of [DIRECT, VIA_CLOUDFRONT]) {
      const prm = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource'), headers))
      expect(String(prm.resource).endsWith('/')).toBe(false)
    }
  })

  it('a bare-URL GET echoes the slash it was sent with, and only then', () => {
    productionEnv()
    const withSlash = parse(meta.buildOAuthProtectedResourceMetadata(runtimeUrl('/'), VIA_CLOUDFRONT))
    expect(withSlash.resource).toBe(`${PUBLIC_BASE}/`)
    const withoutSlash = parse(meta.buildOAuthProtectedResourceMetadata(runtimeUrl(''), VIA_CLOUDFRONT))
    expect(withoutSlash.resource).toBe(PUBLIC_BASE)
    // Either way the issuer is the slash-less base.
    expect(withSlash.authorization_servers).toEqual([PUBLIC_BASE])
  })
})

describe('OpenID Connect discovery document', () => {
  // The SDK parses the path-appended openid-configuration with its OpenID
  // provider schema; these are that schema's required members.
  const OIDC_REQUIRED = [
    'issuer',
    'authorization_endpoint',
    'token_endpoint',
    'jwks_uri',
    'response_types_supported',
    'subject_types_supported',
    'id_token_signing_alg_values_supported',
  ]

  it('carries every member the SDK OpenID provider schema requires', () => {
    productionEnv()
    for (const headers of [DIRECT, VIA_CLOUDFRONT]) {
      const oidc = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/openid-configuration'), headers))
      for (const key of OIDC_REQUIRED) expect(oidc, key).toHaveProperty(key)
      expect(oidc.subject_types_supported).toEqual(['public'])
      expect(oidc.id_token_signing_alg_values_supported).toEqual(['RS256'])
      expect(oidc.code_challenge_methods_supported).toEqual(['S256'])
    }
  })

  it('RFC 8414 metadata keeps the OAuth shape without OIDC-only members', () => {
    productionEnv()
    const as = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-authorization-server'), DIRECT))
    expect(as).not.toHaveProperty('subject_types_supported')
    expect(as.response_types_supported).toEqual(['code'])
  })

  it('JWKS stays an empty key set and unrelated paths are not discovery documents', () => {
    expect(parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/jwks.json'), DIRECT))).toEqual({ keys: [] })
    expect(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/oauth/token'), DIRECT)).toBeNull()
    expect(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/mcp/server-card.json'), DIRECT)).toBeNull()
  })
})

describe('RFC 9207 authorization response issuer', () => {
  it('is advertised on both URLs, with CIMD, refresh tokens and offline_access (ADR 0097)', () => {
    productionEnv()
    for (const headers of [DIRECT, VIA_CLOUDFRONT]) {
      const as = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-authorization-server'), headers))
      expect(as.authorization_response_iss_parameter_supported).toBe(true)
      // Claude uses a client ID metadata document only when both hold.
      expect(as.client_id_metadata_document_supported).toBe(true)
      expect(as.token_endpoint_auth_methods_supported).toContain('none')
      expect(as.grant_types_supported).toContain('refresh_token')
      expect(as.scopes_supported).toContain('offline_access')
    }
  })

  it('matches the kensaur.us documents CloudFront serves (scripts/hosted-mcp-oauth-metadata.json)', () => {
    productionEnv()
    const pinned = JSON.parse(
      readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../scripts/hosted-mcp-oauth-metadata.json'), 'utf8'),
    ) as { authorizationServerMetadata: Record<string, unknown> }
    const as = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-authorization-server'), VIA_CLOUDFRONT))
    // Endpoint URLs name the deployment; every capability must agree, or
    // Claude (which reads the CloudFront copy) sees a different server.
    const urlKeys = new Set(['issuer', 'authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'jwks_uri'])
    const caps = (doc: Record<string, unknown>) => Object.fromEntries(Object.entries(doc).filter(([k]) => !urlKeys.has(k)))
    expect(caps(as)).toEqual(caps(pinned.authorizationServerMetadata))
    expect(Object.keys(as).sort()).toEqual(Object.keys(pinned.authorizationServerMetadata).sort())
  })

  it('binds tokens only to this server: own resource identifiers pass, others do not', () => {
    productionEnv()
    for (const own of [PUBLIC_BASE, `${PUBLIC_BASE}/`, FN_BASE, `${FN_BASE}/`, `${FN_BASE}?features=chat`, PUBLIC_BASE.toUpperCase().replace('/MUSHI-MUSHI/HOSTED-MCP', '/mushi-mushi/hosted-mcp')]) {
      expect(meta.isOwnMcpResource(own, RUNTIME_ORIGIN)).toBe(true)
    }
    for (const foreign of ['https://evil.example/mushi-mushi/hosted-mcp', 'https://kensaur.us/other', 'not a url', '']) {
      expect(meta.isOwnMcpResource(foreign, RUNTIME_ORIGIN)).toBe(false)
    }
  })

  it('a refused token gets error="invalid_token" so the client refreshes; a missing one does not', () => {
    expect(meta.bearerWwwAuthenticateResourceMetadata('https://x/.well-known/oauth-protected-resource', { invalidToken: true }))
      .toBe('Bearer resource_metadata="https://x/.well-known/oauth-protected-resource", error="invalid_token"')
    expect(meta.bearerWwwAuthenticateResourceMetadata('https://x/.well-known/oauth-protected-resource'))
      .toBe('Bearer resource_metadata="https://x/.well-known/oauth-protected-resource"')
  })

  it('names the issuer of the URL the client discovered, from the resource it sent', () => {
    productionEnv()
    const origin = RUNTIME_ORIGIN
    // Each issuer must equal the `issuer` of the metadata that URL serves.
    const proxiedIssuer = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-authorization-server'), VIA_CLOUDFRONT)).issuer
    const directIssuer = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-authorization-server'), DIRECT)).issuer
    expect(meta.mcpOAuthIssuerForResource(PUBLIC_BASE, origin)).toBe(proxiedIssuer)
    expect(meta.mcpOAuthIssuerForResource(`${PUBLIC_BASE}/`, origin)).toBe(proxiedIssuer)
    expect(meta.mcpOAuthIssuerForResource(FN_BASE, origin)).toBe(directIssuer)
    expect(meta.mcpOAuthIssuerForResource(`${FN_BASE}?features=all`, origin)).toBe(directIssuer)
  })

  it('falls back to the Supabase issuer for a missing, foreign or malformed resource', () => {
    productionEnv()
    for (const resource of [null, undefined, '', 'https://evil.example/mushi-mushi/hosted-mcp', 'not a url', 'https://kensaur.us/other']) {
      expect(meta.mcpOAuthIssuerForResource(resource, RUNTIME_ORIGIN)).toBe(FN_BASE)
    }
  })
})

describe('response headers', () => {
  it('declare the request headers the document varies on', () => {
    expect(meta.MCP_OAUTH_METADATA_HEADERS.Vary).toContain('X-Forwarded-Host')
    expect(meta.MCP_OAUTH_METADATA_HEADERS.Vary).toContain('X-Amz-Cf-Id')
  })
})

describe('read-only URLs ask for read access only (ADR 0097)', () => {
  it('the 401 of a read-only URL points at metadata that lists mcp:read only, with the same resource', () => {
    productionEnv()
    const url = meta.mcpProtectedResourceMetadataUrl(runtimeUrl(''), DIRECT, { readOnly: true })
    expect(url).toBe(`${FN_BASE}/.well-known/oauth-protected-resource?read_only=1`)
    const ro = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource?read_only=1'), DIRECT))
    const full = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/.well-known/oauth-protected-resource'), DIRECT))
    expect(ro.scopes_supported).toEqual(['mcp:read'])
    expect(full.scopes_supported).toEqual(expect.arrayContaining(['mcp:read', 'mcp:write']))
    expect(ro.resource).toBe(full.resource)
  })

  it('/read-only is its own resource on both URLs: read scope only, same authorization server', () => {
    productionEnv()
    for (const [headers, base] of [[DIRECT, FN_BASE], [VIA_CLOUDFRONT, PUBLIC_BASE]] as const) {
      const url = meta.mcpProtectedResourceMetadataUrl(runtimeUrl('/read-only'), headers, { readOnly: true })
      expect(url).toBe(`${base}/read-only/.well-known/oauth-protected-resource`)
      const doc = parse(meta.mcpOAuthDiscoveryDocument(runtimeUrl('/read-only/.well-known/oauth-protected-resource'), headers))
      expect(doc).toMatchObject({ resource: `${base}/read-only`, authorization_servers: [base], scopes_supported: ['mcp:read'] })
      expect(meta.isOwnMcpResource(`${base}/read-only`, SUPABASE_URL)).toBe(true)
      expect(meta.isOwnMcpResource(`${base}/read-only/`, SUPABASE_URL)).toBe(true)
      expect(meta.mcpOAuthIssuerForResource(`${base}/read-only`, SUPABASE_URL)).toBe(base)
    }
    for (const other of ['/Read-Only', '/read-only/x', '/read-onlyx', '/x/read-only']) {
      expect(meta.isOwnMcpResource(`${PUBLIC_BASE}${other}`, SUPABASE_URL), other).toBe(false)
    }
  })

  it('the WWW-Authenticate header names scope="mcp:read" when asked', () => {
    expect(meta.bearerWwwAuthenticateResourceMetadata('https://x/.well-known/oauth-protected-resource', { scope: 'mcp:read' })).toBe(
      'Bearer resource_metadata="https://x/.well-known/oauth-protected-resource", scope="mcp:read"',
    )
  })
})
