/**
 * FILE: packages/server/supabase/functions/_shared/pq-check/rules.ts
 * PURPOSE: Post-quantum readiness, layer by layer (ADR 0136): facts in, one DetectorResult per
 *          PQ rule out, each with one plain sentence (`reason`) and, where there is something to
 *          do, findings whose `fix` is a prompt for the editor. Pure; dated constants carry their
 *          source. Mushi Mushi checks and explains; it never encrypts, proxies, rotates keys or
 *          changes a setting.
 *
 * Severity is never `error` (nothing here is an emergency: the 2026-12-02 joint statement). A
 * `warn` finding is something for the person to do (the console's Needs you); an `info` finding
 * is something to know (the row stays OK). A layer that could not look is `unknown`, never `ok`.
 */

import type { DetectorResult, PqRuleId, RadarFinding, RadarSeverity } from '../radar/types.ts'
import { PQ_RULE_IDS } from '../radar/types.ts'
import type { ChainOutcome, HostProbe, KexOutcome } from './tls-probe.ts'
import type { DbTlsKind, Hit, OwnKeyKind, PinKind, RepoPqFacts } from './repo-scan.ts'
import { versionAtLeast } from './repo-scan.ts'
import type { SupabasePqFacts } from './supabase.ts'
import type { RuntimePin } from '../runtime-detect.ts'

// ── dated facts (read 2026-12-09) ────────────────────────────────────────────

/** ONCD/NSA/CISA joint statement, 2026-12-02: recent disclosures "do not present an immediate and widespread threat". */
export const JOINT_STATEMENT_URL = 'https://www.whitehouse.gov/wp-content/uploads/2026/12/Encryption-Statement.pdf'
/** NIST IR 8547 (final, 2026-10-27): quantum-vulnerable signatures and key establishment deprecated after 2030, disallowed after 2035. */
export const NIST_IR_8547_URL = 'https://csrc.nist.gov/pubs/ir/8547/final'
export const NIST_DEPRECATED_AFTER = 2030
export const NIST_DISALLOWED_AFTER = 2035
/** Chrome distrusts chains with an ECDSA P-256 CA key, intermediates included (Google, 2026-12-03). */
export const CHROME_P256_URL = 'https://blog.google/security/keeping-https-connections-safe-in-chrome/'
export const CHROME_P256_DISTRUST = '2027-03-15'
/** An app's OWN chain turns Needs you this many days before the Chrome date. */
export const P256_NEEDS_YOU_DAYS = 60
/** Node offers X25519MLKEM768 by default from 22.20 / 24.5 (OpenSSL 3.5); WebCrypto ML-KEM since 24.7.0. */
export const NODE_PQ_URL = 'https://nodejs.org/api/webcrypto.json'
export const NODE_PQ_MIN: Readonly<Record<string, string>> = { '22': '22.20', '24': '24.5' }
/** Supabase's guidance (2026-12-04): verify-full, asymmetric signing keys via JWKS; no HS256, no rushed rotation, no re-encryption, no proxy. */
export const SUPABASE_PQ_URL = 'https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project'
/** Android's platform TLS will not offer the hybrid group by default (Won't Fix); bundled Conscrypt 2.7+ does. */
export const ANDROID_ISSUE_URL = 'https://issuetracker.google.com/issues/543499043'
export const CONSCRYPT_PQ_MIN = '2.7'

const DAY_MS = 86_400_000

/** "15 March 2027". */
export function longDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  return `${d.getUTCDate()} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getUTCMonth()]} ${d.getUTCFullYear()}`
}
const CHROME_DATE = longDate(CHROME_P256_DISTRUST)

/** Whole days from `now` to the Chrome date (negative once passed). */
export function daysToChromeDistrust(now: Date): number {
  return Math.ceil((Date.parse(`${CHROME_P256_DISTRUST}T00:00:00Z`) - now.getTime()) / DAY_MS)
}

// ── inputs ───────────────────────────────────────────────────────────────────

export interface ProbedHost extends HostProbe {
  /** The app's own declared site (true) or its Supabase host (false). */
  own: boolean
}

