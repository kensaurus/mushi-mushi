/**
 * FILE: packages/server/supabase/functions/_shared/quality-gate.ts
 * PURPOSE: The quality gate for AI-made fixes (ADR 0102). Pure: from what a
 *          fix PR changed, which model wrote it, and the screen scores and
 *          first-time user tests Mushi has for its head, it gives one verdict
 *          with plain reasons:
 *
 *            ship       nothing got worse that Mushi could check, and the
 *                       model may ship this kind of change on its own;
 *            hold       something got worse: a screen score dropped, a design
 *                       rule broke, or a first-time user test stalled;
 *            needs_you  nothing broke, but a person must look: the fix
 *                       changes screens or copy and its model is not trusted
 *                       for that (or Mushi does not know the model), or the
 *                       app requires screen scores and there are none.
 *
 * WHY (2026-12-04): cheap models (composer-2.5, cursor-grok-4.6) wrote about
 * 80 fix PRs in one day and Mushi could not tell which model wrote which
 * (fix_attempts.llm_model was NULL for every local-worker fix). The owner
 * asked that Mushi detect and hold bad implementations itself, and allow a
 * rollback or a deploy decision "robustly and flexibly".
 *
 * RULES:
 *   - Missing evidence is "not checked", never a pass. The verdict lists what
 *     was not checked, so a ship never hides a gap.
 *   - A failed check holds; only a person's approval lets a held head queue.
 *   - Patches are written by the agent under review: they are only matched
 *     against fixed patterns here, never run or rendered.
 *
 * No Deno globals, no npm: specifiers, so vitest imports it directly.
 */

import { DEFAULT_SCREEN_DROP, JUDGE_NOISE, pairVerdict, type PairPage } from './screen-pair.ts'
import { isCheckConfigPath } from './check-config-paths.ts'
import { changedAreas } from './risk-words.ts'
import { aiPathKind } from './ai-scan/paths.ts'
import { addedSecretKind, IN_CODE_KEY } from './diff-secrets.ts'

export type QualityVerdict = 'ship' | 'hold' | 'needs_you'
export type QualityCheckId = 'model' | 'risk' | 'title' | 'ai_review' | 'design_rules' | 'screens' | 'journey' | 'guard'
/**
 * off: the gate does not run. warn: it runs and shows its verdict, but nothing
 * waits for it. block: only a ship, or a head a person approved, merges on its
 * own. Every change of mode is audited with who and why.
 */
export type QualityMode = 'off' | 'warn' | 'block'
export const QUALITY_MODES: readonly QualityMode[] = ['off', 'warn', 'block']
export type RiskTier = 'low' | 'medium' | 'high'
export type QualityCheckStatus = 'pass' | 'fail' | 'needs_person' | 'not_checked' | 'not_needed'

export interface QualityCheck {
  id: QualityCheckId
  status: QualityCheckStatus
  /** Plain words: "Model: composer-2.5", "Design rules: 2 broken". */
  label: string
  /** One sentence; when not `pass`, it says what is wrong or what to do. */
  detail: string
  evidence?: Record<string, unknown>
  /** Shown and counted, never part of the verdict (the guard check in warn, ADR 0129 §3). */
  advisory?: boolean
}

export interface QualityPolicy {
  mode: QualityMode
  /** Globs (`*` = any text) of models that may ship screen or copy changes without a person. */
  uiModels: string[]
  /** A screen whose 0-10 score falls by this many points or more holds the fix. */
  scoreDrop: number
  /** When true, a screen change with no "after" score waits for a person. */
  requireScreens: boolean
  /** Extra text the app never wants in a screen change (plain substrings). */
  bannedPatterns: string[]
  /** ADR 0116: a page that falls below this 0-10 score (from at or above it) holds the change; 0 = no floor. */
  screensFloor: number
  /** ADR 0116: "Mushi check" on every pull request of the app's repos. off: none; warn: posted, never blocks; block: Hold and Not checked block. */
  prCheckMode: QualityMode
}

export const QUALITY_POLICY_DEFAULTS: QualityPolicy = {
  // block, not the research's "start in warn": the gate is what lets
  // "Decide for me" run again after the 2026-12-04 cheap-model day (ADR 0102).
  mode: 'block',
  uiModels: ['claude-opus-*', 'claude-fable-*', 'grok-4.7-*', 'gpt-6*'],
  // ADR 0112: above the judge's noise (same build judged twice: mean 0.5, p90 1.7).
  scoreDrop: DEFAULT_SCREEN_DROP,
  requireScreens: false,
  bannedPatterns: [],
  // An app whose row has no floor (the column not there yet, or no settings row) is an app that
  // existed before ADR 0116: no floor, its old behaviour. New apps get DEFAULT_SCREEN_FLOOR from the
  // column default (migration 20261205300000), and an owner sets it under Fixes > Mushi check.
  screensFloor: 0,
  // Off until the app's owner turns it on: no repo gets a new failing check unasked (ADR 0116).
  prCheckMode: 'off',
}

export const QUALITY_LIMITS = {
  uiModels: { maxItems: 20, maxLength: 120, pattern: /^[A-Za-z0-9.*:_/-]{1,120}$/ },
  scoreDrop: { min: 1, max: 10 },
  screensFloor: { min: 0, max: 9 },
  bannedPatterns: { maxItems: 30, maxLength: 120 },
} as const

/** API field → project_settings column. */
export const QUALITY_POLICY_FIELDS: Record<keyof QualityPolicy, string> = {
  mode: 'quality_gate_mode',
  uiModels: 'quality_ui_models',
  scoreDrop: 'quality_score_drop',
  requireScreens: 'quality_require_screens',
  bannedPatterns: 'quality_banned_patterns',
  screensFloor: 'screens_floor',
  prCheckMode: 'pr_check_mode',
}

/** ADR 0116's columns, read apart: a function deployed before their migration must keep the fix gate on. */
const PR_CHECK_POLICY_FIELDS: ReadonlyArray<keyof QualityPolicy> = ['screensFloor', 'prCheckMode']
export const QUALITY_POLICY_COLUMNS = (Object.keys(QUALITY_POLICY_FIELDS) as Array<keyof QualityPolicy>)
  .filter((k) => !PR_CHECK_POLICY_FIELDS.includes(k))
  .map((k) => QUALITY_POLICY_FIELDS[k])
  .join(', ')
export const PR_CHECK_POLICY_COLUMNS = PR_CHECK_POLICY_FIELDS.map((k) => QUALITY_POLICY_FIELDS[k]).join(', ')

function stringList(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
}

