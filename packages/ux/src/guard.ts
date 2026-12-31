// SPDX-License-Identifier: MIT
/**
 * Hard rule of the loop: exploring and screenshotting an app never writes
 * to it. A localhost dev server often talks to a real backend, so one stray
 * "Delete" click or form submit during discovery would mutate real data.
 *
 * - Every request that is not GET / HEAD / OPTIONS is aborted unless it
 *   matches the per-target allowlist (reads some apps make with POST, such as
 *   PostgREST `rpc/` calls or GraphQL queries).
 * - Form submission is cancelled in the page itself.
 * - Discovery never clicks an element whose label reads as destructive.
 * - Service Workers are blocked where the context is created (capture.ts):
 *   requests a worker handles never reach `context.route`.
 *
 * WebSockets are not routed: a Supabase Realtime socket only subscribes, and
 * table writes go through REST, which the route sees.
 *
 * Fresh-eyes runs (ADR 0053) may write, but only on the app's own origins
 * (`writes: 'same-origin'`). In every mode, a request is refused when it would
 * pay, sign in with a third party, or create an account through a public
 * sign-up endpoint: those never reach the network, whatever the allowlist.
 */

import type { BrowserContext } from 'playwright'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** `"POST /rest/v1/rpc/*"`, or a bare path glob meaning any method. */
export type AllowRule = string

/**
 * read-only (the default): every write is aborted unless the allowlist names it.
 * same-origin (fresh-eyes, ADR 0053): writes may also reach `appOrigins`.
 */
export type WriteMode = 'read-only' | 'same-origin'

export interface GuardPolicy {
  writes?: WriteMode
  /** The app's own origins (`https://app.example.com`), with writes: 'same-origin'. */
  appOrigins?: readonly string[]
}

/** Payment pages and APIs: never navigated to, never written to. Scripts (js.stripe.com) still load. */
const PAYMENT_HOST_RE = /(^|\.)(checkout\.stripe\.com|billing\.stripe\.com|buy\.stripe\.com|api\.stripe\.com|paypal\.com|pay\.google\.com|checkout\.paddle\.com|buy\.paddle\.com|lemonsqueezy\.com|checkout\.shopify\.com)$/i

/** Third-party sign-in: a run never signs in with someone's Google, GitHub, Apple or Microsoft account. */
const OAUTH_HOST_RE = /(^|\.)(accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com)$/i
const OAUTH_URL_RE = /^https?:\/\/(?:[^/]+\.)?(?:github\.com\/login|discord\.com\/oauth2|gitlab\.com\/oauth|(?:www\.)?facebook\.com\/(?:[^/]+\/)?dialog\/oauth|x\.com\/i\/oauth2|api\.twitter\.com\/oauth)/i
/** Supabase (or any GoTrue) third-party sign-in start: /auth/v1/authorize?provider=github. */
const PROVIDER_AUTHORIZE_RE = /\/auth\/v1\/authorize\b[^#]*[?&]provider=/i

/** Public account creation, magic links and password recovery: never called, even on the app's own origin. */
const PUBLIC_AUTH_WRITE_RE = /\/auth\/v1\/(?:signup|otp|recover|magiclink|resend)\b/i

/** Captcha providers: seen, never solved (a run stops there). */
const CAPTCHA_URL_RE = /^https?:\/\/(?:[^/]+\.)?(?:hcaptcha\.com|recaptcha\.net|challenges\.cloudflare\.com|google\.com\/recaptcha|arkoselabs\.com|funcaptcha\.com)/i

/** Pure: is this URL a captcha provider's (a script, frame or check)? */
export function isCaptchaUrl(url: string): boolean {
  return CAPTCHA_URL_RE.test(url)
}

/**
 * Pure: why a request is refused in every mode, or null. A navigation or a
 * write to a payment or third-party sign-in host, a third-party sign-in
 * started through the app's own auth, or a public sign-up/OTP/recovery call.
 * Plain script and image loads from those hosts (Stripe.js) are not refused.
 */
export function requestRefusal(method: string, url: string, isNavigation: boolean): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const write = !READ_METHODS.has(method.toUpperCase())
  if ((write || isNavigation) && PAYMENT_HOST_RE.test(u.hostname)) return `payment: ${u.hostname}`
  if ((write || isNavigation) && (OAUTH_HOST_RE.test(u.hostname) || OAUTH_URL_RE.test(url))) return `third-party sign-in: ${u.hostname}`
  if (PROVIDER_AUTHORIZE_RE.test(u.pathname + u.search)) return 'third-party sign-in through the app'
  if (write && PUBLIC_AUTH_WRITE_RE.test(u.pathname)) return `public account endpoint: ${u.pathname}`
  return null
}

