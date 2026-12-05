/**
 * FILE: packages/server/supabase/functions/_shared/pr-check.ts
 * PURPOSE: "Mushi check" (ADR 0116): the outcome of one pull request head, and
 *          what the GitHub check run says. Pure: no I/O.
 *
 *   Pass         nothing Mushi checked got worse (or no screen changed);
 *   Hold         something got worse: a page's score fell past the hold line
 *                or below the app's floor, a page stopped loading, a design
 *                rule broke, the page got harder to understand, or a
 *                destructive action starts ticked or never asks;
 *   Not checked  a screen change Mushi could not compare (no worker, no serve
 *                command, a capture that failed) or a diff it could not read.
 *                Never a pass (ADR 0102).
 *
 * GitHub (block mode): Pass = success, Hold = failure, Not checked =
 * action_required, so neither merges where "Mushi check" is required. Report
 * only (warn): Hold and Not checked read neutral. An owner's override (one
 * head, with a reason) reads success with who and why.
 */

import { designRulesCheck, isUiPath, screensCheck, type QualityMode, type QualityPolicy } from './quality-gate.ts'
import { prRuleHits, RULE_GROUP, type PrCheckFile, type PrRuleGroup, type PrRuleHit } from './pr-check-rules.ts'
import type { PairPage } from './screen-pair.ts'

/** The check run's name on GitHub: what a ruleset requires. */
export const PR_CHECK_NAME = 'Mushi check'

export type PrCheckOutcome = 'pass' | 'hold' | 'not_checked'
export type PrCheckItemId = 'screens' | 'design_rules' | 'comprehension' | 'destructive'
export type PrCheckItemStatus = 'pass' | 'fail' | 'not_checked' | 'not_needed'

export interface PrCheckItem {
  id: PrCheckItemId
  status: PrCheckItemStatus
  /** "Screens: 7 → 5 on /settings (held)", "Easy to understand: 2 problems". */
  label: string
  /** One sentence: what is wrong, or why it was not checked. */
  detail: string
  /** Rule hits with file and line (static checks). */
  hits?: PrRuleHit[]
  evidence?: Record<string, unknown>
}

/** What Mushi knows about the screens of this head. */
export type PrScreens =
  | { state: 'pair'; pair: readonly PairPage[] }
  /** A worker is capturing base and head now. */
  | { state: 'waiting'; note: string }
  /** No capture will come: the reason (no serve command, no worker, capture failed). */
  | { state: 'none'; why: string }

export interface PrCheckInput {
  files: readonly PrCheckFile[]
  /** False when GitHub had more files than Mushi read. */
  filesComplete: boolean
  screens: PrScreens
  policy: QualityPolicy
}

export interface PrCheckResult {
  outcome: PrCheckOutcome
  checks: PrCheckItem[]
  /** Holds first, then what was not checked: one sentence each. */
  reasons: string[]
  uiTouched: boolean
}

const GROUP_WORDS: Record<PrRuleGroup, { name: string; pass: string; none: string }> = {
  comprehension: {
    name: 'Easy to understand',
    pass: 'No sentence said twice, no raw ids outside developer details, one word per status, no box in a box.',
    none: 'No screen code changed.',
  },
  destructive: {
    name: 'Destructive actions',
    pass: 'No new delete or remove control starts ticked or skips a confirm, and no code builds DROP statements.',
    none: 'No screen or server code changed.',
  },
}

function ruleItem(group: PrRuleGroup, hits: readonly PrRuleHit[], touched: boolean, unread: readonly string[]): PrCheckItem {
  const w = GROUP_WORDS[group]
  const mine = hits.filter((h) => RULE_GROUP[h.rule] === group)
  if (mine.length > 0) {
    const first = mine[0]!
    return {
      id: group,
      status: 'fail',
      label: `${w.name}: ${mine.length} ${mine.length === 1 ? 'problem' : 'problems'}`,
      detail: `${first.message} (${first.file}:${first.line})${mine.length > 1 ? ` And ${mine.length - 1} more.` : ''}`,
      hits: mine.slice(0, 40),
    }
  }
  if (!touched) return { id: group, status: 'not_needed', label: `${w.name}: nothing to check`, detail: w.none }
  if (group === 'comprehension' && unread.length > 0) {
    return { id: group, status: 'not_checked', label: `${w.name}: not all read`, detail: `GitHub sent no diff for ${unread.length} screen ${unread.length === 1 ? 'file' : 'files'} (${unread.slice(0, 3).join(', ')}), so ${unread.length === 1 ? 'it was' : 'they were'} not checked.` }
  }
  return { id: group, status: 'pass', label: `${w.name}: kept`, detail: w.pass }
}

const SCREEN_CODE = /\.(tsx|jsx|vue|svelte|astro|html|mdx)$/i
const SERVER_CODE = /\.([cm]?[jt]sx?|py|go|rb|php)$/i

