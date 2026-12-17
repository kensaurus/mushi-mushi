/**
 * FILE: apps/admin/src/components/reports/ReportRowView.tsx
 * PURPOSE: Single triage-table row. The redesign turns the row into a
 *          decision surface: a severity stripe on the left for instant scan,
 *          a "+N similar" dedup badge inline with the summary, and a primary
 *          `Triage →` (or `Dispatch fix →` once classified) call-to-action so
 *          users always know the next move per row.
 *
 *          Clicking anywhere outside an interactive control still opens the
 *          report — we just give the next-best action a real button instead
 *          of relying on tiny opacity-on-hover icons that no first-time user
 *          would discover.
 */

import { memo, useCallback } from 'react'
import { Badge, Btn, IntentDot, Tooltip } from '../ui'
import { closedRowAction } from './reportRowAction'
import { reportRowIntent } from '../../lib/actionIntent'
import { variantChip } from './reportDisplayRows'
import { SimilarReportsLink } from './SimilarReportsLink'
import { useRowFlash } from '../../lib/useRowFlash'
import { useStaggeredAppear } from '../../lib/useStaggeredAppear'
import { reportDetailPath, reportPermalink } from '../../lib/reportUrl'
import { useActiveProjectId } from '../ProjectSwitcher'
import { StatusStepper } from './StatusStepper'
import { BreadcrumbPeek } from './BreadcrumbPeek'
import { ReportRowMeta, ReportRowLayerPill, ReportTagChips } from './ReportRowSummaryMeta'
import { DispatchFixPreflight } from './DispatchFixPreflight'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import { ReportRowMoreMenu } from './ReportRowMoreMenu'
import { ReportSourceTag } from './ReportSourceTag'
import { ProvenanceTag } from './ProvenanceTag'
import { mayBeRed } from '../../lib/reportProvenance'
import { reportSourceKind, showsSeverity } from '../../lib/reportSourceKind'
import { isLocalDevUrl, LOCAL_DEV_TOOLTIP } from '../../lib/reportOrigin'
import {
  formatRelative,
  hasUnseenReporterReply,
  rowOffersFix,
  severityStripeClass,
  type ReportRow,
} from './types'
import {
  REPORTS_ACTION_STACK_MAX,
  REPORTS_TABLE_COL,
  TABLE_CELL,
} from './reportsTableLayout'
import {
  BlastRadiusMeter,
  LookFirstChip,
  RecencyHeatLabel,
  TableSeverityCell,
} from './ReportMetricCells'
import { reportHeadline, trackerIdLast } from '../../lib/format'
import { VitalText } from '../signal/VitalText'

interface Props {
  row: ReportRow
  index: number
  isSelected: boolean
  isCursor: boolean
  dispatchBusy?: boolean
  /** When >1, this row is the canonical (newest) of a fingerprint group with
   *  N siblings. Renders the expand chevron + "+N variants" chip. */
  variantCount?: number
  /** Apps the group spans (canonical rows only). */
  appCount?: number
  /** The group's `expand=` key: makes "+N similar" a link that opens the group. */
  groupKey?: string
  /** Whether the canonical row's siblings are currently expanded. */
  expanded?: boolean
  /** True when this row is rendered as a variant under an expanded canonical. */
  isVariant?: boolean
  /** Toggle expand state for this canonical row's group. Undefined for
   *  non-canonical / singleton rows. */
  onToggleGroup?: () => void
  onToggleSelect: () => void
  onFocus: () => void
  onOpen: () => void
  onCopyLink: () => void
  onDismiss: () => void
  onDispatchFix: () => void
  /** Dispatch readiness for the active project, fetched once at the page
   *  level and shared across every row's preflight popover. */
  preflight?: PreflightState
  /** All apps: this row belongs to another app, so the shared checklist
   *  must not be shown. Replaces `dispatch_block` while set. */
  dispatchScopeNote?: string | null
}

