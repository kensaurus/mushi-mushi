/**
 * Server-side PII scrubber applied before every LLM invocation.
 *
 * Pattern order matters. The regex engine is greedy-first, so we run the most
 * specific patterns (SSN, CC) before the generic phone pattern — otherwise a
 * phone regex would eat a credit card's dashes.
 *
 * What's redacted:
 *  - SSN (US 9-digit dashed)
 *  - Credit-card PAN (12–19 digits, tolerant of spaces/dashes — Luhn not
 *    enforced because the LLM doesn't need to see the digits either way)
 *  - Email addresses (GDPR personal data)
 *  - Phone numbers (US / international common formats)
 *  - IPv4 addresses (SEC-3: GDPR treats these as personal data; our audit
 *    flagged that the SDK had an opt-in IP scrubber, but the server didn't
 *    mirror it — so raw IPs were reaching Anthropic/OpenAI)
 *  - IPv6 addresses (for completeness; same GDPR rationale)
 *  - Secret tokens (SEC-4: AWS keys, Stripe keys, Slack tokens, JWTs,
 *    GitHub PATs, generic OpenAI/Anthropic keys). The LLM has zero need for
 *    these; leaking them into prompts => Langfuse dashboards => operator
 *    eyes is the classic OWASP LLM02 (insecure output) path.
 *
 * Constraints:
 *  - Must never throw — we wrap scrubbing around critical-path LLM calls.
 *  - Must be cheap: one pass per pattern, whose time grows with the length of
 *    the text and no faster (pii-scrubber-long-text.test.ts).
 *  - Must not redact common code identifiers (timestamps, UUIDs) — each
 *    pattern is anchored with `\b` and tuned to avoid those.
 */
