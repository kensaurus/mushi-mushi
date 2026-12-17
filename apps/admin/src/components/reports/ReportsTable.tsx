/**
 * FILE: apps/admin/src/components/reports/ReportsTable.tsx
 * PURPOSE: Sortable, paginated triage table. Owns the table chrome (header,
 *          pagination footer) and renders each row via ReportRowView.
 *          All mutations bubble back to the page through callbacks.
 *
 *          Group collapse: when `groupBy === 'fingerprint'`, rows sharing a
 *          report_group_id (or one check's headline across apps) collapse
 *          under a single canonical row with a "+N similar" chip + expand
 *          chevron (reportDisplayRows.ts). Singletons render unchanged.
 *          Expand state lives in URL params so the back-button restores it.
 */

import { useMemo } from 'react'
import { useAutoAnimate } from '@formkit/auto-animate/react'
import { Btn, Kbd } from '../ui'
import { ResponsiveTable } from '../ResponsiveTable'
import { ReportRowView } from './ReportRowView'
import { ReportRowCard } from './ReportRowCard'
import { SortHeader } from './SortHeader'
import type { ReportRow, SortDir, SortField } from './types'
import { PAGE_SIZE } from './types'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import { preflightForReportRow } from './allAppsRowActions'
import { buildDisplayRows, type DisplayRow } from './reportDisplayRows'
import { REPORTS_TABLE_COL, REPORTS_STICKY_LEAD, REPORTS_TABLE_MIN_W, TABLE_CELL } from './reportsTableLayout'
import { AppGroupSection } from '../ui/app-group'
import { REPORT_COUNT_LABELS, reportAppCounts, reportAppGroups } from '../../lib/reportsByApp'

interface Props {
  reports: ReportRow[]
  total: number
  page: number
  totalPages: number
  sort: SortField
  dir: SortDir
  selected: Set<string>
  cursor: number
  allSelected: boolean
  someSelected: boolean
  /** Set of report IDs currently being dispatched. Disables their inline
   *  Dispatch button while the queue request is in flight. */
  dispatching: Set<string>
  /** When true, sibling rows sharing a fingerprint collapse under a single
   *  canonical row. */
  groupCollapse: boolean
  /** Set of report_group_id strings whose siblings are currently expanded. */
  expandedGroups: Set<string>
  onToggleGroup: (groupId: string) => void
  onToggleSelectAll: () => void
  onToggleSelect: (id: string) => void
  onSetSort: (f: SortField) => void
  onSetCursor: (i: number) => void
  onSetPage: (p: number) => void
  onOpen: (row: ReportRow) => void
  onCopyLink: (row: ReportRow) => void
  onDismiss: (row: ReportRow) => void
  onDispatchFix: (row: ReportRow) => void
  /** Shared dispatch preflight state. Threaded down to every row's
   *  DispatchFixPreflight popover so prerequisites are visible BEFORE the
   *  user clicks Queue (and we never round-trip the 4-check fetch per row). */
  preflight?: PreflightState
  /**
   * All apps: the preflight was loaded for this app only. Rows from other
   * apps get an explanation instead of that checklist. Null in one-app mode.
   */
  preflightProjectId?: string | null
  /**
   * All apps: one block per app (AppGroupSection), worst app first. The page passes
   * `reports` already in that order (orderReportsByApp) so the keyboard cursor walks
   * the rows as drawn. Fingerprint collapse then works inside each app.
   */
  groupedByApp?: boolean
  /** Drawn inside the page's list surface, under its filter bar (ADR 0081): no border of its own. */
  bare?: boolean
}

