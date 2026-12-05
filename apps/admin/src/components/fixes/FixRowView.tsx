/**
 * Compact fix attempt row — scannable like ReportsTable rows. Heavy PDCA
 * chrome lives in FixDetailPanel (progressive disclosure, NN/g #6).
 *
 * Two layouts share the same parts, so they cannot drift:
 * - `FixRowView`, a table row (`sm` and up);
 * - `FixRowCard`, a stacked row for phones. At 390 px the table was 664 px wide in a 348 px
 *   scroll box and an opened row's detail scrolled sideways with it (2026-12-04). The phone row
 *   carries the same state, report lines and one action, and holds its opened detail itself.
 */

import { memo, useCallback, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { RelativeTime, Tooltip, PipelineStrip, Btn } from '../ui'
import { pipelineStatusLabel } from '../../lib/tokens'
import { StatusPill } from '../signal/StatusMark'
import { VitalText } from '../signal/VitalText'
import { ciRunStatus, fixRunStatus } from './fixRunStatus'
import { isGithubUrl } from '../../lib/githubUrl'
import { useRowFlash } from '../../lib/useRowFlash'
import { useStaggeredAppear } from '../../lib/useStaggeredAppear'
import { CursorAgentBadge } from './CursorAgentBadge'
import { ClaudeAgentBadge } from './ClaudeAgentBadge'
import { buildFixPipelineStages, fixStatusStripeClass } from './fixPipelineStages'
import type { FixAttempt } from './types'
import { credentialAdvice, failureHeadline, fixReportLabel, isSuperseded, needsAttention, supersededLabel } from '../../lib/fixReportTruth'
import { IconChevronDown, IconChevronUp } from '../icons'
import { FIXES_TABLE_COL, TABLE_CELL } from './fixesTableLayout'
import { fixRowDomId } from '../../lib/fixDeepLink'
import { plainTitle } from '../../lib/plainTitle'
import { canLinkShippedIn, shippedInPr } from '../../lib/shippedIn'
import { ShippedInLink } from './ShippedInForm'

const AGENT_LABEL: Record<string, string> = {
  cursor_cloud: 'Cursor',
  claude_code_agent: 'Claude',
  // An agent on someone's machine: `mushi work` (local Cursor CLI) or one
  // reporting through MCP's submit_fix_result.
  mcp: 'Local agent',
}

interface ActionLabels {
  openPr?: string
  retry?: string
  expand?: string
  collapse?: string
}

interface Props {
  fix: FixAttempt
  index: number
  isExpanded: boolean
  isInFlight: boolean
  onToggle: () => void
  onRetry: () => void
  compactTable?: boolean
  /** Bulk selection (console QA 92): shown when the page passes a handler. */
  selected?: boolean
  onSelectChange?: (selected: boolean) => void
  /** Locks the checkbox while a bulk action runs against its start-time selection. */
  selectionDisabled?: boolean
  actionLabels?: ActionLabels
}

/** What a row says about its fix, read against the report's current state. */
function useFixRowModel(fix: FixAttempt) {
  // An attempt whose report a later PR fixed is neutral history, the latest
  // stopped attempt shows its real reason inline (A12, glot.it 2026-10-04).
  const superseded = isSuperseded(fix)
  const stopped = needsAttention(fix)
  return {
    ci: ciRunStatus(fix),
    stages: buildFixPipelineStages(fix),
    stripe: fixStatusStripeClass(fix),
    agentShort: AGENT_LABEL[fix.agent] ?? fix.agent,
    superseded,
    stopped,
    headline: stopped || (!superseded && fix.error) ? failureHeadline(fix) : null,
    keyAdvice: stopped ? credentialAdvice(fix) : null,
  }
}

type FixRowModel = ReturnType<typeof useFixRowModel>

/** A row flashes in its new state's tone when the status changes, and rows fade in staggered. */
function useFixRowMotion(fix: FixAttempt, index: number) {
  const flashToneFor = useCallback((s: FixAttempt['status']) => {
    switch (s) {
      case 'completed':
      case 'merged':
        return 'var(--color-ok)'
      case 'failed':
      case 'cancelled':
        return 'var(--color-danger)'
      case 'running':
      case 'dispatched':
      case 'queued':
        return 'var(--color-info)'
      default:
        return 'var(--color-brand)'
    }
  }, [])
  const flash = useRowFlash({ rowKey: fix.id, value: fix.status, toneFor: flashToneFor })
  const stagger = useStaggeredAppear({ stepMs: 18, max: 12 })
  return { flash, style: { ...stagger(index), ...flash.style } }
}

function rowLabels(actionLabels: ActionLabels | undefined) {
  return {
    openPr: actionLabels?.openPr ?? 'PR',
    retry: actionLabels?.retry ?? 'Retry',
    expand: actionLabels?.expand ?? 'Expand fix details',
    collapse: actionLabels?.collapse ?? 'Collapse fix details',
  }
}

/** The checkbox beside the state it selects, and the state itself. */
function FixRowState({
  fix,
  model,
  selected,
  onSelectChange,
  selectionDisabled,
}: {
  fix: FixAttempt
  model: FixRowModel
  selected: boolean
  onSelectChange?: (selected: boolean) => void
  selectionDisabled: boolean
}) {
  return (
    // The checkbox sits beside the state it selects, not on a line of its
    // own above it (2026-11-22 design pass: the row read as misaligned).
    <div className="flex min-w-0 items-center gap-1.5">
      {onSelectChange ? (
        <label
          className="inline-flex shrink-0 items-center cursor-pointer pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="checkbox"
            checked={selected}
            disabled={selectionDisabled}
            onChange={(e) => onSelectChange(e.target.checked)}
            aria-label={`Select the fix for ${fixReportLabel(fix)}`}
            className="h-3.5 w-3.5 rounded-sm border-edge accent-brand"
          />
        </label>
      ) : null}
      {model.superseded ? (
        <StatusPill status="idle" label="Superseded" className="w-fit max-w-full min-w-0 truncate" />
      ) : (
        <StatusPill
          status={fixRunStatus(fix.status)}
          label={pipelineStatusLabel(fix.status)}
          className="w-fit max-w-full min-w-0 truncate"
        />
      )}
    </div>
  )
}

/** The agent's short name. */
function FixRowAgent({ model }: { model: FixRowModel }) {
  return <span className="text-2xs text-fg-faint font-mono truncate">{model.agentShort}</span>
}

/** The report it fixes, then one line: why it stopped, what it did, its screens, where it shipped. */
function FixRowReport({
  fix,
  model,
  isExpanded,
  onToggle,
  wrapTitle,
}: {
  fix: FixAttempt
  model: FixRowModel
  isExpanded: boolean
  onToggle: () => void
  /** Phones: the title wraps to three lines instead of one cut line. */
  wrapTitle: boolean
}) {
  const { superseded, stopped, headline, keyAdvice } = model
  const [detailsOpen, setDetailsOpen] = useState(false)
  return (
    <div className="min-w-0 space-y-0.5">
      <Link
        to={`/reports/${fix.report_id}`}
        onClick={(e) => e.stopPropagation()}
        className={`text-xs text-fg-secondary hover:text-fg font-medium block ${wrapTitle ? 'line-clamp-3 wrap-break-word' : 'truncate'}`}
        title={fix.report_title ?? undefined}
      >
        {fixReportLabel(fix)}
      </Link>
      {superseded ? (
        <p className="text-2xs text-fg-muted truncate" data-testid="fix-row-superseded">
          {supersededLabel(fix)}
        </p>
      ) : headline ? (
        <div className="min-w-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <p
            className={`text-2xs truncate ${stopped ? 'text-danger' : 'text-fg-muted'}`}
            title={headline.title}
            data-testid="fix-row-reason"
          >
            <VitalText text={keyAdvice?.message ?? headline.title} />
          </p>
          <div className="flex flex-wrap items-center gap-x-2">
            {keyAdvice?.to && keyAdvice.linkLabel ? (
              <Link to={keyAdvice.to} className="text-2xs text-accent hover:underline">
                {keyAdvice.linkLabel}
              </Link>
            ) : null}
            {headline.firstLine ? (
              <button
                type="button"
                className="text-2xs text-fg-faint underline underline-offset-2 hover:text-fg-muted"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((o) => !o)}
              >
                {detailsOpen ? 'Hide details' : 'Details'}
              </button>
            ) : null}
          </div>
          {detailsOpen && headline.firstLine ? (
            <p className="mt-0.5 text-2xs font-mono text-fg-faint whitespace-pre-wrap break-all">
              {headline.firstLine}
            </p>
          ) : null}
        </div>
      ) : plainTitle(fix.summary) ? (
        // One plain line: the summary is often an agent's whole message (U15, 2026-12-01).
        <p className="text-2xs text-fg-muted truncate" title={plainTitle(fix.summary, 300)}>
          <VitalText text={plainTitle(fix.summary)} />
        </p>
      ) : null}
      {/* ADR 0112: did this fix make its screens worse? One line, from its own base/head capture. */}
      {fix.screens_line ? (
        <p
          className={`text-2xs truncate ${fix.screens_status === 'fail' ? 'text-danger font-medium' : fix.screens_status === 'needs_person' ? 'text-warn' : 'text-fg-muted'}`}
          title={fix.screens_line}
          data-testid="fix-row-screens"
          data-status={fix.screens_status ?? undefined}
        >
          {fix.screens_line}
        </p>
      ) : null}
      {/* Its PR closed unmerged because the change shipped in another PR (a batch, F1):
          say where once linked, else offer the link whatever the report's status. */}
      {shippedInPr(fix) ? (
        <p className="text-2xs truncate">
          <ShippedInLink fix={fix} testId="fix-row-shipped-in" />
        </p>
      ) : canLinkShippedIn(fix) && !isExpanded ? (
        <p className="text-2xs text-fg-muted" data-testid="fix-row-link-shipped">
          {`PR${fix.pr_number ? ` #${fix.pr_number}` : ''} closed without merging. `}
          <button
            type="button"
            className="text-accent underline underline-offset-2 hover:text-accent-hover"
            onClick={(e) => {
              e.stopPropagation()
              onToggle()
            }}
          >
            Shipped in another PR? Link it
          </button>
        </p>
      ) : null}
    </div>
  )
}

/** The agent's own link and the CI state. */
function FixRowCi({ fix, model }: { fix: FixAttempt; model: FixRowModel }) {
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {fix.agent === 'cursor_cloud' && fix.cursor_agent_id && (
        <CursorAgentBadge agentId={fix.cursor_agent_id} />
      )}
      {fix.agent === 'claude_code_agent' && (
        <ClaudeAgentBadge
          workflowRunUrl={fix.claude_workflow_run_url}
          isRunning={fix.status === 'running' || fix.status === 'queued'}
        />
      )}
      {model.ci ? (
        <StatusPill status={model.ci.status} label={model.ci.label} />
      ) : (
        <span className="text-3xs text-fg-faint">—</span>
      )}
    </div>
  )
}

