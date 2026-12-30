/**
 * FILE: apps/admin/src/components/explore/ExploreStatusBanner.tsx
 * PURPOSE: Codebase atlas posture — indexing, errors, ready, stale.
 */

import type { ReactNode } from 'react'
import { NoAppState } from '../NoAppState'
import { Btn, RelativeTime } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { StatusBannerShell } from '../StatusBannerShell'
import type { ExploreStats, ExploreTabId } from './ExploreStatsTypes'
import { exploreActionLabelFor } from '../../lib/exploreTabNavigation'

interface Props {
  stats: ExploreStats
  onTab?: (tab: ExploreTabId) => void
  onRefresh?: () => void
  refreshing?: boolean
  plainBanner?: boolean
  /** The snapshot tiles below already show the file and chunk counts: do not repeat them. */
  hideCounts?: boolean
  /**
   * Phone map views: one short line, so the canvas starts higher. A partial
   * index still says so (answers only cover those files); the rest goes.
   */
  compact?: boolean
  /** False for a viewer: the state, without the request to set it up. */
  mayChange?: boolean
}

/**
 * "Partly indexed: 5,000 of 5,341 files indexed (plan limit 5,000). Answers
 * only see those files." → "Partly indexed: 5,000 of 5,341 files." Null for
 * any other ready label (a complete index's counts).
 */
export function partialCoverageLine(label: string | null | undefined): string | null {
  if (!label?.startsWith('Partly indexed:')) return null
  const counts = label.match(/^Partly indexed: (.+? of .+? files)\b/)
  if (counts) return `Partly indexed: ${counts[1]}.`
  const first = label.indexOf('. ')
  return first > 0 ? label.slice(0, first + 1) : label
}

/**
 * "Partly indexed: 41 of 372 code files. Answers only see those files." → the count for the title and
 * the sentence that is left. Null for any other wording: the banner then shows the label as it is.
 */
function partialParts(label: string | null | undefined): { count: string; rest: string } | null {
  const m = label?.match(/^Partly indexed: (\S+ of \S+ (?:code )?files(?:, no front end)?)\.(?:\s+(.*))?$/s)
  return m ? { count: m[1], rest: m[2] ?? '' } : null
}

/** The banner's line, with the server's index note under it. */
function withNote(line: ReactNode, note: string | null | undefined): ReactNode {
  if (!note) return line
  return (
    <>
      {line}
      <span className="block">{note}</span>
    </>
  )
}

export function ExploreStatusBanner({ stats, onTab, onRefresh, refreshing, plainBanner = false, hideCounts = false, compact = false, mayChange = true }: Props) {
  const copy = usePageCopy('/explore')
  const actions = copy?.actionLabels ?? {}
  const projectLabel = stats.projectName ?? 'workspace'
  // On a phone's map view the note goes, the title still says the map is not up to date.
  const note = compact ? null : stats.indexNote

  if (!stats.hasAnyProject) {
    return (
      <NoAppState layout="banner" fallback="none" purpose="map its code" />
    )
  }

  if (stats.topPriority === 'not_enabled') {
    return (
      <StatusBannerShell
        tone="brand"
        title={plainBanner ? 'Code indexing is off' : `Indexing not enabled on ${projectLabel}`}
        subtitle={mayChange ? stats.topPriorityLabel : undefined}
        action={
          !mayChange ? null : stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.index ?? 'Open Index tab'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('index')}>
              {actions.index ?? 'Open Index tab'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'error') {
    return (
      <StatusBannerShell
        tone="danger"
        title={plainBanner ? 'Code index failed' : `Index error on ${projectLabel}`}
        subtitle={stats.topPriorityLabel}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{actions.debug ?? 'Debug index'}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('index')}>
              {actions.debug ?? 'Debug index'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'indexing') {
    return (
      <StatusBannerShell
        tone="info"
        pulseDot
        title={plainBanner ? 'Indexing your code…' : 'Indexing in progress'}
        subtitle={stats.topPriorityLabel}
        action={
          onRefresh ? (
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
              {actions.refresh ?? 'Refresh'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'empty') {
    return (
      <StatusBannerShell
        tone="warn"
        title={plainBanner ? 'No code indexed yet' : `No files indexed on ${projectLabel}`}
        subtitle={mayChange ? stats.topPriorityLabel : undefined}
        action={mayChange ? <Btn kind="open" to="/settings" size="sm" variant="ghost">{actions.settings ?? 'Open Settings'}</Btn> : null}
      />
    )
  }

  // UW-IDX: part of the repository is indexed; the line says how much ("41 of 372 code files").
  if (stats.topPriority === 'partial') {
    // Two lines, not three: the title says how much, then the note, which says what is missing from an
    // answer; without a note, the label's own second sentence.
    const parts = plainBanner ? partialParts(stats.topPriorityLabel) : null
    return (
      <StatusBannerShell
        tone="warn"
        title={parts ? `Code map is partial: ${parts.count}` : plainBanner ? 'Code map is partial' : `Atlas partly indexed on ${projectLabel}`}
        subtitle={parts ? note || parts.rest || undefined : withNote(stats.topPriorityLabel, note)}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{exploreActionLabelFor(stats.topPriorityTo)}</Btn>
          ) : null
        }
      />
    )
  }

  if (stats.topPriority === 'stale') {
    return (
      <StatusBannerShell
        tone="warn"
        title={plainBanner ? 'Code map may be outdated' : 'Index may be stale'}
        subtitle={withNote(
          <>
            {mayChange ? stats.topPriorityLabel : stats.topPriorityLabel?.replace(/ — re-index.*$/, '')}
            {stats.lastIndexedAt ? (
              <> · last indexed <RelativeTime value={stats.lastIndexedAt} /></>
            ) : null}
          </>,
          note,
        )}
        action={
          stats.topPriorityTo ? (
            <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{exploreActionLabelFor(stats.topPriorityTo)}</Btn>
          ) : onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('graph')}>
              {actions.graph ?? 'Open Graph'}
            </Btn>
          ) : null
        }
      />
    )
  }

  return (
    <StatusBannerShell
      tone={stats.indexNote ? 'warn' : 'ok'}
      title={
        stats.indexNote
          ? plainBanner ? 'Code map is not fully up to date' : `Atlas not fully up to date on ${projectLabel}`
          : plainBanner ? 'Code map is ready' : `Atlas ready on ${projectLabel}`
      }
      subtitle={withNote(
        compact && partialCoverageLine(stats.topPriorityLabel) ? (
          partialCoverageLine(stats.topPriorityLabel)
        ) : (hideCounts && stats.indexCoverage?.state !== 'capped') || compact ? (
          stats.lastIndexedAt ? (
            <>Indexed <RelativeTime value={stats.lastIndexedAt} /></>
          ) : undefined
        ) : (
          <>
            {stats.topPriorityLabel}
            {stats.lastIndexedAt ? (
              <>{stats.topPriorityLabel ? ' · indexed ' : 'Indexed '}<RelativeTime value={stats.lastIndexedAt} /></>
            ) : null}
          </>
        ),
        note,
      )}
      action={
        onRefresh ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRefresh} loading={refreshing} disabled={refreshing}>
            {actions.refresh ?? 'Refresh'}
          </Btn>
        ) : stats.topPriorityTo ? (
          <Btn kind="open" to={stats.topPriorityTo} size="sm" variant="ghost">{exploreActionLabelFor(stats.topPriorityTo)}</Btn>
        ) : onTab ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('graph')}>
            {actions.graph ?? 'Open Graph'}
          </Btn>
        ) : null
      }
    />
  )
}
