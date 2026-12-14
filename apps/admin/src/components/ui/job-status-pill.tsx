/**
 * Canonical async job / upgrade PR status — shared across Connect,
 * Projects bulk upgrade, and SdkUpgradeCTA surfaces. A mark (spinner, tick,
 * dot) and the words, no tinted pill (ADR 0077).
 */

import { IconCheck, IconExternalLink } from '../icons'
import { Tooltip } from './misc'
import { BADGE_DOT, DOT_TONE, GLYPH_TONE } from '../../lib/chipTone'

/** A status line: 12 px words in the secondary ink beside the mark. */
const LINE = 'inline-flex items-center gap-1.5 text-xs font-medium text-fg-secondary'

function Spinner({ tone }: { tone: string }) {
  return (
    <span
      className={`inline-block h-3 w-3 shrink-0 rounded-full border-2 border-current/30 border-t-current motion-safe:animate-spin ${tone}`}
      aria-hidden
    />
  )
}

export interface JobStatusPillProps {
  status: string
  prUrl?: string
  error?: string
  /** Override idle label for queue states */
  queueLabel?: string
  runningLabel?: string
}

export function JobStatusPill({
  status,
  prUrl,
  error,
  queueLabel = 'Queuing…',
  runningLabel = 'Opening PR…',
}: JobStatusPillProps) {
  if (status === 'idle') return null

  if (status === 'queueing' || status === 'queued') {
    return (
      <span
        role="status"
        aria-live="polite"
        className={LINE}
      >
        <Spinner tone={GLYPH_TONE.neutral} />
        {queueLabel}
      </span>
    )
  }

  if (status === 'running') {
    return (
      <span
        role="status"
        aria-live="polite"
        className={LINE}
      >
        <Spinner tone={GLYPH_TONE.info} />
        {runningLabel}
      </span>
    )
  }

  if (status === 'awaiting_lockfile') {
    return (
      <Tooltip
        content="The bump is pushed. Your Mushi Mushi lockfile workflow is refreshing the lockfile; the PR opens on its own within about 30 minutes."
        side="top"
      >
        <span
          role="status"
          aria-live="polite"
          className={LINE}
        >
          <Spinner tone={GLYPH_TONE.info} />
          Refreshing lockfile…
        </span>
      </Tooltip>
    )
  }

  if (status === 'completed' && prUrl) {
    return (
      <a
        href={prUrl}
        target="_blank"
        rel="noopener noreferrer"
        role="status"
        aria-live="polite"
        className={`${LINE} rounded-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus`}
      >
        <IconCheck className={`h-3.5 w-3.5 ${GLYPH_TONE.ok}`} aria-hidden />
        PR opened
        <IconExternalLink className="h-3.5 w-3.5 opacity-60" aria-hidden />
      </a>
    )
  }

  if (status === 'completed_no_pr') {
    return (
      <Tooltip content={error ?? 'All @mushi-mushi/* packages are already at the latest version.'} side="top">
        <span
          role="status"
          aria-live="polite"
          className={LINE}
        >
          <IconCheck className={`h-3.5 w-3.5 ${GLYPH_TONE.ok}`} aria-hidden />
          All up to date
        </span>
      </Tooltip>
    )
  }

  if (status === 'failed') {
    return (
      <Tooltip content={error ?? 'Unknown error'} side="top">
        <span
          role="status"
          aria-live="assertive"
          className={`${LINE} text-danger-foreground`}
        >
          <span aria-hidden className={`${BADGE_DOT} ${DOT_TONE.danger}`} />
          Failed
        </span>
      </Tooltip>
    )
  }

  return null
}
