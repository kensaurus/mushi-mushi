/**
 * FILE: apps/admin/src/components/security/DriftMigration.tsx
 * PURPOSE: The "made outside your migrations" decision, in the finding drawer.
 *
 * OVERVIEW:
 * - One row per live object that no SQL file creates: its name, kind, table, and the choice.
 * - Keep | Remove is the control, in its own column. Every object starts on Keep: a removal is
 *   always a person's own choice.
 * - From sm up it is a table. On a phone each object is a stacked row (the name, then its kind
 *   and table beside the choice), so a long name wraps by words and nothing scrolls sideways.
 *
 * DEPENDENCIES: SegmentedControl, driftTableRows.
 *
 * USAGE: FindingDrawer, inside the closed "Review the N objects". The SQL comes after it, in CodeBlock.
 */

import { SegmentedControl } from '../ui'
import { driftTableRows } from '../../lib/securityCheckView'

const CHOICES = [
  { id: 'keep', label: 'Keep' },
  { id: 'remove', label: 'Remove' },
] as const

/** Name, kind, table, and Keep or Remove for each live object that is not in the repo. */
export function DriftObjectsTable({
  objects,
  saved = [],
  remove,
  busy = false,
  onToggle,
}: {
  objects: ReadonlyArray<{ target: string }>
  saved?: readonly string[]
  remove: ReadonlySet<string>
  busy?: boolean
  onToggle: (target: string, remove: boolean) => void
}) {
  return (
    <table data-testid="security-drift-objects" className="mt-1 w-full text-left text-sm max-sm:block">
      <thead className="max-sm:hidden">
        <tr className="text-xs text-fg-secondary">
          <th scope="col" className="py-1 pr-3 font-medium">Name</th>
          <th scope="col" className="py-1 pr-3 font-medium">Kind</th>
          <th scope="col" className="py-1 pr-3 font-medium">Table</th>
          <th scope="col" className="py-1 font-medium">Keep or remove</th>
        </tr>
      </thead>
      <tbody className="max-sm:block">
        {driftTableRows(objects).map((o) => (
          <tr key={o.target} data-testid="security-drift-row" className="border-t border-edge-subtle max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-1.5 max-sm:py-2">
            <td className="py-1.5 pr-3 max-sm:basis-full max-sm:p-0">
              <span className="wrap-anywhere" title={o.target}>{o.name}</span>
              {saved.includes(o.target) && (
                <span className="ml-2 text-2xs text-fg-muted" data-testid="security-drift-saved-mark">saved to remove</span>
              )}
            </td>
            <td className="py-1.5 pr-3 whitespace-nowrap text-fg-secondary max-sm:p-0">{o.kind}</td>
            <td className={`py-1.5 pr-3 text-fg-secondary wrap-anywhere max-sm:min-w-0 max-sm:flex-1 max-sm:p-0 ${o.table ? "max-sm:before:content-['on_']" : 'max-sm:invisible'}`}>{o.table ?? 'none'}</td>
            <td className="py-1.5 max-sm:p-0">
              <SegmentedControl
                size="sm"
                ariaLabel={`Keep or remove ${o.target}`}
                options={CHOICES}
                value={remove.has(o.target) ? 'remove' : 'keep'}
                disabled={busy}
                onChange={(v) => onToggle(o.target, v === 'remove')}
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
