/**
 * FILE: packages/server/supabase/functions/_shared/revert-guard.ts
 * PURPOSE: What the fix-verifier reads before it opens a revert PR (ADR 0117):
 *          whether each check that failed on a merge commit is the fix's doing
 *          (`attributeCiFailure`), and whether the fix is a security fix that
 *          must never be reverted on its own (`securityFixReason`).
 *
 * Only the fix-verifier imports this, so the API bundles stay small.
 */

import { ciFailedOnMerge, isCiGateCheck, type VerifyCheckRunLike } from './fix-verify.ts'

function listOf(items: string[], max = 3): string {
  const shown = items.slice(0, max).join(', ')
  return items.length > max ? `${shown} and ${items.length - max} more` : shown
}

// ─────────────────────────────────────────────────────────────────────────────
// Was the failure the fix's? (read before any revert)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * REGRESSION (2026-12-05): Mushi opened a revert of a security floor bump
 * because three checks failed on its merge commit. One had already failed on
 * the commit before it, one had failed on the commit before that, and the third
 * passed on a later commit that still held the fix. None was the fix's doing.
 * Now a failing check counts against the fix only when it passed on the last
 * earlier commit that ran it AND still fails on a later commit that holds the
 * fix. Every result comes from check runs GitHub already has: nothing is re-run.
 */

/** Earlier and later default-branch commits read for each failing check. */
export const CI_ATTRIBUTION_COMMITS = 8
/** With no later result after this long, a person decides (the watch lasts 72 hours). */
export const CI_CONFIRM_WAIT_MS = 24 * 60 * 60_000

export type CheckOutcome = 'pass' | 'fail' | 'none'

/** One commit's result for a check name: any green run counts as green (a re-run passed). */
export function checkOutcome(checks: readonly VerifyCheckRunLike[] | null | undefined, name: string): CheckOutcome {
  const key = name.trim().toLowerCase()
  let failed = false
  for (const c of checks ?? []) {
    if ((c.name ?? '').trim().toLowerCase() !== key) continue
    if ((c.status ?? '').toLowerCase() !== 'completed') continue
    const conclusion = (c.conclusion ?? '').toLowerCase()
    if (conclusion === 'success' || conclusion === 'neutral') return 'pass'
    if (conclusion === 'failure' || conclusion === 'timed_out') failed = true
  }
  return failed ? 'fail' : 'none'
}

/** The CI checks that failed on a commit (review bots, the verify check and cancelled runs left out). */
export function failingCheckNames(checks: readonly VerifyCheckRunLike[]): string[] {
  const names = new Set<string>()
  for (const c of checks) {
    if (!isCiGateCheck(c)) continue
    const name = (c.name ?? '').trim()
    if (name && checkOutcome(checks, name) === 'fail') names.add(name)
  }
  return [...names]
}

/**
 * Did CI fail on the merge commit that shipped a fix, and which checks? The held revert of #1421 said
 * "CI failed (Gitleaks)": true of #1423's merge commit, the batch that shipped it (Gitleaks passed on
 * its parent and on the next commit), but the line named no commit, so it read as #1421's own check,
 * which had passed (owner walk 2026-12-09, F22). The line now names the checks that failed on that
 * commit and the batch PR when the fix shipped inside one; with none to name, it says Mushi Mushi
 * could not tell. A check that went green when it ran again on the same commit did not fail
 * (checkOutcome): its red run is left out, so a re-run flake no longer reads "CI failed (…)" while
 * the attribution says every failing check passed.
 */
export function ciFailureOnMerge(
  checks: readonly VerifyCheckRunLike[],
  opts: { now: Date; shippedInPr?: number | null },
): { failed: boolean; failing: string[]; detail: string | null; evidence: Record<string, unknown> | null } {
  const failing = failingCheckNames(checks)
  const kept = checks.filter((c) => !isCiGateCheck(c) || checkOutcome(checks, c.name ?? '') !== 'pass')
  const ci = ciFailedOnMerge(kept, { now: opts.now })
  if (!ci.failed) return { failed: false, failing, detail: null, evidence: null }
  const where = opts.shippedInPr ? `the merge commit of PR #${opts.shippedInPr}, which shipped this fix` : 'the merge commit'
  const names = failing.slice(0, 5).join(', ') + (failing.length > 5 ? ` and ${failing.length - 5} more` : '')
  const detail = failing.length
    ? `CI failed on ${where}: ${names}`
    : `CI failed on ${where}, but Mushi Mushi could not tell which check`
  return { failed: true, failing, detail, evidence: ci.evidence }
}

export interface CommitChecks {
  sha: string
  checks: readonly VerifyCheckRunLike[] | null
}

export type CheckBlame = 'caused' | 'already_failing' | 'passed_later' | 'with_base' | 'not_required' | 'time_dependent' | 'unknown'

/**
 * Checks whose result depends on when they run, not on the commit: a
 * dependency audit or an advisory scan goes red when an advisory is published,
 * whatever merged. With no required checks to go by, one of these red after a
 * merge is never blamed on the fix on its own: a person decides.
 */