/** A project_settings row (or none) → policy; every field defaulted when missing or out of bounds. */
export function qualityPolicyFromRow(row: Record<string, unknown> | null | undefined): QualityPolicy {
  const r = row ?? {}
  const d = QUALITY_POLICY_DEFAULTS
  const models = stringList(r.quality_ui_models)?.filter((m) => QUALITY_LIMITS.uiModels.pattern.test(m)) ?? null
  const drop = typeof r.quality_score_drop === 'number' && Number.isInteger(r.quality_score_drop) && r.quality_score_drop >= 1 && r.quality_score_drop <= 10 ? r.quality_score_drop : d.scoreDrop
  const mode = QUALITY_MODES.includes(r.quality_gate_mode as QualityMode) ? (r.quality_gate_mode as QualityMode) : d.mode
  const floor = typeof r.screens_floor === 'number' && Number.isInteger(r.screens_floor) && r.screens_floor >= 0 && r.screens_floor <= 9 ? r.screens_floor : d.screensFloor
  const prMode = QUALITY_MODES.includes(r.pr_check_mode as QualityMode) ? (r.pr_check_mode as QualityMode) : d.prCheckMode
  return {
    mode,
    uiModels: models ?? d.uiModels,
    scoreDrop: drop,
    requireScreens: r.quality_require_screens === true,
    bannedPatterns: (stringList(r.quality_banned_patterns) ?? d.bannedPatterns).map((p) => p.trim()).filter(Boolean),
    screensFloor: floor,
    prCheckMode: prMode,
  }
}

/** Validate a PUT body into a project_settings patch, or say what is wrong. */
export function parseQualityPolicyPatch(body: unknown): { ok: true; patch: Record<string, unknown> } | { ok: false; message: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const patch: Record<string, unknown> = {}
  if (b.mode !== undefined) {
    if (!QUALITY_MODES.includes(b.mode as QualityMode)) return { ok: false, message: 'mode is off, warn or block.' }
    patch.quality_gate_mode = b.mode
  } else if (b.enabled !== undefined) {
    // The first console build sent enabled: true / false.
    if (typeof b.enabled !== 'boolean') return { ok: false, message: 'enabled is true or false.' }
    patch.quality_gate_mode = b.enabled ? 'block' : 'off'
  }
  if (b.prCheckMode !== undefined) {
    if (!QUALITY_MODES.includes(b.prCheckMode as QualityMode)) return { ok: false, message: 'prCheckMode is off, warn or block.' }
    patch.pr_check_mode = b.prCheckMode
  }
  if (patch.quality_gate_mode !== undefined || patch.pr_check_mode !== undefined) {
    const reason = typeof b.reason === 'string' ? b.reason.trim() : ''
    if (reason.length < 3) return { ok: false, message: "Say why you change the gate's mode (a few words). It goes to the audit log." }
    if (reason.length > 300) return { ok: false, message: 'The reason is at most 300 characters.' }
  }
  if (b.uiModels !== undefined) {
    const list = stringList(b.uiModels)
    if (!list) return { ok: false, message: 'uiModels is a list of model names.' }
    const clean = [...new Set(list.map((m) => m.trim()).filter(Boolean))]
    if (clean.length > QUALITY_LIMITS.uiModels.maxItems) return { ok: false, message: `At most ${QUALITY_LIMITS.uiModels.maxItems} models.` }
    const bad = clean.find((m) => !QUALITY_LIMITS.uiModels.pattern.test(m))
    if (bad) return { ok: false, message: `"${bad.slice(0, 40)}" is not a model name (letters, digits, . - _ : / and * only).` }
    patch.quality_ui_models = clean
  }
  if (b.scoreDrop !== undefined) {
    const n = Number(b.scoreDrop)
    if (!Number.isInteger(n) || n < QUALITY_LIMITS.scoreDrop.min || n > QUALITY_LIMITS.scoreDrop.max) return { ok: false, message: 'scoreDrop is 1 to 10 points.' }
    patch.quality_score_drop = n
  }
  if (b.screensFloor !== undefined) {
    const n = Number(b.screensFloor)
    if (!Number.isInteger(n) || n < QUALITY_LIMITS.screensFloor.min || n > QUALITY_LIMITS.screensFloor.max) return { ok: false, message: 'screensFloor is 0 (no floor) to 9.' }
    patch.screens_floor = n
  }
  if (b.requireScreens !== undefined) {
    if (typeof b.requireScreens !== 'boolean') return { ok: false, message: 'requireScreens is true or false.' }
    patch.quality_require_screens = b.requireScreens
  }
  if (b.bannedPatterns !== undefined) {
    const list = stringList(b.bannedPatterns)
    if (!list) return { ok: false, message: 'bannedPatterns is a list of words.' }
    const clean = [...new Set(list.map((p) => p.trim()).filter(Boolean))]
    if (clean.length > QUALITY_LIMITS.bannedPatterns.maxItems) return { ok: false, message: `At most ${QUALITY_LIMITS.bannedPatterns.maxItems} banned words.` }
    if (clean.some((p) => p.length > QUALITY_LIMITS.bannedPatterns.maxLength)) return { ok: false, message: `Each banned word is at most ${QUALITY_LIMITS.bannedPatterns.maxLength} characters.` }
    patch.quality_banned_patterns = clean
  }
  if (b.rollbackWorkflow !== undefined) {
    if (b.rollbackWorkflow === null || b.rollbackWorkflow === '') patch.rollback_workflow = null
    else if (typeof b.rollbackWorkflow === 'string' && /^\.github\/workflows\/[A-Za-z0-9._-]{1,80}\.ya?ml$/.test(b.rollbackWorkflow.trim())) patch.rollback_workflow = b.rollbackWorkflow.trim()
    else return { ok: false, message: 'rollbackWorkflow is a path like .github/workflows/deploy.yml, or empty.' }
  }
  if (Object.keys(patch).length === 0) return { ok: false, message: 'Nothing to change.' }
  return { ok: true, patch }
}

// ─────────────────────────────────────────────────────────────────────────────
// What a change touches
// ─────────────────────────────────────────────────────────────────────────────

const TEST_PATH = /(^|\/)(__tests__|__mocks__|tests?|e2e|fixtures|stories)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/i
const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|html|css|scss|sass|less|mdx)$/i
const COPY_FILE = /(^|\/)(locales?|i18n|translations|messages|lang)\/(?:[^/]+\/)*[^/]+\.(json|ya?ml|po|ts|js)$|(^|\/)copy[^/]*\.[cm]?[jt]s$|(^|\/)strings[^/]*\.(json|ts|js|xml)$/i
/** Files where colour values belong: the design tokens themselves. */
const TOKEN_FILE = /(^|\/)(tokens?|theme|themes|design-tokens|palette)(\/|[._-][^/]*$)|(^|\/)(globals|variables|tokens?)\.(s?css|less)$|tailwind\.config\.[cm]?[jt]s$/i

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