/** One action per row (ADR 0069), then the open/close chevron. */
function FixRowActions({
  fix,
  model,
  isExpanded,
  isInFlight,
  onToggle,
  onRetry,
  actionLabels,
}: {
  fix: FixAttempt
  model: FixRowModel
  isExpanded: boolean
  isInFlight: boolean
  onToggle: () => void
  onRetry: () => void
  actionLabels?: ActionLabels
}) {
  const labels = rowLabels(actionLabels)
  return (
    <div
      className="flex items-center justify-end gap-1"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {fix.retryable === true && (
        isInFlight ? (
          <Tooltip content="A fix for this report is already in-flight.">
            <span className="text-3xs text-fg-faint px-1">{labels.retry}</span>
          </Tooltip>
        ) : (
          <Btn
            size="sm"
            variant="ghost"
            className="text-warn hover:text-warn/90 !px-1.5 !py-0.5 text-2xs"
            onClick={() => onRetry()}
          >
            {model.keyAdvice?.retryNow ? 'Retry fix' : labels.retry}
          </Btn>
        )
      )}
      {/* One action per row (ADR 0069): Retry when it can help, else the PR.
          The PR link stays in the row's details. */}
      {fix.pr_url && isGithubUrl(fix.pr_url) && !(fix.retryable === true && !isInFlight) && (
        <a
          href={fix.pr_url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-2xs text-accent hover:underline px-1 whitespace-nowrap"
        >
          {fix.pr_number ? `${labels.openPr} #${fix.pr_number}` : labels.openPr}
        </a>
      )}
      <button
        type="button"
        onClick={onToggle}
        className="p-1 rounded text-fg-muted hover:text-fg hover:bg-surface-overlay"
        aria-expanded={isExpanded}
        aria-label={isExpanded ? labels.collapse : labels.expand}
      >
        {isExpanded ? <IconChevronUp className="h-3.5 w-3.5" /> : <IconChevronDown className="h-3.5 w-3.5" />}
      </button>
    </div>
  )
}

function FixRowViewInner({
  fix,
  index,
  isExpanded,
  isInFlight,
  onToggle,
  onRetry,
  compactTable = false,
  selected = false,
  onSelectChange,
  selectionDisabled = false,
  actionLabels,
}: Props) {
  const model = useFixRowModel(fix)
  const { flash, style } = useFixRowMotion(fix, index)

  return (
    <tr
      id={fixRowDomId(fix.id)}
      className={`group border-t border-edge-subtle hover:bg-surface-overlay/50 motion-safe:transition-opacity cursor-pointer motion-safe:animate-mushi-fade-in ${flash.className}`}
      style={style}
      onAnimationEnd={flash.onAnimationEnd}
      onClick={onToggle}
      data-testid={index === 0 ? 'fix-row' : undefined}
      data-tour-id={index === 0 ? 'fix-card' : undefined}
    >
      <td className={`${FIXES_TABLE_COL.stripe} p-0 align-stretch`}>
        {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
        <span className={`block w-1 min-h-[2.75rem] ${model.stripe}`} aria-hidden />
      </td>
      <td className={`${FIXES_TABLE_COL.status} ${TABLE_CELL.pxMeta} py-2 align-middle whitespace-nowrap`}>
        <div className="flex flex-col gap-0.5 min-w-0">
          <FixRowState
            fix={fix}
            model={model}
            selected={selected}
            onSelectChange={onSelectChange}
            selectionDisabled={selectionDisabled}
          />
          <FixRowAgent model={model} />
        </div>
      </td>
      <td className={`${FIXES_TABLE_COL.report} ${TABLE_CELL.pxLead} py-2 align-middle min-w-0 overflow-hidden`}>
        <FixRowReport fix={fix} model={model} isExpanded={isExpanded} onToggle={onToggle} wrapTitle={false} />
      </td>
      {!compactTable ? (
        <td className={`${FIXES_TABLE_COL.pipeline} ${TABLE_CELL.pxMeta} py-2 align-middle whitespace-nowrap`}>
          <PipelineStrip stages={model.stages} compact />
        </td>
      ) : null}
      {!compactTable ? (
        <td className={`${FIXES_TABLE_COL.ci} ${TABLE_CELL.pxMeta} py-2 align-middle hidden md:table-cell`}>
          <FixRowCi fix={fix} model={model} />
        </td>
      ) : null}
      <td className={`${FIXES_TABLE_COL.started} ${TABLE_CELL.pxMeta} py-2 align-middle text-right tabular-nums whitespace-nowrap`}>
        <RelativeTime value={fix.started_at} className="text-2xs text-fg-muted" />
      </td>
      <td className={`${FIXES_TABLE_COL.action} ${TABLE_CELL.pxMeta} py-2 align-middle text-right whitespace-nowrap`}>
        <FixRowActions
          fix={fix}
          model={model}
          isExpanded={isExpanded}
          isInFlight={isInFlight}
          onToggle={onToggle}
          onRetry={onRetry}
          actionLabels={actionLabels}
        />
      </td>
    </tr>
  )
}

export const FixRowView = memo(FixRowViewInner)

/**
 * A fix attempt on a phone: one stacked row with no sideways scroll. Line 1 is the state, the
 * agent, when it started and the row's one action; then the report and its one line; then the
 * steps and CI. The opened detail (`children`) sits inside the row at the screen's width.
 */
function FixRowCardInner({
  fix,
  index,
  isExpanded,
  isInFlight,
  onToggle,
  onRetry,
  compactTable = false,
  selected = false,
  onSelectChange,
  selectionDisabled = false,
  actionLabels,
  children,
}: Props & { children?: ReactNode }) {
  const model = useFixRowModel(fix)
  const { flash, style } = useFixRowMotion(fix, index)

  return (
    <li
      id={fixRowDomId(fix.id)}
      className={`min-w-0 motion-safe:animate-mushi-fade-in ${flash.className}`}
      style={style}
      onAnimationEnd={flash.onAnimationEnd}
      data-testid={index === 0 ? 'fix-row' : undefined}
      data-tour-id={index === 0 ? 'fix-card' : undefined}
    >
      <div className="flex min-w-0 cursor-pointer hover:bg-surface-overlay/50" onClick={onToggle}>
        <span className={`w-1 shrink-0 ${model.stripe}`} aria-hidden />
        <div className="min-w-0 flex-1 space-y-1 py-2 pl-2 pr-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <FixRowState
              fix={fix}
              model={model}
              selected={selected}
              onSelectChange={onSelectChange}
              selectionDisabled={selectionDisabled}
            />
            <span className="flex min-w-0 items-baseline gap-1 text-2xs text-fg-muted" data-testid="fix-row-started-phone">
              <FixRowAgent model={model} />
              <span aria-hidden>·</span>
              <RelativeTime value={fix.started_at} className="text-2xs text-fg-muted whitespace-nowrap" />
            </span>
            <div className="ml-auto shrink-0">
              <FixRowActions
                fix={fix}
                model={model}
                isExpanded={isExpanded}
                isInFlight={isInFlight}
                onToggle={onToggle}
                onRetry={onRetry}
                actionLabels={actionLabels}
              />
            </div>
          </div>
          <FixRowReport fix={fix} model={model} isExpanded={isExpanded} onToggle={onToggle} wrapTitle />
          {!compactTable ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <PipelineStrip stages={model.stages} compact />
              <FixRowCi fix={fix} model={model} />
            </div>
          ) : null}
        </div>
      </div>
      {isExpanded && children ? <div className="min-w-0">{children}</div> : null}
    </li>
  )
}

export const FixRowCard = memo(FixRowCardInner)
