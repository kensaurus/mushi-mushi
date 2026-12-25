/**
 * FILE: apps/admin/src/lib/sayOutcome.ts
 * PURPOSE: One answer for an action on several items (2026-12-24). All done is a success. A part is a
 *          warning that says how many are left and why, with "Try again" for only those. None is an
 *          error. Never green while something was not done.
 */

import type { useToast } from './toast'

type Toasts = Pick<ReturnType<typeof useToast>, 'success' | 'warn' | 'error'>

interface Outcome {
  total: number
  /** How many were not done. */
  left: number
  /** All done: "Switched off for every app". */
  done: string
  doneDetail?: string
  doneAction?: { label: string; onClick: () => void }
  /** Some done: "Switched off for 3 of 5 accounts". */
  part: string
  /** None done: "Not switched off". */
  none: string
  /** What is left and why, in full sentences. */
  why: string
  /** Does the action again for only what is left. */
  retry?: () => void
}

export function sayOutcome(toast: Toasts, o: Outcome): void {
  if (o.left === 0 && o.total > 0) {
    toast.success(o.done, o.doneDetail, o.doneAction)
    return
  }
  const again = o.retry && o.left > 0 ? { label: 'Try again', onClick: o.retry } : undefined
  if (o.left < o.total) toast.warn(o.part, o.why, again)
  else toast.error(o.none, o.why, again)
}

/** "Still on: OpenAI, Voices. Not saved." One reason is said once; different ones beside their name. */
export function namedReasons(lead: string, items: ReadonlyArray<{ name: string; why: string }>): string {
  const reasons = new Set(items.map((i) => i.why))
  if (reasons.size === 1) return `${lead}: ${items.map((i) => i.name).join(', ')}. ${items[0]!.why}`
  return `${lead}: ${items.map((i) => `${i.name} (${i.why.replace(/\.$/, '')})`).join(', ')}.`
}

/** The answer of "copy to all projects": the server counts, and names the projects that got it. */
export function copyOutcome(kind: string, data: { applied?: number; skipped?: number; failed?: number; projectNames?: string[] } | null): Outcome {
  const applied = data?.applied ?? 0
  const skipped = data?.skipped ?? 0
  const failed = data?.failed ?? 0
  const total = applied + skipped + failed
  const names = data?.projectNames ?? []
  const copied = names.length > 0 ? `Copied to: ${names.join(', ')}.` : ''
  const why = [
    failed > 0 ? `${failed} could not be saved. Try again in a moment.` : '',
    skipped > 0 ? `${skipped} skipped: this project has nothing saved for ${kind} to copy.` : '',
    total === 0 ? 'This team has no other project.' : '',
    copied,
  ].filter(Boolean).join(' ')
  return {
    total,
    left: total - applied,
    done: `Copied to ${applied} ${applied === 1 ? 'project' : 'projects'}`,
    doneDetail: copied || undefined,
    part: `Copied to ${applied} of ${total} projects`,
    none: `${kind} was not copied to any project`,
    why,
  }
}