/** The screen and copy files a change touches. */
export function uiFiles(files: readonly ChangedFile[]): string[] {
  return files.map((f) => f.filename).filter(isUiPath)
}

// ─────────────────────────────────────────────────────────────────────────────
// Model policy
// ─────────────────────────────────────────────────────────────────────────────

function globToRegExp(glob: string): RegExp {
  const body = glob.trim().toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${body}$`)
}

/** Strip a vendor prefix ("cursor-grok-4.6-xhigh" is Cursor's grok-4.6). */
export function normalizeModel(model: string): string {
  return model.trim().toLowerCase().replace(/^(cursor|openrouter|anthropic|openai|xai)[-/:]/, '')
}

/** True when the app lets this model ship screen or copy changes without a person. */
export function modelTrustedForUi(model: string | null | undefined, policy: Pick<QualityPolicy, 'uiModels'>): boolean {
  if (!model || !model.trim()) return false
  const raw = model.trim().toLowerCase()
  const norm = normalizeModel(model)
  return policy.uiModels.some((g) => {
    const re = globToRegExp(g)
    return re.test(raw) || re.test(norm)
  })
}

/**
 * A model's record on this app over the last MODEL_RECORD_DAYS: its fixes the
 * gate checked, how many it held, and how many were reverted after merging.
 */
export interface ModelRecord {
  fixes: number
  holds: number
  reverts: number
}

export const MODEL_RECORD_DAYS = 30

/**
 * Whether a model lost this app's trust on its record. The record can only
 * take trust away, never grant it: a model off the list stays off however
 * well it does. Two reverts, or three holds-or-reverts making up at least 30%
 * of its fixes, demote it; it earns trust back as old fixes leave the window.
 */
export function modelStanding(record: ModelRecord | null | undefined): { demoted: boolean; why: string | null } {
  if (!record) return { demoted: false, why: null }
  const bad = record.holds + record.reverts
  if (record.reverts >= 2) {
    return { demoted: true, why: `${record.reverts} of its fixes here were reverted in the last ${MODEL_RECORD_DAYS} days` }
  }
  if (bad >= 3 && bad / Math.max(record.fixes, 1) >= 0.3) {
    return { demoted: true, why: `${bad} of its ${Math.max(record.fixes, bad)} fixes here were held or reverted in the last ${MODEL_RECORD_DAYS} days` }
  }
  return { demoted: false, why: null }
}

export function modelCheck(model: string | null | undefined, ui: boolean, policy: QualityPolicy, record?: ModelRecord | null): QualityCheck {
  const name = model?.trim() || null
  const standing = name ? modelStanding(record) : { demoted: false, why: null }
  if (name && standing.demoted) {
    // Any change, screen or not: the model's own record says a person looks.
    return {
      id: 'model',
      status: 'needs_person',
      label: `Model: ${name} (lost trust)`,
      detail: `${name} lost this app's trust: ${standing.why}. A person looks at its fixes until its record improves.`,
      evidence: { model: name, record },
    }
  }
  if (!ui) {
    return { id: 'model', status: 'not_needed', label: name ? `Model: ${name}` : 'Model: unknown', detail: 'No screen or copy change, so any model may ship it after the code review.', evidence: { model: name } }
  }
  if (!name) {
    return { id: 'model', status: 'needs_person', label: 'Model: unknown', detail: 'Mushi Mushi does not know which model wrote this screen change, so a person looks before it ships.', evidence: { model: null } }
  }
  if (modelTrustedForUi(name, policy)) {
    return { id: 'model', status: 'pass', label: `Model: ${name}`, detail: 'This app lets this model ship screen and copy changes on its own.', evidence: { model: name } }
  }
  return {
    id: 'model',
    status: 'needs_person',
    label: `Model: ${name}`,
    detail: `This app does not let ${name} ship screen or copy changes on its own; a person looks first. Change it in Fixes → Quality gate.`,
    evidence: { model: name, trusted: policy.uiModels },
  }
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
const THE_REPORT = 'the report'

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

