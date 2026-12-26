/**
 * FILE: secret-patterns.ts
 * PURPOSE: The one list of secret shapes Mushi looks for, and a scan that
 *          returns every match with its line. Used by the server's
 *          `scanForSecrets` (text Mushi stores or feeds to an LLM) and by the
 *          CLI's `key_in_client_bundle` scan of built bundles.
 *
 * This file has NO imports and is kept byte-identical in two places:
 *   packages/server/supabase/functions/_shared/secret-patterns.ts
 *   packages/cli/src/upkeep/shared/secret-patterns.ts
 * (asserted by packages/server/src/__tests__/secret-patterns.test.ts).
 * Edit both together.
 */

/** @public Read by the server's radar ingest schema (the kind of key a CI finding names). */
export const SECRET_LABELS = [
  'private key',
  'Anthropic key',
  'OpenAI-style key',
  'AWS access key id',
  'GitHub token',
  'GitHub fine-grained token',
  'Cursor API key',
  'JWT',
  'database connection string',
  'Slack token',
  'Mushi API key',
  'Stripe live key',
  'Supabase secret key',
] as const
export type SecretLabel = (typeof SECRET_LABELS)[number]

/**
 * A pattern's group 1, when it has one, is text before the secret, not part of it.
 * In order: the first label that matches is the one `scanForSecrets` reports.
 * @public Read by the server's scanForSecrets.
 */
export const SECRET_PATTERNS: ReadonlyArray<{ re: RegExp; label: SecretLabel }> = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: 'private key' },
  { re: /sk-ant-[a-zA-Z0-9_-]{20,}/, label: 'Anthropic key' },
  // Project, service-account and admin keys (sk-proj-, sk-svcacct-, sk-admin-) and the legacy sk-<48>.
  { re: /sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{20,})/, label: 'OpenAI-style key' },
  { re: /(?:AKIA|ASIA)[0-9A-Z]{16}/, label: 'AWS access key id' },
  { re: /gh[pousr]_[A-Za-z0-9]{20,}/, label: 'GitHub token' },
  { re: /github_pat_[A-Za-z0-9_]{20,}/, label: 'GitHub fine-grained token' },
  // Cursor: user API keys (crsr_), fine-grained keys (grok_<hex>_<hex>, 2026-12) and older user keys (key_<64 hex>).
  { re: /crsr_[A-Za-z0-9]{32,}|\bgrok_[A-Fa-f0-9]{24,}_[A-Fa-f0-9]{32,}|\bkey_[a-f0-9]{64}\b/, label: 'Cursor API key' },
  // Read once per word: the part before the token is group 1.
  { re: /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})([A-Za-z0-9_-]*?)eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, label: 'JWT' },
  { re: /postgres(?:ql)?:\/\/[^:\s]{1,1000}:[^@\s]{1,1000}@/, label: 'database connection string' },
  { re: /xox[baprs]-[A-Za-z0-9-]{10,}/, label: 'Slack token' },
  { re: /\bmushi_[A-Za-z0-9]{24,}/, label: 'Mushi API key' },
  { re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/, label: 'Stripe live key' },
  // Supabase's secret API key bypasses RLS like service_role; sb_publishable_ is public by design.
  { re: /\bsb_secret_[A-Za-z0-9_-]{20,}/, label: 'Supabase secret key' },
]

/**
 * The `role` claim of a JWT, or null. atob, not Buffer, so the server (Deno)
 * and the CLI (Node) run the same code.
 * @public Read by the CLI's bundle scan and the server's security check.
 */
export function jwtRole(token: string): string | null {
  const part = token.split('.')[1]
  if (!part) return null
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const json = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { role?: unknown }
    return typeof json.role === 'string' ? json.role : null
  } catch {
    return null
  }
}

/**
 * A Supabase key that skips row level security: an sb_secret_ key, or a JWT
 * whose role is service_role. The anon key (role anon) and sb_publishable_
 * keys are public by design.
 * @public Read by the server's security check (ADR 0095).
 */
export function isSupabaseSecretKey(m: { label: string; value: string }): boolean {
  if (m.label === 'Supabase secret key') return true
  return m.label === 'JWT' && jwtRole(m.value) === 'service_role'
}

export interface SecretMatch {
  label: SecretLabel
  /** 1-based line of the match. */
  line: number
  /** The matched text. Callers must never send or store it. */
  value: string
}

const WORD = /[A-Za-z0-9_-]/

/**
 * Every secret-shaped match in `text`, at most `max`. Unlike a plain test,
 * a match must not continue a longer word on its left (`task-…` is not an
 * `sk-` key), because minified bundles run identifiers together.
 */
export function findSecrets(text: string, max = 50): SecretMatch[] {
  const out: SecretMatch[] = []
  const lineStarts: number[] = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1)
  const lineOf = (offset: number): number => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
  const taken: Array<[number, number]> = []
  for (const { re, label } of SECRET_PATTERNS) {
    const g = new RegExp(re.source, 'g')
    for (const m of text.matchAll(g)) {
      const value = m[0].slice(m[1]?.length ?? 0)
      const end = (m.index ?? 0) + m[0].length
      const start = end - value.length
      if (start > 0 && WORD.test(text[start - 1]) && WORD.test(value[0])) continue
      // An earlier, more specific pattern already claimed this text (sk-ant- before sk-).
      if (taken.some(([s, e]) => start < e && end > s)) continue
      taken.push([start, end])
      out.push({ label, line: lineOf(start), value })
      if (out.length >= max) return out
    }
  }
  return out.sort((a, b) => a.line - b.line)
}
