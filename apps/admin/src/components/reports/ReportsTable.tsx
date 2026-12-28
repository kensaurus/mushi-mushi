/**
 * FILE: apps/admin/src/components/reports/ReportsTable.tsx
 * PURPOSE: The Bugs list: its header, its rows (ReportRowView, stacked ReportRowCard on a phone) and the
 *          pager. Rows arrive as drawn (reportDisplayRows.ts buildListBlocks): reports with one
 *          fingerprint fold behind the first, and All apps is one block per app. Every change goes back
 *          to the page.
 */

import type { ReactNode } from 'react'
import { useAutoAnimate } from '@formkit/auto-animate/react'
import { Btn, Skeleton } from '../ui'
import { ResponsiveTable } from '../ResponsiveTable'
import { AppGroupSection } from '../ui/app-group'
import { REPORT_COUNT_LABELS, reportAppCounts } from '../../lib/reportsByApp'
import { ReportRowView, type ReportRowProps } from './ReportRowView'
import { ReportRowCard } from './ReportRowCard'
import { SortHeader } from './SortHeader'
import { PAGE_SIZE, type ReportRow, type SortDir, type SortField } from './types'
import type { DisplayRow, ListBlock } from './reportDisplayRows'
import { REPORTS_CELL, REPORTS_TABLE_COL, WORDS_WHEN_WIDE } from './reportsTableLayout'

interface Props {
  blocks: ListBlock[]
  total: number
  page: number
  totalPages: number
  sort: SortField
  dir: SortDir
  selected: ReadonlySet<string>
  cursor: number
  /** The bug in the side panel; null on a width with none. */
  currentId: string | null
  allSelected: boolean
  someSelected: boolean
  /** This list mixes states, so sorting by them says something. */
  mixedStates: boolean
  /** The "How it broke" column; off where this list has none to show, and the title takes its room. */
  showBroke: boolean
  onToggleGroup: (groupId: string) => void
  /** Absent for a viewer: a tick is only for changing bugs. */
  onToggleSelectAll?: () => void
  onToggleSelect?: (id: string) => void
  onSetSort: (f: SortField) => void
  onSetCursor: (i: number) => void
  onSetPage: (p: number) => void
  onOpen: (row: ReportRow) => void
  /** Shows the bug in the side panel; absent where there is none. */
  onSelect?: (row: ReportRow, index: number) => void
  onPreview?: (row: ReportRow) => void
  onCopyLink: (row: ReportRow) => void
  /** A row's address, with the list's filters in it. */
  hrefOf?: (row: ReportRow) => string
  /** Absent for a viewer. */
  onDismiss?: (row: ReportRow) => void
  /** What the list leaves out, after its range: hidden tests, the way to Signals. */
  footNote?: ReactNode
}

/** How the rows are ordered, in two words. */
function sortWords(sort: SortField, dir: SortDir): string {
  if (sort === 'severity') return dir === 'desc' ? 'worst first' : 'mildest first'
  if (sort === 'created_at') return dir === 'desc' ? 'newest first' : 'oldest first'
  return `by ${sort}`
}