/** "a", "a and b", "a, b and c": the areas a change touches, in plain words. */
function listWords(words: readonly string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

export function riskCheck(files: readonly ChangedFile[], complete: boolean, about: readonly string[] = []): QualityCheck {
  const { tier, high } = changeRisk(files, complete, about)
  if (!complete) {
    return { id: 'risk', status: 'needs_person', label: 'Risk: unknown', detail: 'Mushi Mushi could not read every file this change touches, so a person looks first.', evidence: { tier } }
  }
  if (tier === 'high') {
    const inFiles = high.filter((h) => h.file !== THE_REPORT)
    const said = [...new Set(high.filter((h) => h.file === THE_REPORT).map((h) => h.what))]
    const named = [...new Set(inFiles.map((h) => h.file))]
    const why = [
      ...(named.length ? [`it changes ${listWords([...new Set(inFiles.map((h) => h.what))])} (${named[0]}${named.length > 1 ? ` and ${named.length - 1} more` : ''})`] : []),
      ...(said.length ? [`its report is about ${listWords(said)}`] : []),
    ].join(', and ')
    return {
      id: 'risk',
      status: 'needs_person',
      label: 'Risk: high',
      detail: `${why[0]!.toUpperCase()}${why.slice(1)}, so a person looks first, whichever model wrote it.`,
      evidence: { tier, high: high.slice(0, 20) },
    }
  }
  return { id: 'risk', status: 'pass', label: `Risk: ${tier}`, detail: tier === 'low' ? 'Only copy, styles, docs or tests.' : 'App code, but no database, CI, dependencies, sign-in, payments, written-out keys or agent and editor settings.', evidence: { tier } }
}

// ─────────────────────────────────────────────────────────────────────────────
// The pull request's title: a worker PR titled "fix: fix the reported bug"
// tells a reviewer nothing, and often means the agent did not know either.
// ─────────────────────────────────────────────────────────────────────────────

const FILLER_WORDS = new Set([
  'fix', 'fixes', 'fixed', 'fixing', 'bug', 'bugs', 'bugfix', 'issue', 'issues', 'problem', 'problems', 'error', 'errors',
  'the', 'a', 'an', 'this', 'that', 'it', 'its', 'some', 'small', 'minor', 'misc', 'various', 'stuff', 'things', 'thing',
  'reported', 'report', 'reports', 'user', 'users', 'update', 'updates', 'updated', 'change', 'changes', 'changed', 'tweak', 'tweaks',
  'improve', 'improves', 'improved', 'improvement', 'improvements', 'resolve', 'resolves', 'resolved', 'address', 'addresses', 'addressed',
  'patch', 'wip', 'code', 'for', 'of', 'in', 'on', 'to', 'and', 'with', 'from', 'by', 'as', 'is', 'per', 'mushi', 'apply', 'applied', 'make', 'work',
])

/** The words of a title after its conventional prefix, a "(MUSHI-…)" tag and a trailing "…" are cut. */
export function titleWords(title: string): string[] {
  const t = title
    .replace(/^\s*\w+(\([^)]*\))?!?:\s*/, '')
    .replace(/\(\s*MUSHI-[0-9a-f-]+\s*\)/gi, ' ')
    .replace(/(…|\.\.\.)\s*$/, ' ')
  return t.toLowerCase().split(/[^a-z0-9._@/#-]+/).map((w) => w.replace(/^[._-]+|[._-]+$/g, '')).filter(Boolean)
}

/** True when the title says nothing about the change (fewer than two words that are not filler). */
export function isGenericTitle(title: string): boolean {
  return titleWords(title).filter((w) => !FILLER_WORDS.has(w)).length < 2
}

export function titleCheck(title: string | null | undefined): QualityCheck {
  if (title === null || title === undefined) {
    return { id: 'title', status: 'not_checked', label: 'Title: not read', detail: 'Mushi Mushi did not read the pull request title.' }
  }
  const shown = title.trim().slice(0, 80)
  if (isGenericTitle(title)) {
    return {
      id: 'title',
      status: 'fail',
      label: 'Title: says nothing',
      detail: `The title "${shown}" does not say what changed. Rename the pull request to what it fixes, then check again.`,
      evidence: { title: shown },
    }
  }
  return { id: 'title', status: 'pass', label: 'Title: specific', detail: `"${shown}"`, evidence: { title: shown } }
}

// ─────────────────────────────────────────────────────────────────────────────
// AI review: it can only add a hold or a person, never lift one.
// ─────────────────────────────────────────────────────────────────────────────

export function aiReviewCheck(verdict: string | null | undefined, personDecides = false): QualityCheck {
  if (verdict === 'fix_first' && personDecides) return { id: 'ai_review', status: 'needs_person', label: 'AI review: a person decides', detail: 'The AI review only says it changes more than the report asked for.' }
  if (verdict === 'hold') return { id: 'ai_review', status: 'fail', label: 'AI review: do not merge', detail: 'The AI review of this commit says do not merge it.' }
  if (verdict === 'fix_first') return { id: 'ai_review', status: 'needs_person', label: 'AI review: changes asked', detail: 'The AI review of this commit asked for changes.' }
  if (verdict === 'merge') return { id: 'ai_review', status: 'pass', label: 'AI review: merge', detail: 'The AI review says merge. That lifts nothing the other checks found.' }
  return { id: 'ai_review', status: 'not_checked', label: 'AI review: none yet', detail: 'No AI review finished on this commit yet.' }
}

// ─────────────────────────────────────────────────────────────────────────────
// Design rules (added lines of screen files only)
// ─────────────────────────────────────────────────────────────────────────────

export interface RuleHit {
  rule: string
  severity: 'error' | 'warn'
  file: string
  /** The added (or removed) line, trimmed and cut to 160 characters. */
  line: string
  message: string
}

interface LineRule {
  rule: string
  severity: 'error' | 'warn'
  message: string
  test: (line: string, file: string) => boolean
  /** Where the rule applies; default: every screen file. */
  files?: RegExp
}

const CODE_UI = /\.(tsx|jsx|vue|svelte|astro|html|css|scss|sass|less)$/i
const HEX = /(^|[^&\w])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])/