const TIME_DEPENDENT_CHECK_RE = /\b(audit|dependabot|advisor(?:y|ies)?|cve|vulnerab\w*|osv|snyk|trivy|grype|codeql|secret|gitleaks|scan|outdated|renovate)\b/i

export interface CheckAttribution {
  name: string
  blame: CheckBlame
  /** The last earlier commit that ran the check, and its result. */
  before: { sha: string; outcome: 'pass' | 'fail' } | null
  /** The first later commit that ran it green, else the newest one that ran it. */
  after: { sha: string; outcome: 'pass' | 'fail' } | null
}

export interface CiAttribution {
  /**
   * caused: at least one check is the fix's; not_caused: none is; person: Mushi
   * cannot tell and waiting will not help (a time-dependent check); unknown: not
   * decidable yet (look again later).
   */
  verdict: 'caused' | 'not_caused' | 'person' | 'unknown'
  checks: CheckAttribution[]
  sentence: string
}

/**
 * Which failing checks are the fix's doing. `before` is newest first (the
 * merge commit's parent first); `after` is oldest first, and every commit in it
 * still holds the fix (revert safety refuses when a later commit touched it).
 * `required`: the checks the default branch's rules require. When it names
 * any, only those can blame the fix (merge-queue.ts checkHolds): the repo said
 * what blocks a merge. With none, the failures are compared with the base the
 * way the merge queue does (failuresOnBase: red there too, or did not run
 * there), and a time-dependent check is left to a person.
 */
export function attributeCiFailure(failing: readonly string[], before: readonly CommitChecks[], after: readonly CommitChecks[], required: readonly string[] = []): CiAttribution {
  // Every check that failed also passed on a re-run of the same commit: a flake.
  if (failing.length === 0) return { verdict: 'not_caused', checks: [], sentence: 'Every failing check passed when it ran again on the same commit.' }
  const req = new Set(required.map((r) => r.trim().toLowerCase()))
  // The merge-queue comparison: every failure is also red on the base, or did not run there (an aggregator).
  const base = before[0]?.checks ?? null
  const onBase = !!base && req.size === 0 && failing.every((n) => {
    const o = checkOutcome(base, n)
    return o === 'fail' || !base.some((c) => (c.name ?? '').trim().toLowerCase() === n.trim().toLowerCase())
  }) && failing.some((n) => checkOutcome(base, n) === 'fail')
  const checks: CheckAttribution[] = failing.map((name) => {
    let prior: CheckAttribution['before'] = null
    for (const c of before) {
      const o = checkOutcome(c.checks, name)
      if (o !== 'none') {
        prior = { sha: c.sha, outcome: o }
        break
      }
    }
    let later: CheckAttribution['after'] = null
    for (const c of after) {
      const o = checkOutcome(c.checks, name)
      if (o === 'pass') {
        later = { sha: c.sha, outcome: 'pass' }
        break
      }
      if (o === 'fail') later = { sha: c.sha, outcome: 'fail' }
    }
    let blame: CheckBlame = 'unknown'
    if (req.size > 0 && !req.has(name.trim().toLowerCase())) blame = 'not_required'
    else if (prior?.outcome === 'fail') blame = 'already_failing'
    else if (later?.outcome === 'pass') blame = 'passed_later'
    else if (onBase) blame = 'with_base'
    else if (req.size === 0 && TIME_DEPENDENT_CHECK_RE.test(name)) blame = 'time_dependent'
    else if (prior?.outcome === 'pass' && later?.outcome === 'fail') blame = 'caused'
    return { name, blame, before: prior, after: later }
  })
  const short = (sha: string) => sha.slice(0, 7)
  const caused = checks.filter((c) => c.blame === 'caused')
  if (caused.length > 0) {
    return {
      verdict: 'caused',
      checks,
      sentence: `${listOf(caused.map((c) => c.name))} passed before the merge and still ${caused.length === 1 ? 'fails' : 'fail'} on a later commit.`,
    }
  }
  const parts = checks.map((c) => {
    if (c.blame === 'not_required') return `${c.name} is not a check the default branch requires`
    if (c.blame === 'time_dependent') return `${c.name} depends on when it runs (an audit or a scan), not only on the code`
    if (c.blame === 'with_base') return `${c.name} did not run on the commit before the merge, where the other failing checks were already red`
    if (c.blame === 'already_failing') return `${c.name} was already failing before the merge (${short(c.before!.sha)})`
    if (c.blame === 'passed_later') return `${c.name} passed on a later commit that still has the fix (${short(c.after!.sha)})`
    if (!c.before) return `${c.name} never ran on the commits before the merge`
    return `${c.name} has no result on a later commit yet`
  })
  const sentence = `${parts.join('; ')}.`.replace(/^./, (ch) => ch.toUpperCase())
  const cleared = (b: CheckBlame) => b === 'already_failing' || b === 'passed_later' || b === 'with_base' || b === 'not_required'
  if (checks.every((c) => cleared(c.blame))) return { verdict: 'not_caused', checks, sentence }
  if (checks.every((c) => cleared(c.blame) || c.blame === 'time_dependent')) return { verdict: 'person', checks, sentence }
  return { verdict: 'unknown', checks, sentence }
}

