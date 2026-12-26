/**
 * FILE: packages/server/supabase/functions/_shared/quality-gate-risk.ts
 * PURPOSE: The risk rules for changed files: which paths are tests, screens or copy, which areas
 *          need a person, and how serious each one is (ADR 0102, ADR 0154). One set of rules for
 *          every gate, apart from the gate itself (quality-gate.ts), which passes these names on.
 *          The merge rules in `api` need only this; importing it from the gate uploaded the gate
 *          and the screens comparison with `api`. Keep the imports here small
 *          (edge-accidental-imports.test.ts).
 *
 * No Deno globals, no npm: specifiers, so vitest imports it directly.
 */

import { isCheckConfigPath } from './check-config-paths.ts'
import { changedAreas } from './risk-words.ts'
import { aiPathKind } from './ai-scan/paths.ts'
import { addedSecretKind, IN_CODE_KEY } from './diff-secrets.ts'

export type RiskTier = 'low' | 'medium' | 'high'

const TEST_PATH = /(^|\/)(__tests__|__mocks__|tests?|e2e|fixtures|stories)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/i
const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|html|css|scss|sass|less|mdx)$/i
const COPY_FILE = /(^|\/)(locales?|i18n|translations|messages|lang)\/(?:[^/]+\/)*[^/]+\.(json|ya?ml|po|ts|js)$|(^|\/)copy[^/]*\.[cm]?[jt]s$|(^|\/)strings[^/]*\.(json|ts|js|xml)$/i
/** Files where colour values belong: the design tokens themselves. */
export const TOKEN_FILE = /(^|\/)(tokens?|theme|themes|design-tokens|palette)(\/|[._-][^/]*$)|(^|\/)(globals|variables|tokens?)\.(s?css|less)$|tailwind\.config\.[cm]?[jt]s$/i

/** True for a test, mock, fixture or story file. */
export function isTestPath(path: string): boolean {
  return TEST_PATH.test(path)
}

/** True for a copy file: locales, translations, message catalogs, copy and strings modules (not a test). */
export function isCopyPath(path: string): boolean {
  return !TEST_PATH.test(path) && COPY_FILE.test(path)
}

/** True when the path is a screen or copy file (not a test). */
export function isUiPath(path: string): boolean {
  if (TEST_PATH.test(path)) return false
  return UI_FILE.test(path) || COPY_FILE.test(path)
}

export interface ChangedFile {
  filename: string
  /** Unified diff of the file; null when GitHub did not send one (binary, too large). */
  patch: string | null
  /** Added lines GitHub counted. With no patch beside them, nobody has seen what they say. */
  additions?: number | null
}

// ─────────────────────────────────────────────────────────────────────────────
// Risk by path: low = copy, styles, docs, tests; medium = other code;
// high = what a person must always see, whatever the model.
// ─────────────────────────────────────────────────────────────────────────────

/** Whole words of a path: split on / . _ - and camelCase ("useAuthSession.ts" → use, auth, session, ts). */
function pathWords(path: string): string[] {
  return path.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
}

/**
 * Path words that mean sign-in, permissions, secrets or money ("lesson" or "author" are not "sso" or
 * "auth"). One set per area, so the risk line names the one a file touches (2026-12-05: "It changes the
 * database, sign-in, permissions or payments" read as one vague list when an rls test path matched).
 */
const SIGN_IN_WORDS = new Set(['auth', 'authn', 'oauth', 'sso', 'saml', 'login', 'logout', 'signin', 'signup', 'session', 'sessions', 'password', 'passwords'])
const PERMISSION_WORDS = new Set(['authz', 'permission', 'permissions', 'rbac', 'acl', 'acls', 'rls', 'ownership', 'tenant', 'tenants', 'tenancy', 'role', 'roles'])
const SECRET_WORDS = new Set(['secret', 'secrets', 'crypto'])
const PAYMENT_WORDS = new Set([
  'payment', 'payments', 'billing', 'stripe', 'checkout', 'invoice', 'invoices', 'wallet', 'wallets', 'ledger', 'ledgers',
  'subscription', 'subscriptions', 'purchase', 'purchases', 'revenuecat', 'paywall', 'iap', 'entitlement', 'entitlements',
  'refund', 'refunds', 'payout', 'payouts',
])
/** Tax, payroll and accounting, the romaji of Japanese filings included (owner, 2026-12-17). */
const TAX_WORDS = new Set([
  'tax', 'taxes', 'vat', 'payroll', 'payslip', 'payslips', 'withholding', 'depreciation', 'accounting', 'bookkeeping',
  'etax', 'eltax', 'hotei', 'chosho', 'kyuyo', 'gensen', 'nenmatsu', 'shohizei', 'hojinzei', 'shotokuzei', 'juminzei',
])
/** Areas a path names only by a word in it: a guess about the file, unless its changed lines say so too. */
export const NAMED_BY_A_WORD: ReadonlySet<string> = new Set(['sign-in', 'permissions', 'secrets', 'payments', 'tax and accounting'])
const hasWord = (words: ReadonlySet<string>) => (p: string) => pathWords(p).some((w) => words.has(w))

