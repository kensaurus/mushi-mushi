/**
 * FILE: apps/admin/src/components/fixes/FixBulkActionBar.tsx
 * PURPOSE: Sticky bulk-action strip for the Attempts tab. Always visible when the
 *          list has rows so select-all is discoverable (NN/g bulk-actions #1).
 *          Action buttons activate only when rows are selected (#2 contextual bar).
 */

import { Btn } from '../ui'
import { pluralizeWithCount } from '../../lib/format'

interface Props {
  /** Fixes currently shown after status-bucket filter. */
  visibleCount: number
  /** Active status filter label, e.g. "Failed" — scopes the select-all affordance. */
  filterLabel?: string | null
  allVisibleSelected: boolean
  someVisibleSelected: boolean
  onToggleSelectAll: () => void
  selectedCount: number
  mergeableCount: number
  mergedCount?: number
  failedCount: number
  busy?: boolean
  progressLabel?: string | null
  onMergeSelected: () => void
  /** Absent when the reader may not start a fix (a viewer, lib/fixGate): no Retry. */
  onRetrySelected?: () => void
  onClear: () => void
}

export function FixBulkActionBar({
  visibleCount,
  filterLabel,
  allVisibleSelected,
  someVisibleSelected,
  onToggleSelectAll,
  selectedCount,
  mergeableCount,
  mergedCount = 0,
  failedCount,
  busy = false,
  progressLabel,
  onMergeSelected,
  onRetrySelected,
  onClear,
}: Props) {
  if (visibleCount === 0) return null

  const scope = filterLabel ? ` in ${filterLabel}` : ' in this view'
  const skippedMerge = selectedCount - mergeableCount
  const otherSkipped = Math.max(0, skippedMerge - mergedCount)
  const hasSelection = selectedCount > 0

  const selectLabel = hasSelection
    ? allVisibleSelected
      ? `All ${visibleCount} selected`
      : `${selectedCount} selected`
    : `Select all ${visibleCount}${scope}`

  return (
    <div
      role="region"
      aria-label="Bulk actions for fix attempts"
      data-testid="fixes-bulk-action-bar"
      // One quiet line in the list's panel; with rows picked it stays in view and tints (ADR 0147).
      className={`panel-bleed sticky top-[var(--under-views,0px)] z-20 flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-rule-subtle px-4 py-1 ${hasSelection ? 'bg-brand-subtle' : 'bg-surface-raised'}`}
    >
      <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-fg-secondary hover:text-fg motion-safe:transition-opacity">
        <input
          type="checkbox"
          checked={allVisibleSelected && visibleCount > 0}
          ref={(el) => {
            if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected
          }}
          onChange={onToggleSelectAll}
          disabled={busy}
          aria-label={`Select all ${visibleCount} fixes${scope}`}
          className="h-3.5 w-3.5 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface motion-safe:transition-opacity disabled:opacity-40"
        />
        <span className="whitespace-nowrap">{selectLabel}</span>
      </label>

      {hasSelection && (
        <>
          <span aria-hidden="true" className="h-4 w-px bg-edge-subtle" />

          <Btn kind="send" glyph="merge"
            type="button"
            variant="success"
            size="sm"
            onClick={onMergeSelected}
            disabled={busy || mergeableCount === 0}
            title={
              mergeableCount === 0
                ? 'None of the selected fixes have an open PR that can be merged from the console'
                : `Squash-merge ${pluralizeWithCount(mergeableCount, 'PR')} and close the linked ${pluralizeWithCount(mergeableCount, 'report')} as merged`
            }
          >
            {busy && progressLabel?.startsWith('Merging') ? progressLabel : `Merge ${mergeableCount}`}
          </Btn>

          {onRetrySelected ? <Btn kind="fix"
            type="button"
            variant="ghost"
            size="sm"
            onClick={onRetrySelected}
            disabled={busy || failedCount === 0}
            title={
              failedCount === 0
                ? 'None of the selected fixes can be retried: their reports are fixed, running, or need a key or a decision first'
                : `Send the fix again for ${pluralizeWithCount(failedCount, 'unfixed report')}`
            }
          >
            {busy && progressLabel?.startsWith('Sending') ? progressLabel : `Retry ${failedCount}`}
          </Btn> : null}

          {skippedMerge > 0 && mergeableCount > 0 && (
            <span className="text-2xs text-fg-muted whitespace-nowrap">
              {mergeableCount} mergeable
              {mergedCount > 0 ? ` · ${mergedCount} already merged` : ''}
              {otherSkipped > 0 ? ` · ${otherSkipped} skipped` : ''}
            </span>
          )}
          {mergeableCount === 0 && mergedCount > 0 && failedCount === 0 && (
            <span className="text-2xs text-ok whitespace-nowrap">
              {pluralizeWithCount(mergedCount, 'selected PR', 'selected PRs')} already merged on GitHub
            </span>
          )}
          {mergeableCount === 0 && failedCount === 0 && mergedCount === 0 && (
            <span className="text-2xs text-fg-muted whitespace-nowrap">
              No merge or retry actions for this selection
            </span>
          )}
          {mergeableCount === 0 && failedCount > 0 && (
            <span className="text-2xs text-fg-muted whitespace-nowrap">
              Console merge unavailable — use Retry or review on GitHub
            </span>
          )}

          {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
          <span className="flex-1 min-w-[8px]" />

          <Btn kind="open" glyph="none"
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClear}
            disabled={busy}
            className="text-2xs"
          >
            Clear
          </Btn>
        </>
      )}
    </div>
  )
}
