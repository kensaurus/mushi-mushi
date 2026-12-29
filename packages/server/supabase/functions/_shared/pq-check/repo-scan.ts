/**
 * FILE: packages/server/supabase/functions/_shared/pq-check/repo-scan.ts
 * PURPOSE: The repo layers of post-quantum readiness (ADR 0136), as a pure pattern scan over
 *          file texts keyed by repo path. Every hit is a path and a line, never the line's text:
 *          a connection string on that line can carry a password.
 *
 *   database TLS   sslmode=disable|allow|prefer|require|no-verify, rejectUnauthorized: false,
 *                  ssl: false; a pg / postgres / Prisma client with no ssl option; psql with a URL
 *   pinning        pin-set / <pin> (network_security_config), CertificatePinner, TrustKit,
 *                  react-native-ssl-pinning, NSPinnedDomains
 *   mobile stack   Capacitor (and CapacitorHttp on), React Native Android, OkHttp, bundled Conscrypt
 *   runtimes       runtime-detect.ts (detectRuntimes + detectDeployRuntimes), Node.js only
 *   own keys       createSign, generateKeyPair, crypto.subtle sign / deriveKey / wrapKey, RS/ES/EdDSA
 *                  token signing: information only; a test file's keys are not the app's
 *
 * pickScanPaths chooses which files the server reads (at most MAX_SCAN_FILES, config first). A
 * scan cut short by that cap is `partial`, and a partial scan never reads OK (rules.ts).
 */

import { isTestPath } from '../diff-analysis.ts'
import { detectDeployRuntimes, detectRuntimes, isDeployRuntimeFile, isRuntimeFile, FLOOR_PINS, type RuntimePin } from '../runtime-detect.ts'

export const MAX_SCAN_FILES = 80
export const MAX_SCAN_FILE_BYTES = 256 * 1024

export interface Hit {
  path: string
  line: number
  /** Which pattern: see each scanner's kinds. */
  kind: string
}

export type DbTlsKind = 'tls_off' | 'no_verify' | 'weak_sslmode' | 'client_no_ssl' | 'psql_url'
export type PinKind = 'network_security_config' | 'okhttp_pinner' | 'trustkit' | 'rn_ssl_pinning' | 'ns_pinned_domains'
export type OwnKeyKind = 'create_sign' | 'generate_key_pair' | 'subtle_sign' | 'subtle_derive' | 'subtle_wrap' | 'asym_token_sign'

export interface MobileFacts {
  capacitor: boolean
  /** CapacitorHttp: { enabled: true } — requests go through the OS stack, not the WebView. */
  capacitorHttp: Hit | null
  reactNativeAndroid: Hit | null
  okhttp: Hit | null
  /** Bundled Conscrypt version (org.conscrypt:conscrypt-android:X), when declared. */
  conscrypt: { version: string; hit: Hit } | null
  hasAndroid: boolean
  hasIos: boolean
}

export interface RepoPqFacts {
  dbTls: Array<Hit & { kind: DbTlsKind }>
  pinning: Array<Hit & { kind: PinKind }>
  ownKeys: Array<Hit & { kind: OwnKeyKind }>
  mobile: MobileFacts
  /** Node.js pins that say what runs (floors such as engines are left out). */
  node: RuntimePin[]
}

// ── which files ──────────────────────────────────────────────────────────────

const SKIP_DIR = /(?:^|\/)(?:node_modules|vendor|dist|build|\.next|out|coverage|\.git|Pods|\.gradle|DerivedData|\.turbo|\.vercel)\//
const CODE_EXT = /\.(?:[cm]?[jt]sx?|py|rb|go|kt|java|swift|sh|ps1)$/i
/**
 * A path segment that starts with a database, key or TLS word (first letter either case: `Network`
 * in `NetworkModule.kt`), followed by a delimiter, a capital or digit (camelCase: `supabaseClient.ts`)
 * or the end. So `feedback`, `keyboard` and `apiHandler` do not match.
 */