export type RepoInput =
  | { kind: 'read'; facts: RepoPqFacts; partial: boolean; filesRead: number }
  | { kind: 'unavailable'; why: string; failed: boolean }

export interface PqInputs {
  now: Date
  hosts: ProbedHost[]
  supabase: SupabasePqFacts
  repo: RepoInput
}

// ── helpers ──────────────────────────────────────────────────────────────────

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const at = (h: Hit) => `${h.path}:${h.line}`
const listJoin = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

function result(ruleId: PqRuleId, state: DetectorResult['state'], reason: string, findings: RadarFinding[] = []): DetectorResult {
  return { ruleId, state, reason, findings }
}

function finding(ruleId: PqRuleId, severity: Exclude<RadarSeverity, 'error'>, message: string, fix: string, where: { target?: string | null; hit?: Hit } = {}, evidence?: Record<string, unknown>): RadarFinding {
  return {
    ruleId,
    severity,
    message,
    target: where.target ?? where.hit?.path ?? null,
    filePath: where.hit?.path ?? null,
    line: where.hit?.line ?? null,
    fix,
    ...(evidence ? { evidence } : {}),
  }
}

function notChecked(ruleId: PqRuleId, why: string, failed = false): DetectorResult {
  return result(ruleId, failed ? 'error' : 'unknown', `Not checked: ${why}`)
}

function repoUnavailable(ruleId: PqRuleId, repo: RepoInput): DetectorResult | null {
  if (repo.kind === 'read') return null
  return notChecked(ruleId, repo.why, repo.failed)
}

function partialReason(repo: Extract<RepoInput, { kind: 'read' }>, what: string): string {
  return `Not checked fully: Mushi Mushi read ${plural(repo.filesRead, 'file')} (its limit) and found no ${what} in them.`
}

/** What a repo OK covers: only the files read (config, and files named for databases, keys or TLS). */
function readScope(repo: Extract<RepoInput, { kind: 'read' }>): string {
  return `in the ${plural(repo.filesRead, 'file')} Mushi Mushi read (config, and code named for databases, keys or TLS)`
}

const kexWhy = (k: KexOutcome | { kind: 'skipped'; why: string }): string =>
  k.kind === 'dropped' ? 'the server dropped the connection' : k.kind === 'error' || k.kind === 'skipped' || k.kind === 'not_offered' ? k.why : 'offered'

const chainWhy = (c: ChainOutcome | { kind: 'skipped'; why: string }): string =>
  c.kind === 'dropped'
    ? 'the server dropped the connection'
    : c.kind === 'tls13_only'
      ? 'the server speaks only TLS 1.3, which encrypts its certificates'
      : c.kind === 'error' || c.kind === 'skipped'
        ? c.why
        : 'read'

// ── layers ───────────────────────────────────────────────────────────────────

export const FIX_HTTPS_KEX = (hosts: string[]) => [
  `Mushi Mushi's encryption check found that ${listJoin(hosts)} does not offer the hybrid post-quantum key exchange X25519MLKEM768 for TLS 1.3.`,
  'Turn it on at the host or CDN that serves the site (many have a setting or do it by default). On your own server, use OpenSSL 3.5 or later, or a current BoringSSL or rustls, and add X25519MLKEM768 to the TLS groups ahead of X25519.',
  'Keep the certificate as it is and do not put a proxy in front only for this. Not urgent: see the joint statement ' + JOINT_STATEMENT_URL + '.',
  `Check it with: openssl s_client -connect ${hosts[0]}:443 -servername ${hosts[0]} -groups X25519MLKEM768 -tls1_3 </dev/null`,
].join('\n\n')

