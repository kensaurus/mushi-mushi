// SPDX-License-Identifier: MIT
/**
 * `mushi-ux capture --request-stdin`: the signed-in Screens capture a local
 * worker runs for a web app (`mushi work --daemon`). The console queued it;
 * the worker passes the server's plan on stdin: the app's address, the
 * viewport, the pages to take and, when the app has test accounts on, one
 * account to sign in with.
 *
 * Everything is checked here before a browser opens. The account can hold a
 * password: it is never echoed, not even in an error.
 */

/** Pages one capture takes, as the server plans a worker capture. */
const CAPTURE_REQUEST_MAX_PAGES = 25

interface CaptureRequestPage {
  key: string
  path: string
  label: string
}

export interface CaptureRequest {
  url: string
  viewport: { width: number; height: number }
  pages: CaptureRequestPage[]
  account: { email: string; password: string; name?: string } | null
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

const plain = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (!t || t.length > max || [...t].some((ch) => ch.charCodeAt(0) < 32)) return null
  return t
}

const side = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 320 && v <= 3840 ? v : null)

/**
 * Pure: the request as the capture uses it, or an error that says what is
 * wrong without repeating any value of the account.
 */
export function parseCaptureRequest(raw: unknown): CaptureRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The capture request must be a JSON object.')
  const r = raw as Record<string, unknown>

  let url: URL
  try {
    url = new URL(typeof r.url === 'string' ? r.url : '')
  } catch {
    throw new Error('The capture request needs the app address as url.')
  }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !local) throw new Error('The app address must start with https:// (http:// only for localhost).')
  if (url.username || url.password) throw new Error('The app address must not carry a user name or password.')

  const vp = (r.viewport ?? {}) as Record<string, unknown>
  const width = side(vp.width)
  const height = side(vp.height)
  if (width === null || height === null) throw new Error('The viewport must be whole pixels from 320 to 3840 wide and high.')

  if (!Array.isArray(r.pages) || r.pages.length === 0) throw new Error('The capture request names no page.')
  if (r.pages.length > CAPTURE_REQUEST_MAX_PAGES) throw new Error(`One capture takes at most ${CAPTURE_REQUEST_MAX_PAGES} pages.`)
  const pages: CaptureRequestPage[] = []
  const seen = new Set<string>()
  for (const [i, p] of (r.pages as unknown[]).entries()) {
    const x = (p ?? {}) as Record<string, unknown>
    const path = plain(x.path, 300)
    if (!path || !path.startsWith('/') || path.startsWith('//') || /\s/.test(path)) throw new Error(`Page ${i + 1} needs a path that starts with one "/".`)
    const key = plain(x.key, 300) ?? path
    if (seen.has(key)) continue
    seen.add(key)
    pages.push({ key, path, label: plain(x.label, 120) ?? key })
  }

  let account: CaptureRequest['account'] = null
  if (r.account !== null && r.account !== undefined) {
    const a = r.account as Record<string, unknown>
    if (typeof a !== 'object' || Array.isArray(a)) throw new Error('The test account must be an object with an email and a password.')
    const email = plain(a.email, 320)
    const password = typeof a.password === 'string' && a.password.length > 0 && a.password.length <= 500 ? a.password : null
    if (!email || !email.includes('@') || !password) throw new Error('The test account needs an email and a password.')
    const name = plain(a.name, 80)
    account = { email, password, ...(name ? { name } : {}) }
  }

  return { url: url.toString(), viewport: { width, height }, pages, account }
}