const RELEVANT_WORDS = ['db', 'database', 'postgres', 'postgresql', 'pg', 'prisma', 'supabase', 'drizzle', 'knex', 'sequelize', 'typeorm', 'pool', 'sql', 'migrate', 'migration', 'migrations', 'seed', 'crypto', 'jwt', 'jwks', 'signing', 'signer', 'key', 'keys', 'tls', 'ssl', 'cert', 'certs', 'pinning', 'okhttp', 'network', 'http']
const RELEVANT_NAME = new RegExp(`(?:^|[/._-])(?:${RELEVANT_WORDS.map((w) => `[${w[0]}${w[0].toUpperCase()}]${w.slice(1)}`).join('|')})(?=[/._-]|[A-Z0-9]|$)`)
/** Of MAX_SCAN_FILES, at most this many go to config and runtime files; code gets the rest. */
const CONFIG_SHARE = 40
const CONFIG_NAME = /(?:^|\/)(?:package\.json|capacitor\.config\.(?:ts|js|json)|app\.json|app\.config\.(?:ts|js|json)|schema\.prisma|drizzle\.config\.[jt]s|knexfile\.[jt]s|network_security_config\.xml|AndroidManifest\.xml|Info\.plist|build\.gradle(?:\.kts)?|Podfile)$/

/** Never read: env files and anything that looks like key material. */
export function isNeverRead(path: string): boolean {
  const base = path.split('/').pop() ?? path
  return /^\.env(?:\.|$)/i.test(base) || /\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(base) || /(?:^|\/)secrets?\//i.test(path)
}

/** Lower is read first: config and runtime files, then code whose name suggests a database, keys or TLS. */
export function scanPriority(path: string): number | null {
  if (isNeverRead(path) || SKIP_DIR.test(path) || /\.dockerignore$/i.test(path)) return null
  if (CONFIG_NAME.test(path) || isRuntimeFile(path) || isDeployRuntimeFile(path)) return path.split('/').length
  if (CODE_EXT.test(path) && RELEVANT_NAME.test(path)) return 100 + path.split('/').length
  return null
}

/**
 * The files to read for the scan, and whether the cap left some out. Config and runtime files
 * (shallowest first) get up to CONFIG_SHARE of the cap, code named for databases, keys or TLS the
 * rest; a share one side leaves unused goes to the other. Files whose names say nothing about a
 * database, keys or TLS are never read, and the OK sentences say so (rules.ts).
 */
export function pickScanPaths(entries: ReadonlyArray<{ path: string; size: number }>, cap = MAX_SCAN_FILES): { paths: string[]; partial: boolean } {
  const ranked = entries
    .filter((e) => e.size <= MAX_SCAN_FILE_BYTES)
    .map((e) => ({ path: e.path, p: scanPriority(e.path) }))
    .filter((e): e is { path: string; p: number } => e.p != null)
    .sort((a, b) => a.p - b.p || a.path.localeCompare(b.path))
  const config = ranked.filter((e) => e.p < 100)
  const code = ranked.filter((e) => e.p >= 100)
  const configShare = Math.min(config.length, Math.max(Math.min(CONFIG_SHARE, cap), cap - code.length))
  const codeShare = Math.min(code.length, cap - configShare)
  const paths = [...config.slice(0, configShare), ...code.slice(0, codeShare)].map((e) => e.path)
  return { paths, partial: ranked.length > paths.length }
}

// ── scanners ─────────────────────────────────────────────────────────────────