/**
 * Files that make an editor, an agent, git or the shell start something by itself: MCP servers, editor
 * tasks, dev containers, git hooks (ADR 0154). What the AI scan reads as settings is on it by itself.
 */
export const STARTS_PROGRAMS = 'settings that start programs'
const START_PATH = /(^|\/)(\.vscode|\.devcontainer|\.idea|\.zed|\.husky|\.githooks|\.codex|\.gemini)\/|(^|\/)(\.devcontainer\.json|\.?lefthook(-local)?\.(ya?ml|json|toml)|\.pre-commit-config\.ya?ml|\.envrc|\.gitmodules|\.gitattributes)$/i
const agentFile = (kinds: ReadonlyArray<ReturnType<typeof aiPathKind>>) => (p: string) => kinds.includes(aiPathKind(p))

type HighRiskRule = { what: string } & ({ re: RegExp } | { test: (path: string) => boolean })

const HIGH_RISK: ReadonlyArray<HighRiskRule> = [
  { re: /(^|\/)migrations?\/|\.sql$/i, what: 'the database' },
  { re: /(^|\/)(\.github|\.circleci|\.buildkite)\/|(^|\/)(\.gitlab-ci\.ya?ml|Jenkinsfile|azure-pipelines\.ya?ml|bitbucket-pipelines\.yml)$/i, what: 'CI' },
  {
    re: /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|deno\.(json|jsonc|lock)|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|poetry\.lock|pyproject\.toml|Pipfile(\.lock)?|Gemfile(\.lock)?|composer\.(json|lock)|Podfile(\.lock)?|Package\.(swift|resolved)|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties)$/i,
    what: 'dependencies',
  },
  {
    re: /(^|\/)(CLAUDE|AGENTS|GEMINI|COPILOT)\.md$|(^|\/)(\.cursor|\.claude|\.windsurf|\.mushi)\/|(^|\/)(\.cursorrules|\.windsurfrules|copilot-instructions\.md)$/i,
    what: 'instructions for coding agents',
  },
  { re: /(^|\/)(\.agents|\.opencode|\.kiro|\.roo|\.cline)\//i, what: 'instructions for coding agents' },
  { test: agentFile(['agent_rules', 'skill_code']), what: 'instructions for coding agents' },
  { test: agentFile(['agent_settings', 'mcp_config']), what: STARTS_PROGRAMS },
  { re: START_PATH, what: STARTS_PROGRAMS },
  { test: hasWord(SIGN_IN_WORDS), what: 'sign-in' },
  { test: hasWord(PERMISSION_WORDS), what: 'permissions' },
  { test: hasWord(SECRET_WORDS), what: 'secrets' },
  { test: hasWord(PAYMENT_WORDS), what: 'payments' },
  { test: hasWord(TAX_WORDS), what: 'tax and accounting' },
  // 2026-12-05: config that can silence a check, or carries security headers,
  // access rules or server code, ships only with a person's eye on it.
  {
    test: (p) => isCheckConfigPath(p),
    what: 'checks and build config',
  },
  { re: /(^|\/)(\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.c?js|bunfig\.toml)$/i, what: 'dependencies' },
  { re: /(^|\/)(next\.config\.[cm]?[jt]s|middleware\.[cm]?[jt]s|_headers|_redirects)$|^(?:[^/]+\/){0,2}(?:src\/)?proxy\.[cm]?[jt]s$/i, what: 'security headers' },
  { re: /(^|\/)(firestore\.rules|storage\.rules|database\.rules\.json|firestore\.indexes\.json)$/i, what: 'access rules' },
  { re: /(^|\/)supabase\/functions\//i, what: 'server functions' },
  {
    re: /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|[^/]+\.tf|config\.toml|vercel\.json|netlify\.toml|wrangler\.toml|firebase\.json|capacitor\.config\.[cm]?[jt]s(on)?|AndroidManifest\.xml|Info\.plist|[^/]+\.entitlements|app\.json|eas\.json)$|(^|\/)\.env[^/]*$/i,
    what: 'deploy and app configuration',
  },
]

