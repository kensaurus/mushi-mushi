/**
 * FILE: packages/server/supabase/functions/_shared/scrub-url.ts
 * PURPOSE: Take sign-in codes, tokens and email addresses out of a page
 *          address before a report is stored. The server twin of scrubUrl in
 *          packages/core/src/pii-scrubber.ts (scrub-url-parity.test.ts runs
 *          both on the same cases), so reports from older SDKs are covered too.
 *
 * Only values change: the path, parameter names, anchors (`#pricing`) and hash
 * routes (`#/orders/7`) stay as they were. Never throws.
 */
import { scrubCode, scrubPii } from './pii-scrubber.ts'
import { keepTimes } from './time-text.ts'

const SENSITIVE_KEY = /token|jwt|passw|pwd|secret|api[-_]?key|auth|session|signature|email|phone|ssn/i
const SENSITIVE_KEY_EXACT = /^(?:key|code|sig)$/i

function decode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

function scrubPairs(query: string): string {
  return query
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=')
      if (eq === -1 || eq === pair.length - 1) return pair
      const key = decode(pair.slice(0, eq))
      if (SENSITIVE_KEY.test(key) || SENSITIVE_KEY_EXACT.test(key)) return `${pair.slice(0, eq)}=[Scrubbed]`
      const value = decode(pair.slice(eq + 1))
      const clean = scrubCode(value)
      return clean === value ? pair : `${pair.slice(0, eq)}=${encodeURIComponent(clean)}`
    })
    .join('&')
}

/** A fragment that is `name=value` pairs (`#access_token=…`), not an anchor or a hash route. */
const PAIRS = /^[^=&/?]+=/

/**
 * A path segment holds an email, a JWT or a key: those only (scrubCode), never the phone, card or
 * number patterns, which would eat IDs and break route grouping. Same rule as the SDK's scrubUrl.
 */
function scrubPath(path: string): string {
  return path
    .split('/')
    .map((seg) => {
      const decoded = decode(seg)
      const clean = scrubCode(decoded)
      return clean === decoded ? seg : clean
    })
    .join('/')
}

export function scrubUrl(url: string): string {
  return url
    .split('#')
    .map((part, i) => {
      if (i > 0 && PAIRS.test(part)) return scrubPairs(part)
      const q = part.indexOf('?')
      return q === -1 ? scrubPath(part) : scrubPath(part.slice(0, q + 1)) + scrubPairs(part.slice(q + 1))
    })
    .join('#')
}

/** Free text: the full scrub, full ISO times kept. Emails and keys go first, so a date in one cannot break it up. */
const scrubFree = (text: string): string => keepTimes(scrubCode(text), scrubPii)

/** The page addresses in `environment`; the rest is left as sent. */
export function scrubEnvironment<T extends Record<string, unknown>>(env: T): T {
  const out: Record<string, unknown> = { ...env }
  for (const key of ['url', 'referrer']) if (typeof out[key] === 'string') out[key] = scrubUrl(out[key] as string)
  return out as T
}

/**
 * A click or navigation entry (`payload` in the timeline, `data` in a
 * breadcrumb): addresses lose their secrets, other text gets the same scrub as
 * a console line.
 */
export function scrubTrail(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(payload).map(([key, v]) => [
      key,
      typeof v !== 'string' ? v : /^(?:\/|#|[a-z][a-z0-9+.-]*:\/\/)/i.test(v) ? scrubUrl(v) : scrubFree(v),
    ]),
  )
}

/**
 * What a host names itself: the category, tags, and the picked element's id, classes and path. An
 * email, a JWT or a key goes (scrubCode); numbers stay, since these are mostly IDs. The element's
 * own text is page text and gets the full scrub. Same rules as scrubReport in packages/core.
 */
export function scrubHostFields<
  T extends { userCategory?: string; tags?: unknown; selectedElement?: unknown },
>(report: T): T {
  const out = { ...report }
  if (typeof out.userCategory === 'string') out.userCategory = scrubCode(out.userCategory)
  if (out.tags && typeof out.tags === 'object' && !Array.isArray(out.tags)) {
    out.tags = Object.fromEntries(Object.entries(out.tags).map(([k, v]) => [k, typeof v === 'string' ? scrubCode(v) : v]))
  }
  if (out.selectedElement && typeof out.selectedElement === 'object') {
    const el: Record<string, unknown> = { ...out.selectedElement }
    for (const k of ['id', 'className', 'xpath', 'nearestTestid']) if (typeof el[k] === 'string') el[k] = scrubCode(el[k] as string)
    if (typeof el.route === 'string') el.route = scrubUrl(el.route)
    if (typeof el.textContent === 'string') el.textContent = scrubText(el.textContent)
    out.selectedElement = el
  }
  return out
}

/** An address quoted in text: a description, a title or a console line can carry `?code=` or `?token=`. */
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>]+/gi

/** Text scrubbed like a report's, addresses quoted in it too. A bare number ("your code is 482913") stays. */
export function scrubText(text: string): string {
  return scrubFree(text).replace(URL_IN_TEXT, (u) => scrubUrl(u))
}
