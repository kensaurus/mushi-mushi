/**
 * OAuth discovery documents for the hosted MCP function: RFC 9728 Protected
 * Resource Metadata, RFC 8414 Authorization Server Metadata, and the OpenID
 * Connect Discovery document the MCP SDK falls back to.
 *
 * One deployment answers on two public URLs:
 *   - the Supabase function URL  https://<ref>.supabase.co/functions/v1/mcp
 *     (every published client config uses this one), and
 *   - the CloudFront proxy       MCP_PUBLIC_BASE_URL, e.g.
 *     https://kensaur.us/mushi-mushi/hosted-mcp (Smithery, directory listings).
 *
 * The MCP SDK rejects a Protected Resource Metadata `resource` whose origin
 * differs from the URL the client connected to (selectResourceURL →
 * checkResourceAllowed), so every document describes the URL THIS request came
 * in on. Advertising the proxy URL to direct callers used to abort OAuth
 * inside the SDK before client registration.
 */

import { publicOrigin } from './public-origin.ts'

/** Discovery metadata advertised to every client. */
const SCOPES_SUPPORTED = ['mcp:read', 'mcp:write']
/**
 * The authorization server also lists offline_access: a client that sees it
 * asks for it, and every grant comes with a rotating refresh token anyway
 * (access tokens last one hour, ADR 0097). It maps to no key scope.
 */
const AS_SCOPES_SUPPORTED = [...SCOPES_SUPPORTED, 'offline_access']
const GRANT_TYPES_SUPPORTED = ['authorization_code', 'refresh_token', 'client_credentials']
const RESOURCE_DOCUMENTATION = `${publicOrigin()}/mushi-mushi/docs/quickstart/mcp`

function publicBaseFromEnv(): string | null {
  const raw = Deno.env.get('MCP_PUBLIC_BASE_URL')?.trim()
  if (!raw) return null
  return raw.replace(/\/+$/, '')
}

/**
 * Base URL of THIS deployment's mcp function at the raw Supabase origin.
 * Inside the edge runtime `req.url` carries the function name but not the
 * `/functions/v1` gateway prefix, so the public URL is rebuilt from
 * SUPABASE_URL rather than read off the request.
 */
function mcpSupabaseFnBase(url: URL): string {
  const supabaseOrigin = (Deno.env.get('SUPABASE_URL') ?? url.origin).replace(/\/+$/, '')
  return `${supabaseOrigin}/functions/v1/mcp`
}

/**
 * True when the request reached this function through the public CloudFront
 * proxy instead of the Supabase URL. The proxy strips its path prefix and its
 * origin request policy forwards only User-Agent and Referer, so the public
 * URL cannot be read off the request. Two signals remain, and either one is
 * enough:
 *   - X-Amz-Cf-Id or a CloudFront `Via` hop, which CloudFront adds to every
 *     origin request whatever the policy. The Supabase URL is fronted by
 *     Cloudflare, not CloudFront, so a direct request carries neither;
 *   - X-Forwarded-Host naming the proxy's host, once the proxy forwards it.
 * The CloudFront headers are checked first and are not overruled by an
 * X-Forwarded-Host naming another host: a gateway between CloudFront and the
 * function may rewrite X-Forwarded-Host to the Supabase host it received, and
 * that would otherwise hide the proxy on exactly the requests it fronts.
 * This only picks which of our own URLs the discovery documents describe; it
 * is never an auth input, and a caller that forges it misdirects only itself.
 */
export function isPublicProxyRequest(headers: Headers): boolean {
  const publicBase = publicBaseFromEnv()
  if (!publicBase) return false
  let publicHost: string
  try {
    publicHost = new URL(publicBase).host.toLowerCase()
  } catch {
    return false
  }
  if (headers.has('x-amz-cf-id')) return true
  if (/\bcloudfront\b/i.test(headers.get('via') ?? '')) return true
  const forwardedHost = headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase()
  return forwardedHost === publicHost
}

/**
 * The protected resource (and OAuth issuer) this request addressed: the proxy
 * base for proxied requests, otherwise the Supabase function URL. Never ends
 * in a slash — the SDK's resource check is a path-prefix match that rejects a
 * configured `/mcp/` for a client that connected to `/mcp`.
 */
function mcpResourceBase(url: URL, headers: Headers): string {
  if (isPublicProxyRequest(headers)) {
    const publicBase = publicBaseFromEnv()
    if (publicBase) return publicBase
  }
  return mcpSupabaseFnBase(url)
}

/** The address a person puts in their client for this server, without a query. The proxy serves it with a slash. */
export function mcpServerAddress(url: URL, headers: Headers): string {
  return isPublicProxyRequest(headers) ? `${mcpResourceBase(url, headers)}/` : mcpResourceBase(url, headers)
}

/** The read-only server's own address: `<base>/read-only` (ADR 0097 amendment 2026-12-07). */
const READ_ONLY_PATH = '/read-only'

/** True when a path names the read-only address, in any case or percent-encoding. */
export function namesReadOnlyPath(pathname: string): boolean {
  let path = pathname
  try {
    for (let i = 0; i < 3; i++) path = decodeURIComponent(path)
  } catch {
    // Keep what decoded so far.
  }
  return /(^|\/)read-only(\/|$)/i.test(path)
}