export function ReportsTable({ blocks, total, page, totalPages, sort, dir, selected, cursor, currentId, allSelected, someSelected, mixedStates, showBroke, onToggleGroup, onToggleSelectAll, onToggleSelect, onSetSort, onSetCursor, onSetPage, onOpen, onSelect, onPreview, onCopyLink, hrefOf, onDismiss, footNote }: Props) {
  const [tbodyParent] = useAutoAnimate({ duration: 220, easing: 'ease-out' })

  const shared = (d: DisplayRow): ReportRowProps => {
    const more = d.groupKey && !d.isVariantOf ? (d.variantCount ?? 1) - 1 : 0
    return {
      row: d.row,
      isSelected: selected.has(d.row.id),
      showBroke,
      isVariant: Boolean(d.isVariantOf),
      similar: more > 0 ? { label: `${d.expanded ? 'Hide' : 'Show'} ${more} similar`, onToggle: () => onToggleGroup(d.groupKey!) } : undefined,
      onToggleSelect: onToggleSelect ? () => onToggleSelect(d.row.id) : undefined,
      onOpen: () => onOpen(d.row),
      onCopyLink: () => onCopyLink(d.row),
      href: hrefOf?.(d.row),
      onDismiss: onDismiss ? () => onDismiss(d.row) : undefined,
      onPreview: onPreview ? () => onPreview(d.row) : undefined,
    }
  }
  const folded = blocks.flatMap((b) => b.rows).reduce((n, d) => n + (d.variantCount && !d.expanded ? d.variantCount - 1 : 0), 0)

  const table = (rows: DisplayRow[], start: number, srOnlyHead: boolean, label: string, animated: boolean) => (
    // The wrapper is the container the columns read (container-query-self-trap).
    <div className="@container hidden sm:block">
      <ResponsiveTable ariaLabel={label}>
        <table className="w-full min-w-120 table-fixed border-separate border-spacing-0 text-sm" aria-label={label}>
          <ReportsTableHead srOnly={srOnlyHead} mixedStates={mixedStates} showBroke={showBroke} sort={sort} dir={dir} onSetSort={onSetSort} select={onToggleSelectAll ? { allSelected, someSelected, onToggle: onToggleSelectAll } : undefined} />
          <tbody ref={animated ? tbodyParent : undefined}>
            {rows.map((d, j) => (
              <ReportRowView
                key={d.row.id}
                {...shared(d)}
                index={start + j}
                isCurrent={currentId === d.row.id}
                isCursor={currentId === null && start + j === cursor}
                onSelect={onSelect ? () => onSelect(d.row, start + j) : undefined}
                onFocus={() => onSetCursor(start + j)}
              />
            ))}
          </tbody>
        </table>
      </ResponsiveTable>
    </div>
  )
  const cards = (rows: DisplayRow[], label: string, testId?: string) => (
    <ul className="divide-y divide-rule-subtle sm:hidden" aria-label={label} data-testid={testId}>
      {rows.map((d) => <ReportRowCard key={d.row.id} {...shared(d)} />)}
    </ul>
  )

  return (
    <div>
      {blocks[0]?.app ? (
        <div data-testid="reports-app-groups">
          {blocks.map((b, k) => {
            const app = b.app!
            const label = `Bug reports in ${app.name}`
            return (
              <AppGroupSection
                key={app.id}
                app={app}
                counts={reportAppCounts(app.items)}
                countLabels={REPORT_COUNT_LABELS}
                summary={`${app.items.length} on this page`}
                to={`/reports?project=${encodeURIComponent(app.id)}`}
                data-testid={`reports-app-group-${app.id}`}
              >
                {cards(b.rows, label)}
                {table(b.rows, b.start, k > 0, label, false)}
              </AppGroupSection>
            )
          })}
        </div>
      ) : (
        <>
          {cards(blocks[0]?.rows ?? [], 'Bug reports', 'reports-card-list')}
          {table(blocks[0]?.rows ?? [], 0, false, 'Bug reports', true)}
        </>
      )}

      <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 border-t border-rule-subtle px-4 py-1 text-2xs text-fg-muted" data-testid="reports-foot">
        <span className="tabular-nums">
          {(page * PAGE_SIZE + 1).toLocaleString('en-US')} to {Math.min((page + 1) * PAGE_SIZE, total).toLocaleString('en-US')} of {total.toLocaleString('en-US')}, {sortWords(sort, dir)}
        </span>
        {folded > 0 ? <span className="tabular-nums" title="Reports of the same bug sit behind one row. Open its menu to show them.">{folded} {folded === 1 ? 'repeat' : 'repeats'} folded</span> : null}
        {footNote}
        {totalPages > 1 ? (
          <span className="ml-auto inline-flex shrink-0 items-center gap-2 whitespace-nowrap" data-testid="reports-pager">
            <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page === 0} onClick={() => onSetPage(page - 1)} title="Previous page ([)">
              Back
            </Btn>
            <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page >= totalPages - 1} onClick={() => onSetPage(page + 1)} title="Next page (])">
              Next
            </Btn>
          </span>
        ) : null}
      </div>
    </div>
  )
}