function httpsKex(hosts: ProbedHost[]): DetectorResult {
  const rule = 'pq_https_kex'
  const own = hosts.filter((h) => h.own)
  const sb = hosts.find((h) => !h.own)
  const sbNote = sb?.kex.kind === 'not_offered' ? " Supabase's address does not offer it yet; that is Supabase's to turn on." : ''
  if (own.length === 0) return notChecked(rule, 'this app declares no site address, so there is no site to test.')
  const missing = own.filter((h) => h.kex.kind === 'not_offered')
  const unchecked = own.filter((h) => h.kex.kind !== 'offered' && h.kex.kind !== 'not_offered')
  if (missing.length) {
    const names = missing.map((h) => h.host)
    return result(rule, 'finding', `Your site does not offer the new key exchange yet, so visitors' browsers use the older one. Turn it on at your host or CDN; not urgent.${sbNote}`,
      missing.map((h) => finding(rule, 'warn', `${h.host} does not offer the new key exchange (${kexWhy(h.kex)}).`, FIX_HTTPS_KEX(names), { target: h.host })))
  }
  if (unchecked.length) return notChecked(rule, `${listJoin(unchecked.map((h) => `${h.host}: ${kexWhy(h.kex)}`))}.`)
  return result(rule, 'ok', `Visitors' browsers already use the new key exchange.${sbNote}`)
}

export const FIX_P256 = (host: string, cas: string[]) => [
  `Mushi Mushi's encryption check found that the certificate chain served by ${host} includes a CA whose key is ECDSA P-256 (${listJoin(cas)}). Chrome stops trusting such chains on ${CHROME_DATE} (${CHROME_P256_URL}).`,
  'Get a certificate that chains to CAs with RSA or P-384 keys, for example by changing the certificate key type or the issuer in your host or CDN settings, and deploy it before that date. The site key itself can stay as it is; only the CA keys in the chain matter.',
  `Then check the chain: openssl s_client -connect ${host}:443 -servername ${host} -showcerts </dev/null, and read each CA certificate's public key.`,
].join('\n\n')

function certP256(hosts: ProbedHost[], now: Date): DetectorResult {
  const rule = 'pq_cert_p256_ca'
  if (hosts.length === 0) return notChecked(rule, 'this app declares no site address and no Supabase project.')
  const days = daysToChromeDistrust(now)
  const findings: RadarFinding[] = []
  const unchecked: string[] = []
  let ownHit = false
  let sbHit = false
  for (const h of hosts) {
    if (h.chain.kind !== 'read') {
      unchecked.push(`${h.host}: ${chainWhy(h.chain)}`)
      continue
    }
    if (h.chain.p256Cas.length === 0) continue
    const cas = h.chain.p256Cas
    if (!h.own) {
      sbHit = true
      findings.push(finding(rule, 'info', `Supabase's certificate chain for ${h.host} includes a P-256 CA (${listJoin(cas)}). Supabase has to replace it before ${CHROME_DATE}.`, '', { target: h.host }, { cas, waitingOn: 'supabase' }))
      continue
    }
    ownHit = true
    const sev = days <= P256_NEEDS_YOU_DAYS ? 'warn' : 'info'
    findings.push(finding(rule, sev, days < 0
      ? `Chrome stopped trusting the certificate chain of ${h.host} on ${CHROME_DATE}: a CA in it uses a P-256 key (${listJoin(cas)}).`
      : `The certificate chain of ${h.host} includes a CA with a P-256 key (${listJoin(cas)}). Chrome stops trusting it on ${CHROME_DATE}, in ${plural(days, 'day')}.`,
    FIX_P256(h.host, cas), { target: h.host }, { cas, daysLeft: days }))
  }
  if (findings.length) {
    const reason = ownHit
      ? days < 0
        ? `Chrome no longer trusts your certificate since ${CHROME_DATE}: a CA in its chain uses a P-256 key. Replace it now.`
        : days <= P256_NEEDS_YOU_DAYS
          ? `Chrome stops trusting your certificate on ${CHROME_DATE}, in ${plural(days, 'day')}: a CA in its chain uses a P-256 key. Replace it now.`
          : `Chrome will stop trusting your certificate on ${CHROME_DATE}: a CA in its chain uses a P-256 key. Replace it before then.`
      : `Chrome will stop trusting the certificate Supabase uses on ${CHROME_DATE}. Supabase has to replace it; nothing for you to do yet.`
    const tail = ownHit && sbHit ? ` The certificate Supabase uses has the same problem; that one is Supabase's to replace.` : ''
    return result(rule, 'finding', `${reason}${tail}`, findings)
  }
  if (unchecked.length === hosts.length) return notChecked(rule, `${listJoin(unchecked)}.`)
  if (unchecked.length) return notChecked(rule, `no P-256 CA in the chains read, but ${listJoin(unchecked)}.`)
  return result(rule, 'ok', 'No CA in your certificate chains uses a P-256 key.')
}

