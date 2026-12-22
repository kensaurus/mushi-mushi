/**
 * FILE: packages/server/supabase/functions/_shared/request-origin.ts
 * PURPOSE: The public origin (scheme + host) a caller reached this API at, for
 *          documents that advertise their own address: the A2A agent card and
 *          the OpenAPI spec. A generated client sends its API key to whatever
 *          address the document names, so it must not name a plaintext one.
 *
 * Behind the Supabase gateway a function sees http://, whatever the caller
 * used. X-Forwarded-Proto says what the caller used; without it, only a
 * loopback host (local development, a self-hoster's own machine) keeps the
 * request's scheme and every other host is https.
 *
 * Self-hosted, a route another function forwards to (edge-proxy.ts) sees the
 * internal gateway (SUPABASE_URL, http://caddy:8000), which only the containers
 * can reach. SUPABASE_PUBLIC_URL is the address people use, so that one wins.
 */

import { toPublicSupabaseUrl } from './public-url.ts'

const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/

export function requestOrigin(req: Request): string {
  const url = new URL(req.url)
  const seen = `${url.protocol}//${url.host}`
  const publicUrl = toPublicSupabaseUrl(seen)
  if (publicUrl !== seen) return publicUrl
  const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const scheme =
    forwarded === 'http' || forwarded === 'https'
      ? forwarded
      : LOOPBACK_HOST_RE.test(url.host)
        ? url.protocol.replace(':', '')
        : 'https'
  return `${scheme}://${url.host}`
}