const PATTERNS: Array<{ regex: RegExp; replacement: string } | { redact: (text: string) => string; replacement: string }> = [
  // --- Financial / government ID (run first — most specific) ---
  { regex: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[REDACTED_SSN]' },
  // 12–19 digits: ISO/IEC 7812 PANs run to 19 (UnionPay, Maestro, some Visa).
  { regex: /\b(?:\d[ -]*){11,18}\d\b/g, replacement: '[REDACTED_CC]' },

  // --- Secret tokens (SEC-4) ---
  // Recognise by shape/prefix. Order: vendor-prefixed first, then generic.
  // AWS access key ID (AKIA / ASIA)
  { regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: '[REDACTED_AWS_KEY]' },
  // AWS secret access key (40 base64-ish chars) — conservative to avoid false positives.
  // Only match when preceded by "aws_secret" or "secret_access_key" to reduce churn.
  { regex: /(?:aws_secret_access_key|secret_access_key)["'\s:=]+[A-Za-z0-9/+=]{40}\b/gi, replacement: 'aws_secret_access_key=[REDACTED_AWS_SECRET]' },
  // Stripe live / test secret keys
  { regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g, replacement: '[REDACTED_STRIPE_KEY]' },
  // Stripe restricted/publishable (pk) keys — lower severity but still shouldn't leak
  { regex: /\bpk_(?:live|test)_[A-Za-z0-9]{24,}\b/g, replacement: '[REDACTED_STRIPE_PK]' },
  // Slack bot / user / app tokens
  { regex: /\bxox[abpor]-[A-Za-z0-9-]{10,}\b/g, replacement: '[REDACTED_SLACK_TOKEN]' },
  // GitHub personal access tokens (classic + fine-grained)
  { regex: /\bghp_[A-Za-z0-9]{36}\b/g, replacement: '[REDACTED_GITHUB_PAT]' },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{80,}\b/g, replacement: '[REDACTED_GITHUB_PAT]' },
  // OpenAI API keys
  { regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g, replacement: '[REDACTED_OPENAI_KEY]' },
  // Anthropic API keys
  { regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, replacement: '[REDACTED_ANTHROPIC_KEY]' },
  // Google API keys
  { regex: /\bAIza[0-9A-Za-z_-]{35}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  // Cursor: user API keys (crsr_), fine-grained keys (grok_<hex>_<hex>, 2026-12) and older user keys (key_<64 hex>)
  { regex: /\b(?:crsr_[A-Za-z0-9]{32,}|grok_[A-Fa-f0-9]{24,}_[A-Fa-f0-9]{32,}|key_[a-f0-9]{64})\b/g, replacement: '[REDACTED_CURSOR_KEY]' },
  // JWTs (header.payload.signature — base64url): \beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b
  // Looked for once per run of these characters: the three parts first, then where the header starts.
  {
    regex: /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.-*[A-Za-z0-9_])([A-Za-z0-9_-]*?)\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    replacement: '$1[REDACTED_JWT]',
  },

  // --- Network / identifiers ---
  // IPv4 — skip the localhost / link-local / RFC1918 ranges? We don't, because
  // even a private IP is PII under GDPR when combined with other data, and the
  // LLM never needs it. Excludes dotted versions (1.2.3.4.5 won't match due to \b).
  { regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, replacement: '[REDACTED_IP]' },
  // IPv6 (compressed and full) — conservative; requires at least one colon-group.
  { regex: /\b(?:[A-Fa-f0-9]{1,4}:){2,7}[A-Fa-f0-9]{0,4}\b/g, replacement: '[REDACTED_IPV6]' },

  // --- Contact info ---
  { redact: redactEmails, replacement: '[REDACTED_EMAIL]' },
  // Phone: tolerant of (415) 555-1212, +1 415-555-1212, 415.555.1212
  { regex: /(?:\+\d{1,3}[\s.-])?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}\b/g, replacement: '[REDACTED_PHONE]' },
]

const LOCAL_PART = /[A-Za-z0-9._%+\-]/
const WORD = /[A-Za-z0-9_]/
const DOMAIN = /[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/.source

/**
 * Every \b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b, replaced. Read from each @ outwards:
 * back to the first word edge of the part before it, then on to the domain.
 */
function redactEmails(text: string): string {
  let at = text.indexOf('@')
  if (at === -1) return text
  const domain = new RegExp(DOMAIN, 'y')
  let out = ''
  let done = 0
  for (; at !== -1; at = text.indexOf('@', at + 1)) {
    let first = at
    while (first > done && LOCAL_PART.test(text[first - 1]!)) first--
    // A match starts at a word edge: where a word character and another kind of character meet.
    while (first < at && (first > 0 && WORD.test(text[first - 1]!)) === WORD.test(text[first]!)) first++
    if (first === at) continue
    domain.lastIndex = at + 1
    if (!domain.test(text)) continue
    out += `${text.slice(done, first)}[REDACTED_EMAIL]`
    done = domain.lastIndex
    at = done - 1
  }
  return out + text.slice(done)
}

function redactAll(text: string, patterns: typeof PATTERNS): string {
  let result = text
  for (const p of patterns) {
    // Clone the regex per call — shared `lastIndex` state on /g regexes would
    // corrupt subsequent runs if this function ever ran concurrently within
    // the same isolate.
    result = 'redact' in p ? p.redact(result) : result.replace(new RegExp(p.regex.source, p.regex.flags), p.replacement)
  }
  return result
}

export function scrubPii(text: string): string {
  return text ? redactAll(text, PATTERNS) : text
}

/**
 * The narrower scrub for code-shaped text (stack traces, file paths, user
 * agents, selectors): secret tokens and email addresses only. The SSN, card,
 * IP and phone patterns are left out because they eat line:column pairs,
 * epoch-ms timestamps and dotted version strings that a fix needs.
 */
const CODE_PATTERNS = PATTERNS.filter(({ replacement }) =>
  !/^\[REDACTED_(SSN|CC|IP|IPV6|PHONE)\]$/.test(replacement),
)

export function scrubCode(text: string): string {
  return text ? redactAll(text, CODE_PATTERNS) : text
}

/** The values of an address's parameters, scrubbed in place; a name given twice keeps its first value. */
export function scrubParams(url: URL): void {
  const first = new Map<string, string>()
  for (const [name, value] of url.searchParams) if (!first.has(name)) first.set(name, scrubPii(value))
  if (first.size > 0) url.search = new URLSearchParams([...first]).toString()
}

/** @deprecated Use reportForModel (report-for-model.ts): it covers every report field a prompt reads. */
export function scrubReport(report: Record<string, any>): Record<string, any> {
  const r = { ...report }
  if (typeof r.description === 'string') r.description = scrubPii(r.description)
  if (typeof r.user_intent === 'string') r.user_intent = scrubPii(r.user_intent)

  if (Array.isArray(r.console_logs)) {
    r.console_logs = r.console_logs.map((log: any) => ({
      ...log,
      message: typeof log.message === 'string' ? scrubPii(log.message) : log.message,
    }))
  }

  if (Array.isArray(r.network_logs)) {
    r.network_logs = r.network_logs.map((log: any) => {
      if (typeof log.url !== 'string') return log
      try {
        const url = new URL(log.url)
        scrubParams(url)
        // Hosts sometimes contain raw IPs ("http://10.0.0.5/api") — scrub.
        const rebuilt = scrubPii(url.toString())
        return { ...log, url: rebuilt }
      } catch {
        return log
      }
    })
  }

  return r
}
