/**
 * FILE: apps/admin/src/lib/env.ts
 * PURPOSE: Centralized env-var check with dual-mode support (cloud vs self-hosted).
 *          Cloud mode: falls back to Mushi Mushi Cloud Supabase when no .env is set.
 *          Self-hosted mode: requires user-provided Supabase credentials.
 *
 * DETECTION PRIORITY:
 *   1. VITE_INSTANCE_TYPE=self-hosted explicitly set → self-hosted
 *   2. VITE_SUPABASE_URL set and differs from CLOUD_SUPABASE_URL → self-hosted
 *   3. Otherwise → cloud (uses hardcoded cloud defaults)
 */

import { MUSHI_CANONICAL_URLS } from '@mushi-mushi/brand'

const STORAGE_KEY_MODE = 'mushi_admin_instance_mode'
const STORAGE_KEY_URL  = 'mushi_admin_supabase_url'
const STORAGE_KEY_KEY  = 'mushi_admin_supabase_anon_key'

/** Read a previously saved instance config from localStorage. Returns null in SSR. */
export function getStoredInstanceConfig(): {
  mode: InstanceMode
  supabaseUrl: string
  supabaseAnonKey: string
} | null {
  if (typeof window === 'undefined') return null
  try {
    const mode = localStorage.getItem(STORAGE_KEY_MODE) as InstanceMode | null
    if (!mode) return null
    return {
      mode,
      supabaseUrl: localStorage.getItem(STORAGE_KEY_URL) ?? '',
      supabaseAnonKey: localStorage.getItem(STORAGE_KEY_KEY) ?? '',
    }
  } catch {
    return null
  }
}

/** Persist an instance config to localStorage and reload so RESOLVED_* take effect. */
export function saveAndApplyInstanceConfig(config: {
  mode: InstanceMode
  supabaseUrl?: string
  supabaseAnonKey?: string
}): void {
  try {
    if (config.mode === 'self-hosted') {
      const url = stripTrailingSlash((config.supabaseUrl ?? '').trim())
      const key = (config.supabaseAnonKey ?? '').trim()
      if (!isValidBackendUrl(url) || !key) return
      localStorage.setItem(STORAGE_KEY_MODE, config.mode)
      localStorage.setItem(STORAGE_KEY_URL, url)
      localStorage.setItem(STORAGE_KEY_KEY, key)
    } else {
      localStorage.setItem(STORAGE_KEY_MODE, config.mode)
      localStorage.removeItem(STORAGE_KEY_URL)
      localStorage.removeItem(STORAGE_KEY_KEY)
    }
  } catch { /* localStorage blocked (private browsing) — fall through */ }
  window.location.reload()
}

/** Clear any stored config override and reload. */
export function clearStoredInstanceConfig(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_MODE)
    localStorage.removeItem(STORAGE_KEY_URL)
    localStorage.removeItem(STORAGE_KEY_KEY)
  } catch {}
  window.location.reload()
}

// Cloud URL is overridable at build time via VITE_CLOUD_SUPABASE_URL so forks,
// staging clusters, and region replicas can reuse the same dogfood fallback
// path without patching source. Defaults to the primary production project.
export const CLOUD_SUPABASE_URL =
  (import.meta.env.VITE_CLOUD_SUPABASE_URL ?? '').trim() ||
  'https://dxptnwrhwsqckaftyymj.supabase.co'

// The Supabase anon key is public by design — a signed JWT that grants the
// browser the `anon` role under RLS. It is shipped to every client on every
// request. Historically we hardcoded the cloud value here so `npm install &&
// npm start` "just worked" without a .env file.
//
// SEC (Wave S1 / D-13): the hardcoded value is now a build-time fallback of
// last resort. In CI we set VITE_CLOUD_SUPABASE_ANON_KEY so rotating the cloud
// JWT no longer requires a source patch; the fallback literal stays so forks
// that build without any env still reach a usable cluster. Not a secret, but
// treating it like one lets us rotate on a predictable SLA.
// check-no-secrets: ignore-next-line
const HARDCODED_CLOUD_ANON_KEY_FALLBACK = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR4cHRud3Jod3NxY2thZnR5eW1qIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYyNDk4OTQsImV4cCI6MjA5MTgyNTg5NH0.Vs09uA6QY9CPi6PLZe2lO9kS27JgSWpbzFepMRzoaaM' // gitleaks:allow
const CLOUD_SUPABASE_ANON_KEY =
  (import.meta.env.VITE_CLOUD_SUPABASE_ANON_KEY ?? '').trim() ||
  HARDCODED_CLOUD_ANON_KEY_FALLBACK