export const FIX_JWT = (ref: string) => [
  "Mushi Mushi's encryption check found that this Supabase project signs sign-in tokens with the legacy shared JWT secret.",
  `In the Supabase dashboard open Auth → Signing keys, create a standby asymmetric signing key (ES256 or RS256), and make every service verify tokens through https://${ref}.supabase.co/auth/v1/.well-known/jwks.json by kid (supabase-js getClaims() does this).`,
  'Rotate to the new key only after every service verifies through the key list, and keep the legacy secret until then. Do not switch to HS256, do not rush the rotation, and do not re-encrypt stored data.',
  `Supabase's guide: ${SUPABASE_PQ_URL}`,
].join('\n\n')

function jwtSecret(sb: SupabasePqFacts): DetectorResult {
  const rule = 'pq_jwt_legacy_secret'
  if (!sb.ref || !sb.jwks) return notChecked(rule, 'this app has no Supabase project connected.')
  const legacy = finding(rule, 'warn', 'Sign-in tokens are signed with the legacy shared JWT secret.', FIX_JWT(sb.ref), { target: `${sb.ref}.supabase.co` })
  const legacyReason = 'Sign-ins are signed with the legacy shared secret. Move to signing keys (Supabase guide).'
  if (sb.signingKeys.kind === 'read' && sb.signingKeys.inUse) {
    const alg = sb.signingKeys.inUse.algorithm
    if (/^HS/i.test(alg)) return result(rule, 'finding', legacyReason, [legacy])
    return result(rule, 'ok', `Sign-ins are signed with a signing key (${alg}).`)
  }
  if (sb.jwks.kind === 'legacy_only') return result(rule, 'finding', legacyReason, [legacy])
  if (sb.jwks.kind === 'signing_keys') return result(rule, 'ok', `Your project publishes signing keys for sign-ins (${sb.jwks.algs.join(', ')}).`)
  return notChecked(rule, `${sb.jwks.why}.`)
}

export const FIX_SSL_ENFORCEMENT = [
  "Mushi Mushi's encryption check found that this Supabase database still accepts connections without SSL.",
  'First make every client connect with sslmode=verify-full and the Supabase CA certificate (Database → Settings → SSL Configuration → Download certificate), or it will stop connecting.',
  'Then turn on Enforce SSL on incoming connections in the same place. Do not change any key or re-encrypt data for this.',
  `Supabase's guide: ${SUPABASE_PQ_URL}`,
].join('\n\n')

function sslEnforcement(sb: SupabasePqFacts): DetectorResult {
  const rule = 'pq_db_ssl_enforcement'
  if (!sb.ref) return notChecked(rule, 'this app has no Supabase project connected.')
  switch (sb.ssl.kind) {
    case 'enforced':
      return result(rule, 'ok', 'Your database refuses connections without SSL.')
    case 'not_enforced':
      return result(rule, 'finding', 'Your database still accepts connections without SSL. Turn on SSL enforcement once your clients use sslmode=verify-full.',
        [finding(rule, 'warn', 'SSL enforcement is off for this Supabase database.', FIX_SSL_ENFORCEMENT, { target: `${sb.ref}.supabase.co` })])
    case 'forbidden':
      return notChecked(rule, `the saved token needs ${sb.ssl.permission}.`)
    case 'no_token':
      return notChecked(rule, "Mushi Mushi needs the app's saved Supabase access token to read this setting.")
    case 'unreadable':
      return notChecked(rule, `${sb.ssl.why}.`)
  }
}

const DB_MESSAGE: Record<DbTlsKind, (where: string) => string> = {
  tls_off: (w) => `${w} turns off encryption for the database connection.`,
  no_verify: (w) => `${w} turns off certificate checks for the database connection.`,
  weak_sslmode: (w) => `${w} encrypts the database connection but does not check the certificate (sslmode=require or prefer).`,
  client_no_ssl: (w) => `${w} creates a database client with no ssl option; check that its connection string has sslmode=verify-full.`,
  psql_url: (w) => `${w} runs psql with a connection URL; add sslmode=verify-full to it.`,
}
const DB_WARN: ReadonlySet<DbTlsKind> = new Set(['tls_off', 'no_verify', 'weak_sslmode'])