/**
 * True only for the bare MCP address, the one path that may write. Any other
 * path is read-only, so no spelling of /read-only can reach a write tool.
 * CloudFront turns `/hosted-mcp/` into `/index.html` (its default root
 * object), so that is the bare address too.
 */
export function isFullMcpPath(pathname: string): boolean {
  return /^(\/functions\/v1)?(\/mcp)?(\/+|\/index\.html)?$/.test(pathname)
}

/** True when an RFC 8707 `resource` is the read-only address: its sign-in never grants write. */
export function isReadOnlyResource(resource: string | null | undefined): boolean {
  try {
    return Boolean(resource) && namesReadOnlyPath(new URL(resource!.trim()).pathname)
  } catch {
    return false
  }
}

export function buildOAuthProtectedResourceMetadata(url: URL, headers: Headers): string {
  const base = mcpResourceBase(url, headers)
  const readOnlyPath = namesReadOnlyPath(url.pathname)
  const resource = readOnlyPath ? `${base}${READ_ONLY_PATH}` : base
  // A document fetched from a well-known URL describes the resource the
  // suffix was attached to, which is the slash-less base. A GET on the bare
  // resource URL (Smithery setup) describes the URL it was sent to, so a
  // trailing slash there is echoed back to match what that client stored.
  const bareResourceWithSlash = !url.pathname.includes('/.well-known/') && url.pathname.endsWith('/')
  return JSON.stringify({
    resource: bareResourceWithSlash ? `${resource}/` : resource,
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
    // A read-only URL's 401 points here with ?read_only=1: a client that
    // ignores the 401's scope still asks for read access only (ADR 0097).
    scopes_supported: readOnlyPath || url.searchParams.get('read_only') === '1' ? ['mcp:read'] : SCOPES_SUPPORTED,
    resource_documentation: RESOURCE_DOCUMENTATION,
  })
}

function authorizationServerMetadata(url: URL, headers: Headers): Record<string, unknown> {
  const issuer = mcpResourceBase(url, headers)
  // Operational endpoints stay on the Supabase origin even behind the proxy:
  // the proxy's viewer-request function once 400'd every non-Smithery
  // /oauth/authorize (breaking `claude mcp login` for all real clients), and
  // the Supabase origin is reachable regardless of CDN state. OAuth does not
  // require endpoints to share the issuer's host.
  const fnBase = mcpSupabaseFnBase(url)
  return {
    issuer,
    authorization_endpoint: `${fnBase}/oauth/authorize`,
    token_endpoint: `${fnBase}/oauth/token`,
    registration_endpoint: `${fnBase}/oauth/register`,
    // Strict clients (Claude Code SDK zod schema) require jwks_uri to be a
    // string; without it they discard the whole metadata document and fall
    // back to origin-root default endpoints, which 404 on Supabase
    // ("requested path is invalid"). Access tokens are opaque `mushi_` API
    // keys — not JWTs — so the document at this URL is an empty key set.
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    scopes_supported: AS_SCOPES_SUPPORTED,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: GRANT_TYPES_SUPPORTED,
    token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
    code_challenge_methods_supported: ['S256'],
    // RFC 9207: every authorization response (code or error) carries `iss`,
    // so a client talking to several authorization servers can tell which
    // one answered (mix-up defence). Issued by api/routes/mcp-oauth.ts and
    // the Smithery stub via mcpOAuthIssuerForResource.
    authorization_response_iss_parameter_supported: true,
    // An https URL may stand in for a registered client_id (CIMD, ADR 0097;
    // _shared/mcp-oauth-cimd.ts). Clients such as Claude use it only when this
    // flag is set and 'none' is an accepted token endpoint auth method.
    client_id_metadata_document_supported: true,
  }
}

/**
 * RFC 9207 `iss` for an authorization response. The authorize, approve and
 * deny endpoints all run on the Supabase origin whichever URL the client
 * discovered, so the issuer is recovered from the `resource` (RFC 8707) the
 * client sent with its authorization request: the public proxy base when
 * that is the resource it connected to, otherwise the Supabase function URL
 * — the same two identifiers the discovery documents above name as issuer.
 * `fallbackOrigin` stands in for SUPABASE_URL when that is unset (local runs).
 */
export function mcpOAuthIssuerForResource(resource: string | null | undefined, fallbackOrigin: string): string {
  const publicBase = publicBaseFromEnv()
  if (publicBase && resource) {
    try {
      const requested = new URL(resource.trim())
      const base = new URL(publicBase)
      const basePath = base.pathname.replace(/\/+$/, '')
      const samePath = [basePath, `${basePath}${READ_ONLY_PATH}`].includes(requested.pathname.replace(/\/+$/, ''))
      if (requested.origin === base.origin && samePath) return publicBase
    } catch {
      // Not a URL: fall through to the Supabase issuer.
    }
  }
  return mcpSupabaseFnBase(new URL(fallbackOrigin))
}