export function ReportsTable({
  reports,
  total,
  page,
  totalPages,
  sort,
  dir,
  selected,
  cursor,
  allSelected,
  someSelected,
  dispatching,
  groupCollapse,
  expandedGroups,
  onToggleGroup,
  onToggleSelectAll,
  onToggleSelect,
  onSetSort,
  onSetCursor,
  onSetPage,
  onOpen,
  onCopyLink,
  onDismiss,
  onDispatchFix,
  preflight,
  preflightProjectId = null,
  groupedByApp = false,
  bare = false,
}: Props) {
  const [tbodyParent] = useAutoAnimate({
    duration: 220,
    easing: 'ease-out',
  })

  // Group-collapse: rows of one fingerprint (and a check filed in several
  // apps) collapse behind their first row (reportDisplayRows.ts).
  // All apps: one block per app, each with its own display rows; `start` is the block's first
  // row index in the page-wide order the cursor uses.
  const blocks = useMemo(() => {
    if (!groupedByApp) return null
    let start = 0
    return reportAppGroups(reports).map((app) => {
      const rows = buildDisplayRows(app.items, groupCollapse, expandedGroups)
      const block = { app, rows, start }
      start += rows.length
      return block
    })
  }, [groupedByApp, reports, groupCollapse, expandedGroups])
  const displayRows: DisplayRow[] = useMemo(
    () => (blocks ? blocks.flatMap((b) => b.rows) : buildDisplayRows(reports, groupCollapse, expandedGroups)),
    [blocks, reports, groupCollapse, expandedGroups],
  )

  const visibleGroupCount = useMemo(
    () => displayRows.filter((d) => !d.isVariantOf).length,
    [displayRows],
  )

  const card = (d: DisplayRow) => {
    const rowPreflight = preflightForReportRow(preflight, preflightProjectId, d.row)
    return (
            <ReportRowCard
              key={d.row.id}
              row={d.row}
              isSelected={selected.has(d.row.id)}
              dispatchBusy={dispatching.has(d.row.id)}
              variantCount={d.variantCount}
              appCount={d.appCount}
              groupKey={d.groupKey}
              expanded={d.expanded}
              onToggleSelect={() => onToggleSelect(d.row.id)}
              onOpen={() => onOpen(d.row)}
              onDispatchFix={() => onDispatchFix(d.row)}
              preflight={rowPreflight.preflight}
              dispatchScopeNote={rowPreflight.dispatchScopeNote}
            />
    )
  }
  const row = (d: DisplayRow, i: number) => {
    const rowPreflight = preflightForReportRow(preflight, preflightProjectId, d.row)
    return (
              <ReportRowView
                key={d.row.id}
                row={d.row}
                index={i}
                isSelected={selected.has(d.row.id)}
                isCursor={i === cursor}
                dispatchBusy={dispatching.has(d.row.id)}
                variantCount={d.variantCount}
                appCount={d.appCount}
                groupKey={d.groupKey}
                expanded={d.expanded}
                isVariant={Boolean(d.isVariantOf)}
                onToggleGroup={
                  d.groupKey && d.variantCount && d.variantCount > 1
                    ? () => onToggleGroup(d.groupKey as string)
                    : undefined
                }
                onToggleSelect={() => onToggleSelect(d.row.id)}
                onFocus={() => onSetCursor(i)}
                onOpen={() => onOpen(d.row)}
                onCopyLink={() => onCopyLink(d.row)}
                onDismiss={() => onDismiss(d.row)}
                onDispatchFix={() => onDispatchFix(d.row)}
                preflight={rowPreflight.preflight}
                dispatchScopeNote={rowPreflight.dispatchScopeNote}
              />
    )
  }
  /** The column headers; a later app block keeps them for screen readers only (one visible header row). */
  const head = (srOnly: boolean) => (
          <thead className={srOnly ? 'sr-only' : 'bg-surface-raised text-2xs text-fg-secondary sticky top-0 z-10 font-semibold'}>
            <tr>
              <th scope="col" className={`${REPORTS_TABLE_COL.stripe} p-0`} aria-label="Severity stripe" />
              <th scope="col" className={`${REPORTS_TABLE_COL.checkbox} ${TABLE_CELL.pxLead} py-2 text-left pl-3`}>
                {srOnly ? null : (
                // A 26 px target around the 14 px box, the header's height unchanged (owner's console audit, 2.5.8).
                <label className="-m-1.5 inline-flex cursor-pointer p-1.5">
                <input
                  type="checkbox"
                  aria-label={allSelected ? 'Deselect all on page' : 'Select all on page'}
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someSelected
                  }}
                  onChange={onToggleSelectAll}
                  className="h-3.5 w-3.5 accent-brand"
                />
                </label>
                )}
              </th>
              {/* Summary text isn't a sortable field — the column shows the
                  free-form summary as primary content with component as a
                  secondary label. Use the Component filter chip to slice
                  by component instead. */}
              <th scope="col" className={`${REPORTS_TABLE_COL.summary} ${TABLE_CELL.pxLead} py-2 font-medium text-left text-fg-faint`}>
                Summary
              </th>
              <SortHeader
                label="Status"
                field="status"
                current={sort}
                dir={dir}
                onSort={onSetSort}
                align="center"
                cellPx={TABLE_CELL.pxMeta}
                className={REPORTS_TABLE_COL.status}
              />
              <SortHeader
                label="Severity"
                field="severity"
                current={sort}
                dir={dir}
                onSort={onSetSort}
                align="center"
                cellPx={TABLE_CELL.pxMeta}
                className={REPORTS_TABLE_COL.severity}
              />
              <SortHeader
                label="Action · age"
                fullLabel="the action, and how long ago it came in; sorts by age"
                field="created_at"
                current={sort}
                dir={dir}
                onSort={onSetSort}
                align="right"
                cellPx={TABLE_CELL.pxMeta}
                className={REPORTS_TABLE_COL.action}
              />
            </tr>
          </thead>
  )
  const table = (rows: DisplayRow[], start: number, srOnlyHead: boolean, label: string, animated: boolean) => (
      <ResponsiveTable
        ariaLabel={label}
        stickyLeadColumns={3}
        stickyOffsets={REPORTS_STICKY_LEAD}
      >
        <table
          className={`reports-triage-table w-full ${REPORTS_TABLE_MIN_W} table-fixed border-collapse text-sm`}
          aria-label={label}
        >
          <colgroup>
            <col className={REPORTS_TABLE_COL.stripe} />
            <col className={REPORTS_TABLE_COL.checkbox} />
            <col className={REPORTS_TABLE_COL.summary} />
            <col className={REPORTS_TABLE_COL.status} />
            <col className={REPORTS_TABLE_COL.severity} />
            <col className={REPORTS_TABLE_COL.action} />
          </colgroup>
          {head(srOnlyHead)}
          <tbody ref={animated ? tbodyParent : undefined}>
            {rows.map((d, j) => row(d, start + j))}
          </tbody>
        </table>
      </ResponsiveTable>
  )

  return (
    // Bare: one surface with the page's filter bar as its header and the pager as its footer (ADR 0081).
    <div className={bare ? '' : 'overflow-hidden rounded-card border border-edge-subtle bg-surface-raised'}>
      {blocks ? (
        // All apps: one block per app, worst app first, with its counts and "Open →" (2026-11-19).
        <div className="px-2" data-testid="reports-app-groups">
          {blocks.map((b, k) => (
            <AppGroupSection
              key={b.app.id}
              app={b.app}
              counts={reportAppCounts(b.app.items)}
              countLabels={REPORT_COUNT_LABELS}
              summary={`${b.app.items.length} on this page`}
              to={`/reports?project=${encodeURIComponent(b.app.id)}`}
              data-testid={`reports-app-group-${b.app.id}`}
            >
              <ul className="divide-y divide-edge-subtle sm:hidden" aria-label={`Bug reports in ${b.app.name}`}>
                {b.rows.map(card)}
              </ul>
              <div className="hidden sm:block">{table(b.rows, b.start, k > 0, `Bug reports in ${b.app.name}`, false)}</div>
            </AppGroupSection>
          ))}
        </div>
      ) : (
        <>
          {/* Phone: stacked rows with status and severity inline; the table
              scrolled sideways and hid them (fresh-eyes sweep 2026-11-18). */}
          <ul className="divide-y divide-edge-subtle sm:hidden" aria-label="Bug reports" data-testid="reports-card-list">
            {displayRows.map(card)}
          </ul>
          <div className="hidden sm:block">{table(displayRows, 0, false, 'Bug reports', true)}</div>
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-edge-subtle text-2xs text-fg-muted">
        <span className="min-w-0 text-sm">
          Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total.toLocaleString('en-US')}
          {groupCollapse && visibleGroupCount !== reports.length && (
            <span className="ml-2 text-fg-faint">· grouped into {visibleGroupCount} fingerprint{visibleGroupCount === 1 ? '' : 's'}</span>
          )}
          {/* The hint had a bar of its own above the rows (ADR 0081: one line, here).
              The row's own action is always shown; its More menu (copy link, new tab,
              dismiss) appears on hover or keyboard focus, always on touch (2026-11-22). */}
          <span> · Click a row to open it<span className="hidden sm:inline">. Hover a row or tab to it for More: copy link, new tab, dismiss.</span></span>
        </span>
        {/* The pager stays on one line: "1 / 43" wrapped to three at 390px. */}
        <div className="ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap" data-testid="reports-pager">
          <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page === 0} onClick={() => onSetPage(page - 1)}>
            <Kbd>[</Kbd> Prev
          </Btn>
          <span className="whitespace-nowrap tabular-nums px-2">
            {page + 1} / {totalPages}
          </span>
          <Btn kind="open" glyph="none"
            variant="ghost"
            size="sm"
            disabled={page >= totalPages - 1}
            onClick={() => onSetPage(page + 1)}
          >
            Next <Kbd>]</Kbd>
          </Btn>
        </div>
      </div>
    </div>
  )
}