export const FIX_DB_TLS = [
  "Mushi Mushi's encryption check found database connections that skip certificate checks.",
  'Connect with sslmode=verify-full and the provider\'s CA certificate (Supabase: Database → Settings → SSL Configuration → Download certificate). In node-postgres pass ssl: { ca, rejectUnauthorized: true }; in a URL use ?sslmode=verify-full&sslrootcert=<path>.',
  'Remove rejectUnauthorized: false, ssl: false and sslmode=disable, allow, prefer, require or no-verify. Keep the change to the connection settings; nothing else needs to move.',
  `Supabase's guide: ${SUPABASE_PQ_URL}`,
].join('\n\n')

function dbTls(repo: RepoInput): DetectorResult {
  const rule = 'pq_db_tls'
  const un = repoUnavailable(rule, repo)
  if (un || repo.kind !== 'read') return un!
  const hits = repo.facts.dbTls
  const findings = hits.map((h) => finding(rule, DB_WARN.has(h.kind) ? 'warn' : 'info', DB_MESSAGE[h.kind](at(h)), FIX_DB_TLS, { hit: h }, { kind: h.kind }))
  const warns = hits.filter((h) => DB_WARN.has(h.kind))
  if (warns.length === 1) {
    const isScript = /\.(?:sh|ps1)$|(?:^|\/)scripts?\//.test(warns[0].path)
    const subject = isScript ? 'This script' : 'This file'
    const what = warns[0].kind === 'tls_off' ? 'turns off encryption' : 'turns off certificate checks'
    return result(rule, 'finding', `${subject} ${what} for the database connection: use sslmode=verify-full.`, findings)
  }
  if (warns.length > 1) return result(rule, 'finding', `${plural(warns.length, 'place')} connect to the database without checking its certificate: use sslmode=verify-full.`, findings)
  if (hits.length) return result(rule, 'finding', `No database connection turns off certificate checks. ${plural(hits.length, 'place')} do not say sslmode=verify-full; worth a look.`, findings)
  if (repo.partial) return result(rule, 'unknown', partialReason(repo, 'database connection that skips certificate checks'))
  return result(rule, 'ok', `No database connection ${readScope(repo)} turns off certificate checks.`)
}

type NodeVerdict = 'pq' | 'if_patched' | 'old'

/** Whether a Node.js pin offers X25519MLKEM768 by default. */
export function nodeVerdict(version: string): NodeVerdict {
  const parts = version.split('.')
  const major = Number.parseInt(parts[0] ?? '', 10)
  if (!Number.isFinite(major)) return 'old'
  if (major < 22 || major === 23) return 'old'
  const min = NODE_PQ_MIN[String(major)]
  if (parts.length === 1) return 'if_patched'
  if (!min) return 'pq' // 25 and later
  return versionAtLeast(version, min) ? 'pq' : 'old'
}

export const FIX_RUNTIME = (pins: RuntimePin[]) => [
  `Mushi Mushi's encryption check found Node.js versions that do not offer the hybrid post-quantum key exchange on the server's own requests: ${listJoin(pins.map((p) => `Node.js ${p.version} in ${p.source}${p.line ? `:${p.line}` : ''}`))}.`,
  'Move each pin to Node.js 24.5 or later (or 22.20 or later): Node offers X25519MLKEM768 by default from those versions (OpenSSL 3.5). For a Lambda runtime, use nodejs24.x or nodejs22.x. Update the CI node-version too, then run the tests.',
  `Not urgent. Node.js release notes: ${NODE_PQ_URL}`,
].join('\n\n')

