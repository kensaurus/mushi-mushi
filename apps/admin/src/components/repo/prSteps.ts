/**
 * FILE: apps/admin/src/components/repo/prSteps.ts
 * PURPOSE: A pull request's way to its merge as four steps (Opened, Checks, Review, Merge) and the one line
 *          that says who or what it waits for. The line reaches Merge only for a pull request that is ready:
 *          its checks are green and no hold is open.
 */

import type { LineStep } from '../signal/StepLine'
import type { FixReviewState } from '../../lib/fixReview'

export interface PrStanding {
  draft: boolean
  /** The word of prCiChip. */
  ci: string
  review: FixReviewState | null
  /** Any review of it is still running. */
  reviewRuns: boolean
  /** Mushi check on its newest commit; null when the app has it off or on "report only", or never ran it. */
  mushi: 'ok' | 'held' | 'running' | 'not_checked' | null
  /** "its required check passed": the drawing's own words for the passed step. */
  checksText?: string
  /** The checks it still waits for, or the ones that failed. */
  checkNames: readonly string[]
}

const CHECKS: Record<string, Pick<LineStep, 'status' | 'word'>> = {
  'CI passing': { status: 'passed' },
  'CI failing': { status: 'failed' },
  'CI running': { status: 'running' },
  'No CI': { status: 'cancelled', word: 'None' },
}

function reviewStep({ review, reviewRuns, mushi }: PrStanding): Pick<LineStep, 'status' | 'word'> {
  if (review === 'hold' || mushi === 'held') return { status: 'slow', word: 'Held' }
  if (review === 'fix_first') return { status: 'failed', word: 'Changes asked for' }
  if (reviewRuns || review === 'queued' || mushi === 'running') return { status: 'running' }
  if (review === 'stale') return { status: 'waiting', word: 'Read an older commit' }
  if (mushi === 'not_checked') return { status: 'slow', word: 'Not checked' }
  return review === 'merge' || mushi === 'ok' ? { status: 'passed' } : { status: 'cancelled', word: 'None' }
}

export function prSteps(pr: PrStanding, ready: boolean): LineStep[] {
  return [
    { id: 'opened', label: 'Opened', ...(pr.draft ? { status: 'waiting' as const, word: 'Draft' } : { status: 'passed' as const, word: 'Done' }) },
    { id: 'checks', label: 'Checks', ...(CHECKS[pr.ci] ?? { status: 'idle' as const }), ...(pr.ci === 'CI passing' && pr.checksText ? { word: pr.checksText } : {}) },
    { id: 'review', label: 'Review', ...reviewStep(pr) },
    { id: 'merge', label: 'Merge', status: 'idle', word: ready ? 'Ready' : 'Not yet' },
  ]
}

/** Who or what it waits for; null when it is ready. */
export function prWaitsFor(pr: PrStanding, ready: boolean): string | null {
  if (ready) return null
  const names = pr.checkNames.length ? pr.checkNames.join(', ') : 'its checks'
  if (pr.review === 'hold') return 'Waits for a person: the AI review said hold.'
  if (pr.mushi === 'held') return 'Waits for a person: Mushi check holds it.'
  if (pr.draft) return 'Waits for its author: it is a draft.'
  if (pr.ci === 'CI failing') return `Waits for a fix: ${pr.checkNames.length ? names : 'a check'} failed.`
  if (pr.review === 'fix_first') return 'Waits for the changes the AI review asked for.'
  if (pr.ci === 'CI running') return `Waits for ${names}.`
  if (pr.reviewRuns || pr.review === 'queued') return 'Waits for its AI review.'
  if (pr.mushi === 'running') return 'Waits for Mushi check.'
  if (pr.review === 'stale') return 'Waits for a new AI review: the last one read an older commit.'
  return 'Waits for a person: Mushi check could not check it.'
}
