/**
 * Small pieces the three parts of the Agent skills page share: a skill's name, a bug's title,
 * a run's state and the loading rows.
 */

import { useState, useEffect } from 'react'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { pipelineIsOpen } from '../../lib/skillRunSteps'
import { bugRunLabel, skillDisplayName } from '../../lib/skillDisplay'

/** Readable skill name from the catalog map, or the slug read as words. */
export function skillName(slug: string, titles?: Map<string, string>): string {
  return titles?.get(slug) ?? skillDisplayName({ slug })
}

/** Bug title for a pipeline row. The short id sits beside a real title. */
export function BugTitle({
  reportId,
  reportTitle,
  fallback,
}: {
  reportId: string
  reportTitle?: string | null
  fallback: string
}) {
  const bug = bugRunLabel(reportId, reportTitle, fallback)
  return <span title={bug.shortId ? `${bug.label} (${bug.shortId})` : undefined}>{bug.label}</span>
}

/** Tailwind `lg` breakpoint (1024px) — side panel vs drawer split. */
export function useMediaMin(minPx: number): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(`(min-width: ${minPx}px)`).matches,
  )
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${minPx}px)`)
    const onChange = () => setMatches(mq.matches)
    mq.addEventListener('change', onChange)
    setMatches(mq.matches)
    return () => mq.removeEventListener('change', onChange)
  }, [minPx])
  return matches
}

/** A run's stored status as the console's one state sign and its word (ADR 0077). */
const PIPELINE_STATUS: Record<string, { status: RunStatus; word: string }> = {
  pending: { status: 'waiting', word: 'Pending' },
  running: { status: 'running', word: 'Running' },
  completed: { status: 'passed', word: 'Finished' },
  failed: { status: 'failed', word: 'Failed' },
  aborted: { status: 'cancelled', word: 'Cancelled' },
}

/** A run's state. An open run in a person's own editor waits for that person. */
export function PipelineStatus({ status, mode }: { status: string; mode: string }) {
  const state = pipelineIsOpen(status) && mode === 'handoff' ? { status: 'waiting' as const, word: 'Waits for you' } : PIPELINE_STATUS[status]
  return state ? <StatusPill status={state.status} label={state.word} strike={false} className="w-28 !text-sm" /> : <span className="w-28 text-sm text-fg-secondary">{status}</span>
}

export function SkeletonRows({ count }: { count: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="h-14 rounded-lg bg-surface-overlay animate-pulse" />
      ))}
    </div>
  )
}
