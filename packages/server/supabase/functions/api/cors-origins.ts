/**
 * FILE: packages/server/supabase/functions/api/cors-origins.ts
 * PURPOSE: Which browser origins may call the console-facing API routes
 *          (/v1/admin/**, /v1/org/**, /v1/super-admin/** and the other
 *          console-only prefixes registered in api/index.ts).
 *
 * Defaults (ADR 0091):
 *   - Console routes: the console's own origin only (DEFAULT_CONSOLE_URL).
 *     The shared kensaur.us origin is no longer trusted for them.
 *   - Docs routes (/v1/admin/migrations/*): the console plus the public docs
 *     site on kensaur.us, which syncs migration checklists with a
 *     docs-only token (_shared/docs-sync-token.ts).
 *   - localhost / 127.0.0.1 dev ports: never by default. A developer who
 *     runs the console against this API without the Vite proxy sets
 *     MUSHI_ALLOW_LOCALHOST_ORIGINS=1 on that (non-production) API.
 *
 * Operators add origins with MUSHI_ADMIN_ORIGIN_ALLOWLIST and
 * MUSHI_DOCS_ORIGIN_ALLOWLIST (comma-separated). Pure: env is passed in.
 */

import { DEFAULT_CONSOLE_URL } from '../_shared/console-page-url.ts'

export const CONSOLE_ORIGIN = new URL(DEFAULT_CONSOLE_URL).origin

export const HOSTED_DOCS_ORIGINS: readonly string[] = ['https://kensaur.us', 'https://www.kensaur.us']

/** Console dev servers: apps/admin pins 6464; 6465-6466, 5173 and 5180 are common fallbacks. */
export const LOCAL_ADMIN_DEV_ORIGINS: readonly string[] = [6464, 6465, 6466, 5173, 5180].flatMap((port) => [
  `http://localhost:${port}`,
  `http://127.0.0.1:${port}`,
])

/** Docs dev servers (Next.js on 3000, or 3001 beside another app). */
export const LOCAL_DOCS_DEV_ORIGINS: readonly string[] = [3000, 3001].flatMap((port) => [
  `http://localhost:${port}`,
  `http://127.0.0.1:${port}`,
])

export interface OriginEnv {
  /** MUSHI_ADMIN_ORIGIN_ALLOWLIST */
  adminAllowlist?: string | null
  /** MUSHI_DOCS_ORIGIN_ALLOWLIST */
  docsAllowlist?: string | null
  /** MUSHI_ALLOW_LOCALHOST_ORIGINS */
  allowLocalhost?: string | null
}

/** Only an explicit opt-in turns the localhost dev ports on. */
export function allowsLocalhostOrigins(env: OriginEnv): boolean {
  const v = (env.allowLocalhost ?? '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes'
}

function parseList(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s.length > 0 && s !== '*')
}

export function adminOriginAllowlist(env: OriginEnv): string[] {
  return Array.from(
    new Set([
      CONSOLE_ORIGIN,
      ...(allowsLocalhostOrigins(env) ? LOCAL_ADMIN_DEV_ORIGINS : []),
      ...parseList(env.adminAllowlist),
    ]),
  )
}

export function docsOriginAllowlist(env: OriginEnv): string[] {
  return Array.from(
    new Set([
      ...HOSTED_DOCS_ORIGINS,
      ...(allowsLocalhostOrigins(env) ? LOCAL_DOCS_DEV_ORIGINS : []),
      ...parseList(env.docsAllowlist),
    ]),
  )
}

/** /v1/admin/migrations/*: the console and the docs site. */
export function migrationsProgressOrigins(env: OriginEnv): string[] {
  return Array.from(new Set([...adminOriginAllowlist(env), ...docsOriginAllowlist(env)]))
}

/** Hono cors() `origin` callback: echo an allowed origin, else no ACAO header. */
export function originMatcher(list: readonly string[]): (origin: string) => string | null {
  const allowed = new Set(list)
  return (origin: string) => (origin && allowed.has(origin) ? origin : null)
}

/** The three origin settings, read from the function's environment. */
export function originEnvFromDeno(): OriginEnv {
  return {
    adminAllowlist: Deno.env.get('MUSHI_ADMIN_ORIGIN_ALLOWLIST'),
    docsAllowlist: Deno.env.get('MUSHI_DOCS_ORIGIN_ALLOWLIST'),
    allowLocalhost: Deno.env.get('MUSHI_ALLOW_LOCALHOST_ORIGINS'),
  }
}
