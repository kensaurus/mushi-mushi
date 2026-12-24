/**
 * FILE: apps/admin/src/lib/authRedirect.ts
 * PURPOSE: Safe auth redirect helpers for basename-aware SPA routing.
 */

const FALLBACK_PATH = '/dashboard'
const AUTH_PATHS = new Set(['/login', '/signup', '/reset-password'])

function normalizeBasePath(basePath: string): string {
  if (!basePath || basePath === '/') return '/'
  return `/${basePath.replace(/^\/+|\/+$/g, '')}/`
}

function normalizeRelativePath(path: string): string {
  if (!path.startsWith('/')) return FALLBACK_PATH
  if (path.startsWith('//')) return FALLBACK_PATH
  if (/[\u0000-\u001f\u007f]/.test(path)) return FALLBACK_PATH
  return path
}

/** What the sign-in server puts in the address when it refuses a link. Only `error_code` is read. */
const LINK_PROBLEM_PARAMS = ['error', 'error_code', 'error_description', 'sb']

function linkProblemCode(search: string, hash: string): string | null {
  return (
    new URLSearchParams(hash.replace(/^#/, '')).get('error_code') ?? new URLSearchParams(search).get('error_code')
  )
}

/** `expired`: too old or already used. `failed` covers every other reason. */
export type LinkProblem = 'expired' | 'failed'

/**
 * Why the link that opened this page did not work, or null. The words in the address are not ours
 * and are never shown: every page has its own sentence for the two cases. Read it on the first
 * render, as `detectRecoveryFromUrl` below: a redirect to the sign-in page drops the address.
 */
export function readLinkProblem(): LinkProblem | null {
  if (typeof window === 'undefined') return null
  const code = linkProblemCode(window.location.search, window.location.hash)
  if (!code) return null
  return code === 'otp_expired' ? 'expired' : 'failed'
}

/** The page the link was for, without the error: it is not part of where the person goes next. */
function withoutLinkProblem(path: string): string {
  if (!path.includes('error_code=')) return path
  const url = new URL(path, 'https://console.invalid')
  if (!linkProblemCode(url.search, url.hash)) return path
  if (linkProblemCode('', url.hash)) url.hash = ''
  if (linkProblemCode(url.search, '')) for (const name of LINK_PROBLEM_PARAMS) url.searchParams.delete(name)
  return `${url.pathname}${url.search}${url.hash}`
}

/** A same-origin console path from an untrusted `next`, or the fallback. */
export function sanitizeNextPath(next: string | null | undefined): string {
  if (!next) return FALLBACK_PATH
  const normalized = withoutLinkProblem(normalizeRelativePath(next))
  const pathname = normalized.split(/[?#]/, 1)[0] || FALLBACK_PATH
  if (AUTH_PATHS.has(pathname)) return FALLBACK_PATH
  return normalized
}

function pathFromLocationLike(location: {
  pathname?: string
  search?: string
  hash?: string
}): string {
  return sanitizeNextPath(
    `${location.pathname ?? FALLBACK_PATH}${location.search ?? ''}${location.hash ?? ''}`,
  )
}

export function nextPathFromLoginState(
  state: unknown,
  queryNext: string | null | undefined,
  fallbackPath: string = FALLBACK_PATH,
): string {
  const from = (state as { from?: { pathname?: string; search?: string; hash?: string } } | null)?.from
  if (from) return pathFromLocationLike(from)
  if (queryNext) return sanitizeNextPath(queryNext)
  return fallbackPath
}

export function loginPathForLocation(location: {
  pathname?: string
  search?: string
  hash?: string
}): string {
  const next = pathFromLocationLike(location)
  return next === FALLBACK_PATH ? '/login' : `/login?next=${encodeURIComponent(next)}`
}

export function authRedirectUrl(path: string, opts?: { origin?: string; basePath?: string }): string {
  const origin = opts?.origin ?? window.location.origin
  const basePath = normalizeBasePath(opts?.basePath ?? import.meta.env.BASE_URL)
  const relative = normalizeRelativePath(path).replace(/^\/+/, '')
  return `${origin}${basePath}${relative}`
}

/**
 * Detects whether the current browser URL is a Supabase password-recovery
 * landing — i.e. the user just clicked the email link and Supabase has
 * redirected back to us with a recovery payload.
 *
 * Two flow shapes are supported and BOTH must keep the form mounted:
 *
 *   1. Legacy implicit flow (default for `/auth/v1/verify?type=recovery`):
 *        #access_token=...&refresh_token=...&type=recovery&...
 *      supabase-js with `detectSessionInUrl: true` parses this hash, sets
 *      the session, fires PASSWORD_RECOVERY, and then strips the hash from
 *      the URL via history.replaceState. We must capture this BEFORE the
 *      hash gets stripped so a late mount doesn't lose the signal.
 *
 *   2. PKCE flow (newer, used when the email template uses the raw
 *      `{{ .ConfirmationURL }}` token_hash syntax, or when the project
 *      enforces PKCE):
 *        ?token_hash=pkce_...&type=recovery   (or ?code=...&type=recovery)
 *      supabase-js processes this from query string and similarly strips it.
 *
 * Either signal is sufficient evidence that the visitor came from a
 * password-recovery email and should be allowed to set a new password,
 * EVEN IF the React tree mounted after supabase-js already cleared the URL
 * (the bug we shipped previously: ResetPasswordPage saw `isPasswordRecovery
 * = false` on first render and bounced the user to /login, destroying the
 * hash on the way out — see git blame for the full incident).
 *
 * Important: This must be called from a `useState` initializer so the
 * detection happens on the very first render of the component, before
 * any side effect has had a chance to mutate `window.location`.
 */
export function detectRecoveryFromUrl(): boolean {
  if (typeof window === 'undefined') return false
  const { hash, search } = window.location
  // Hash params (implicit flow): "#access_token=...&type=recovery&..."
  if (hash && /(?:^|[#&])type=recovery(?:&|$)/.test(hash)) return true
  // Query params (PKCE flow or new exchange-code flow).
  if (search && /(?:^|[?&])type=recovery(?:&|$)/.test(search)) return true
  return false
}
