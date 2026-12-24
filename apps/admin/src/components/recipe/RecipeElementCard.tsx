/**
 * FILE: apps/admin/src/components/recipe/RecipeElementCard.tsx
 * PURPOSE: One part of the app as a card on the blueprint's diagram: state chip (shape +
 *          colour), up to three lines of the reason, the check line and the open
 *          problem count, capped at max-h-65 (260 px, RECIPE_CARD_MAX_HEIGHT in
 *          recipeFlow.data.ts) so stacked cards never overlap; the part's pane
 *          carries the rest. The chip and the "Checked ..." line read the same
 *          `lastCheckedAt`, so they cannot contradict each other.
 */

import { formatRelative } from '../ui'
import type { RecipeElementKey, RecipeElementSummary } from '../../lib/recipeTypes'
import { RecipeStateChip } from './RecipeStateChip'
import { RecipeLinkList } from './RecipeLinks'
import { StatusGlyph } from '../signal/StatusGlyph'
import {
  cardReason,
  cardStatusLines,
  describeLastChecked,
  ELEMENT_CHECKED_BY,
  elementStateMeta,
  problemCountText,
  reasonAfterState,
} from './recipeState'

interface RecipeElementCardProps {
  element: RecipeElementSummary
  selected?: boolean
  onSelect?: (key: RecipeElementKey) => void
}

export function RecipeElementCard({ element, selected = false, onSelect }: RecipeElementCardProps) {
  const meta = elementStateMeta(element.state, element.lastCheckedAt)
  const checked = describeLastChecked(element.lastCheckedAt, formatRelative, element.state)
  // Say the state once: the chip names it; these lines add only what it does not.
  const lines = cardStatusLines(meta.state, element.lastCheckedAt, element.findingsCount)
  const reason = cardReason(reasonAfterState(element.reason, meta.label), element.findingsCount)
  const problemText = problemCountText(meta.state, element.findingsCount)

  return (
    <div
      className={`nodrag flex w-full flex-col rounded-md bg-surface-raised text-left shadow-card ${meta.cardEdge} ${selected ? 'ring-2 ring-brand/70' : ''} min-h-40 max-h-65 overflow-hidden`}
    >
      <button
        type="button"
        onClick={() => onSelect?.(element.key)}
        aria-pressed={selected}
        data-element={element.key}
        data-state={meta.state}
        // How it is checked, on hover and in the pane: the same sentence on every card was noise.
        title={`How it is checked: ${ELEMENT_CHECKED_BY[element.key]}`}
        className="flex w-full flex-col gap-2 rounded-md p-3 text-left motion-safe:transition-colors hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/60"
      >
        <span className="flex items-start justify-between gap-2">
          <span className="text-sm font-semibold text-fg">{element.label}</span>
          <RecipeStateChip state={element.state} lastCheckedAt={element.lastCheckedAt} className="shrink-0" />
        </span>
        {/* Three lines on the canvas: two cut "Run the checks from…" mid-sentence (2026-11-18). */}
        {reason && (
          <span className="line-clamp-3 text-xs leading-snug text-fg-secondary" title={reason}>{reason}</span>
        )}
        {(lines.checked || lines.problems) && (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
            {lines.checked && <span title={checked.title}>{checked.text}</span>}
            {lines.problems &&
              (element.findingsCount > 0 ? (
                // A mark and the number: the header's next step says it in words (round 3).
                <span className="inline-flex items-center gap-1 font-semibold text-fg tabular-nums" title={problemText} data-testid="recipe-card-problems">
                  <StatusGlyph tone={meta.state === 'error' ? 'danger' : 'warn'} />
                  {element.findingsCount.toLocaleString()}
                  <span className="sr-only"> {element.findingsCount === 1 ? 'problem' : 'problems'} to fix</span>
                </span>
              ) : (
                <span>{problemText}</span>
              ))}
          </span>
        )}
      </button>
      {/* The page that owns this part, one click from the card (outside the button: no link inside a button). */}
      {element.links.length > 0 && (
        <div className="border-t border-edge-subtle px-3 py-2">
          <RecipeLinkList links={element.links} layout="row" />
        </div>
      )}
    </div>
  )
}
