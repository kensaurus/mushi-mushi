/**
 * FILE: apps/admin/src/components/recipe/PartPlan.tsx
 * PURPOSE: The app as a small plan above the blueprint's list: its eight parts in the order they feed
 *          each other (sources, build, deploy, runtime), each with the mark of its state. A press opens
 *          the part. The marks are the list's own, so the plan never says more than a part's check did.
 */

import { StatusMark } from '../signal/StatusMark'
import type { RecipeElementSummary } from '../../lib/recipeTypes'
import { RECIPE_LANES, elementStateMeta, partStatus } from './recipeState'

export function PartPlan({ elements, inHand, onOpen }: { elements: readonly RecipeElementSummary[]; inHand: string | null; onOpen: (key: string) => void }) {
  return (
    <ol aria-label="The parts of your app, from its sources to where it runs" className="grid grid-cols-2 gap-x-3 gap-y-2 border-b border-rule-subtle px-4 pt-2 pb-1.5 sm:flex" data-testid="recipe-plan">
      {RECIPE_LANES.map((lane, i) => (
        <li key={lane.id} className="min-w-0 sm:flex-auto">
          <p className="flex items-center gap-2 text-sm font-semibold text-fg">
            {lane.label}
            {i < RECIPE_LANES.length - 1 ? (
              <span aria-hidden="true" className="flex min-w-0 flex-1 items-center">
                <span className="h-px flex-1 bg-edge" />
                <span className="size-1.5 -translate-x-1.5 rotate-45 border-t border-r border-fg-faint" />
              </span>
            ) : null}
          </p>
          <ul>
            {elements.filter((e) => e.lane === lane.id).map((e) => {
              const meta = elementStateMeta(e.state, e.lastCheckedAt)
              const words = `${e.label}: ${meta.label}`
              return (
                <li key={e.key}>
                  <button
                    type="button"
                    onClick={() => onOpen(e.key)}
                    aria-label={words}
                    title={words}
                    aria-current={inHand === e.key || undefined}
                    className={`-mx-1 flex min-h-6 w-full min-w-0 items-center gap-1.5 rounded-xs px-1 py-0.5 text-left text-sm hover:bg-surface-overlay focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none pointer-coarse:min-h-10 ${meta.state === 'ok' ? 'text-fg-secondary' : 'font-medium text-fg'} ${inHand === e.key ? 'bg-surface-overlay' : ''}`}
                    data-plan-part={e.key}
                    data-state={meta.state}
                  >
                    <StatusMark status={partStatus(meta.state)} />
                    <span className="min-w-0 leading-tight">{e.label}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </li>
      ))}
    </ol>
  )
}