// ─────────────────────────────────────────────────────────────────────────────
// Security fixes are never reverted on their own
// ─────────────────────────────────────────────────────────────────────────────

const ADVISORY_ID_RE = /\b(GHSA(?:-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,})\b/i
const SECURITY_WORDS_RE = /\b(vulnerab\w*|security (?:floor|advisor(?:y|ies)|fix|patch|hole|update|release|bump))\b/i
const SECURITY_LABEL_RE = /security|vulnerab|\bcve\b|ghsa/i
const MANIFEST_RE = /(^|\/)(package\.json|pnpm-workspace\.yaml|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|\.yarnrc\.yml|requirements[\w.-]*\.txt|pyproject\.toml|Cargo\.toml|go\.mod|Gemfile|build\.gradle(?:\.kts)?|libs\.versions\.toml|pom\.xml|composer\.json)$/i
/** `"name": ">=1.2.3 <2"`, `name: '>=1.2.3'`, `name>=1.2.3` (pip): the key and its version spec. */
const VERSION_LINE_RE = /^\s*["']?([@\w./-]+)["']?\s*(?::|=(?!=))?\s*["']?((?:>=|>|\^|~|==|=)?\s*v?\d+(?:\.\d+){0,3}[^"',\s]*(?:\s+<[^"',]*)?)["']?,?\s*$/

function versionTuple(spec: string): number[] | null {
  const m = spec.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null
}

function higher(a: number[], b: number[]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/**
 * Lines of a manifest patch where a dependency's lower bound went up with a
 * `>=` range: the shape of a security floor. Returns "next 16.4.1 → 16.4.5".
 */
export function raisedVersionFloors(files: ReadonlyArray<{ filename: string; patch?: string | null }>): string[] {
  const out: string[] = []
  for (const f of files) {
    if (!MANIFEST_RE.test(f.filename) || !f.patch) continue
    const removed = new Map<string, string>()
    for (const line of f.patch.split('\n')) {
      if (line.startsWith('@@')) {
        removed.clear()
        continue
      }
      const sign = line[0]
      // A version line is short; a long one (minified or generated) is never one, and the pattern's
      // optional spaces would make a long line slow to reject.
      if ((sign !== '-' && sign !== '+') || line.length > 300) continue
      const m = line.slice(1).match(VERSION_LINE_RE)
      if (!m) continue
      const [, key, spec] = m
      if (sign === '-') {
        removed.set(key, spec)
        continue
      }
      const old = removed.get(key)
      if (!old || !/^\s*>=?/.test(spec)) continue
      const a = versionTuple(spec)
      const b = versionTuple(old)
      if (a && b && higher(a, b)) {
        const item = `${key} ${b.join('.')} → ${a.join('.')}`
        if (!out.includes(item)) out.push(item)
      }
    }
  }
  return out
}

/**
 * Why this fix must not be reverted without a person, or null. A revert of a
 * security fix re-opens the hole: the PR is labelled as security, its text
 * names an advisory, or its diff raises a dependency's version floor.
 */
/** Report sources that are security findings: their fixes are never reverted on their own. */
const SECURITY_REPORT_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'security_check', 'security_scan', 'ai_scan', 'vuln-watch', 'vuln_watch'])

const SOURCE_WORDS: Record<string, string> = {
  security_advisory: 'a security advisory',
  security_check: "Mushi Mushi's security check",
  security_scan: 'a security scan',
  ai_scan: "Mushi Mushi's AI and agents scan",
  'vuln-watch': 'the vulnerability watch',
  vuln_watch: 'the vulnerability watch',
}

export function securityFixReason(input: {
  /** The report's `source` (reports.source). */
  reportSource?: string | null
  labels?: readonly string[] | null
  texts?: ReadonlyArray<string | null | undefined>
  files?: ReadonlyArray<{ filename: string; patch?: string | null }> | null
}): string | null {
  const source = (input.reportSource ?? '').trim().toLowerCase()
  if (SECURITY_REPORT_SOURCES.has(source)) return `It fixes a finding from ${SOURCE_WORDS[source]}.`
  const label = (input.labels ?? []).find((l) => SECURITY_LABEL_RE.test(l))
  if (label) return `The pull request is labelled "${label}".`
  for (const t of input.texts ?? []) {
    if (!t) continue
    const id = t.match(ADVISORY_ID_RE)
    if (id) return `It fixes a published advisory (${id[1]}).`
  }
  const floors = raisedVersionFloors(input.files ?? [])
  if (floors.length > 0) return `It raises a dependency's version floor (${listOf(floors.slice(0, 3))}).`
  for (const t of input.texts ?? []) {
    const w = t?.match(SECURITY_WORDS_RE)
    if (w) return `It says it is a security fix ("${w[1]}").`
  }
  return null
}