interface HeadProps {
  srOnly?: boolean
  mixedStates: boolean
  showBroke: boolean
  sort: SortField
  dir: SortDir
  /** Absent on the loading header: names only, nothing to press. */
  onSetSort?: (f: SortField) => void
  select?: { allSelected: boolean; someSelected: boolean; onToggle: () => void }
}

/** The column names. A later app's block keeps them for screen readers only. */
function ReportsTableHead({ srOnly = false, mixedStates, showBroke, sort, dir, onSetSort, select }: HeadProps) {
  const name = 'h-7 py-0! pl-2 text-left text-2xs font-semibold text-fg-secondary'
  const pick = srOnly || !select ? null : (
    <label className="-my-1.5 inline-flex cursor-pointer py-1.5 pr-1.5 align-middle">
      <input
        type="checkbox"
        aria-label={select.allSelected ? 'Deselect all on page' : 'Select all on page'}
        checked={select.allSelected}
        ref={(el) => {
          if (el) el.indeterminate = select.someSelected
        }}
        onChange={select.onToggle}
        className="size-3.5 accent-fg"
      />
    </label>
  )
  const column = (label: string, field: SortField, { align = 'left', pad = 'pl-2', before }: { align?: 'left' | 'right'; pad?: string; before?: ReactNode } = {}) =>
    onSetSort ? (
      <SortHeader label={label} field={field} align={align} current={sort} dir={dir} onSort={onSetSort} before={before} cellPx={`${pad} text-2xs`} className={field === 'severity' ? WORDS_WHEN_WIDE : ''} />
    ) : (
      <th scope="col" className={`${name} ${pad} ${align === 'right' ? 'text-right' : ''}`}>{label}</th>
    )
  return (
    <>
      <colgroup>
        <col className={REPORTS_TABLE_COL.severity} />
        <col className={REPORTS_TABLE_COL.title} />
        {showBroke ? <col className={REPORTS_TABLE_COL.broke} /> : null}
        <col className={REPORTS_TABLE_COL.state} />
        <col className={REPORTS_TABLE_COL.age} />
        <col className={REPORTS_TABLE_COL.more} />
      </colgroup>
      <thead className={srOnly ? 'sr-only' : 'bg-surface-overlay/40'}>
        <tr>
          {column('Severity', 'severity', { pad: 'pl-2.5', before: pick })}
          <th scope="col" className={`${name} pl-3`}>Bug</th>
          {showBroke ? <th scope="col" className={`${name} pl-3 ${REPORTS_TABLE_COL.broke}`}>How it broke</th> : null}
          {mixedStates ? column('Progress', 'status', { pad: 'pl-3' }) : <th scope="col" className={`${name} pl-3`} title="Where each bug is on its way to fixed">Progress</th>}
          {column('Age', 'created_at', { align: 'right' })}
          <th scope="col" className={name}><span className="sr-only">More</span></th>
        </tr>
      </thead>
    </>
  )
}

/** The list while it loads: the same header, and enough rows to fill the screen, so nothing moves when it lands. */
export function ReportsTableSkeleton({ mixedStates, showBroke, sort, dir }: { mixedStates: boolean; showBroke: boolean; sort: SortField; dir: SortDir }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading reports" className="@container overflow-hidden">
      <table className="w-full table-fixed border-separate border-spacing-0 text-sm" aria-hidden="true">
        <ReportsTableHead mixedStates={mixedStates} showBroke={showBroke} sort={sort} dir={dir} />
        <tbody>
          {Array.from({ length: 18 }, (_, i) => (
            <tr key={i} className="h-9.75">
              <td className={`${REPORTS_CELL} p-0!`}><Skeleton className="h-9.5 w-full rounded-none" /></td>
              <td className={`${REPORTS_CELL} pl-3!`}><Skeleton className={`h-3 ${['w-11/12', 'w-3/4', 'w-5/6', 'w-2/3'][i % 4]}`} /></td>
              {showBroke ? <td className={`${REPORTS_CELL} ${REPORTS_TABLE_COL.broke}`}><Skeleton className="h-3 w-28" /></td> : null}
              <td className={`${REPORTS_CELL} pl-3!`}><Skeleton className="h-5 w-14" /></td>
              <td className={REPORTS_CELL}><Skeleton className="ml-auto h-3 w-6" /></td>
              <td className={REPORTS_CELL} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