// Resolved env values with cloud fallback baked in. Use these everywhere
// instead of reading `import.meta.env.VITE_SUPABASE_URL` directly — when no
// .env is set (cloud mode default) the raw env var is `undefined`, which
// silently produces broken strings like `"undefined/functions/v1/api"`.
// Trailing slashes are normalized so `${url}/functions/v1/api` never produces `//`.
const stripTrailingSlash = (s: string) => s.replace(/\/+$/, '')

/** Supabase Cloud project refs are exactly 20 lowercase alphanumeric characters. */
const SUPABASE_CLOUD_REF_RE = /^[a-z0-9]{20}$/

/**
 * Validate a backend URL before persisting or resolving against it.
 * Rejects typo'd Supabase refs (e.g. 24-char garbage in localStorage) that
 * produce `Failed to fetch` on every admin API call.
 */
export function isValidBackendUrl(url: string): boolean {
  const trimmed = stripTrailingSlash(url.trim())
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname
    if (!host) return false
    if (host.endsWith('.supabase.co')) {
      const ref = host.slice(0, -'.supabase.co'.length)
      return SUPABASE_CLOUD_REF_RE.test(ref)
    }
    // Self-hosted / custom domain — any resolvable hostname is fine.
    return host.includes('.') || host === 'localhost'
  } catch {
    return false
  }
}

/**
 * A self-hosted backend URL the Settings switcher may save, which is every valid backend
 * over https, or plain http only to this machine (Docker Compose serves the
 * API at http://localhost:8000). The old rule took https only, so a Compose
 * install could not be connected from Settings (2026-11-19).
 */
export function isAcceptableSelfHostUrl(url: string): boolean {
  if (!isValidBackendUrl(url)) return false
  const parsed = new URL(stripTrailingSlash(url.trim()))
  if (parsed.protocol === 'https:') return true
  return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
}

function clearStoredKeysOnly(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_MODE)
    localStorage.removeItem(STORAGE_KEY_URL)
    localStorage.removeItem(STORAGE_KEY_KEY)
  } catch { /* private browsing */ }
}

/** Drop corrupt runtime overrides so RESOLVED_* fall back to cloud defaults. */
function sanitizeStoredInstanceConfig(): ReturnType<typeof getStoredInstanceConfig> {
  const stored = getStoredInstanceConfig()
  if (!stored) return null
  if (stored.mode === 'cloud') return stored
  const url = stripTrailingSlash((stored.supabaseUrl ?? '').trim())
  const key = (stored.supabaseAnonKey ?? '').trim()
  if (!isValidBackendUrl(url) || !key) {
    clearStoredKeysOnly()
    return null
  }
  return { ...stored, supabaseUrl: url, supabaseAnonKey: key }
}

// Stored config (runtime override) takes precedence over build-time env vars.
const _storedAtLoad = sanitizeStoredInstanceConfig()

/**
 * Server-provided config for one prebuilt image. The self-hosted admin
 * container writes `/runtime-config.js` (window.__MUSHI_RUNTIME_CONFIG__) at
 * start from its env, so one published image serves any domain without a
 * rebuild (VITE_* are fixed at build time). The file shipped in `public/`
 * sets an empty object, so the hosted build is unchanged.
 */
interface RuntimeConfig {
  supabaseUrl?: string
  supabaseAnonKey?: string
  apiUrl?: string
  mcpHttpUrl?: string
  instanceType?: string
  /** MUSHI_PUBLIC_ORIGIN: the public Mushi site's origin (see RESOLVED_PUBLIC_ORIGIN). */
  publicOrigin?: string
}

/** @internal Exported for tests only. */
export function readRuntimeConfig(source: unknown): Required<RuntimeConfig> {
  const raw = source && typeof source === 'object' ? (source as Record<string, unknown>) : {}
  const str = (k: keyof RuntimeConfig) => (typeof raw[k] === 'string' ? (raw[k] as string).trim() : '')
  // The operator wrote this URL, so any host is allowed (a homelab name such
  // as http://nas:8000 has no dot), but only http(s).
  const url = (k: keyof RuntimeConfig) => {
    const v = stripTrailingSlash(str(k))
    try {
      const p = new URL(v)
      return p.protocol === 'http:' || p.protocol === 'https:' ? v : ''
    } catch {
      return ''
    }
  }
  return {
    supabaseUrl: url('supabaseUrl'),
    supabaseAnonKey: str('supabaseAnonKey'),
    apiUrl: url('apiUrl'),
    mcpHttpUrl: url('mcpHttpUrl'),
    instanceType: str('instanceType').toLowerCase(),
    publicOrigin: url('publicOrigin'),
  }
}