export interface GuardLog {
  blocked: Array<{ method: string; url: string }>
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`)
}

/** Pure decision, exported for tests: may this request leave the browser? */
export function isRequestAllowed(method: string, url: string, allow: readonly AllowRule[], policy: GuardPolicy = {}, isNavigation = false): boolean {
  const m = method.toUpperCase()
  if (requestRefusal(m, url, isNavigation)) return false
  if (READ_METHODS.has(m)) return true
  let path: string
  let origin: string
  try {
    const u = new URL(url)
    path = u.pathname + u.search
    origin = u.origin
  } catch {
    return false
  }
  if (policy.writes === 'same-origin' && (policy.appOrigins ?? []).some((o) => sameOrigin(o, origin))) return true
  return allow.some((rule) => {
    const space = rule.indexOf(' ')
    const ruleMethod = space > 0 ? rule.slice(0, space).toUpperCase() : null
    const ruleGlob = space > 0 ? rule.slice(space + 1).trim() : rule.trim()
    if (ruleMethod && ruleMethod !== m) return false
    return globToRegExp(ruleGlob).test(path)
  })
}

function sameOrigin(a: string, origin: string): boolean {
  try {
    return new URL(a).origin === origin
  } catch {
    return false
  }
}

const DESTRUCTIVE_RE =
  /\b(delete|remove|destroy|erase|discard|revoke|disconnect|uninstall|archive|cancel (?:plan|subscription)|pay|purchase|buy|checkout|charge|send|submit|publish|merge|deploy|log ?out|sign ?out|reset)\b/i

/** The same words in Japanese. `\b` never matches next to Japanese characters, so these are plain substrings. */
const DESTRUCTIVE_JA_RE =
  /(削除|消去|破棄|取り消|取消|解約|退会|解除|切断|アンインストール|アーカイブ|リセット|初期化|購入|買う|お買い上げ|支払|決済|課金|注文|レジに進む|レジへ|送信|公開|投稿|ログアウト|サインアウト)/

/** Pure: should discovery refuse to click an element with this label? */
export function isDestructiveLabel(label: string): boolean {
  return DESTRUCTIVE_RE.test(label) || DESTRUCTIVE_JA_RE.test(label)
}

/**
 * What a fresh-eyes visitor never clicks (ADR 0053). Unlike discovery it may
 * submit, send and sign up on the app itself; it never deletes, revokes, pays,
 * subscribes, signs out or signs in with a third-party account.
 */
const FRESH_EYES_REFUSED_RE =
  /\b(delete|remove|destroy|erase|revoke|disconnect|uninstall|pay|purchase|buy|checkout|subscribe|upgrade|charge|invite|log ?out|sign ?out|cancel (?:plan|subscription))\b|\b(?:continue|sign ?(?:in|up)|log ?in|connect) (?:with|using|via) (?:google|github|apple|microsoft|facebook|gitlab|twitter|x|discord)\b/i

/** The same refusals in Japanese. Sending and signing up (送信, 登録) stay allowed here, as in English. */
const FRESH_EYES_REFUSED_JA_RE =
  /(削除|消去|取り消|取消|解約|退会|解除|切断|アンインストール|購入|買う|お買い上げ|支払|決済|課金|購読|注文|レジに進む|レジへ|アップグレード|招待|ログアウト|サインアウト)|(?:\b(?:google|github|apple|microsoft|facebook|gitlab|twitter|x|discord|line|yahoo!?)|グーグル|アップル|フェイスブック|ツイッター|ヤフー)\s*(?:id|アカウント)?\s*(?:で|を使|と連携|から)/i

/** Pure: should a fresh-eyes run refuse to click an element with this label? */
export function isFreshEyesRefusedLabel(label: string): boolean {
  return FRESH_EYES_REFUSED_RE.test(label) || FRESH_EYES_REFUSED_JA_RE.test(label)
}

// ── Screens explore (ADR 0137) ──────────────────────────────────────────────

/**
 * What the explorer never clicks, in English. Wider than isDestructiveLabel
 * (which the audit, the loop and the scorecard keep as it is): anything that
 * would pay, send, publish, invite, share, change a plan or an account, sign
 * out, or save. The network guard already blocks the write; this keeps the
 * click from even starting one (an app that mutates on GET, a WebSocket).
 */
const EXPLORE_NEVER_EN_RE =
  /\b(delete|remove|destroy|erase|discard|revoke|disconnect|uninstall|archive|unarchive|reset|wipe|pay|purchase|buy|checkout|check out|charge|place order|order now|subscribe|unsubscribe|upgrade|downgrade|renew|cancel (?:plan|subscription|membership|order|account)|close (?:my )?account|deactivate|deactivate account|send|resend|submit|post|publish|unpublish|share(?: publicly)?|invite|transfer|merge|deploy|approve|reject|confirm|save|apply|accept invitation|leave|block|ban|follow|unfollow|like|log ?out|sign ?out|log ?off)\b/i

/**
 * The same refusals in Japanese. `\b` never matches next to Japanese
 * characters, so these are plain substrings (ログアウト, 削除する, 送信).
 */
const EXPLORE_NEVER_JA_RE =
  /(削除|消去|取り消|取消|解約|退会|購入|支払|決済|課金|購読|送信|投稿|公開|招待|共有|転送|保存|確定|注文|申し込|申込|登録|アップグレード|ダウングレード|解除|リセット|アーカイブ|承認|拒否|ログアウト|サインアウト)/

/** Opening verbs: a control named so opens or reveals something and is worth a click first. */
const EXPLORE_OPEN_EN_RE =
  /\b(open|view|show|see|more|details?|settings|preferences|options|menu|edit|filter|sort|next|back|previous|prev|expand|help|info|about|learn more|profile|account|notifications?|tabs?)\b/i
const EXPLORE_OPEN_JA_RE = /(開く|表示|詳細|もっと見る|もっと|設定|編集|絞り込|並べ替|次へ|戻る|メニュー|ヘルプ|一覧|プロフィール|お知らせ)/

/** Pure: how the explorer treats a control with this label. `never` is checked first, so "Delete settings" is never. */
export function exploreClickVerdict(label: string): 'never' | 'open' | 'maybe' {
  const t = label.trim()
  if (!t) return 'never'
  if (EXPLORE_NEVER_EN_RE.test(t) || EXPLORE_NEVER_JA_RE.test(t)) return 'never'
  if (EXPLORE_OPEN_EN_RE.test(t) || EXPLORE_OPEN_JA_RE.test(t)) return 'open'
  return 'maybe'
}

/** Read-only POSTs a project may allow while exploring, at most this many. */
const EXPLORE_READ_RULES_MAX = 20
const RPC_RULE_RE = /^POST (\/[A-Za-z0-9._~/-]*)?\/rest\/v1\/rpc\/[A-Za-z_][A-Za-z0-9_]{0,62}$/
const GRAPHQL_RULE_RE = /^POST \/[A-Za-z0-9._~/-]*graphql$/

/**
 * Pure: the read-only POST rules a capture request may add (opt in per
 * project). Only two shapes: one named Supabase function
 * (`POST /rest/v1/rpc/get_stats`, never a `*`) or one GraphQL endpoint
 * (`POST /graphql`), whose mutations are still refused by body
 * (graphqlWriteRefusal). Anything else throws with the rule's position only.
 */
export function parseReadAllowRules(raw: unknown): AllowRule[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('allowRead must be a list of rules like "POST /rest/v1/rpc/get_stats".')
  if (raw.length > EXPLORE_READ_RULES_MAX) throw new Error(`allowRead takes at most ${EXPLORE_READ_RULES_MAX} rules.`)
  const out: AllowRule[] = []
  for (const [i, r] of raw.entries()) {
    const rule = typeof r === 'string' ? r.trim().replace(/\s+/g, ' ') : ''
    if (rule.length > 200 || !(RPC_RULE_RE.test(rule) || GRAPHQL_RULE_RE.test(rule))) {
      throw new Error(`allowRead rule ${i + 1} must be "POST /rest/v1/rpc/<function>" or "POST /graphql".`)
    }
    if (!out.includes(rule)) out.push(rule)
  }
  return out
}

/**
 * Pure: why an allowed POST body is still refused in a read-only run, or
 * null. A GraphQL body whose document holds a mutation or a subscription, or
 * a persisted query with no readable document (its kind cannot be told), is
 * a write as far as the guard knows. A body that is not GraphQL is left to
 * the allow rule.
 * @internal Exported for tests.
 */
export function graphqlWriteRefusal(postData: string | null): string | null {
  if (!postData) return null
  let body: unknown
  try {
    body = JSON.parse(postData)
  } catch {
    return null
  }
  const ops = Array.isArray(body) ? body : [body]
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue
    const o = op as { query?: unknown; extensions?: { persistedQuery?: unknown } }
    if (typeof o.query === 'string') {
      // Comments and string literals cannot hide or fake an operation keyword.
      const doc = o.query.replace(/#[^\n]*/g, ' ').replace(/"""[\s\S]*?"""|"(?:[^"\\]|\\.)*"/g, '""')
      if (/(^|[\s}])(mutation|subscription)\b/.test(doc)) return 'a GraphQL mutation'
    } else if (o.extensions && typeof o.extensions === 'object' && o.extensions.persistedQuery) {
      return 'a persisted GraphQL operation whose kind cannot be read'
    }
  }
  return null
}

/**
 * Cancels form submission inside every page of the context, before any app
 * script runs. Covers submit events, `form.submit()` and `requestSubmit()`.
 */
const NO_SUBMIT_SCRIPT = `(() => {
  window.__mushiHeldSubmits = 0
  const held = () => { window.__mushiHeldSubmits = (window.__mushiHeldSubmits || 0) + 1 }
  addEventListener('submit', (e) => { e.preventDefault(); e.stopImmediatePropagation(); held() }, true)
  HTMLFormElement.prototype.submit = function () { held() }
  HTMLFormElement.prototype.requestSubmit = function () { held() }
})()`

/** Form submits the read-only guard cancelled in this page so far (they never become a request). */
export async function heldSubmits(page: { evaluate<T>(fn: () => T): Promise<T> }): Promise<number> {
  return page.evaluate(() => Number((window as unknown as { __mushiHeldSubmits?: number }).__mushiHeldSubmits ?? 0)).catch(() => 0)
}

export async function installGuard(context: BrowserContext, allow: readonly AllowRule[], log: GuardLog = { blocked: [] }, policy: GuardPolicy = {}): Promise<GuardLog> {
  // A run that may write lets the app's own forms submit; the request route still decides where they go.
  if (policy.writes !== 'same-origin') await context.addInitScript({ content: NO_SUBMIT_SCRIPT })
  await context.route('**/*', async (route) => {
    const req = route.request()
    const allowed = isRequestAllowed(req.method(), req.url(), allow, policy, req.isNavigationRequest())
    // A read-only run lets an allowed POST through only when its body is not a GraphQL write.
    const bodyRefused = allowed && policy.writes !== 'same-origin' && !READ_METHODS.has(req.method().toUpperCase()) && graphqlWriteRefusal(req.postData()) !== null
    if (allowed && !bodyRefused) return route.continue()
    log.blocked.push({ method: req.method(), url: req.url() })
    return route.abort('blockedbyclient')
  })
  return log
}

/**
 * Console text Chromium prints for a request the harness stopped: one the guard aborted, or one to a
 * host the worker's sandbox proxy refused (403 on CONNECT). The page is not at fault, and the count
 * changes from load to load with the browser's cache: two yen-yen pull requests were held on
 * 2026-12-22 for "1 more console error" made only of these.
 */
export function isGuardNoise(text: string): boolean {
  return /ERR_BLOCKED_BY_CLIENT|ERR_TUNNEL_CONNECTION_FAILED/.test(text)
}
