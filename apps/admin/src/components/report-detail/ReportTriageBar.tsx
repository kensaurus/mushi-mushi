/**
 * FILE: apps/admin/src/components/report-detail/ReportTriageBar.tsx
 * PURPOSE: Severity, category, repo, "Not a code bug", sync and Dispatch fix
 *          for one report.
 *
 * ADR 0075 §4 / ADR 0131 (live walk 2026-12-08, finding 2): a bug has one
 * status, the status bar at the top of its page (bug_state). With it on the
 * page (`reasonInHeader`), the raw workflow step is not shown here as a second
 * "Status": it is a manual correction under More actions (WorkflowStepOverride).
 * A server too old to send bug_state still gets the Status select here.
 *
 * ADR 0069 (2026-11-24): the bar is secondary. "Copy fix prompt" in the fix
 * card is the page's one primary action, so Dispatch fix is a small ghost
 * button here, and the page hides it (`showDispatch`) until GitHub is
 * connected; the collapsed "let Mushi Mushi dispatch the fix" card says how
 * to get there. With no code location, "Not a code bug" still leads (BL-061).
 *
 * Review r4 P2-10c (2026-12-15): the Severity and Category selects repeated what the Felt › Broke › Saw
 * strip's derived labels already say. They are a correction now, behind "Correct severity or category",
 * so the bar no longer shows the same two facts a second time.
 */
import { useEffect, useId, useState } from 'react'
import { useInRouterContext } from 'react-router-dom'
import { SelectField, Btn } from '../ui'
import { STATUS_LABELS, SEVERITY_LABELS, CATEGORY_LABELS } from '../../lib/tokens'
import { IconExternalLink } from '../icons'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePageData } from '../../lib/usePageData'
import type { DispatchState } from '../../lib/dispatchFix'
import type { ReportDetail } from './types'
import { featureRequestDispatchBlock, shortRepoName } from '../../lib/dispatchConfirm'
import type { DispatchTargetRepo } from '../../lib/useDispatchTargetRepo'
import { closeReasonsFor, closeNoteField, closeReasonSentryNotice, duplicateOfId } from '../../lib/closeReasons'
import { CloseNoteField } from '../reports/CloseReasonSelect'
import { humanizeFixError } from '../../lib/humanizeFixError'
import { trackAdHoc } from '../../lib/track'
import { NO_CODE_LOCATION_REASON } from '../../lib/reportCodeLocation'
import { closeLabel, runningFixLine } from '../../lib/closeResult'
import { machineGuessReason } from '../../lib/fixOffer'
import type { DispatchGate } from './useConfirmedDispatch'
import { DispatchSetupLine } from './DispatchSetupLine'
import { isSampleReport } from '../../lib/diagnosisViewed'
import { WORKFLOW_STEPS, selectableStatus } from './WorkflowStepOverride'
import { FIX_VIEWER_LINE, type FixGate } from '../../lib/fixGate'
import { Sign } from '../signal/Sign'
import { describeApiError } from '../../lib/humanizeApiError'

const SEV_OPTS = ['critical', 'high', 'medium', 'low']
/** The classifier's categories; setting one here is a person's triage decision. */
const CATEGORY_OPTS = ['bug', 'slow', 'visual', 'confusing', 'other']

interface RoutingIntegration {
  id: string
  integration_type: string
  is_active: boolean
}

interface ReportTriageBarProps {
  report: ReportDetail
  /** Resolves to false when the server refused it. */
  onTriage: (updates: Record<string, string>) => Promise<unknown>
  saving: boolean
  savedAt: number | null
  dispatchState: DispatchState
  /** Opens the page's dispatch confirm (useConfirmedDispatch().request). */
  onRequestDispatch: () => void
  /** The page's dispatch gate (dispatchBlock()); disables the button. With
   *  `setup`, the steps left show under the button as links. */
  dispatchBlock: DispatchGate
  isDispatchBusy: boolean
  /** The project's linked repos and the one the fix goes to. The Repo
   *  select shows only when there is more than one. */
  repoChoice?: DispatchTargetRepo
  /** reportHasCodeLocation(report). When false, "Not a code bug" leads and
   *  Dispatch becomes the secondary "Dispatch anyway" (BL-061). */
  hasCodeLocation?: boolean
  /** bug_state.fix_offered, else offersFix(reportPageFixOffer(report)). When
   *  false (the server says to look first, ADR 0134), Dispatch is "Dispatch
   *  anyway" and the bar says why (review B1, lib/fixOffer.ts). */
  offerFix?: boolean
  /** False until GitHub is connected: Autofix cannot open a PR, so Dispatch
   *  is left out (ADR 0069). A dispatch already under way still shows. */
  showDispatch?: boolean
  /** The page header (BugStateBar) gives the reason and holds the main button: no second reason or primary here. */
  reasonInHeader?: boolean
  /** This report's app role (lib/fixGate): a viewer is told who can start a fix; 'loading' shows neither. */
  fixGate?: FixGate
}