const LINE_RULES: readonly LineRule[] = [
  {
    rule: 'hex-colour',
    severity: 'error',
    message: 'A colour written as a hex code instead of a design token.',
    files: CODE_UI,
    // `href="#main"`-style anchors and HTML entities are not colours.
    test: (l, f) => !TOKEN_FILE.test(f) && HEX.test(l) && !/href=["'{`]#|id=["']#|url\(#/.test(l),
  },
  {
    rule: 'arbitrary-colour',
    severity: 'error',
    message: 'A one-off colour in a class name (like bg-[#…] or text-[rgb(…)]) instead of a design token.',
    files: CODE_UI,
    test: (l) => /\b(?:bg|text|border|fill|stroke|ring|outline|from|to|via|shadow|decoration|accent|caret)-\[(?:#|rgb|hsl|oklch)/i.test(l),
  },
  {
    rule: 'inline-colour',
    severity: 'warn',
    message: 'A colour set in an inline style instead of a class or token.',
    files: /\.(tsx|jsx|vue|svelte|astro|html)$/i,
    test: (l) => /style=\{?\{[^}]*\b(?:color|background(?:Color)?|borderColor)\s*:\s*['"`](?:#|rgb|hsl)/.test(l),
  },
  {
    rule: 'focus-outline-removed',
    severity: 'error',
    message: 'Removes the keyboard focus outline without a focus-visible style.',
    files: CODE_UI,
    test: (l) => /outline:\s*(?:none|0)\b|\boutline-none\b/.test(l) && !/focus-visible/.test(l),
  },
  {
    rule: 'important',
    severity: 'warn',
    message: 'Uses !important, which overrides the design system.',
    files: /\.(css|scss|sass|less)$/i,
    test: (l) => /!important/.test(l),
  },
  {
    rule: 'huge-z-index',
    severity: 'warn',
    message: 'A z-index of 1000 or more, outside the app\'s layer scale.',
    files: CODE_UI,
    test: (l) => /z-index:\s*\d{4,}|\bz-\[\d{4,}\]/.test(l),
  },
]

const A11Y_ATTR = /\b(aria-label|aria-labelledby|alt)=/g
const A11Y_ONE = /\b(aria-label|aria-labelledby|alt)=/

function patchLines(patch: string): { added: string[]; removed: string[] } {
  const added: string[] = []
  const removed: string[] = []
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('+++') || raw.startsWith('---')) continue
    if (raw.startsWith('+')) added.push(raw.slice(1))
    else if (raw.startsWith('-')) removed.push(raw.slice(1))
  }
  return { added, removed }
}

/** An element written on one line with text or an expression inside it: `<span …>{label}</span>`, `<b>Menu</b>`. */
const TEXT_CHILD = /<([A-Za-z][\w.]*)\b[^<>]*>([^<>]+)<\/\1>/

/**
 * Names given back as visible text: in each hunk that removes aria-label / aria-labelledby / alt,
 * the added one-line elements that hold text or an expression, up to the names that hunk removed.
 * Text added elsewhere in the file never excuses a removal.
 */
function textNamesGivenBack(patch: string): number {
  let total = 0
  for (const hunk of patch.split(/\n(?=@@ )/)) {
    let removedNames = 0
    let addedNames = 0
    let texts = 0
    for (const raw of hunk.split('\n')) {
      if (raw.startsWith('+++') || raw.startsWith('---')) continue
      if (raw.startsWith('-')) removedNames += raw.match(A11Y_ATTR)?.length ?? 0
      else if (raw.startsWith('+')) {
        addedNames += raw.match(A11Y_ATTR)?.length ?? 0
        // One-line elements are short; a long line (minified, data) is never read as a label.
        const m = raw.length <= 500 ? raw.slice(1).match(TEXT_CHILD) : null
        if (m && /[\p{L}{]/u.test((m[2] ?? '').trim())) texts++
      }
    }
    total += Math.min(texts, Math.max(0, removedNames - addedNames))
  }
  return total
}

/** One JSX/HTML element met in a run of removed or added lines. */
interface RunElement {
  tag: string
  names: number
  role: boolean
  /** Opened and closed inside the same run: the whole element went (or came) at once. */
  whole: boolean
  /** The ids its aria-labelledby points to. */
  labelledby: string[]
}

const OPEN_TAG = /<([A-Za-z][\w.]*)\b/g
/** `aria-labelledby="overview-needs-attention"` (or `={'…'}`): the id it points to. */
const LABELLEDBY_TARGET = /^aria-labelledby=\s*\{?\s*["'`]([\w:.-]+)["'`]/
/** `id="overview-needs-attention"` (or `id={'…'}`) written on a line. */
const ID_ATTR = /\bid=\s*\{?\s*["'`]([\w:.-]+)["'`]/g

/**
 * Pure: the elements of one run of consecutive removed (or added) lines, with the screen-reader
 * names (aria-label / aria-labelledby / alt) written on each. A name belongs to the innermost
 * element still open on its line. An element whose opening and closing are both in the run is
 * `whole`; one left open when the run ends is not (its other lines were kept).
 */
function runElements(lines: readonly string[]): { elements: RunElement[]; loose: number } {
  const elements: RunElement[] = []
  const stack: RunElement[] = []
  let loose = 0
  for (const line of lines) {
    // Walk the line's tags in order: openings, names, self-closings and closings.
    const events: Array<{ at: number; kind: 'open' | 'close' | 'self' | 'name' | 'role'; tag?: string }> = []
    // A `<` right after a name or a bracket is a TypeScript generic (`useState<string>`), not a tag.
    for (const m of line.matchAll(OPEN_TAG)) if (!/[\w)\].]/.test(line[m.index! - 1] ?? '')) events.push({ at: m.index!, kind: 'open', tag: m[1]! })
    for (const m of line.matchAll(/<\/([A-Za-z][\w.]*)\s*>/g)) events.push({ at: m.index!, kind: 'close', tag: m[1]! })
    for (const m of line.matchAll(/\/>/g)) events.push({ at: m.index!, kind: 'self' })
    for (const m of line.matchAll(A11Y_ATTR)) events.push({ at: m.index!, kind: 'name', tag: LABELLEDBY_TARGET.exec(line.slice(m.index!))?.[1] })
    for (const m of line.matchAll(/\brole=/g)) events.push({ at: m.index!, kind: 'role' })
    events.sort((a, b) => a.at - b.at)
    for (const e of events) {
      if (e.kind === 'open') {
        const el: RunElement = { tag: e.tag!, names: 0, role: false, whole: false, labelledby: [] }
        elements.push(el)
        stack.push(el)
      } else if (e.kind === 'name') {
        const top = stack[stack.length - 1]
        if (top) {
          top.names++
          if (e.tag) top.labelledby.push(e.tag)
        } else loose++
      } else if (e.kind === 'role') {
        const top = stack[stack.length - 1]
        if (top) top.role = true
      } else if (e.kind === 'self') {
        const top = stack.pop()
        if (top) top.whole = true
      } else {
        const i = stack.map((s) => s.tag).lastIndexOf(e.tag!)
        if (i >= 0) {
          stack[i]!.whole = true
          stack.length = i
        }
      }
    }
  }
  return { elements, loose }
}

/** The runs of consecutive lines starting with `sign` in a patch. */
function runsOf(patch: string, sign: '+' | '-'): string[][] {
  const runs: string[][] = []
  let cur: string[] = []
  for (const raw of patch.split('\n')) {
    if (raw.startsWith(sign) && !raw.startsWith(sign.repeat(3))) cur.push(raw.slice(1))
    else if (cur.length) { runs.push(cur); cur = [] }
  }
  if (cur.length) runs.push(cur)
  return runs
}

/** A name on a `<div>` or `<span>` with no role names nothing a screen reader announces. */
const ROLELESS = (e: RunElement) => /^(div|span)$/i.test(e.tag) && !e.role

/**
 * Pure: names that are not a lost screen-reader name (release 8's check, sieve S-r8-1). A name on
 * a role-less div or span (removed or added) means nothing to a screen reader, and a named
 * element removed whole goes with its control, unless the file adds an unnamed element of the
 * same tag (that may be the same control without its name).
 * @internal Exported for tests.
 */
export function namesNotLost(patch: string): { removedExcused: number; addedMeaningless: number } {
  const removed = runsOf(patch, '-').map(runElements)
  const added = runsOf(patch, '+').map(runElements)
  const addedEls = added.flatMap((r) => r.elements)
  const unnamedAdded = new Set(addedEls.filter((e) => e.names === 0).map((e) => e.tag))
  // Ids the change takes away and does not put back: an aria-labelledby that pointed at one of
  // them named the element with text that is gone too, so nothing visible lost its name (#1411).
  const idsOn = (sign: '+' | '-') => new Set(runsOf(patch, sign).flat().flatMap((l) => [...l.matchAll(ID_ATTR)].map((m) => m[1]!)))
  const addedIds = idsOn('+')
  const goneIds = new Set([...idsOn('-')].filter((id) => !addedIds.has(id)))
  let removedExcused = 0
  for (const e of removed.flatMap((r) => r.elements)) {
    if (e.names === 0) continue
    if (ROLELESS(e) || (e.whole && !unnamedAdded.has(e.tag))) removedExcused += e.names
    else removedExcused += Math.min(e.names, e.labelledby.filter((id) => goneIds.has(id)).length)
  }
  const addedMeaningless = addedEls.filter(ROLELESS).reduce((n, e) => n + e.names, 0)
  return { removedExcused, addedMeaningless }
}

function cut(line: string): string {
  const t = line.trim()
  return t.length > 160 ? `${t.slice(0, 159)}…` : t
}

/**
 * The added lines of a patch with their comments taken out (`//`, `/* … *\/` across lines,
 * `{/* … *\/}`, `<!-- … -->`), plus what surrounds each one on the new side: the nearest element
 * tag above it and, in a stylesheet, the selector it sits in and whether it is inside `@media print`.
 */
interface AddedLine { raw: string; code: string; tag: string | null; selector: string | null; print: boolean }

function addedLinesOf(patch: string, filename: string): AddedLine[] {
  const css = /\.(css|scss|sass|less)$/i.test(filename)
  const out: AddedLine[] = []
  let block: '' | '*/' | '-->' = ''
  let tag: string | null = null
  let selectors: string[] = []
  let printDepth = -1
  const strip = (line: string): string => {
    let o = ''
    let rest = line
    while (rest.length > 0) {
      if (block) {
        const end = rest.indexOf(block)
        if (end < 0) return o
        rest = rest.slice(end + block.length).replace(/^\s*\}/, '')
        block = ''
        continue
      }
      const open = /\{?\/\*|<!--/.exec(rest)
      const slash = /(^|\s)\/\//.exec(rest)
      if (slash && (!open || slash.index < open.index)) return o + rest.slice(0, slash.index)
      if (!open) return o + rest
      o += rest.slice(0, open.index)
      block = open[0] === '<!--' ? '-->' : '*/'
      rest = rest.slice(open.index + open[0].length)
    }
    return o
  }
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('+++') || raw.startsWith('---') || raw.startsWith('\\')) continue
    if (raw.startsWith('@@')) { block = ''; tag = null; selectors = []; printDepth = -1; continue }
    if (raw.startsWith('-')) continue
    const text = raw.slice(1)
    const code = strip(text)
    const opened = [...code.matchAll(/<([A-Za-z][\w.]*)\b/g)].map((m) => m[1]!)
    const here: string | null = opened.length > 0 ? opened[opened.length - 1]! : tag
    if (raw.startsWith('+')) out.push({ raw: text, code, tag: opened[0] ?? tag, selector: css ? (selectors[selectors.length - 1] ?? null) : null, print: printDepth >= 0 })
    tag = here
    if (css) {
      for (const ch of code.matchAll(/[{}]/g)) {
        if (ch[0] === '{') {
          const sel = code.slice(0, ch.index).trim()
          if (/^@media\b[^{]*\bprint\b/i.test(sel) && printDepth < 0) printDepth = selectors.length
          selectors.push(sel)
        } else {
          selectors.pop()
          if (printDepth >= 0 && selectors.length <= printDepth) printDepth = -1
        }
      }
    }
  }
  return out
}

/** `issue #1399`, `since #207`, `(#1405)`: a reference, not a colour (mushi-mushi #1400, yen-yen #705). */
const ISSUE_REF = /(?:\b(?:issues?|prs?|pull|since|fix(?:es|ed)?|close[sd]?|see|refs?|bugs?|tickets?|tasks?|in)\s+|\()#\d+\b/gi
const HEX_ALL = /(?:^|[^&\w])#((?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8}))(?![\w-])/g

/** Elements a keyboard can focus, and attributes that make one focusable. */
const FOCUSABLE_TAG = /^(a|button|input|select|textarea|summary|iframe|Link|NavLink|Button)$/
const FOCUSABLE_SELECTOR = /:focus(?!-visible|-within)|(^|[\s,>+~(])(a|button|input|select|textarea|summary|iframe)\b|\[(?:tabindex|contenteditable|href)\b|\[role=["']?(?:button|link|tab|menuitem|checkbox|radio|switch|option|textbox)/i

/** Does this added line take the focus outline off something a keyboard can focus (tsumagoi #1509)? */
function removesFocusOutline(l: AddedLine): boolean {
  const code = l.code
  if (!/outline:\s*(?:none|0)\b|\boutline-none\b/.test(code) || /focus-visible/.test(code)) return false
  if (l.print) return false
  if (/\bfocus:outline-none\b/.test(code)) return true
  if (l.selector !== null) return FOCUSABLE_SELECTOR.test(l.selector)
  if (/\b(?:tabIndex|tabindex)\s*=|\bhref\s*=|\brole=["'{](?:button|link|tab)/.test(code)) return true
  return l.tag !== null && FOCUSABLE_TAG.test(l.tag)
}

/** Design rules broken by the added lines of a change's screen files. */
export function designRuleHits(files: readonly ChangedFile[], policy: Pick<QualityPolicy, 'bannedPatterns'>): RuleHit[] {
  const hits: RuleHit[] = []
  for (const f of files) {
    if (!f.patch || !isUiPath(f.filename)) continue
    const { added, removed } = patchLines(f.patch)
    const hexesBefore = new Set(removed.flatMap((l) => [...l.matchAll(HEX_ALL)].map((m) => m[1]!.toLowerCase())))
    for (const l of addedLinesOf(f.patch, f.filename)) {
      for (const r of LINE_RULES) {
        if (r.files && !r.files.test(f.filename)) continue
        if (r.rule === 'focus-outline-removed') {
          if (removesFocusOutline(l)) hits.push({ rule: r.rule, severity: r.severity, file: f.filename, line: cut(l.raw), message: r.message })
          continue
        }
        if (r.rule === 'hex-colour') {
          // Comments and issue references are not colours, and a colour already on the line before is not new (help-her-take-photo #438).
          const code = l.code.replace(ISSUE_REF, ' ')
          const fresh = [...code.matchAll(HEX_ALL)].some((m) => !hexesBefore.has(m[1]!.toLowerCase()))
          if (fresh && r.test(code, f.filename)) hits.push({ rule: r.rule, severity: r.severity, file: f.filename, line: cut(l.raw), message: r.message })
          continue
        }
        if (r.test(l.code, f.filename)) hits.push({ rule: r.rule, severity: r.severity, file: f.filename, line: cut(l.raw), message: r.message })
      }
      for (const p of policy.bannedPatterns) {
        if (l.raw.toLowerCase().includes(p.toLowerCase())) {
          hits.push({ rule: 'banned-text', severity: 'error', file: f.filename, line: cut(l.raw), message: `Uses "${p}", which this app bans.` })
        }
      }
    }
    // A screen-reader name removed and not given back in the same file. Visible text added as the
    // control's child in the same hunk is a name too, and a better one (WCAG 2.5.3, label in name):
    // `aria-label={t('nav.menu')}` replaced by `<span>{t('nav.menu')}</span>` (tsumagoi #1517).
    const count = (lines: string[]) => lines.reduce((n, l) => n + (l.match(A11Y_ATTR)?.length ?? 0), 0)
    // A control removed whole, and a name on a role-less wrapper, lose no name (sieve S-r8-1).
    const notLost = namesNotLost(f.patch)
    const lost = count(removed) - notLost.removedExcused - (count(added) - notLost.addedMeaningless) - textNamesGivenBack(f.patch)
    if (lost > 0 && CODE_UI.test(f.filename)) {
      const example = removed.find((l) => A11Y_ONE.test(l)) ?? ''
      hits.push({ rule: 'a11y-name-removed', severity: 'error', file: f.filename, line: cut(example), message: `Removes ${lost} screen-reader ${lost === 1 ? 'name' : 'names'} (aria-label or alt) without a replacement.` })
    }
  }
  return hits
}

/**
 * One sentence for the screen, style and copy files GitHub sent no diff for. The design rules and the
 * easy-to-understand rules both use it, so a pull request shows one number, not two.
 */
export function noDiffLine(unread: readonly string[]): string {
  const code = unread.every((f) => /\.(?:[jt]sx|vue|svelte|astro|html)$/i.test(f))
  const what = unread.length === 1 ? (code ? 'screen file' : 'screen, style or copy file') : code ? 'screen files' : 'screen, style and copy files'
  const more = unread.length > 3 ? ` and ${unread.length - 3} more` : ''
  return `GitHub sent no diff for ${unread.length} ${what} (${unread.slice(0, 3).join(', ')}${more}), so ${unread.length === 1 ? 'it was' : 'they were'} not checked.`
}

export function designRulesCheck(files: readonly ChangedFile[], ui: boolean, policy: QualityPolicy): QualityCheck {
  if (!ui) return { id: 'design_rules', status: 'not_needed', label: 'Design rules: no screen change', detail: 'No screen or copy file changed.' }
  const unread = files.filter((f) => isUiPath(f.filename) && f.patch === null).map((f) => f.filename)
  const hits = designRuleHits(files, policy)
  const errors = hits.filter((h) => h.severity === 'error')
  const warns = hits.filter((h) => h.severity === 'warn')
  const evidence = { hits: hits.slice(0, 20), unread: unread.slice(0, 10) }
  if (errors.length > 0) {
    const first = errors[0]!
    return {
      id: 'design_rules',
      status: 'fail',
      label: `Design rules: ${errors.length} broken`,
      detail: `${first.message} (${first.file})${errors.length > 1 ? ` and ${errors.length - 1} more.` : ''}`,
      evidence,
    }
  }
  if (unread.length > 0) {
    return { id: 'design_rules', status: 'not_checked', label: 'Design rules: not all read', detail: noDiffLine(unread), evidence }
  }
  return {
    id: 'design_rules',
    status: 'pass',
    label: warns.length ? `Design rules: kept (${warns.length} to look at)` : 'Design rules: kept',
    detail: warns.length ? `${warns[0]!.message} (${warns[0]!.file})` : 'No hex colours, one-off colours, removed focus outlines or removed screen-reader names.',
    evidence,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Screen scores (Screens / UX scorecards, 0-10, higher is better)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The screens check (ADR 0112). `pair` is the fix's own A/B capture: its
 * merge-base and its head, served and captured on one worker and scored by
 * one judge (screen-pair.ts). Null: no branch capture of this head exists.
 */
export function screensCheck(
  pair: readonly PairPage[] | null,
  ui: boolean,
  policy: QualityPolicy,
  /** pairwiseTimedOut: the capture ended over PAIRWISE_WAIT_MS ago and a look is still missing (ADR 0122). */
  opts: { pairwise?: boolean; pairwiseTimedOut?: boolean } = {},
): QualityCheck {
  if (!ui) return { id: 'screens', status: 'not_needed', label: 'Screens: no screen change', detail: 'No screen or copy file changed.' }
  if (pair === null) {
    return {
      id: 'screens',
      status: policy.requireScreens ? 'needs_person' : 'not_checked',
      label: 'Screens: not scored',
      detail: policy.requireScreens
        ? "This app needs a screen score before a screen change ships, and this change has none. Score this fix's screens, or look yourself."
        : "This change's screens were not captured against its base yet, so Mushi Mushi could not compare before and after.",
    }
  }
  // A look that timed out is no longer awaited (side_by_side_timed_out): needsPairwise stays empty, so the
  // stored verdict is reused again instead of being asked on every merge path.
  const r = pairVerdict(pair, { scoreDrop: policy.scoreDrop, floor: policy.screensFloor, pairwise: opts.pairwise, pairwiseTimedOut: opts.pairwiseTimedOut })
  const evidence = { line: r.line, worst: r.worst, ...(r.worse ? { worse: r.worse } : {}), compared: r.compared, changed: r.changed, notChecked: r.notChecked.slice(0, 30), needsConfirm: r.needsConfirm, ...(opts.pairwise ? { needsPairwise: r.needsPairwise } : {}), scoreDrop: policy.scoreDrop, floor: policy.screensFloor, noise: JUDGE_NOISE, ...(r.renamed ? { renamed: r.renamed } : {}) }
  // Not compared is never a pass: a page Mushi could not compare asks a person (lead, 2026-12-04).
  const status = r.verdict === 'hold' ? 'fail' : r.verdict === 'ship' ? 'pass' : 'needs_person'
  const words = status === 'needs_person' && opts.pairwise ? sideBySideWords(r.notChecked) : null
  if (words) return { id: 'screens', status, label: words.label, detail: `${words.why} ${r.detail}`, evidence }
  return { id: 'screens', status, label: r.line, detail: r.detail, evidence }
}

const CHECK_YOURSELF = 'check the screens yourself before approving'

/**
 * ADR 0122 (lead 2026-12-05): a fix the side-by-side look could not settle waits for a person, and its
 * row says why in plain words. Null while a look is still on its way (that line says it waits).
 */
function sideBySideWords(notChecked: ReadonlyArray<{ path: string; why: string }>): { label: string; why: string } | null {
  const paths = (whys: string[]) => notChecked.filter((n) => whys.includes(n.why)).map((n) => n.path)
  const late = paths(['side_by_side_timed_out'])
  const notCompared = [...late, ...paths(['side_by_side_failed'])]
  const split = paths(['side_by_side_disagrees'])
  if (notCompared.length > 0) {
    const how = late.length > 0 ? 'did not come within 3 hours of the capture' : 'could not be asked'
    return {
      label: `Screens not compared — ${CHECK_YOURSELF}`,
      why: `Screens not compared: the side-by-side look at ${notCompared.slice(0, 3).join(', ')} ${how}. Check the screens yourself before approving.`,
    }
  }
  if (split.length > 0) {
    return {
      label: `Screens: not conclusive on ${split[0]} — ${CHECK_YOURSELF}`,
      why: `Side by side, the old screen of ${split.slice(0, 3).join(', ')} did not win, so Mushi Mushi cannot say it got worse. Check the screens yourself before approving.`,
    }
  }
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// First-time user tests (fresh-eyes runs on this change)
// ─────────────────────────────────────────────────────────────────────────────

export interface JourneyRun {
  goal: string
  /** True when the visitor reached the goal; false when it stalled; null while unknown. */
  reached: boolean | null
  stalledAt: string | null
}

export function journeyCheck(runs: readonly JourneyRun[], ui: boolean): QualityCheck {
  if (!ui) return { id: 'journey', status: 'not_needed', label: 'User test: no screen change', detail: 'No screen or copy file changed.' }
  const done = runs.filter((r) => r.reached !== null)
  const stalled = done.filter((r) => r.reached === false)
  const evidence = { runs: runs.slice(0, 10) }
  if (stalled.length > 0) {
    const s = stalled[0]!
    return { id: 'journey', status: 'fail', label: `User test: ${stalled.length} stalled`, detail: `A first-time visitor could not "${s.goal}"${s.stalledAt ? ` (stuck at ${s.stalledAt})` : ''}.`, evidence }
  }
  if (done.length === 0) return { id: 'journey', status: 'not_checked', label: 'User test: not run', detail: 'No first-time user test ran on this change.', evidence }
  return { id: 'journey', status: 'pass', label: `User test: ${done.length} reached the goal`, detail: 'Every first-time user test on this change reached its goal.', evidence }
}

// ─────────────────────────────────────────────────────────────────────────────
// The verdict
// ─────────────────────────────────────────────────────────────────────────────

export interface QualityInput {
  files: readonly ChangedFile[]
  /** False when GitHub had more files than Mushi read. */
  filesComplete: boolean
  /** The sensitive areas the bug's report names (fix-about-db.ts); they can only raise the risk. */
  about?: readonly string[]
  model: string | null
  /** The fix's own base/head screen capture (ADR 0112); null when none exists for this head. */
  screenPair: readonly PairPage[] | null
  journeys: readonly JourneyRun[]
  policy: QualityPolicy
  /** The PR title; undefined or null when Mushi did not read it (not checked). */
  title?: string | null
  /** The model's record on this app (holds and reverts); it can only take trust away. */
  modelRecord?: ModelRecord | null
  /** The latest finished AI review verdict on this head; it can only add a hold or a person. */
  aiReview?: string | null
  /** Its only objection is scope (scope-decision.ts). */
  aiReviewPersonDecides?: boolean
  /** Release flag pairwise_screen_hold is on for the app (ADR 0122). */
  pairwise?: boolean
  /** The head's capture ended over PAIRWISE_WAIT_MS ago: a missing look is no longer awaited (still a person). */
  pairwiseTimedOut?: boolean
  /**
   * Flag fix_guard_gate (ADR 0129 §3): the guard check, built from the head's fail_to_pass gate
   * and the app's guard_policy (bug-guards.ts guardProofCheck). Absent or null: no check (off).
   * An advisory check (warn) is shown and never changes the verdict.
   */
  guard?: QualityCheck | null
}

export interface QualityResult {
  verdict: QualityVerdict
  /** Plain sentences, most important first. */
  reasons: string[]
  checks: QualityCheck[]
  uiTouched: boolean
  riskTier: RiskTier
  /** Checks that could not be run: shown with every verdict, so a ship never hides a gap. */
  notChecked: string[]
}

/**
 * One verdict from every check. The strictest wins: any fail holds, else any
 * needs_person asks a person, else ship. Nothing here can turn a hold or a
 * person into a ship: the AI review and the model's record only add checks
 * that fail or ask for a person, and missing evidence is "not checked".
 */
export function evaluateQuality(input: QualityInput): QualityResult {
  const { policy } = input
  // An incomplete file list may hide a screen file: treat it as a screen change.
  const ui = uiFiles(input.files).length > 0 || !input.filesComplete
  const screens = screensCheck(input.screenPair, ui, policy, { pairwise: input.pairwise, pairwiseTimedOut: input.pairwiseTimedOut })
  const journey = journeyCheck(input.journeys, ui)
  const checks: QualityCheck[] = [
    modelCheck(input.model, ui, policy, input.modelRecord ?? null),
    riskCheck(input.files, input.filesComplete, input.about),
    titleCheck(input.title),
    aiReviewCheck(input.aiReview ?? null, input.aiReviewPersonDecides === true),
    designRulesCheck(input.files, ui, policy),
    screens,
    journey,
  ]
  if (input.guard) checks.push(input.guard)
  // The verdict reads only checks that count: an advisory one (the guard check in warn) is shown.
  const counted = checks.filter((c) => !c.advisory)
  const riskTier = changeRisk(input.files, input.filesComplete, input.about).tier
  const notChecked = counted.filter((c) => c.status === 'not_checked').map((c) => c.detail)
  if (!input.filesComplete) notChecked.unshift('The pull request has more files than Mushi Mushi read, so some were not checked.')
  if (policy.mode === 'off') {
    return { verdict: 'ship', reasons: ['The quality gate is off for this app.'], checks, uiTouched: ui, riskTier, notChecked }
  }
  const failed = counted.filter((c) => c.status === 'fail')
  if (failed.length > 0) {
    return { verdict: 'hold', reasons: failed.map((c) => c.detail), checks, uiTouched: ui, riskTier, notChecked }
  }
  const person = counted.filter((c) => c.status === 'needs_person').map((c) => c.detail)
  // A screen change nothing looked at is not a pass: no score and no user test ran on it.
  if (ui && screens.status === 'not_checked' && journey.status === 'not_checked') {
    person.push('It changes screens, and nothing checked them: no screen score and no first-time user test ran on this commit. Run Screens on its branch, or look yourself.')
  }
  if (person.length > 0) {
    return { verdict: 'needs_you', reasons: person, checks, uiTouched: ui, riskTier, notChecked }
  }
  return {
    verdict: 'ship',
    reasons: [ui ? 'Nothing Mushi Mushi checked got worse, and this model may ship screen changes here.' : `No screen or copy change, and its risk is ${riskTier}.`],
    checks,
    uiTouched: ui,
    riskTier,
    notChecked,
  }
}

/** One line for a PR comment, the fix timeline or a toast. */
export function qualityHeadline(verdict: QualityVerdict): string {
  if (verdict === 'ship') return 'Quality gate: ship'
  if (verdict === 'hold') return 'Quality gate: held, something got worse'
  return 'Quality gate: needs you'
}

/**
 * True when Mushi may merge this head without a person. off and warn never
 * stop a merge (warn still shows the verdict); block lets only a ship, or a
 * head a person approved, through. No verdict in block mode is a stop.
 */
export function qualityAllows(mode: QualityMode, row: { verdict: QualityVerdict; approvedAt?: string | null } | null): boolean {
  if (mode !== 'block') return true
  if (!row) return false
  return row.verdict === 'ship' || !!row.approvedAt
}