/** RFC 8414 Authorization Server Metadata. */
export function buildOAuthAuthorizationServerMetadata(url: URL, headers: Headers): string {
  return JSON.stringify(authorizationServerMetadata(url, headers))
}

/**
 * OpenID Connect Discovery 1.0 document. For an issuer with a path, the SDK
 * tries the RFC 8414 path-inserted URL first and this path-appended one last;
 * the Supabase origin cannot serve path-inserted well-known URLs, so for
 * direct callers this is the only document discovery can reach. The SDK
 * parses it with its OpenID provider schema, which requires
 * subject_types_supported and id_token_signing_alg_values_supported — their
 * absence threw a ZodError that aborted OAuth before client registration.
 * No ID tokens are ever issued (`openid` is not a supported scope and the only
 * response type is `code`); the values are the ones the OIDC spec mandates.
 */
export function buildOpenIdProviderMetadata(url: URL, headers: Headers): string {
  return JSON.stringify({
    ...authorizationServerMetadata(url, headers),
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
  })
}

/**
 * RFC 7517 JSON Web Key Set. Deliberately empty: the OAuth flow mints opaque
 * project API keys, never signed JWTs, so there are no verification keys to
 * publish. Served only so `jwks_uri` in the AS metadata resolves to valid JSON.
 */
export function buildJwksDocument(): string {
  return JSON.stringify({ keys: [] })
}

/**
 * The discovery document for a well-known GET, or null when `url` is not a
 * discovery path. The edge handler and the SDK-discovery regression test both
 * route through this, so the test exercises the paths production serves.
 */
export function mcpOAuthDiscoveryDocument(url: URL, headers: Headers): string | null {
  const path = url.pathname
  if (path.includes('oauth-protected-resource')) return buildOAuthProtectedResourceMetadata(url, headers)
  // Advertised as jwks_uri in the AS metadata; empty on purpose (see above).
  if (path.includes('jwks.json')) return buildJwksDocument()
  if (path.includes('openid-configuration')) return buildOpenIdProviderMetadata(url, headers)
  if (path.includes('oauth-authorization-server')) return buildOAuthAuthorizationServerMetadata(url, headers)
  return null
}

export const MCP_OAUTH_METADATA_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Cache-Control': 'public, max-age=3600',
  // The body depends on which public URL the request came through.
  Vary: 'X-Forwarded-Host, X-Amz-Cf-Id, Via',
}

/** OAuth issuer (authorization server) for the URL this request came in on — the server card names it. */
export function mcpOAuthIssuer(url: URL, headers: Headers): string {
  return mcpResourceBase(url, headers)
}

/** RFC 9728 Protected Resource Metadata document URL for the resource this request addressed. */
export function mcpProtectedResourceMetadataUrl(url: URL, headers: Headers, opts: { readOnly?: boolean } = {}): string {
  const base = mcpResourceBase(url, headers)
  if (namesReadOnlyPath(url.pathname)) return `${base}${READ_ONLY_PATH}/.well-known/oauth-protected-resource`
  return `${base}/.well-known/oauth-protected-resource${opts.readOnly ? '?read_only=1' : ''}`
}

/**
 * MCP auth: 401 responses advertise where to read PRM (RFC 9728 §5.1). When
 * the request carried a token that was refused (expired, revoked, unknown),
 * `error="invalid_token"` (RFC 6750 §3.1) tells the client to refresh.
 */
export function bearerWwwAuthenticateResourceMetadata(
  metadataUrl: string,
  opts: { invalidToken?: boolean; scope?: string } = {},
): string {
  // `scope`: what this URL needs. MCP clients ask for the scope named here
  // before scopes_supported, so a read-only (?features=chat) URL signs in
  // for mcp:read only (ADR 0097).
  const scope = opts.scope ? `, scope="${opts.scope}"` : ''
  const error = opts.invalidToken ? ', error="invalid_token"' : ''
  return `Bearer resource_metadata="${metadataUrl}"${scope}${error}`
}

/**
 * A resource indicator in comparable form: origin lower-cased, no trailing
 * slash. The query is dropped, as mcpOAuthIssuerForResource does: a client may
 * send the URL it was configured with (`?features=chat`) as its resource.
 */
export function normalizeResource(resource: string): string | null {
  try {
    const u = new URL(resource.trim())
    return `${u.protocol}//${u.host}`.toLowerCase() + u.pathname.replace(/\/+$/, '')
  } catch {
    return null
  }
}

/**
 * True when an RFC 8707 `resource` names this deployment's MCP endpoint (the
 * public proxy base or the Supabase function URL, or /read-only under either). Tokens are issued only
 * for these, so a token minted here is bound to this server's MCP endpoint.
 */
export function isOwnMcpResource(resource: string, fallbackOrigin: string): boolean {
  const wanted = normalizeResource(resource)
  if (!wanted) return false
  const own = [publicBaseFromEnv(), mcpSupabaseFnBase(new URL(fallbackOrigin))]
    .filter((v): v is string => Boolean(v))
    .map((v) => normalizeResource(v))
  return own.some((base) => wanted === base || wanted === `${base}${READ_ONLY_PATH}`)
}