function runtime(repo: RepoInput): DetectorResult {
  const rule = 'pq_runtime'
  const un = repoUnavailable(rule, repo)
  if (un || repo.kind !== 'read') return un!
  // A workflow's node-version also names the versions a library is tested on (a floor of 20.19 beside
  // 22 and 24). It says what the server runs only when nothing else in the repo does.
  const stated = repo.facts.node.filter((p) => p.how !== 'workflow_node_version')
  const pins = stated.length > 0 ? stated : repo.facts.node
  if (pins.length === 0) return notChecked(rule, 'your repo pins no Node.js version Mushi Mushi can read.')
  const old = pins.filter((p) => nodeVerdict(p.version) === 'old')
  if (old.length) {
    return result(rule, 'finding', "Your server's Node.js does not offer the new key exchange on its own requests. Move to Node.js 22.20 or 24.5 or later; not urgent.",
      old.map((p) => finding(rule, 'warn', `${p.source}${p.line ? `:${p.line}` : ''} pins Node.js ${p.version}, which uses the older key exchange.`, FIX_RUNTIME(old), { hit: { path: p.source, line: p.line ?? 1, kind: p.how } }, { version: p.version, how: p.how })))
  }
  const lines = [...new Set(pins.filter((p) => nodeVerdict(p.version) === 'if_patched').map((p) => p.version.split('.')[0]))].sort()
  if (lines.length) {
    const from = lines.map((m) => (NODE_PQ_MIN[m] ? `${NODE_PQ_MIN[m]}` : `${m}.0`))
    return result(rule, 'ok', `OK if kept patched: Node.js ${listJoin(lines)} offers the new key exchange from ${listJoin(from)}.`)
  }
  return result(rule, 'ok', "Your server's Node.js offers the new key exchange on its own requests.")
}

export const FIX_MOBILE = (capacitor: boolean) => [
  "Mushi Mushi's encryption check found that the Android app's own requests go through Android's built-in TLS, which does not offer the hybrid post-quantum key exchange X25519MLKEM768 (Google will not turn it on by default: " + ANDROID_ISSUE_URL + ').',
  `Bundle Conscrypt ${CONSCRYPT_PQ_MIN} or later (org.conscrypt:conscrypt-android) and install it as the first security provider when the app starts (Security.insertProviderAt(Conscrypt.newProvider(), 1)), so OkHttp and HttpsURLConnection offer it.`,
  capacitor ? 'Or turn CapacitorHttp off, so requests go through the WebView, which is Chromium and already offers it.' : null,
  'This ships in a store build, not an over-the-air update. Not urgent: plan it into the next release.',
].filter(Boolean).join('\n\n')

function mobile(repo: RepoInput): DetectorResult {
  const rule = 'pq_mobile_stack'
  const un = repoUnavailable(rule, repo)
  if (un || repo.kind !== 'read') return un!
  const m = repo.facts.mobile
  if (!m.hasAndroid && !m.hasIos && !m.capacitor) return result(rule, 'ok', 'This repo has no mobile app.')
  const conscryptOk = m.conscrypt != null && versionAtLeast(m.conscrypt.version, CONSCRYPT_PQ_MIN)
  const androidVia = m.capacitorHttp ? { hit: m.capacitorHttp, why: 'CapacitorHttp is on' } : m.reactNativeAndroid ? { hit: m.reactNativeAndroid, why: 'React Native uses OkHttp on the platform TLS' } : m.okhttp ? { hit: m.okhttp, why: 'OkHttp on the platform TLS' } : null
  if (androidVia && !conscryptOk) {
    // `info`: an optional step for a later store build, never a risk to act on now (the fix stays on the row).
    return result(rule, 'finding', "Your Android app's own requests use the older key exchange for now. Not urgent: a later app update can add the new one.",
      [finding(rule, 'info', `${at(androidVia.hit)}: the Android app's requests use the platform TLS (${androidVia.why}), which does not offer the new key exchange.`, FIX_MOBILE(m.capacitor), { hit: androidVia.hit })])
  }
  const parts: string[] = []
  if (m.hasAndroid || m.capacitor) parts.push(conscryptOk ? 'on Android through the Conscrypt it bundles' : m.capacitor ? 'on Android through the WebView' : 'on Android')
  if (m.hasIos || m.capacitor) parts.push('on iOS 26, where it is on by default')
  return result(rule, 'ok', `Your mobile app's requests get the new key exchange ${listJoin(parts)}.`)
}