/** Lines with whole-line comments blanked (//, #, *, <!-- -->), numbered from 1. */
function codeLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => (/^\s*(?:\/\/|#|\*|\/\*|<!--)/.test(l) ? '' : l))
}

const DB_PATTERNS: ReadonlyArray<{ re: RegExp; kind: DbTlsKind }> = [
  { re: /\bsslmode=(?:disable|allow)\b/i, kind: 'tls_off' },
  { re: /\bsslmode=no-verify\b/i, kind: 'no_verify' },
  { re: /\bsslmode=(?:require|prefer)\b/i, kind: 'weak_sslmode' },
  { re: /\brejectUnauthorized["']?\s*:\s*false\b/, kind: 'no_verify' },
  { re: /\bNODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*["']?0\b/, kind: 'no_verify' },
  { re: /(?:^|[\s,{(])ssl["']?\s*:\s*false\b/, kind: 'tls_off' },
  { re: /\bpsql\s+(?:-d\s+)?["']?(?:postgres(?:ql)?:\/\/|\$\{?[A-Z_]*(?:DB|DATABASE)[A-Z_]*URL)/, kind: 'psql_url' },
]

const PG_IMPORT = /(?:from\s+["'](?:pg|postgres|@prisma\/client)["']|require\(\s*["'](?:pg|postgres|@prisma\/client)["']\s*\))/
const PG_CLIENT = /\bnew\s+(?:Pool|Client|PrismaClient)\s*\(|\bpostgres\s*\(\s*(?:process\.env|[A-Za-z_$][\w$]*|["'`])/

export function scanDbTls(files: Record<string, string>): Array<Hit & { kind: DbTlsKind }> {
  const out: Array<Hit & { kind: DbTlsKind }> = []
  for (const [path, text] of Object.entries(files)) {
    if (isNeverRead(path)) continue
    const lines = codeLines(text)
    const verifyFull = /sslmode=verify-(?:full|ca)/.test(text)
    lines.forEach((l, i) => {
      for (const p of DB_PATTERNS) {
        if (!p.re.test(l)) continue
        // psql with a URL that already says verify-full is fine.
        if (p.kind === 'psql_url' && /sslmode=verify-(?:full|ca)/.test(l)) continue
        out.push({ path, line: i + 1, kind: p.kind })
        break
      }
    })
    // A database client built with no ssl option at all (the URL may still carry sslmode).
    if (CODE_EXT.test(path) && PG_IMPORT.test(text) && !/\bssl\b|sslmode/i.test(text) && !verifyFull) {
      const at = lines.findIndex((l) => PG_CLIENT.test(l))
      if (at >= 0) out.push({ path, line: at + 1, kind: 'client_no_ssl' })
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
}

const PIN_PATTERNS: ReadonlyArray<{ re: RegExp; kind: PinKind }> = [
  { re: /<pin-set\b|<pin\s+digest=/, kind: 'network_security_config' },
  { re: /\bCertificatePinner\b/, kind: 'okhttp_pinner' },
  { re: /\bTrustKit\b|\bTSKPinnedDomains\b/, kind: 'trustkit' },
  { re: /react-native-ssl-pinning/, kind: 'rn_ssl_pinning' },
  { re: /\bNSPinnedDomains\b/, kind: 'ns_pinned_domains' },
]

export function scanPinning(files: Record<string, string>): Array<Hit & { kind: PinKind }> {
  const out: Array<Hit & { kind: PinKind }> = []
  for (const [path, text] of Object.entries(files)) {
    if (isNeverRead(path)) continue
    const seen = new Set<PinKind>()
    codeLines(text).forEach((l, i) => {
      for (const p of PIN_PATTERNS) {
        if (seen.has(p.kind) || !p.re.test(l)) continue
        seen.add(p.kind)
        out.push({ path, line: i + 1, kind: p.kind })
      }
    })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
}

const OWN_KEY_PATTERNS: ReadonlyArray<{ re: RegExp; kind: OwnKeyKind }> = [
  { re: /\bcreateSign\s*\(/, kind: 'create_sign' },
  { re: /\bgenerateKeyPair(?:Sync)?\s*\(/, kind: 'generate_key_pair' },
  { re: /\bsubtle\s*\.\s*sign\s*\(/, kind: 'subtle_sign' },
  { re: /\bsubtle\s*\.\s*derive(?:Key|Bits)\s*\(/, kind: 'subtle_derive' },
  { re: /\bsubtle\s*\.\s*(?:wrap|unwrap)Key\s*\(/, kind: 'subtle_wrap' },
  { re: /\balgorithm["']?\s*:\s*["'](?:RS|PS|ES)(?:256|384|512)["']|["']EdDSA["']/, kind: 'asym_token_sign' },
]

export function scanOwnKeys(files: Record<string, string>): Array<Hit & { kind: OwnKeyKind }> {
  const out: Array<Hit & { kind: OwnKeyKind }> = []
  for (const [path, text] of Object.entries(files)) {
    if (isNeverRead(path) || !CODE_EXT.test(path) || isTestPath(path)) continue
    codeLines(text).forEach((l, i) => {
      const p = OWN_KEY_PATTERNS.find((x) => x.re.test(l))
      if (p) out.push({ path, line: i + 1, kind: p.kind })
    })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
}

function firstHit(files: Record<string, string>, pathRe: RegExp, re: RegExp): Hit | null {
  for (const [path, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    if (!pathRe.test(path)) continue
    const i = codeLines(text).findIndex((l) => re.test(l))
    if (i >= 0) return { path, line: i + 1, kind: 'found' }
  }
  return null
}

/** Whether `a` ≥ `b` as dotted numbers. */
export function versionAtLeast(a: string, b: string): boolean {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return true
}

export function scanMobile(files: Record<string, string>, treePaths: readonly string[]): MobileFacts {
  const hasAndroid = treePaths.some((p) => p.startsWith('android/'))
  const hasIos = treePaths.some((p) => p.startsWith('ios/'))
  const capacitor = treePaths.some((p) => /(?:^|\/)capacitor\.config\.(?:ts|js|json)$/.test(p))
  // `CapacitorHttp: { enabled: true }` (TS/JS) or "CapacitorHttp": { "enabled": true } (JSON), on one or two lines.
  let capacitorHttp: Hit | null = null
  for (const [path, text] of Object.entries(files)) {
    if (!/(?:^|\/)capacitor\.config\.(?:ts|js|json)$/.test(path)) continue
    const m = /["']?CapacitorHttp["']?\s*:\s*\{[^}]*?["']?enabled["']?\s*:\s*true/.exec(text)
    if (m) capacitorHttp = { path, line: text.slice(0, m.index).split('\n').length, kind: 'found' }
  }
  const rnDep = firstHit(files, /(?:^|\/)package\.json$/, /"react-native"\s*:/)
  const reactNativeAndroid = rnDep && (hasAndroid || Object.keys(files).some((p) => /(?:^|\/)app\.(?:json|config\.[jt]s)$/.test(p))) ? rnDep : null
  const gradle = /(?:^|\/)build\.gradle(?:\.kts)?$/
  const okhttp = firstHit(files, gradle, /com\.squareup\.okhttp3:okhttp/)
  let conscrypt: MobileFacts['conscrypt'] = null
  for (const [path, text] of Object.entries(files)) {
    if (!gradle.test(path)) continue
    const lines = codeLines(text)
    const i = lines.findIndex((l) => /org\.conscrypt:conscrypt-android:\d/.test(l))
    if (i >= 0) {
      const v = /org\.conscrypt:conscrypt-android:(\d+(?:\.\d+){0,2})/.exec(lines[i])![1]
      conscrypt = { version: v, hit: { path, line: i + 1, kind: 'found' } }
    }
  }
  return { capacitor, capacitorHttp, reactNativeAndroid, okhttp, conscrypt, hasAndroid: hasAndroid || Boolean(reactNativeAndroid), hasIos }
}

/** Node.js pins of what runs: exact versions, release lines, Lambda runtimes, CI node-version. */
export function nodePins(files: Record<string, string>): RuntimePin[] {
  const runtimeFiles: Record<string, string> = {}
  for (const [p, t] of Object.entries(files)) if (isRuntimeFile(p)) runtimeFiles[p] = t
  return [...detectRuntimes(runtimeFiles), ...detectDeployRuntimes(files)].filter((p) => p.runtime === 'node' && !FLOOR_PINS.has(p.how))
}

export function scanRepoPq(files: Record<string, string>, treePaths: readonly string[]): RepoPqFacts {
  const safe: Record<string, string> = {}
  for (const [p, t] of Object.entries(files)) if (typeof t === 'string' && !isNeverRead(p)) safe[p] = t
  return {
    dbTls: scanDbTls(safe),
    pinning: scanPinning(safe),
    ownKeys: scanOwnKeys(safe),
    mobile: scanMobile(safe, treePaths),
    node: nodePins(safe),
  }
}