const PROVIDER_LABEL: Record<string, string> = {
  jira: 'Jira',
  linear: 'Linear',
  github: 'GitHub Issues',
  pagerduty: 'PagerDuty',
}

export function ReportTriageBar({
  report,
  onTriage,
  saving,
  savedAt,
  dispatchState,
  onRequestDispatch,
  dispatchBlock,
  isDispatchBusy,
  repoChoice,
  hasCodeLocation = true,
  offerFix = true,
  showDispatch = true,
  reasonInHeader = false,
  fixGate = 'can',
}: ReportTriageBarProps) {
  const inRouter = useInRouterContext()
  const [showSaved, setShowSaved] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [closing, setClosing] = useState(false)
  // r4 P2-10c: the selects only when the person asks to correct them.
  const [editLabels, setEditLabels] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const [closeNote, setCloseNote] = useState('')
  // "Same as which report?": a pasted link or id; the server groups this report under it.
  const [sameAs, setSameAs] = useState('')
  const toast = useToast()
  const { data: integrationsData } = usePageData<{ integrations: RoutingIntegration[]; syncDestinations?: string[] }>(
    '/v1/admin/integrations',
  )
  // Where a sync really goes: the server's list, which includes Linear
  // connected from the console (no project_integrations row). Counting only
  // the rows read "Sync to 0 destinations" and never called the server.
  const destinations =
    integrationsData?.syncDestinations ??
    (integrationsData?.integrations ?? []).filter((r) => r.is_active).map((r) => r.integration_type)

  useEffect(() => {
    if (!savedAt) return
    setShowSaved(true)
    const t = setTimeout(() => setShowSaved(false), 2_000)
    return () => clearTimeout(t)
  }, [savedAt])

  const sameAsId = duplicateOfId(sameAs, report.id)
  // An ungrouped report needs the other one named; a grouped one may leave it empty.
  const duplicateBlocked = closeReason === 'duplicate' && !sameAsId && (!report.report_group_id || Boolean(sameAs.trim()))

  // One gate for every dispatch control on the page (dispatchBlock()).
  const dispatchDisabled = dispatchBlock.blocked
  const dispatchBlockReason = dispatchBlock.reason ?? undefined
  const dispatchSetup = dispatchBlock.blocked ? dispatchBlock.setup ?? null : null
  const dispatchSetupId = useId()
  // A failed dispatch says why in plain words. Only offer "retry" when a
  // retry can help: a report with nothing to fix stops the same way again.
  const failure = dispatchState.status === 'failed' ? humanizeFixError(dispatchState.error) : null
  const retryHelps = !failure || failure.action?.target.kind === 'retry' || failure.known === false
  const dispatchLabel =
    dispatchState.status === 'idle' ? (hasCodeLocation && offerFix ? 'Start a fix' : 'Start a fix anyway') :
    dispatchState.status === 'queueing' ? 'Starting…' :
    dispatchState.status === 'queued' ? 'Queued…' :
    dispatchState.status === 'running' ? 'Agent running…' :
    dispatchState.status === 'completed' ? 'PR ready' :
    // Distinct labels: 'completed_no_pr' means the agent finished without a
    // PR and 'skipped' a policy stop or an agent verdict — both used to
    // render as "Failed — retry", which retried straight into the same wall
    // (2026-08-16 audit P1-4). Only cloud agents set 'completed_no_pr' now,
    // so it is not a GitHub setup gap (2026-10-20).
    dispatchState.status === 'completed_no_pr' ? 'Finished without a PR' :
    dispatchState.status === 'skipped' ? 'Skipped — see reason' :
    retryHelps ? 'Failed — retry' : 'Start a fix again'

  // A dispatch that already started (or ended) belongs on screen whatever the gate says.
  const dispatchVisible = (showDispatch && fixGate === 'can') || dispatchState.status !== 'idle'
  // A viewer: who can, in the button's place (lib/fixGate). Nothing while the role loads.
  const viewerLine = showDispatch && fixGate === 'viewer' && dispatchState.status === 'idle'

  const syncToIntegrations = async () => {
    if (destinations.length === 0) {
      toast.info('No routing destinations active', 'Connect Jira, Linear, GitHub Issues, or PagerDuty in Integrations.')
      return
    }
    setSyncing(true)
    const res = await apiFetch<{ synced: Array<{ externalId: string; url: string; provider: string }> }>(
      `/v1/admin/integrations/sync/${report.id}`,
      { method: 'POST' },
    )
    setSyncing(false)
    if (!res.ok) {
      toast.error('Sync failed', describeApiError(res.error, '').hint)
      return
    }
    const synced = res.data?.synced ?? []
    if (synced.length === 0) {
      toast.error('Sync attempts failed', 'All routing destinations rejected the request. Check Integrations for status and credentials.')
      return
    }
    if (synced.length < destinations.length) {
      toast.push({
        tone: 'warning',
        message: `Synced to ${synced.length} of ${destinations.length} destinations: ${synced.map((s) => PROVIDER_LABEL[s.provider] ?? s.provider).join(', ')}. Some destinations failed \u2014 check Integrations health.`,
      })
      return
    }
    toast.success(
      `Synced to ${synced.length} ${synced.length === 1 ? 'destination' : 'destinations'}`,
      synced.map((s) => PROVIDER_LABEL[s.provider] ?? s.provider).join(', '),
    )
  }

  return (
    // The page puts this row in the Triage panel, over More actions (ADR 0147).
    <div role="group" aria-label="Triage" className="flex flex-wrap items-end gap-3" data-testid="report-triage-bar">
      {/* With the status bar on the page, no second status here (ADR 0075 §4). */}
      {!reasonInHeader && (
      <SelectField
        label="Status"
        value={selectableStatus(report.status)}
        onChange={(e) => {
          const next = e.currentTarget.value
          // Closing asks why first: the reason decides what the reporter is told.
          if (next === 'dismissed' && report.status !== 'dismissed') {
            setCloseReason('')
            setCloseNote('')
            setSameAs('')
            setClosing(true)
            return
          }
          void onTriage({ status: next })
        }}
        disabled={saving}
        className="!w-auto"
      >
        {WORKFLOW_STEPS.map((s) => <option key={s} value={s}>{STATUS_LABELS[s] ?? s}</option>)}
      </SelectField>
      )}

      {closing && (
        <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Close this report">
          <SelectField
            label="Why close it?"
            value={closeReason}
            onChange={(e) => setCloseReason(e.currentTarget.value)}
            disabled={saving}
            className="!w-auto"
          >
            <option value="">No reason</option>
            {closeReasonsFor(isSampleReport(report.custom_metadata)).map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </SelectField>
          {closeReason === 'duplicate' && (
            <div className="w-64 max-w-full space-y-1.5 pt-1.5">
              <label className="block text-xs font-medium text-fg-secondary" htmlFor="close-same-as">
                Same as which report?
              </label>
              <input
                id="close-same-as"
                type="text"
                value={sameAs}
                disabled={saving}
                onChange={(e) => setSameAs(e.currentTarget.value)}
                placeholder="Paste its link or id"
                className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                data-testid="close-same-as"
              />
              <p className="text-xs text-fg-muted" data-testid="close-same-as-help">
                {sameAs.trim() && !sameAsId
                  ? 'That is not a report link or id.'
                  : report.report_group_id
                    ? 'Leave it empty to keep it with its group. Its reporter follows the other report.'
                    : 'Its reporter follows the other report.'}
              </p>
            </div>
          )}
          <div className="w-64 max-w-full">
            <CloseNoteField value={closeNote} onChange={setCloseNote} disabled={saving} />
          </div>
          <Btn kind="send"
            size="sm"
            onClick={async () => {
              const done = await onTriage({
                status: 'dismissed',
                ...(closeReason ? { closed_reason: closeReason } : {}),
                ...(closeReason === 'duplicate' && sameAsId ? { duplicate_of: sameAsId } : {}),
                ...closeNoteField(closeNote),
              })
              // Refused: the form stays with what was typed.
              if (done === false) return
              setClosing(false)
              trackAdHoc('report_closed', {
                report_id: report.id,
                reason: closeReason || 'none',
                // Whether a note went with it; never its words.
                has_note: Boolean(closeNote.trim()),
                sentry_linked: report.sentry_links?.some((l) => !l.resolved_at) ?? false,
              })
            }}
            disabled={saving || duplicateBlocked}
            title={duplicateBlocked ? "Paste the other report's link or id first" : undefined}
            data-testid="triage-close-report"
          >
            {closeLabel('Close report', report.active_run)}
          </Btn>
          <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setClosing(false)} disabled={saving}>
            Cancel
          </Btn>
          {(report.sentry_links?.some((l) => !l.resolved_at) ?? false) && (
            <p className="basis-full text-xs text-fg-muted">{closeReasonSentryNotice(closeReason)}</p>
          )}
          {/* Pentest re-test 2026-12-04: a dismissed report's worker run went on until stopped by hand (ADR 0104). */}
          {runningFixLine(report.active_run) && (
            <p className="basis-full text-xs text-warn-foreground" data-testid="triage-running-fix">{runningFixLine(report.active_run)}</p>
          )}
        </div>
      )}

      {!editLabels ? (
        <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setEditLabels(true)} data-testid="triage-correct-labels">
          Correct severity or category
        </Btn>
      ) : (
      <>
      <SelectField
        label="Severity"
        value={report.severity ?? ''}
        onChange={(e) => onTriage({ severity: e.currentTarget.value })}
        disabled={saving}
        className="!w-auto"
      >
        <option value="">Unset</option>
        {SEV_OPTS.map((s) => <option key={s} value={s}>{SEVERITY_LABELS[s] ?? s}</option>)}
      </SelectField>

      <SelectField
        label="Category"
        value={report.category ?? 'other'}
        onChange={(e) => onTriage({ category: e.currentTarget.value, category_confirmed_at: new Date().toISOString() })}
        disabled={saving}
        className="!w-auto"
      >
        {CATEGORY_OPTS.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c] ?? c}</option>)}
      </SelectField>
      </>
      )}
      {/* A select cannot "confirm" the value it already shows, so a feature
          request the classifier already called a defect gets a button. */}
      {featureRequestDispatchBlock(report) && report.category && report.category !== 'other' && (
        <Btn kind="save"
          size="sm"
          variant="ghost"
          onClick={() => void onTriage({ category: report.category, category_confirmed_at: new Date().toISOString() })}
          disabled={saving}
          title="The reporter filed this as a feature request. Confirming the category lets you start a fix for it like any bug."
        >
          It&apos;s a bug: confirm {CATEGORY_LABELS[report.category] ?? report.category}
        </Btn>
      )}

      {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
      <div className="flex items-center gap-1.5 text-2xs h-[26px]" aria-live="polite">
        {saving && <span className="text-brand">Saving…</span>}
        {!saving && showSaved && <span className="inline-flex items-center gap-1 text-ok"><Sign char="✓" />Saved</span>}
      </div>

      {/* min-w-0 / max-w-full: a long repo name ("kensaurus/solo-boss-cloud-documentation
          (primary)") sized the select past the screen at 390 px (audit 2026-11-21). */}
      <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-end gap-2">
        {destinations.length === 0 ? (
          // "Sync to 0 destinations" was a button that could do nothing (sweep 2026-11-18).
          <Btn kind="open"
            variant="ghost"
            size="sm"
            {...(inRouter ? { to: '/integrations' } : { href: `${import.meta.env.BASE_URL}integrations` })}
            title="Connect Jira, Linear, GitHub Issues or PagerDuty"
            data-testid="triage-connect-destination"
          >
            Connect a destination
          </Btn>
        ) : (
          <Btn kind="send"
            variant="ghost"
            size="sm"
            onClick={syncToIntegrations}
            disabled={syncing}
            loading={syncing}
            title={`Push to: ${destinations.map((t) => PROVIDER_LABEL[t] ?? t).join(', ')}`}
          >
            {syncing ? 'Syncing\u2026' : `Sync to ${destinations.length} ${destinations.length === 1 ? 'destination' : 'destinations'}`}
          </Btn>
        )}
        {repoChoice && repoChoice.repos.length > 1 && (
          <div className="min-w-0 max-w-full">
          <SelectField
            label="Repo"
            value={repoChoice.targetRepoId}
            onChange={(e) => repoChoice.setTargetRepoId(e.currentTarget.value)}
            disabled={isDispatchBusy}
            className="!w-auto max-w-full"
            title="The linked repo the fix PR opens against"
          >
            {!repoChoice.repos.some((r) => r.is_primary) && <option value="">Project default</option>}
            {repoChoice.repos.map((r) => (
              <option key={r.id} value={r.id}>
                {shortRepoName(r.repo_url)}
                {r.id === repoChoice.suggestedRepoId ? ' (matches this build)' : r.is_primary ? ' (primary)' : ''}
              </option>
            ))}
          </SelectField>
          </div>
        )}
        {/* Closing used to hide in the Status select. Many Sentry imports are
            config, an outage or expected noise, so say it in one click; the
            reason picker opens preset to "works as intended", which also
            archives the linked Sentry issue (sentry-resolve-back.ts). */}
        {!closing && report.status !== 'dismissed' && report.status !== 'fixed' && report.status !== 'verified' && (
          <Btn kind="send"
            // With the state bar on top, its button is the page's one main action.
            variant={hasCodeLocation || reasonInHeader ? 'ghost' : 'primary'}
            size={hasCodeLocation || reasonInHeader ? 'sm' : 'md'}
            onClick={() => {
              setCloseReason('working_as_intended')
              setCloseNote('')
              setSameAs('')
              setClosing(true)
            }}
            disabled={saving}
            title="Close it as config, an outage or expected behaviour. Pick the reason next."
          >
            Not a code bug
          </Btn>
        )}
        {viewerLine ? (
          <span className="text-sm text-fg-secondary" data-testid="report-dispatch-viewer">
            {FIX_VIEWER_LINE}
          </span>
        ) : null}
        {dispatchVisible && (
        <div className="flex flex-col items-end gap-1">
          {/* A disabled Btn takes no pointer events, so its own title never
              showed; the wrapper carries the hover text (feedback 2026-11-22). */}
          <span className="inline-flex" title={dispatchDisabled ? dispatchBlockReason : undefined} data-testid="report-dispatch-wrap">
            {/* Secondary: Copy fix prompt is the page's one primary (ADR 0069). */}
            <Btn kind="fix"
              variant="ghost"
              size="sm"
              onClick={onRequestDispatch}
              disabled={dispatchDisabled}
              loading={isDispatchBusy && dispatchState.status !== 'completed' && dispatchState.status !== 'failed'}
              title={dispatchBlockReason}
              aria-describedby={dispatchSetup ? dispatchSetupId : undefined}
            >
              {dispatchLabel}
            </Btn>
          </span>
          {dispatchSetup ? (
            <DispatchSetupLine
              setup={dispatchSetup}
              id={dispatchSetupId}
              className="max-w-xs text-right"
              data-testid="report-dispatch-setup"
            />
          ) : null}
          {dispatchState.status === 'completed' && dispatchState.prUrl && (
            <a
              href={dispatchState.prUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-2xs text-accent hover:text-accent-hover inline-flex items-center gap-1"
            >
              View PR <IconExternalLink />
            </a>
          )}
          {dispatchState.status === 'failed' && dispatchState.error && (
            <span
              className="text-2xs max-w-xs text-right text-danger-foreground"
              title={failure?.raw ?? dispatchState.error}
            >
              {failure ? (
                <>
                  <span className="font-medium">{failure.title}</span> {failure.hint}
                </>
              ) : (
                dispatchState.error
              )}
            </span>
          )}
          {(dispatchState.status === 'skipped' || dispatchState.status === 'completed_no_pr') &&
            dispatchState.error && (
              <span className="text-2xs max-w-xs text-right text-warn-foreground">
                {dispatchState.error}
              </span>
            )}
        </div>
        )}
      </div>
      {/* With the status bar on top, it already says why (BugStateBar's no-code line): once is enough. */}
      {!hasCodeLocation ? (
        reasonInHeader ? null : <p className="basis-full text-right text-xs text-fg-muted">{NO_CODE_LOCATION_REASON}</p>
      ) : !offerFix && !reasonInHeader ? (
        <p className="basis-full text-right text-xs text-fg-muted" data-testid="triage-machine-guess">
          {machineGuessReason()}
        </p>
      ) : null}
    </div>
  )
}
