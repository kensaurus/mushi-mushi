/**
 * FILE: apps/admin/src/components/recipe/recipeVerdict.ts
 * PURPOSE: The one sentence and the one next step that lead the App
 *          blueprint page (owner, 2026-11-19: "lead with a verdict and ONE action"). Before,
 *          the page opened on "Overall ▲ Error Risk checks" and a "NOT MET (4)" heading.
 *
 *          Risk checks lead over blueprint cards: a check that found something is a real
 *          problem, a blueprint card that needs a look is setup. Never green by default: no
 *          result yet reads as not checked. Amber is for a part where something was found: one that
 *          was only never checked is said without a warning (2026-12-30). Pure: no React.
 */

import type { PageStatusTone } from '../ui/page-status'
import { radarOverall } from '../portfolio/portfolioView'
import { isSeriousFinding, isSuspected } from '../../lib/findingEvidence'
import { ruleProblem } from '../../lib/groupAppFindings'

export const DEPENDENCY_RULE = 'known_vulnerable_dependency'

export interface VerdictDetector {
  ruleId: string
  title: string
  state: string
  findings: ReadonlyArray<{ severity: string; evidence?: 'checked' | 'suspected'; fix?: string | null }>
}

type VerdictNext =
  | { kind: 'fix-holes' }
  | { kind: 'fix-check'; ruleId: string }
  | { kind: 'rerun' }
  | { kind: 'element'; key: string; label: string }
  | { kind: 'run' }
  | null

interface RecipeVerdict {
  tone: PageStatusTone
  sentence: string
  next: VerdictNext
}

/** A check whose every finding was inferred, not checked (lib/findingEvidence.ts). */
function onlySuspected(d: VerdictDetector): boolean {
  return d.state === 'finding' && d.findings.length > 0 && d.findings.every(isSuspected)
}

/** Problems worst first: serious findings, other checked ones, checks that could not finish, then suspected ones. */
export function rankProblems<T extends VerdictDetector>(problems: readonly T[]): T[] {
  const rank = (d: T) => (d.state !== 'finding' ? 2 : d.findings.some(isSeriousFinding) ? 0 : onlySuspected(d) ? 3 : 1)
  return [...problems].sort((a, b) => rank(a) - rank(b))
}

/** @internal Exported for tests only. A check as a problem in a few words, for the lead sentence. */
export function problemPhrase(d: VerdictDetector, holes: number): string {
  if (d.state === 'error') return `${d.title.replace(/\.$/, '')} could not be checked`
  if (d.ruleId === DEPENDENCY_RULE && holes > 0) return `${holes} ${holes === 1 ? 'dependency has' : 'dependencies have'} known security holes`
  return `"${d.title.replace(/\.$/, '')}" is not met`
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** Beside the parts' heading: every finding on them, the number Checks shows for App blueprint. */
export function findingsInAll(n: number): string {
  return n > 0 ? `${plural(n, 'finding')} in all` : ''
}

/**
 * Beside the risk checks' heading when its count is not the lead's: the list also holds suspected
 * ones, so "3 risk checks need you" stood over "Risk checks to look at 4" (console walk, 2027-01-01).
 */
export function riskSplit(problems: readonly VerdictDetector[]): string {
  const suspected = problems.filter(onlySuspected).length
  const need = problems.length - suspected
  return suspected > 0 && need > 0 ? `${need} ${need === 1 ? 'needs' : 'need'} you, ${suspected} suspected` : ''
}

/** Three names, then how many more: the list below names them all. */
function someOf(names: readonly string[]): string {
  return names.length <= 4 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more parts`
}

export function recipeVerdict(input: {
  /** null while the risk checks are loading or could not be read. */
  detectors: readonly VerdictDetector[] | null
  /** Hole rows that ship to users (dev-only packages left out). */
  holes: number
  /** Blueprint cards in the worst state: all with something found, or all `unchecked`. */
  behind: ReadonlyArray<{ key: string; label: string; unchecked?: boolean }>
}): RecipeVerdict {
  const { detectors, holes, behind } = input
  const open = rankProblems((detectors ?? []).filter((d) => d.state === 'finding' || d.state === 'error'))
  // A suspected problem never turns the lead amber or counts as "not met" (2026-12-17).
  const problems = open.filter((d) => !onlySuspected(d))
  const suspected = open.filter(onlySuspected)
  const found = problems.filter((d) => d.state === 'finding')
  const unfinished = problems.filter((d) => d.state === 'error')
  const ran = (detectors ?? []).filter((d) => d.state === 'ok' || d.state === 'finding' || d.state === 'error').length

  if (problems.length > 0) {
    const worst = problems[0]!
    const tone: PageStatusTone = found.length > 0 ? radarOverall(found)?.tone ?? 'warn' : 'warn'
    const more = problems.length - 1
    const sentence = `${plural(problems.length, 'risk check')} ${problems.length === 1 ? 'needs' : 'need'} you. Start here: ${problemPhrase(worst, holes)}${more > 0 ? ` (and ${more} more below)` : ''}.`
    const next: VerdictNext =
      worst.ruleId === DEPENDENCY_RULE && worst.state === 'finding' && holes > 0
        ? { kind: 'fix-holes' }
        : worst.state === 'finding' && worst.findings.some((f) => f.fix)
          ? { kind: 'fix-check', ruleId: worst.ruleId }
          : unfinished.length === problems.length
            ? { kind: 'rerun' }
            : holes > 0
              ? { kind: 'fix-holes' }
              : { kind: 'fix-check', ruleId: worst.ruleId }
    return { tone, sentence, next }
  }
  if (behind.length > 0) {
    const first = behind[0]!
    if (behind.every((e) => e.unchecked)) {
      return {
        tone: 'neutral',
        sentence: `${detectors == null || ran === 0 ? 'No risk check has a result yet' : suspected.length > 0 ? 'No risk check confirmed a problem' : 'No risk check found a problem'}. Not checked yet: ${someOf(behind.map((e) => e.label))}.`,
        next: { kind: 'element', key: first.key, label: first.label },
      }
    }
    return {
      tone: 'warn',
      sentence: `${detectors == null || ran === 0 ? 'No risk check has a result yet, and ' : suspected.length > 0 ? 'No risk check confirmed a problem, but ' : 'No risk check found a problem, but '}${someOf(behind.map((e) => e.label))} ${behind.length === 1 ? 'needs' : 'need'} a look.`,
      next: { kind: 'element', key: first.key, label: first.label },
    }
  }
  if (detectors == null || ran === 0) {
    return { tone: 'neutral', sentence: 'No risk check has a result yet. Run them to see what could break without throwing an error.', next: { kind: 'run' } }
  }
  if (suspected.length > 0) {
    const first = suspected[0]!
    const more = suspected.length - 1
    return {
      tone: 'neutral',
      sentence: `No risk check confirmed a problem. Worth a look: ${ruleProblem(first.ruleId)?.title ?? first.title} (suspected${more > 0 ? `, and ${more} more below` : ''}).`,
      next: first.findings.some((f) => f.fix) ? { kind: 'fix-check', ruleId: first.ruleId } : null,
    }
  }
  return { tone: 'ok', sentence: 'Nothing needs you: every risk check that ran passed, and no part of your app has an open problem.', next: null }
}
