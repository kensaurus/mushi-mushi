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

export type QualityVerdict = 'ship' | 'hold' | 'needs_you'
export type QualityCheckId = 'model' | 'design_rules' | 'screens' | 'journey'
export type QualityCheckStatus = 'pass' | 'fail' | 'needs_person' | 'not_checked' | 'not_needed'

export interface QualityCheck {
  id: QualityCheckId
  status: QualityCheckStatus
  /** Plain words: "Model: composer-2.5", "Design rules: 2 broken". */
  label: string
  /** One sentence; when not `pass`, it says what is wrong or what to do. */
  detail: string
  evidence?: Record<string, unknown>
}

export interface QualityPolicy {
  enabled: boolean
  /** Globs (`*` = any text) of models that may ship screen or copy changes without a person. */
  uiModels: string[]
  /** A screen whose 0-10 score falls by this many points or more holds the fix. */
  scoreDrop: number
  /** When true, a screen change with no "after" score waits for a person. */
  requireScreens: boolean
  /** Extra text the app never wants in a screen change (plain substrings). */
  bannedPatterns: string[]
}

export const QUALITY_POLICY_DEFAULTS: QualityPolicy = {
  enabled: true,
  uiModels: ['claude-opus-*', 'claude-fable-*', 'grok-4.7-*', 'gpt-6*'],
  scoreDrop: 1,
  requireScreens: false,
  bannedPatterns: [],
}

export const QUALITY_LIMITS = {
  uiModels: { maxItems: 20, maxLength: 120, pattern: /^[A-Za-z0-9.*:_/-]{1,120}$/ },
  scoreDrop: { min: 1, max: 10 },
  bannedPatterns: { maxItems: 30, maxLength: 120 },
} as const

/** API field → project_settings column. */
export const QUALITY_POLICY_FIELDS: Record<keyof QualityPolicy, string> = {
  enabled: 'quality_gate_enabled',
  uiModels: 'quality_ui_models',
  scoreDrop: 'quality_score_drop',
  requireScreens: 'quality_require_screens',
  bannedPatterns: 'quality_banned_patterns',
}

export const QUALITY_POLICY_COLUMNS = Object.values(QUALITY_POLICY_FIELDS).join(', ')

function stringList(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
}

/** A project_settings row (or none) → policy; every field defaulted when missing or out of bounds. */
export function qualityPolicyFromRow(row: Record<string, unknown> | null | undefined): QualityPolicy {
  const r = row ?? {}
  const d = QUALITY_POLICY_DEFAULTS
  const models = stringList(r.quality_ui_models)?.filter((m) => QUALITY_LIMITS.uiModels.pattern.test(m)) ?? null
  const drop = typeof r.quality_score_drop === 'number' && Number.isInteger(r.quality_score_drop) && r.quality_score_drop >= 1 && r.quality_score_drop <= 10 ? r.quality_score_drop : d.scoreDrop
  return {
    enabled: r.quality_gate_enabled !== false,
    uiModels: models ?? d.uiModels,
    scoreDrop: drop,
    requireScreens: r.quality_require_screens === true,
    bannedPatterns: (stringList(r.quality_banned_patterns) ?? d.bannedPatterns).map((p) => p.trim()).filter(Boolean),
  }
}

