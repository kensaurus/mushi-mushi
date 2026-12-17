/**
 * FILE: apps/admin/src/components/recipe/recipeVerdict.ts
 * PURPOSE: The one sentence, up to three numbers and the one next step that lead the App
 *          blueprint page (owner, 2026-11-19: "lead with a verdict and ONE action"). Before,
 *          the page opened on "Overall ▲ Error Risk checks" and a "NOT MET (4)" heading.
 *
 *          Risk checks lead over blueprint cards: a check that found something is a real
 *          problem, a blueprint card that needs a look is setup. Never green by default: no
 *          result yet reads as not checked. Pure: no React.
 */

import type { ReactNode } from 'react'
import type { PageStatusMetric, PageStatusTone } from '../ui/page-status'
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
  metrics: PageStatusMetric[]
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
  return `not met: ${d.title.replace(/\.$/, '')}`
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

export function recipeVerdict(input: {
  /** null while the risk checks are loading or could not be read. */
  detectors: readonly VerdictDetector[] | null
  /** Hole rows that ship to users (dev-only packages left out). */
  holes: number
  /** Development-only hole rows, said beside the tile so it agrees with the risk check's count (review r8 #7). */
  devOnlyHoles?: number
  /** Blueprint cards that need a look, worst first. */
  behind: ReadonlyArray<{ key: string; label: string }>
  /** Every blueprint finding (lib/checkCardStatus.ts blueprintFindings): Checks' App blueprint number. */
  blueprintFindings?: number
  /** Drawn under the holes number (the page's severity bar). */
  holesVisual?: ReactNode
}): RecipeVerdict {
  const { detectors, holes, behind, holesVisual, devOnlyHoles = 0 } = input
  const open = rankProblems((detectors ?? []).filter((d) => d.state === 'finding' || d.state === 'error'))
  // A suspected problem never turns the lead amber or counts as "not met" (2026-12-17).
  const problems = open.filter((d) => !onlySuspected(d))
  const suspected = open.filter(onlySuspected)
  const found = problems.filter((d) => d.state === 'finding')
  const unfinished = problems.filter((d) => d.state === 'error')
  const ran = (detectors ?? []).filter((d) => d.state === 'ok' || d.state === 'finding' || d.state === 'error').length

  const metrics: PageStatusMetric[] = []
  if (found.length > 0) metrics.push({ label: found.length === 1 ? 'Risk check not met' : 'Risk checks not met', value: found.length, tone: radarOverall(found)?.tone ?? 'warn' })
  if (holes > 0) {
    const all = holes + devOnlyHoles
    const hint = devOnlyHoles > 0
      ? `Packages with known holes that ship to your users. ${devOnlyHoles} more ${devOnlyHoles === 1 ? 'is' : 'are'} development-only; the risk check below lists all ${all}.`
      : 'Packages with known holes that ship to your users.'
    metrics.push({ label: holes === 1 ? 'Shipped package with holes' : 'Shipped packages with holes', value: holes, tone: 'danger', hint, ...(holesVisual ? { visual: holesVisual } : {}) })
  }
  if (behind.length > 0) {
    // Checks counts this page's findings, not its parts: say that number here (review r8 #7: "77 findings" vs "4").
    const found = input.blueprintFindings ?? 0
    const hint = found > 0 ? `Parts of the blueprint to look at. Together the parts have ${found} ${found === 1 ? 'finding' : 'findings'}, the number Checks shows for App blueprint.` : undefined
    // Review r9 #7: r8 put the findings total in the (i) hint only, so the page still read "4" beside
    // Checks' "89 findings". The label says it where the number stands.
    const base = behind.length === 1 ? 'Setup item to check' : 'Setup items to check'
    const label = found > 0 ? `${base}, ${found} ${found === 1 ? 'finding' : 'findings'} in all` : base
    metrics.push({ label, value: behind.length, tone: 'warn', ...(hint ? { hint } : {}) })
  }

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
    return { tone, sentence, metrics, next }
  }
  if (behind.length > 0) {
    const first = behind[0]!
    return {
      tone: 'warn',
      sentence: `${detectors == null || ran === 0 ? 'No risk check has a result yet, and ' : suspected.length > 0 ? 'No risk check confirmed a problem, but ' : 'No risk check found a problem, but '}${behind.map((e) => e.label).join(', ')} ${behind.length === 1 ? 'needs' : 'need'} a look.`,
      metrics,
      next: { kind: 'element', key: first.key, label: first.label },
    }
  }
  if (detectors == null || ran === 0) {
    return { tone: 'neutral', sentence: 'No risk check has a result yet. Run them to see what could break without throwing an error.', metrics, next: { kind: 'run' } }
  }
  if (suspected.length > 0) {
    const first = suspected[0]!
    const more = suspected.length - 1
    return {
      tone: 'neutral',
      sentence: `No risk check confirmed a problem. Worth a look: ${ruleProblem(first.ruleId)?.title ?? first.title} (suspected${more > 0 ? `, and ${more} more below` : ''}).`,
      metrics,
      next: first.findings.some((f) => f.fix) ? { kind: 'fix-check', ruleId: first.ruleId } : null,
    }
  }
  return { tone: 'ok', sentence: 'Nothing needs you: every risk check that ran passed, and the blueprint has no open problem.', metrics, next: null }
}