/**
 * How serious a high-risk area is (review r4 P1-5, 2026-12-15): every high-risk path still needs a
 * person, but "high risk" for a check's baseline file and for a payment path are not the same claim.
 *   1  a key written into a file, sign-in, permissions, secrets, payments, tax and accounting, the database, server functions, access rules, headers
 *   2  dependencies, CI, deploy and app configuration, instructions for coding agents, settings that start programs
 *   3  checks and build config (a check's own baseline or settings)
 * Home's lead count and the Sign-offs headline count tiers 1 and 2 only; tier 3 is listed, named apart.
 */
export type RiskSeverity = 1 | 2 | 3
const AREA_SEVERITY: Readonly<Record<string, RiskSeverity>> = {
  [IN_CODE_KEY]: 1,
  'the database': 1,
  'sign-in': 1,
  permissions: 1,
  secrets: 1,
  payments: 1,
  'tax and accounting': 1,
  'server functions': 1,
  'access rules': 1,
  'security headers': 1,
  dependencies: 2,
  'outside addresses, scripts or packages': 2,
  CI: 2,
  'deploy and app configuration': 2,
  'instructions for coding agents': 2,
  [STARTS_PROGRAMS]: 2,
  'checks and build config': 3,
}

/** The most serious tier among a change's high-risk areas (an area this list does not know counts as 1). Null: none. */
export function riskSeverity(areas: readonly string[]): RiskSeverity | null {
  if (areas.length === 0) return null
  return areas.reduce<RiskSeverity>((best, a) => Math.min(best, AREA_SEVERITY[a] ?? 1) as RiskSeverity, 3)
}

const LOW_RISK = /\.(css|scss|sass|less|md|mdx|txt|png|jpe?g|gif|webp|avif|svg|ico)$/i

/** The risk of one changed path, and what it touches when high. */
export function pathRisk(path: string): { tier: RiskTier; what: string | null } {
  const high = HIGH_RISK.find((h) => ('re' in h ? h.re.test(path) : h.test(path)))
  if (high) return { tier: 'high', what: high.what }
  if (TEST_PATH.test(path) || COPY_FILE.test(path) || LOW_RISK.test(path) || TOKEN_FILE.test(path)) return { tier: 'low', what: null }
  return { tier: 'medium', what: null }
}

const TIER_RANK: Record<RiskTier, number> = { low: 0, medium: 1, high: 2 }

/** A file whose added lines GitHub did not send: too large, or binary. */
const UNSEEN = 'a file whose changes GitHub did not show'

/** Where an area came from when the report, not a file, names it. */
export const THE_REPORT = 'the report'

/**
 * The highest risk among the files; an unread file list counts as high. A file is judged by its path,
 * then by its changed lines when the caller has the diff (risk-words.ts). `about`: the sensitive areas
 * the bug's report and diagnosis name (fix-about-db.ts). They can only raise the risk.
 */
export function changeRisk(files: readonly ChangedFile[], complete: boolean, about: readonly string[] = []): { tier: RiskTier; high: Array<{ file: string; what: string }> } {
  const high: Array<{ file: string; what: string }> = []
  let tier: RiskTier = files.length === 0 ? 'medium' : 'low'
  for (const f of files) {
    const r = pathRisk(f.filename)
    if (r.tier === 'high') high.push({ file: f.filename, what: r.what ?? 'a sensitive area' })
    if (TIER_RANK[r.tier] > TIER_RANK[tier]) tier = r.tier
    if (!isTestPath(f.filename)) for (const what of changedAreas(f)) if (what !== r.what) high.push({ file: f.filename, what })
    if (addedSecretKind(f)) high.push({ file: f.filename, what: IN_CODE_KEY })
    // Null: GitHub gave no count either, so nobody knows what is in the file.
    if (f.patch === null && (f.additions === null || (f.additions ?? 0) > 0) && r.tier !== 'high') high.push({ file: f.filename, what: UNSEEN })
  }
  for (const what of about) if (!high.some((h) => h.what === what)) high.push({ file: THE_REPORT, what })
  if (high.length > 0) tier = 'high'
  if (!complete) tier = 'high'
  return { tier, high }
}