/** Validate a PUT body into a project_settings patch, or say what is wrong. */
export function parseQualityPolicyPatch(body: unknown): { ok: true; patch: Record<string, unknown> } | { ok: false; message: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const patch: Record<string, unknown> = {}
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') return { ok: false, message: 'enabled is true or false.' }
    patch.quality_gate_enabled = b.enabled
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

/** True when the path is a screen or copy file (not a test). */
export function isUiPath(path: string): boolean {
  if (TEST_PATH.test(path)) return false
  return UI_FILE.test(path) || COPY_FILE.test(path)
}

export interface ChangedFile {
  filename: string
  /** Unified diff of the file; null when GitHub did not send one (binary, too large). */
  patch: string | null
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

export function modelCheck(model: string | null | undefined, ui: boolean, policy: QualityPolicy): QualityCheck {
  const name = model?.trim() || null
  if (!ui) {
    return { id: 'model', status: 'not_needed', label: name ? `Model: ${name}` : 'Model: unknown', detail: 'No screen or copy change, so any model may ship it after the code review.', evidence: { model: name } }
  }
  if (!name) {
    return { id: 'model', status: 'needs_person', label: 'Model: unknown', detail: 'Mushi does not know which model wrote this screen change, so a person looks before it ships.', evidence: { model: null } }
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

function cut(line: string): string {
  const t = line.trim()
  return t.length > 160 ? `${t.slice(0, 159)}…` : t
}

/** Design rules broken by the added lines of a change's screen files. */
export function designRuleHits(files: readonly ChangedFile[], policy: Pick<QualityPolicy, 'bannedPatterns'>): RuleHit[] {
  const hits: RuleHit[] = []
  for (const f of files) {
    if (!f.patch || !isUiPath(f.filename)) continue
    const { added, removed } = patchLines(f.patch)
    for (const line of added) {
      for (const r of LINE_RULES) {
        if (r.files && !r.files.test(f.filename)) continue
        if (r.test(line, f.filename)) hits.push({ rule: r.rule, severity: r.severity, file: f.filename, line: cut(line), message: r.message })
      }
      for (const p of policy.bannedPatterns) {
        if (line.toLowerCase().includes(p.toLowerCase())) {
          hits.push({ rule: 'banned-text', severity: 'error', file: f.filename, line: cut(line), message: `Uses "${p}", which this app bans.` })
        }
      }
    }
    // A screen-reader name removed and not given back in the same file.
    const count = (lines: string[]) => lines.reduce((n, l) => n + (l.match(A11Y_ATTR)?.length ?? 0), 0)
    const lost = count(removed) - count(added)
    if (lost > 0 && CODE_UI.test(f.filename)) {
      const example = removed.find((l) => A11Y_ONE.test(l)) ?? ''
      hits.push({ rule: 'a11y-name-removed', severity: 'error', file: f.filename, line: cut(example), message: `Removes ${lost} screen-reader ${lost === 1 ? 'name' : 'names'} (aria-label or alt) without a replacement.` })
    }
  }
  return hits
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
    return { id: 'design_rules', status: 'not_checked', label: 'Design rules: not all read', detail: `GitHub did not send the diff of ${unread.length} screen ${unread.length === 1 ? 'file' : 'files'}, so those were not checked.`, evidence }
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

export interface ScreenScore {
  path: string
  /** The latest score on the default branch before this change; null when none. */
  before: number | null
  /** The score on this change's head (or after the release); null when not scored. */
  after: number | null
}

export function screensCheck(scores: readonly ScreenScore[], ui: boolean, policy: QualityPolicy): QualityCheck {
  if (!ui) return { id: 'screens', status: 'not_needed', label: 'Screens: no screen change', detail: 'No screen or copy file changed.' }
  const scored = scores.filter((s) => s.after !== null)
  const drops = scored
    .filter((s) => s.before !== null && (s.before as number) - (s.after as number) >= policy.scoreDrop)
    .sort((a, b) => ((b.before as number) - (b.after as number)) - ((a.before as number) - (a.after as number)))
  const evidence = { scores: scores.slice(0, 20), scoreDrop: policy.scoreDrop }
  if (drops.length > 0) {
    const d = drops[0]!
    return {
      id: 'screens',
      status: 'fail',
      label: `Screens: ${drops.length} got worse`,
      detail: `${d.path} scored ${d.before} before and ${d.after} with this change${drops.length > 1 ? `; ${drops.length - 1} more screens dropped` : ''}.`,
      evidence,
    }
  }
  if (scored.length === 0) {
    return {
      id: 'screens',
      status: policy.requireScreens ? 'needs_person' : 'not_checked',
      label: 'Screens: not scored',
      detail: policy.requireScreens
        ? 'This app needs a screen score before a screen change ships, and this change has none. Run Screens on its branch, or look yourself.'
        : 'No screen score for this change yet, so Mushi could not compare before and after.',
      evidence,
    }
  }
  const compared = scored.filter((s) => s.before !== null).length
  return {
    id: 'screens',
    status: 'pass',
    label: `Screens: ${scored.length} scored, none worse`,
    detail: compared < scored.length ? `${scored.length - compared} of them had no earlier score to compare with.` : 'Every scored screen kept or raised its score.',
    evidence,
  }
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
  model: string | null
  scores: readonly ScreenScore[]
  journeys: readonly JourneyRun[]
  policy: QualityPolicy
}

export interface QualityResult {
  verdict: QualityVerdict
  /** Plain sentences, most important first. */
  reasons: string[]
  checks: QualityCheck[]
  uiTouched: boolean
  /** Checks that could not be run: shown with every verdict, so a ship never hides a gap. */
  notChecked: string[]
}

export function evaluateQuality(input: QualityInput): QualityResult {
  const { policy } = input
  // An incomplete file list may hide a screen file: treat it as a screen change.
  const ui = uiFiles(input.files).length > 0 || !input.filesComplete
  const checks: QualityCheck[] = [
    modelCheck(input.model, ui, policy),
    designRulesCheck(input.files, ui, policy),
    screensCheck(input.scores, ui, policy),
    journeyCheck(input.journeys, ui),
  ]
  const notChecked = checks.filter((c) => c.status === 'not_checked').map((c) => c.detail)
  if (!input.filesComplete) notChecked.unshift('The pull request has more files than Mushi read, so some were not checked.')
  if (!policy.enabled) {
    return { verdict: 'ship', reasons: ['The quality gate is off for this app.'], checks, uiTouched: ui, notChecked }
  }
  const failed = checks.filter((c) => c.status === 'fail')
  if (failed.length > 0) {
    return { verdict: 'hold', reasons: failed.map((c) => c.detail), checks, uiTouched: ui, notChecked }
  }
  const person = checks.filter((c) => c.status === 'needs_person')
  if (person.length > 0) {
    return { verdict: 'needs_you', reasons: person.map((c) => c.detail), checks, uiTouched: ui, notChecked }
  }
  return {
    verdict: 'ship',
    reasons: [ui ? 'Nothing Mushi checked got worse, and this model may ship screen changes here.' : 'No screen or copy change.'],
    checks,
    uiTouched: ui,
    notChecked,
  }
}

/** One line for a PR comment, the fix timeline or a toast. */
export function qualityHeadline(verdict: QualityVerdict): string {
  if (verdict === 'ship') return 'Quality gate: ship'
  if (verdict === 'hold') return 'Quality gate: held, something got worse'
  return 'Quality gate: needs you'
}

/** True when this verdict may be queued to merge without a person (a person's approval of the head also counts). */
export function qualityAllowsQueue(row: { verdict: QualityVerdict; approved_at?: string | null } | null): boolean {
  if (!row) return false
  return row.verdict === 'ship' || !!row.approved_at
}