const RUNTIME = readRuntimeConfig(
  typeof window === 'undefined' ? undefined : (window as { __MUSHI_RUNTIME_CONFIG__?: unknown }).__MUSHI_RUNTIME_CONFIG__,
)

export const RESOLVED_SUPABASE_URL = stripTrailingSlash(
  // User explicitly chose Mushi Cloud → skip env vars (they may point to a
  // self-hosted instance) and go straight to the cloud constant.
  (_storedAtLoad?.mode === 'cloud' && CLOUD_SUPABASE_URL) ||
  (_storedAtLoad?.mode === 'self-hosted' && _storedAtLoad.supabaseUrl) ||
  RUNTIME.supabaseUrl ||
  (() => {
    const envUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').trim()
    return envUrl && isValidBackendUrl(envUrl) ? envUrl : ''
  })() ||
  CLOUD_SUPABASE_URL,
)
export const RESOLVED_SUPABASE_ANON_KEY =
  // Same short-circuit: cloud mode must not fall through to env-var overrides.
  (_storedAtLoad?.mode === 'cloud' && CLOUD_SUPABASE_ANON_KEY) ||
  (_storedAtLoad?.mode === 'self-hosted' && _storedAtLoad.supabaseAnonKey) ||
  RUNTIME.supabaseAnonKey ||
  (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim() ||
  CLOUD_SUPABASE_ANON_KEY
export const RESOLVED_API_URL = stripTrailingSlash(resolveApiUrl())
/** The same API as an address other programs can use: behind the dev proxy, the server the proxy forwards to. */
export const RESOLVED_EXTERNAL_API_URL = stripTrailingSlash(
  RESOLVED_API_URL.startsWith('/') ? `${RESOLVED_SUPABASE_URL}${RESOLVED_API_URL}` : RESOLVED_API_URL,
)

function resolveApiUrl(): string {
  if (RUNTIME.apiUrl) return RUNTIME.apiUrl
  const explicit = (import.meta.env.VITE_API_URL ?? '').trim()
  // Dev: route API through the Vite `/functions` proxy (any localhost port).
  if (import.meta.env.DEV) {
    if (!explicit || explicit.includes('.supabase.co')) {
      return '/functions/v1/api'
    }
  }
  return explicit || `${RESOLVED_SUPABASE_URL}/functions/v1/api`
}

/** Hosted Streamable HTTP MCP endpoint (Cursor remote / cloud orchestrators). */
export const RESOLVED_MCP_HTTP_URL = stripTrailingSlash(
  RUNTIME.mcpHttpUrl ||
    (import.meta.env.VITE_MCP_HTTP_URL ?? '').trim() ||
    `${RESOLVED_SUPABASE_URL}/functions/v1/mcp`,
)

/**
 * The MCP URL to hand out for key-less OAuth sign-in (`claude mcp add` +
 * `/mcp` → Authenticate, Cursor remote without headers). Mushi Cloud's
 * supabase.co URL cannot be signed in to: clients look for OAuth metadata at
 * the host root, which on supabase.co is Supabase's gateway, so registration
 * 404s ("requested path is invalid"). kensaur.us serves those root paths. A
 * self-hosted URL is returned as-is — it needs an API-key header, or Claude
 * Code's `oauth.authServerMetadataUrl`.
 * @internal Exported for tests only.
 */
export function mcpOAuthSignInUrl(mcpHttpUrl: string): string {
  return stripTrailingSlash(mcpHttpUrl) === MUSHI_CANONICAL_URLS.mcp ? MUSHI_CANONICAL_URLS.hostedMcp : mcpHttpUrl
}

export const RESOLVED_MCP_OAUTH_URL = mcpOAuthSignInUrl(RESOLVED_MCP_HTTP_URL)

/** Scheme + host of a URL, or '' when it is not an http(s) URL. */
function originOf(value: string): string {
  try {
    const u = new URL(value.trim())
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : ''
  } catch {
    return ''
  }
}

/**
 * MUSHI_PUBLIC_ORIGIN for the console: the origin (scheme + host, no path) of
 * the public Mushi site — the marketing site, docs and hosted MCP live under
 * `/mushi-mushi/` on it. Runtime config (`publicOrigin`) → build-time
 * VITE_MUSHI_PUBLIC_ORIGIN → the hosted default, the origin of
 * MUSHI_CANONICAL_URLS.home. An invalid value falls back to the default.
 */
export const RESOLVED_PUBLIC_ORIGIN =
  originOf(RUNTIME.publicOrigin) ||
  originOf(import.meta.env.VITE_MUSHI_PUBLIC_ORIGIN ?? '') ||
  originOf(MUSHI_CANONICAL_URLS.home)

// Langfuse host used to build click-through URLs from fix attempts and LLM
// invocation rows. Defaults to Langfuse Cloud Japan, the server's default
// region (langfuse-host.ts). Other regions and self-hosted Langfuse set
// VITE_LANGFUSE_HOST (e.g. https://cloud.langfuse.com for EU).
const RESOLVED_LANGFUSE_HOST = stripTrailingSlash(
  (import.meta.env.VITE_LANGFUSE_HOST ?? '').trim() || 'https://jp.cloud.langfuse.com',
)

/**
 * Build a deep-link to a Langfuse trace. Returns null when no traceId is set
 * so the caller can render a disabled badge instead of a dead link.
 *
 * Optional `host` overrides the resolved env-level default. Pass the per-project
 * `langfuse_host` from the integrations API so Mushi tenants on US/EU/self-hosted
 * Langfuse all get correct deep-links without rebuilding the bundle.
 */
export function langfuseTraceUrl(
  traceId: string | null | undefined,
  host?: string | null,
): string | null {
  if (!traceId) return null
  const base = stripTrailingSlash((host ?? '').trim() || RESOLVED_LANGFUSE_HOST)
  return `${base}/trace/${encodeURIComponent(traceId)}`
}

export type InstanceMode = 'cloud' | 'self-hosted'

export interface EnvStatus {
  supabaseUrl: string
  supabaseAnonKey: string
  apiUrl: string
  missing: string[]
  ready: boolean
  mode: InstanceMode
}

function detectMode(supabaseUrl: string): InstanceMode {
  // 1. Stored runtime preference (highest priority — user explicitly chose this)
  if (_storedAtLoad?.mode) return _storedAtLoad.mode
  // 2. The self-hosted container's runtime config
  if (RUNTIME.instanceType === 'self-hosted' || RUNTIME.supabaseUrl) return 'self-hosted'
  // 3. Build-time explicit override
  const explicit = (import.meta.env.VITE_INSTANCE_TYPE ?? '').trim().toLowerCase()
  if (explicit === 'self-hosted') return 'self-hosted'
  // 4. URL differs from cloud — infer self-hosted
  if (supabaseUrl && supabaseUrl !== CLOUD_SUPABASE_URL) return 'self-hosted'
  return 'cloud'
}

export function checkEnv(): EnvStatus {
  // detectMode needs the raw build-time URL only for the "URL differs from
  // cloud → infer self-hosted" heuristic (priority 3). Priorities 1 and 2
  // are independent of the URL value.
  const rawUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').trim()

  const mode = detectMode(rawUrl)

  if (mode === 'cloud') {
    return {
      supabaseUrl: RESOLVED_SUPABASE_URL,
      supabaseAnonKey: RESOLVED_SUPABASE_ANON_KEY,
      apiUrl: RESOLVED_API_URL,
      missing: [],
      ready: true,
      mode,
    }
  }

  // Self-hosted: the operator may have configured credentials at runtime via
  // BackendModePanel (stored in localStorage) rather than at build time via
  // .env — stored credentials must count as "present" (validating only the
  // raw build-time vars was the original lockout bug). But we must validate
  // the PRE-cloud-fallback chain: RESOLVED_* always terminate in the cloud
  // constants, so checking them directly makes `missing` permanently empty
  // and silently routes a credential-less self-hosted instance to the
  // production cloud project.
  const storedUrl = (_storedAtLoad?.supabaseUrl ?? '').trim()
  const storedKey = (_storedAtLoad?.supabaseAnonKey ?? '').trim()
  const rawKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim()
  const missing: string[] = []
  if (!storedUrl && !RUNTIME.supabaseUrl && !rawUrl) missing.push('VITE_SUPABASE_URL')
  if (!storedKey && !RUNTIME.supabaseAnonKey && !rawKey) missing.push('VITE_SUPABASE_ANON_KEY')

  return {
    supabaseUrl: RESOLVED_SUPABASE_URL,
    supabaseAnonKey: RESOLVED_SUPABASE_ANON_KEY,
    apiUrl: RESOLVED_API_URL,
    missing,
    ready: missing.length === 0,
    mode,
  }
}

export function isCloudMode(): boolean {
  const rawUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').trim()
  return detectMode(rawUrl) === 'cloud'
}