function ReportRowViewInner({
  row,
  index,
  isSelected,
  isCursor,
  dispatchBusy = false,
  variantCount,
  appCount = 1,
  groupKey,
  expanded = false,
  isVariant = false,
  onToggleGroup,
  onToggleSelect,
  onFocus,
  onOpen,
  onCopyLink,
  onDismiss,
  onDispatchFix,
  preflight,
  dispatchScopeNote = null,
}: Props) {
  const activeProjectId = useActiveProjectId()
  const stagger = useStaggeredAppear({ stepMs: 18, max: 12 })
  const detailPath = reportDetailPath(row.id, activeProjectId)
  // A plain <a target=_blank> skips the router, so it needs the deploy base
  // path (/mushi-mushi/admin/ in production); detailPath alone 404'd there.
  const newTabHref = reportPermalink(row.id, activeProjectId)
  // Friendly title (non-engineer headline) falls back to technical summary
  // then raw description so old rows still render.
  const displayTitle = row.title ?? row.summary ?? row.description
  const summary = row.summary ?? row.description
  // The technical summary, when it says more than the title: hover text and screen-reader text (ADR 0081).
  const summaryDiffers = Boolean(row.title && summary && row.title !== summary)
  const summaryText = summaryDiffers && typeof summary === 'string' ? trackerIdLast(summary) : null
  const dedupCount = row.dedup_count ?? 1
  // Real blast radius — distinct people who felt this. Falls back to the raw
  // dedup count when the BE is older than the migration so the column
  // is never blank.
  const uniqueUsers = row.unique_users ?? 0
  const blastRadius = uniqueUsers > 0 ? uniqueUsers : dedupCount
  // A machine guess opens with Triage →, not a red Fix (review B1).
  const canDispatch = rowOffersFix(row)
  const closedAction = closedRowAction(row.status)
  const reporterReplied = hasUnseenReporterReply(row)

  // No row background tints: the sticky and trailing cells paint their own
  // background, so a row tint stopped short of the right edge. The severity
  // stripe marks the row; the cursor is an outline; selection is the checkbox.
  const baseRowCls =
    'group border-t border-edge-subtle hover:bg-surface-overlay/60 motion-safe:transition-opacity cursor-pointer relative motion-safe:animate-mushi-fade-in'
  const cursorCls = isCursor ? 'outline outline-1 -outline-offset-1 outline-brand/40' : ''

  // Wave T.2.5 single-shot background wash when a realtime update flips
  // the status — e.g. triager sees the row go `new → classified` in place.
  // Keyed on `status` only: a severity change alone does not flash (it
  // usually lands with a status change, which already does). Tone follows
  // the new status.
  const flashStatusTone = useCallback((s: ReportRow['status']) => {
    switch (s) {
      case 'fixed':
        return 'var(--color-ok)'
      case 'fixing':
      case 'classified':
      case 'queued':
      case 'grouped':
        return 'var(--color-info)'
      case 'dismissed':
        return 'var(--color-fg-muted)'
      default:
        return 'var(--color-brand)'
    }
  }, [])
  const statusFlash = useRowFlash({
    rowKey: row.id,
    value: row.status,
    toneFor: flashStatusTone,
  })

  return (
    <tr
      data-row-index={index}
      data-tour-id={index === 0 ? 'reports-row' : undefined}
      style={{
        ...stagger(index),
        ...statusFlash.style,
      }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, input, a')) return
        onOpen()
      }}
      onMouseEnter={onFocus}
      onAnimationEnd={statusFlash.onAnimationEnd}
      className={`${baseRowCls} ${cursorCls} ${statusFlash.className}`}
    >
      <td className={`${REPORTS_TABLE_COL.stripe} p-0 align-stretch`}>
        {/* Severity stripe — uses a ::before-style absolute fill so it spans
            the full row height regardless of summary line-clamp wrap. */}
        <div
          className={`absolute inset-y-0 left-0 w-1 ${severityStripeClass(mayBeRed(row) ? row.severity : null)}`}
          aria-hidden="true"
        />
      </td>
      <td className={`${REPORTS_TABLE_COL.checkbox} ${TABLE_CELL.pxLead} py-1.5 align-top pl-3`}>
        {/* A 26 px target around the 14 px box, the row's height unchanged (owner's console audit, 2.5.8). */}
        <label className="-m-1.5 inline-flex cursor-pointer p-1.5" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={isSelected}
            onChange={onToggleSelect}
            onClick={(e) => e.stopPropagation()}
            aria-label={isSelected ? 'Deselect report' : 'Select report'}
            className="h-3.5 w-3.5 accent-brand"
          />
        </label>
      </td>
      <td className={`${REPORTS_TABLE_COL.summary} ${TABLE_CELL.pxLead} py-1.5 align-top min-w-0 overflow-hidden ${isVariant ? 'pl-7' : ''}`}>
        {/* One unit per row (Gestalt proximity, 2026-11-27): the title, then the
            summary and meta line (source · app · path) 4px under it, 8px row padding. */}
        <div className="min-w-0 space-y-1">
          <div className="flex items-start gap-1 min-w-0">
            {onToggleGroup && (
              <Tooltip portal content={expanded ? 'Hide variants' : `Show ${(variantCount ?? 1) - 1} more variant${(variantCount ?? 1) - 1 === 1 ? '' : 's'}`}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onToggleGroup()
                  }}
                  aria-expanded={expanded}
                  aria-label={expanded ? 'Collapse variants' : 'Expand variants'}
                  className="shrink-0 mt-0.5 inline-flex items-center justify-center w-4 h-4 rounded-sm text-fg-faint hover:text-fg hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" className={`motion-safe:transition-transform ${expanded ? 'rotate-90' : ''}`}>
                    <path d="M3 2l3 3-3 3" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </Tooltip>
            )}
            {isVariant && (
              <span className="shrink-0 mt-0.5 text-2xs text-fg-faint" aria-hidden="true">↳</span>
            )}
            <BreadcrumbPeek
              breadcrumbs={row.breadcrumbs}
              tags={row.tags}
              sentryRelease={row.sentry_release}
              sentryEnvironment={row.sentry_environment}
            >
              <div className="w-full min-w-0 flex-1 min-w-0">
                {/* Primary display: friendly title (non-engineer headline) */}
                {/* One line, the whole title on hover (ADR 0081, owner 2026-12-02: rows as tight
                    as an issue list). It was two lines after R2 (2026-11-18); opening the row
                    or its preview shows it whole. */}
                <div
                  className="line-clamp-1 break-words text-sm font-medium leading-normal text-fg"
                  title={typeof displayTitle === 'string' ? [displayTitle, summaryText].filter(Boolean).join(' — ') : undefined}
                >
                  {/* Where it came from: a user, Sentry, an alarm, a setup task, a test or a check. */}
                  <ReportSourceTag report={row} className="mr-1.5 align-middle" />
                  <ProvenanceTag report={row} className="mr-1.5 align-middle" />
                  {isLocalDevUrl(row.environment?.url) && (
                    <Tooltip content={LOCAL_DEV_TOOLTIP}>
                      <Badge tone="neutral" className="mr-1.5 align-middle">Local dev</Badge>
                    </Tooltip>
                  )}
                  {typeof displayTitle === 'string' ? <VitalText text={reportHeadline(displayTitle)} /> : displayTitle}
                </div>
              </div>
            </BreadcrumbPeek>
            <div className="shrink-0 flex items-center gap-1 pt-px">
              {/* Only a bug that leads with "look first" shows it (ADR 0134); never a confidence number. */}
              <LookFirstChip bugState={row.bug_state} row={row} />
              {blastRadius > 1 && (
                <BlastRadiusMeter
                  value={blastRadius}
                  tooltip={
                    uniqueUsers > 0
                      ? `${uniqueUsers} distinct user${uniqueUsers === 1 ? '' : 's'} felt this (across ${dedupCount} reports).`
                      : `Felt by ${dedupCount} reports.`
                  }
                />
              )}
              {reporterReplied && (
                <Tooltip portal content="Reporter replied — open thread">
                  <Badge tone="accent" className="shrink-0 cursor-help">reply</Badge>
                </Tooltip>
              )}
              {variantCount && variantCount > 1 && !isVariant && groupKey ? (
                <SimilarReportsLink groupKey={groupKey} variantCount={variantCount} appCount={appCount} expanded={expanded} />
              ) : variantCount && variantCount > 1 && !isVariant && (
                <Tooltip portal content={variantChip(variantCount, appCount).tooltip}>
                  <span className="shrink-0 whitespace-nowrap rounded-sm px-1.5 py-px text-2xs text-fg-muted cursor-help">
                    {variantChip(variantCount, appCount).label}
                  </span>
                </Tooltip>
              )}
              <ReportRowLayerPill row={row} />
            </div>
          </div>
          {/* A row is two lines (ADR 0081, 2026-12-02): the title, then one line of meta and
              tag chips, cut at the cell's edge. The technical summary (when it differs from the
              title) is the title's hover text, read by assistive tech here, and shown whole in
              the row's preview and on the bug page. */}
          {summaryDiffers ? (
            <span className="sr-only" data-testid="report-row-summary">
              {summaryText}
            </span>
          ) : null}
          <div className="flex min-w-0 items-center gap-x-1.5 overflow-hidden">
            <div className="min-w-0 shrink">
              <ReportRowMeta row={row} oneLine />
            </div>
            <ReportTagChips row={row} oneLine className="shrink-0" />
          </div>
        </div>
      </td>
      <td className={`reports-metric-cell ${REPORTS_TABLE_COL.status} ${TABLE_CELL.pxMeta}`}>
        <div className="reports-metric-cell-slot">
          <StatusStepper
            className="w-full min-w-0 max-w-full"
            size="table"
            status={row.status}
            severity={row.severity}
            timestamps={{ new: row.created_at }}
          />
        </div>
      </td>
      <td className={`reports-metric-cell ${REPORTS_TABLE_COL.severity} ${TABLE_CELL.pxMeta}`}>
        <div className="reports-metric-cell-slot">
          {/* A setup task or a test is not a bug: no bug severity. */}
          <TableSeverityCell severity={showsSeverity(reportSourceKind(row)) ? row.severity : null} muted={!mayBeRed(row)} />
        </div>
      </td>
      <td className={`reports-action-cell ${REPORTS_TABLE_COL.action} ${TABLE_CELL.pxMeta}`}>
        <div className={`reports-action-stack ${REPORTS_ACTION_STACK_MAX} ml-auto w-full min-w-0`}>
          <div className="reports-action-top ml-auto w-full min-w-0">
            {/* One "More" menu (copy link, new tab, dismiss): shown on row hover and
                keyboard focus; always on touch, where it is a 44 px target. */}
            <span className="row-kebab-reveal pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto pointer-coarse:pointer-events-auto inline-flex shrink-0 items-center gap-0">
              <ReportRowMoreMenu newTabHref={newTabHref} onCopyLink={onCopyLink} onDismiss={onDismiss} />
            </span>
            {canDispatch ? (
              <span
                className="inline-flex shrink-0 min-w-0"
                data-tour-id={index === 0 ? 'dispatch-fix-button' : undefined}
              >
                <DispatchFixPreflight
                  variant="table"
                  busy={dispatchBusy}
                  severity={row.severity}
                  blastRadius={blastRadius}
                  confidence={row.confidence}
                  onConfirm={onDispatchFix}
                  blockReason={dispatchScopeNote ?? row.dispatch_block ?? null}
                  onOpenDetail={onOpen}
                  preflight={dispatchScopeNote ? undefined : preflight}
                  repoUrl={dispatchScopeNote ? null : preflight?.repoUrl ?? null}
                />
              </span>
            ) : closedAction ? (
              // A fixed or dismissed report has nothing left to triage: a red
              // "Triage →" there read as an alarm on finished work.
              <Btn kind="open"
                to={detailPath}
                variant="ghost"
                leadingIcon={<IntentDot intent={closedAction.intent} />}
                size="sm"
                onClick={(e) => e.stopPropagation()}
                className="shrink-0 truncate"
                data-testid="report-row-closed-action"
              >
                {closedAction.label}
              </Btn>
            ) : (
              // Every row's action is the same quiet button; the dot carries the intent's hue
              // (Triage amber, Fix red; lib/actionIntent.ts) without a filled block per row (ADR 0081).
              <Btn kind="open"
                to={detailPath}
                variant="ghost"
                leadingIcon={<IntentDot intent={reportRowIntent(row.status)} />}
                size="sm"
                onClick={(e) => e.stopPropagation()}
                className="shrink-0 truncate"
                data-testid="report-row-triage-action"
              >
                Triage →
              </Btn>
            )}
          </div>
          <div className="reports-action-age">
            <RecencyHeatLabel
              createdAt={row.created_at}
              label={formatRelative(row.created_at)}
              compact
              wrapperClass="w-full"
            />
          </div>
        </div>
      </td>
    </tr>
  )
}

export const ReportRowView = memo(ReportRowViewInner)