export function evaluatePrCheck(input: PrCheckInput): PrCheckResult {
  const { files, policy } = input
  // A list Mushi could not read in full is treated as a screen change it could not check (ADR 0102).
  const uiTouched = !input.filesComplete || files.some((f) => isUiPath(f.filename))
  const rules = prRuleHits(files)
  const screenCode = files.some((f) => SCREEN_CODE.test(f.filename))
  const anyCode = screenCode || files.some((f) => SERVER_CODE.test(f.filename))

  let screens: PrCheckItem
  if (!uiTouched) {
    screens = { id: 'screens', status: 'not_needed', label: 'Screens: no screen changed', detail: 'No screen, style or copy file changed.' }
  } else if (input.screens.state === 'pair') {
    const q = screensCheck(input.screens.pair, true, policy)
    // A page Mushi could not compare asks a person: here that is Not checked, never a pass.
    screens = { id: 'screens', status: q.status === 'needs_person' ? 'not_checked' : q.status === 'fail' ? 'fail' : 'pass', label: q.label, detail: q.detail, evidence: q.evidence }
  } else if (input.screens.state === 'waiting') {
    screens = { id: 'screens', status: 'not_checked', label: 'Screens: being captured', detail: input.screens.note }
  } else {
    screens = { id: 'screens', status: 'not_checked', label: 'Screens: not compared', detail: input.screens.why }
  }

  const design = designRulesCheck(files.map((f) => ({ filename: f.filename, patch: f.patch })), files.some((f) => isUiPath(f.filename)), policy)
  const designItem: PrCheckItem = {
    id: 'design_rules',
    status: design.status === 'needs_person' ? 'not_checked' : design.status,
    label: design.label,
    detail: design.detail,
    evidence: design.evidence,
  }

  const checks: PrCheckItem[] = [
    screens,
    designItem,
    ruleItem('comprehension', rules.hits, screenCode, rules.unread),
    ruleItem('destructive', rules.hits, anyCode, rules.unread),
  ]

  const reasons: string[] = []
  for (const c of checks) if (c.status === 'fail') reasons.push(c.detail)
  if (!input.filesComplete) reasons.push('GitHub listed more changed files than Mushi reads (3,000), so the rest were not checked.')
  for (const c of checks) if (c.status === 'not_checked') reasons.push(c.detail)

  const outcome: PrCheckOutcome = checks.some((c) => c.status === 'fail')
    ? 'hold'
    : !input.filesComplete || checks.some((c) => c.status === 'not_checked')
      ? 'not_checked'
      : 'pass'
  return { outcome, checks, reasons: reasons.slice(0, 30), uiTouched }
}

// ─────────────────────────────────────────────────────────────────────────────
// The GitHub check run
// ─────────────────────────────────────────────────────────────────────────────

export type CheckConclusion = 'success' | 'failure' | 'neutral' | 'action_required'

export interface PrCheckOverride {
  by: string
  reason: string
}

/** What the outcome means on GitHub in this mode. */
export function conclusionFor(outcome: PrCheckOutcome, mode: QualityMode, override: PrCheckOverride | null): CheckConclusion {
  if (override) return 'success'
  if (outcome === 'pass') return 'success'
  if (mode !== 'block') return 'neutral'
  return outcome === 'hold' ? 'failure' : 'action_required'
}

/** The console's status words (docs/DESIGN-SYSTEM.md): a hold is "Needs you", its reason says "Held". */
export const OUTCOME_WORD: Record<PrCheckOutcome, string> = { pass: 'OK', hold: 'Needs you', not_checked: 'Not checked' }
const STATUS_WORD: Record<PrCheckItemStatus, string> = { pass: 'OK', fail: 'Needs you', not_checked: 'Not checked', not_needed: 'OK' }

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/** Text from the PR (file names, lines) never breaks out of the table or a code span. */
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/`/g, "'").replace(/[\r\n]+/g, ' ')

/** The check run's title, summary and detail text. */
export function checkRunOutput(
  r: Pick<PrCheckResult, 'outcome' | 'checks' | 'reasons'>,
  opts: { mode: QualityMode; override: PrCheckOverride | null; detailsUrl: string },
): { conclusion: CheckConclusion; title: string; summary: string; text: string } {
  const conclusion = conclusionFor(r.outcome, opts.mode, opts.override)
  const screensNotNeeded = r.checks.find((c) => c.id === 'screens')?.status === 'not_needed'
  const lead = r.reasons[0] ?? (screensNotNeeded ? 'No screen changed, and nothing Mushi checked got worse.' : 'Nothing Mushi checked got worse.')
  const title = opts.override
    ? cut(`Overridden by ${opts.override.by}: ${opts.override.reason}`, 120)
    : cut(`${OUTCOME_WORD[r.outcome]}: ${r.outcome === 'hold' ? 'held. ' : ''}${lead}`, 120)
  const lines: string[] = []
  if (opts.override) {
    lines.push(`**Overridden** by ${cell(opts.override.by)}: ${cell(opts.override.reason)}`, '', `Without the override this head is **${OUTCOME_WORD[r.outcome]}**.`, '')
  } else if (r.outcome !== 'pass' && opts.mode !== 'block') {
    lines.push(`Report only: this app's Mushi check does not block merges.`, '')
  }
  lines.push('| Check | Result | Why |', '| --- | --- | --- |')
  for (const c of r.checks) lines.push(`| ${cell(c.label)} | ${STATUS_WORD[c.status]} | ${cell(cut(c.detail, 300))} |`)
  lines.push('', `See it, check again or override with a reason in Mushi: ${opts.detailsUrl}`)
  const hits = r.checks.flatMap((c) => c.hits ?? [])
  const text = hits.length
    ? ['Every problem, by file and line:', '', ...hits.slice(0, 60).map((h) => `- \`${cell(h.file)}:${h.line}\` ${cell(h.message)}`)].join('\n')
    : ''
  return { conclusion, title, summary: cut(lines.join('\n'), 60000), text: cut(text, 60000) }
}

/** The in-progress check while a worker captures the screens. */
export function waitingOutput(note: string): { title: string; summary: string } {
  return { title: cut(`Checking: ${note}`, 120), summary: `${note}\n\nThe result replaces this when both sides are scored. If no worker takes it within 3 hours, it says Not checked and why.` }
}
