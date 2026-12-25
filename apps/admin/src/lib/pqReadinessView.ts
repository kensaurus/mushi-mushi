/**
 * FILE: apps/admin/src/lib/pqReadinessView.ts
 * PURPOSE: Security › Encryption (ADR 0136): post-quantum readiness, one row per layer of the app.
 *          Pure: the server's layers in, rows out. Each row has one of ADR 0118's four words (OK,
 *          Needs you, Not checked, Running), one plain sentence, a fix prompt when there is
 *          something to do, and the steps to check it yourself.
 *
 *          Needs you only for a `warn` finding (something to do). An `info` finding (something to
 *          know, or Supabase's to fix) keeps the row OK. A layer that could not look, or was checked
 *          over 7 days ago, is Not checked. Rows that could not look for the same reason share one
 *          row, so a sentence never shows twice. Kept out of "Ready to ship?": a layer that is not
 *          checked never blocks Ready.
 *
 *          Never "secure" or "quantum-safe": Mushi Mushi reports what it checked, nothing more.
 */

import type { StatusWordState } from './statusWords'

/** @internal Exported for tests. */
export const PQ_LAYER_IDS = [
  'pq_https_kex',
  'pq_cert_p256_ca',
  'pq_jwt_legacy_secret',
  'pq_db_tls',
  'pq_db_ssl_enforcement',
  'pq_runtime',
  'pq_mobile_stack',
  'pq_pinning',
  'pq_own_keys',
] as const
type PqLayerId = (typeof PQ_LAYER_IDS)[number]

interface PqFinding {
  id: string
  severity: string
  message: string
  filePath: string | null
  line: number | null
  fix: string | null
  target: string | null
}

/** @internal Exported for tests. */
export interface PqLayer {
  ruleId: PqLayerId
  title: string
  state: 'ok' | 'finding' | 'unknown' | 'error'
  reason: string
  findings: PqFinding[]
}

/** GET /v1/admin/projects/:id/pq-readiness. A server without this check answers `{ available: false }` and no layers. */
export type PqReadinessResponse = { checkedAt: string | null; status: string | null; layers?: PqLayer[] }

/** The layer as a person names it. */
const PQ_LAYER_LABEL: Record<PqLayerId, string> = {
  pq_https_kex: "Your site's key exchange",
  pq_cert_p256_ca: 'Certificate chain',
  pq_jwt_legacy_secret: 'Supabase sign-in keys',
  pq_db_tls: 'Database connections in your code',
  pq_db_ssl_enforcement: 'Supabase SSL enforcement',
  pq_runtime: 'Server runtime',
  pq_mobile_stack: 'Mobile app',
  pq_pinning: 'Certificate pins',
  pq_own_keys: 'Keys your code makes',
}

/** How to check each layer by hand (ADR 0136; shown behind "Check it yourself"). */
const PQ_MANUAL_STEPS: Record<PqLayerId, readonly string[]> = {
  pq_https_kex: [
    'Chrome: open your site, then DevTools → Security. Connection should read "TLS 1.3, X25519MLKEM768, …".',
    'macOS Tahoe 26: nscurl --tls-diagnostics https://<host> should print "Negotiated TLS key exchange group (name): X25519MLKEM768".',
    'OpenSSL 3.5 or later: openssl s_client -connect <host>:443 -servername <host> -groups X25519MLKEM768 -tls1_3 </dev/null',
  ],
  pq_cert_p256_ca: [
    "Chrome: click the icon left of the address and open the site's certificate. For each CA above your site in the chain, check its public key is not ECDSA P-256.",
    'OpenSSL: openssl s_client -connect <host>:443 -servername <host> -showcerts </dev/null, then read each CA certificate with openssl x509 -noout -text.',
  ],
  pq_jwt_legacy_secret: ['Supabase dashboard: Auth → Signing keys. See which key is In use and its algorithm; the legacy JWT secret is the shared secret.'],
  pq_db_tls: [
    'Search your code and scripts for sslmode=, rejectUnauthorized and ssl: false. Each database connection should use sslmode=verify-full with the CA certificate.',
    'Supabase dashboard: Database → Settings → SSL Configuration → Download certificate gives the CA certificate.',
  ],
  pq_db_ssl_enforcement: ['Supabase dashboard: Database → Settings → SSL enforcement. Enforce SSL on incoming connections should be on.'],
  pq_runtime: ['Run node -p process.versions.openssl where the server runs: 3.5 or later offers the new key exchange (Node.js 22.20 or 24.5 and later).'],
  pq_mobile_stack: [
    'Android debug build: log the negotiated group with bundled Conscrypt 2.9 or later (Conscrypt.getGroupName(socket)), or capture the ClientHello in Wireshark and look for group 0x11EC.',
    'iOS 26: URLSession offers it by default; nscurl on a Mac on macOS Tahoe 26 shows what the server answers.',
  ],
  pq_pinning: ['Search the app for pin-set, CertificatePinner, TrustKit, react-native-ssl-pinning and NSPinnedDomains. Each pin needs a backup pin before a host changes its certificate.'],
  pq_own_keys: ['Search your code for createSign, generateKeyPair and crypto.subtle sign, deriveKey or wrapKey. Nothing needs to change before 2030.'],
}