const PIN_LABEL: Record<PinKind, string> = {
  network_security_config: 'Android network security config',
  okhttp_pinner: 'OkHttp CertificatePinner',
  trustkit: 'TrustKit',
  rn_ssl_pinning: 'react-native-ssl-pinning',
  ns_pinned_domains: 'iOS NSPinnedDomains',
}

export const FIX_PINNING = [
  "Mushi Mushi's encryption check found certificate pins in the app.",
  `Hosts are replacing certificates and CAs: Supabase has to replace its P-256 CA before ${CHROME_DATE} (${CHROME_P256_URL}). A pin on the current leaf or CA key stops the app from connecting when that happens.`,
  'Add a backup pin for the next key, or pin the root CA key instead of the leaf or intermediate, or remove the pin. Ship that in a store build before the host changes its certificate.',
].join('\n\n')

function pinning(repo: RepoInput): DetectorResult {
  const rule = 'pq_pinning'
  const un = repoUnavailable(rule, repo)
  if (un || repo.kind !== 'read') return un!
  const hits = repo.facts.pinning
  if (hits.length) {
    return result(rule, 'finding', 'Your app pins certificates. When a host replaces its certificate for the new keys, a pinned app stops connecting; add a backup pin first.',
      hits.map((h) => finding(rule, 'warn', `${at(h)} pins a certificate (${PIN_LABEL[h.kind]}).`, FIX_PINNING, { hit: h }, { kind: h.kind })))
  }
  if (repo.partial) return result(rule, 'unknown', partialReason(repo, 'certificate pin'))
  return result(rule, 'ok', `No certificate pins ${readScope(repo)}, so a certificate change should not lock the app out.`)
}

const OWN_KEY_LABEL: Record<OwnKeyKind, string> = {
  create_sign: 'signs with createSign',
  generate_key_pair: 'makes a key pair',
  subtle_sign: 'signs with WebCrypto',
  subtle_derive: 'derives a key with WebCrypto',
  subtle_wrap: 'wraps a key with WebCrypto',
  asym_token_sign: 'signs tokens with an RSA, ECDSA or EdDSA key',
}

function ownKeys(repo: RepoInput): DetectorResult {
  const rule = 'pq_own_keys'
  const un = repoUnavailable(rule, repo)
  if (un || repo.kind !== 'read') return un!
  const hits = repo.facts.ownKeys
  if (hits.length) {
    return result(rule, 'finding', `Your code makes or signs with its own keys in ${plural(hits.length, 'place')}. Nothing to change now: these move to new algorithms before ${NIST_DISALLOWED_AFTER}.`,
      hits.map((h) => finding(rule, 'info', `${at(h)} ${OWN_KEY_LABEL[h.kind]}.`, '', { hit: h }, { kind: h.kind })))
  }
  if (repo.partial) return result(rule, 'unknown', partialReason(repo, 'code that makes its own keys'))
  return result(rule, 'ok', `No code that makes or signs with its own keys ${readScope(repo)}.`)
}

/** Every PQ layer, in PQ_RULE_IDS order. Never throws for a missing input. */
export function evaluatePq(i: PqInputs): DetectorResult[] {
  const byRule: Record<PqRuleId, () => DetectorResult> = {
    pq_https_kex: () => httpsKex(i.hosts),
    pq_cert_p256_ca: () => certP256(i.hosts, i.now),
    pq_jwt_legacy_secret: () => jwtSecret(i.supabase),
    pq_db_tls: () => dbTls(i.repo),
    pq_db_ssl_enforcement: () => sslEnforcement(i.supabase),
    pq_runtime: () => runtime(i.repo),
    pq_mobile_stack: () => mobile(i.repo),
    pq_pinning: () => pinning(i.repo),
    pq_own_keys: () => ownKeys(i.repo),
  }
  return PQ_RULE_IDS.map((id) => {
    try {
      return byRule[id]()
    } catch (err) {
      return notChecked(id, `the check could not run (${((err as Error)?.message ?? String(err)).slice(0, 160)}).`, true)
    }
  })
}
