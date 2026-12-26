/**
 * FILE: apps/admin/src/components/screens/CauseFilterTabs.tsx
 * PURPOSE: Which problems the list shows, on its heading's own line: all, the serious ones, the ones on
 *          many screens. Each count is the number of rows its list has. Before 2026-12-25 the same counts
 *          were a line of numbers above the list.
 */

import { SegmentedControl } from '../ui'

export type CauseFilter = 'all' | 'serious' | 'many'
export interface CauseCounts { all: number; serious: number; many: number }

export function CauseFilterTabs({ counts, filter, onFilter }: { counts: CauseCounts; filter: CauseFilter; onFilter: (f: CauseFilter) => void }) {
  if (counts.all === 0 && filter === 'all') return null
  return (
    <span className="ml-auto" data-testid="screens-cause-filter">
      <SegmentedControl<CauseFilter>
        ariaLabel="Which problems"
        size="sm"
        value={filter}
        options={[
          { id: 'all', label: 'All' },
          { id: 'serious', label: 'Serious', count: counts.serious },
          { id: 'many', label: 'On many screens', count: counts.many },
        ]}
        onChange={onFilter}
      />
    </span>
  )
}