/** Older than this, a check is Not checked (lib/statusWords.ts). */
const PQ_STALE_DAYS = 7

export interface PqRow {
  /** The layers in this row: one, or several that could not look for the same reason. */
  ids: PqLayerId[]
  label: string
  word: StatusWordState
  sentence: string
  /** The prompt to paste into the editor; null when there is nothing to do. */
  prompt: string | null
  /** Findings with a place (file:line or a host), behind a disclosure. */
  places: string[]
  steps: string[]
}

/** @internal Exported for tests. */
export function layerWord(layer: PqLayer): StatusWordState {
  if (layer.state === 'unknown' || layer.state === 'error') return 'not_checked'
  if (layer.state === 'finding' && layer.findings.some((f) => f.severity === 'warn' || f.severity === 'error')) return 'needs_you'
  return 'ok'
}

/** @internal Exported for tests. One prompt per row: each distinct fix once, then where. */
export function layerPrompt(layer: PqLayer): string | null {
  const withFix = layer.findings.filter((f) => f.fix && f.fix.trim())
  if (withFix.length === 0) return null
  const fixes = [...new Set(withFix.map((f) => f.fix!.trim()))]
  const where = withFix.map((f) => `- ${f.message}`)
  return [...fixes, `Where:\n${where.join('\n')}`].join('\n\n')
}

const listJoin = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

function isStale(checkedAt: string | null, now: Date): boolean {
  return checkedAt != null && now.getTime() - Date.parse(checkedAt) > PQ_STALE_DAYS * 86_400_000
}

/**
 * The rows to show. `running` marks every row Running; a run checked over PQ_STALE_DAYS ago reads
 * Not checked. Not-checked rows with the same sentence share one row.
 */
export function pqRows(data: PqReadinessResponse | null, opts: { now: Date; running?: boolean }): PqRow[] {
  if (!Array.isArray(data?.layers)) return []
  const stale = isStale(data.checkedAt, opts.now)
  const rows: PqRow[] = []
  for (const layer of data.layers) {
    if (!(PQ_LAYER_IDS as readonly string[]).includes(layer.ruleId)) continue
    let word = layerWord(layer)
    let sentence = layer.reason
    if (stale && word !== 'not_checked') {
      word = 'not_checked'
      sentence = `Last checked over ${PQ_STALE_DAYS} days ago. ${layer.reason}`
    }
    if (opts.running) word = 'running'
    const row: PqRow = {
      ids: [layer.ruleId],
      label: PQ_LAYER_LABEL[layer.ruleId],
      word,
      sentence,
      prompt: word === 'running' ? null : layerPrompt(layer),
      places: layer.findings.map((f) => f.message),
      steps: [...PQ_MANUAL_STEPS[layer.ruleId]],
    }
    const same = word === 'not_checked' || word === 'running' ? rows.find((r) => r.word === word && r.sentence === sentence && r.places.length === 0 && row.places.length === 0) : undefined
    if (same) {
      same.ids.push(layer.ruleId)
      same.steps.push(...row.steps)
    } else rows.push(row)
  }
  for (const r of rows) if (r.ids.length > 1) r.label = listJoin(r.ids.map((id) => PQ_LAYER_LABEL[id]))
  // Needs you first, then Not checked, then OK; the layer order within each.
  const rank: Record<StatusWordState, number> = { blocks: 0, needs_you: 0, running: 1, not_checked: 2, ok: 3 }
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank[a.r.word] - rank[b.r.word] || a.i - b.i).map((x) => x.r)
}

/** The section's one line: how many layers need you, how many were not checked. */
export function pqSummary(rows: readonly PqRow[]): string {
  const count = (w: StatusWordState) => rows.filter((r) => r.word === w).reduce((n, r) => n + r.ids.length, 0)
  const total = rows.reduce((n, r) => n + r.ids.length, 0)
  if (total === 0) return ''
  if (count('running') === total) return `Checking ${total} layers now.`
  const needs = count('needs_you')
  const unchecked = count('not_checked')
  const ok = count('ok')
  const parts = [needs ? `${needs} need${needs === 1 ? 's' : ''} you` : null, unchecked ? `${unchecked} not checked` : null, ok ? `${ok} OK` : null].filter(Boolean)
  return `${total} layers: ${parts.join(', ')}.`
}
