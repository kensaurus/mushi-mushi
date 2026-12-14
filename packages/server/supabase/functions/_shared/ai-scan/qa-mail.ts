/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/qa-mail.ts
 * PURPOSE: Mushi's QA mailbox (ADR 0114). Each app gets one receiving address
 *          on Mushi's domain; endpoint probes sign in to an app whose users
 *          sign in only by emailed code by asking the app for a code, reading
 *          it here and verifying it with the app. Nothing that signs in is kept.
 *
 *          Light: the minting and the code reading are pure; the Resend calls
 *          take a fetch so tests never reach the network.
 */

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
export const QA_LOCAL_RE = /^qa-[a-z0-9]{20}$/

/** A new address local part: `qa-` and 20 random letters and digits. Never typed by a person. */
export function mintQaLocal(): string {
  // 36 symbols: 252 = 7 * 36, so a byte of 252 or more would skew the draw; skip it.
  let out = ''
  while (out.length < 20) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 252 && out.length < 20) out += ALPHABET[b % 36]
    }
  }
  return `qa-${out}`
}

/** The server's receiving domain, or null when the QA mailbox is not set up here. */
export function qaMailDomain(value: string | undefined | null): string | null {
  const d = (value ?? '').trim().toLowerCase()
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : null
}

export function qaAddress(local: string, domain: string): string {
  return `${local}@${domain}`
}

/** What signs in from one mail: a code, or a link's token hash. */
export type SignInSecret = { code: string } | { tokenHash: string }

function plain(text: string | null, html: string | null): string {
  if (text && text.trim()) return text
  return (html ?? '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function secretOnce(text: string | null, html: string | null): SignInSecret | null {
  const body = plain(text, html)
  const named = body.match(/(?:code|otp|コード|código|code de|verification)[^0-9]{0,40}\b(\d{6,10})\b/i)
  if (named) return { code: named[1]! }
  const lone = [...body.matchAll(/(?<![\d/.:-])\b(\d{6,10})\b(?![\d/.:-])/g)].map((m) => m[1]!).filter((d) => !/^(19|20)\d{4}$/.test(d))
  if (lone.length === 1) return { code: lone[0]! }
  const raw = `${text ?? ''} ${html ?? ''}`.replace(/&amp;/g, '&')
  const hash = raw.match(/[?&]token_hash=([A-Za-z0-9_-]{16,200})/) ?? raw.match(/\/auth\/v1\/verify\?token=([A-Za-z0-9_-]{16,200})/)
  if (hash) return { tokenHash: hash[1]! }
  return null
}

/**
 * The sign-in code (6 to 10 digits) a sign-in mail carries, preferring one
 * named as a code; else the token hash of a Supabase verify link. A text part
 * with no code does not hide a code that is only in the HTML. Null when the
 * mail holds neither. Never follows a link.
 */
export function signInSecretFrom(text: string | null, html: string | null): SignInSecret | null {
  // A text part that holds a code or a link wins. A text part with neither
  // must not hide the HTML: that used to miss the code and the code route
  // answered 502.
  if (text?.trim()) {
    const fromText = secretOnce(text, null)
    if (fromText) return fromText
  }
  return secretOnce(null, html)
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>
const RESEND = 'https://api.resend.com'

/**
 * The newest mail to `address` received at or after `sinceIso`, read for its
 * sign-in code. Lists only that address; checks the recipient again on the
 * answer so a wide listing can never hand over another address's mail.
 */
export async function newestSignInMail(
  fetcher: Fetch,
  apiKey: string,
  address: string,
  sinceIso: string | null,
): Promise<{ secret: SignInSecret; at: string } | { none: true } | { error: string }> {
  const headers = { Authorization: `Bearer ${apiKey}` }
  let list: Response
  try {
    list = await fetcher(`${RESEND}/emails/receiving?to=${encodeURIComponent(address)}`, { headers, signal: AbortSignal.timeout(8_000) })
  } catch (e) {
    return { error: `Mushi Mushi's mailbox could not be read (${e instanceof Error ? e.message.slice(0, 80) : 'request failed'})` }
  }
  if (!list.ok) return { error: `Mushi Mushi's mailbox answered HTTP ${list.status}` }
  const j = (await list.json().catch(() => null)) as { data?: Array<{ id?: unknown; created_at?: unknown; to?: unknown }> } | null
  const since = sinceIso ? Date.parse(sinceIso) : 0
  const mine = (j?.data ?? [])
    .filter((m) => typeof m.id === 'string' && typeof m.created_at === 'string' && Array.isArray(m.to) && (m.to as unknown[]).some((t) => typeof t === 'string' && t.toLowerCase() === address.toLowerCase()))
    .filter((m) => Date.parse(String(m.created_at)) >= since)
    .sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)))
  const newest = mine[0]
  if (!newest) return { none: true }
  let one: Response
  try {
    one = await fetcher(`${RESEND}/emails/receiving/${encodeURIComponent(String(newest.id))}`, { headers, signal: AbortSignal.timeout(8_000) })
  } catch (e) {
    return { error: `Mushi Mushi's mailbox could not be read (${e instanceof Error ? e.message.slice(0, 80) : 'request failed'})` }
  }
  if (!one.ok) return { error: `Mushi Mushi's mailbox answered HTTP ${one.status}` }
  const mail = (await one.json().catch(() => null)) as { text?: string | null; html?: string | null; to?: unknown; authentication?: { spf?: string; dkim?: string } | null } | null
  if (!mail || !Array.isArray(mail.to) || !(mail.to as unknown[]).some((t) => typeof t === 'string' && t.toLowerCase() === address.toLowerCase())) return { none: true }
  // The receiving server's own SPF and DKIM results (a sender cannot forge them): one must pass.
  const auth = mail.authentication
  if (!auth || (auth.spf !== 'pass' && auth.dkim !== 'pass')) return { error: 'The newest mail to the QA address failed its sender checks (SPF and DKIM), so Mushi Mushi did not read it' }
  const secret = signInSecretFrom(mail.text ?? null, mail.html ?? null)
  if (!secret) return { error: 'The newest mail to the QA address held no sign-in code or link' }
  return { secret, at: String(newest.created_at) }
}
