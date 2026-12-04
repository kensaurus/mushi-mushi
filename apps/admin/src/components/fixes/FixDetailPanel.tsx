/**
 * Expanded fix detail — PDCA flow, receipt, timeline, errors. Shown only when
 * a row is expanded so the attempts list stays scannable.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { isGithubUrl } from '../../lib/githubUrl'
import { FixGitGraph, type FixTimelineEvent } from '../FixGitGraph'
import { PdcaReceipt } from './PdcaReceipt'
import { FixAttemptFlow } from './FixAttemptFlow'
import { CursorArtifactsGallery } from './CursorArtifactsGallery'
import { FixErrorPanel } from './FixErrorPanel'
import { FixGateChecklist } from './FixGateChecklist'
import { CLOUD_FIX_AGENTS } from '../../lib/fixVerification'
import { isSuperseded, supersededLabel } from '../../lib/fixReportTruth'
import { pluralizeWithCount } from '../../lib/format'
import { formatTokens } from '../charts'
import type { FixAttempt } from './types'
import { Btn, Input, RelativeTime } from '../ui'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { describeCiRefresh, describeShippedIn, type CiRefreshResult } from '../../lib/fixRetry'
import * as Sentry from '@sentry/react'

interface InventoryActionSummary {
  actionNodeId: string
  actionLabel: string
  actionDescription?: string | null
  pagePath?: string | null
  storyTitle?: string | null
  expectedOutcome?: Record<string, unknown> | null
  status?: string | null
}

/** Agents whose PRs Mushi checks for automatic merge (ADR 0035). */

interface Props {
  fix: FixAttempt
  timeline: FixTimelineEvent[] | undefined
  /** `base_branch` from the timeline endpoint (project_repos.default_branch). */
  baseBranch?: string | null
  traceUrl: string | null
  onRetry: () => Promise<void>
  onRefreshed?: () => void
  isInFlight?: boolean
  inventoryAction?: InventoryActionSummary | null
}

export function FixDetailPanel({
  fix,
  timeline,
  baseBranch,
  traceUrl,
  onRetry,
  onRefreshed,
  isInFlight = false,
  inventoryAction,
}: Props) {
  const toast = useToast()
  const totalTokens = (fix.llm_input_tokens ?? 0) + (fix.llm_output_tokens ?? 0)
  const specWarnings = fix.spec_validation_warnings ?? []

  const [ciRefreshing, setCiRefreshing] = useState(false)
  const handleRefreshCi = async () => {
    if (ciRefreshing) return
    setCiRefreshing(true)
    try {
      // apiFetch returns { ok:false } for HTTP errors instead of throwing, so
      // the result is read here: a failed sync used to look like a success
      // (console QA 88).
      const res = await apiFetch<CiRefreshResult>(`/v1/admin/fixes/${fix.id}/refresh-ci`, { method: 'POST' })
      const outcome = describeCiRefresh(res)
      if (res.ok) {
        toast.success(outcome.title, outcome.description)
      } else {
        toast.error(outcome.title, outcome.description)
        Sentry.captureMessage('fix refresh-ci failed', {
          level: 'warning',
          extra: { fixId: fix.id, code: res.error?.code ?? null },
        })
      }
      onRefreshed?.()
    } catch (err) {
      toast.error("Couldn't read CI from GitHub", 'Check your connection and try again.')
      Sentry.captureMessage('fix refresh-ci failed', {
        level: 'warning',
        extra: { fixId: fix.id, error: err instanceof Error ? err.message : String(err) },
      })
    } finally {
      setCiRefreshing(false)
    }
  }

  return (
    <div className="border-t border-edge bg-surface-overlay/30 px-3 py-3 space-y-3">
      <FixAttemptFlow fix={fix} />
      <PdcaReceipt fix={fix} timeline={timeline} />

      <div className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-fg-muted font-mono">
        {fix.branch && (
          <span title={fix.branch}>
            Branch: {fix.branch.length > 40 ? `${fix.branch.slice(0, 40)}…` : fix.branch}
          </span>
        )}
        {fix.lines_changed != null && <span>{pluralizeWithCount(fix.lines_changed, 'line')}</span>}
        {fix.files_changed && <span>{pluralizeWithCount(fix.files_changed.length, 'file')}</span>}
        {totalTokens > 0 && (
          <span title={`Input: ${fix.llm_input_tokens} · Output: ${fix.llm_output_tokens}`}>
            {formatTokens(totalTokens)} tok
          </span>
        )}
        {traceUrl && (
          <a
            href={traceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent hover:text-accent-hover underline"
          >
            Langfuse trace ↗
          </a>
        )}
        {fix.agent === 'cursor_cloud' && fix.cursor_agent_id && (
          <a
            href={`https://cursor.com/agents/${fix.cursor_agent_id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-foreground hover:text-accent-hover underline"
          >
            Cursor agent ↗
          </a>
        )}
        {fix.pr_url && isGithubUrl(fix.pr_url) && (
          <a
            href={fix.pr_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent hover:text-accent-hover underline"
          >
            {`PR${fix.pr_number ? ` #${fix.pr_number}` : ''} ↗`}
          </a>
        )}
        {fix.pr_url && (
          <button
            type="button"
            onClick={() => void handleRefreshCi()}
            disabled={ciRefreshing}
            className="text-fg-muted hover:text-fg underline disabled:opacity-50 disabled:cursor-wait"
            title="Fetch latest CI / merge state from GitHub"
          >
            {ciRefreshing ? 'Refreshing…' : 'Refresh from GitHub'}
          </button>
        )}
        {fix.check_run_updated_at && (
          <span className="text-fg-faint" title={`CI last synced: ${new Date(fix.check_run_updated_at).toLocaleString()}`}>
            CI synced <RelativeTime value={fix.check_run_updated_at} />
          </span>
        )}
        <Link to={`/reports/${fix.report_id}`} className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
          Source report →
        </Link>
        {fix.report_sentry_url && (
          <a
            href={fix.report_sentry_url}
            target="_blank"
            rel="noreferrer noopener"
            className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity"
            title="Mushi Mushi resolves this Sentry issue when the fix merges."
          >
            Sentry issue ↗
          </a>
        )}
      </div>

      {fix.pr_url && fix.pr_state === 'closed' && !fix.merged_at && <ShippedInForm fixId={fix.id} onLinked={onRefreshed} />}

      {fix.pr_url && CLOUD_FIX_AGENTS.has(fix.agent) && <FixGateChecklist fixId={fix.id} />}

      {timeline ? (
        <div>
          <h4 className="text-2xs text-fg-secondary mb-1 font-semibold">What happened, step by step</h4>
          <FixGitGraph
            events={timeline}
            prUrl={fix.pr_url}
            prNumber={fix.pr_number}
            prState={fix.pr_state}
            branchName={fix.branch}
            baseBranch={baseBranch}
            commitSha={fix.commit_sha}
            agentModel={fix.llm_model ?? fix.agent}
            filesChanged={fix.files_changed}
            linesChanged={fix.lines_changed}
          />
        </div>
      ) : (
        <p className="text-2xs text-fg-faint">Loading timeline…</p>
      )}

      {fix.rationale && (
        <div>
          <h4 className="text-2xs text-fg-secondary mb-0.5 font-semibold">Rationale</h4>
          <p className="text-xs text-fg-secondary whitespace-pre-wrap">{fix.rationale}</p>
        </div>
      )}

      {fix.files_changed && fix.files_changed.length > 0 && (
        <div>
          <h4 className="text-2xs text-fg-secondary mb-0.5 font-semibold">Files changed</h4>
          <ul className="text-2xs font-mono text-fg-muted space-y-0.5 max-h-32 overflow-y-auto">
            {fix.files_changed.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}

      {specWarnings.length > 0 && (
        <div>
          <h4 className="text-2xs text-fg-secondary mb-0.5 font-semibold">Spec validation warnings</h4>
          <ul className="text-2xs text-fg-secondary space-y-1">
            {specWarnings.map((w, i) => (
              <li
                key={`${w.code}-${i}`}
                className="rounded border border-warn/40 bg-warn-muted/20 px-2 py-1"
              >
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-warn-foreground">{w.code}</span>
                  <span>{w.message}</span>
                </div>
                {w.hint && <p className="text-fg-muted mt-0.5">Hint: {w.hint}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {fix.agent === 'cursor_cloud' && fix.cursor_artifacts && fix.cursor_artifacts.length > 0 && (
        <CursorArtifactsGallery artifacts={fix.cursor_artifacts} />
      )}

      {inventoryAction && (
        <div>
          <h4 className="text-2xs text-fg-secondary mb-1 font-semibold">Origin — Inventory action</h4>
          <div className="rounded border border-edge bg-surface-overlay px-2 py-1.5 space-y-0.5 text-2xs">
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="font-mono text-accent">{inventoryAction.actionLabel}</span>
              {inventoryAction.status && (
                <span
                  className={
                    inventoryAction.status === 'verified'
                      ? 'text-ok'
                      : inventoryAction.status === 'regressed'
                        ? 'text-danger'
                        : 'text-fg-muted'
                  }
                >
                  {inventoryAction.status}
                </span>
              )}
            </div>
            {inventoryAction.actionDescription && (
              <p className="text-fg-secondary">{inventoryAction.actionDescription}</p>
            )}
            {inventoryAction.pagePath && (
              <p className="text-fg-muted font-mono">{inventoryAction.pagePath}</p>
            )}
            {inventoryAction.storyTitle && (
              <p className="text-fg-faint">Story: {inventoryAction.storyTitle}</p>
            )}
          </div>
        </div>
      )}

      <FixErrorPanel
        error={fix.error}
        agent={fix.agent}
        category={fix.failure_category}
        onRetry={isInFlight || fix.retryable !== true ? undefined : () => void onRetry()}
        supersededNote={isSuperseded(fix) ? supersededLabel(fix) : null}
      />
    </div>
  )
}

/**
 * A fix PR closed without merging whose change shipped in another PR (folded
 * into a batch by hand, F1): the person names that PR and Mushi checks it is
 * merged and mentions this fix before marking the bug fixed.
 */
function ShippedInForm({ fixId, onLinked }: { fixId: string; onLinked?: () => void }) {
  const toast = useToast()
  const [pr, setPr] = useState('')
  const [busy, setBusy] = useState(false)
  const n = Number(pr.replace(/^#/, '').trim())
  const valid = Number.isSafeInteger(n) && n > 0
  const link = async () => {
    if (!valid || busy) return
    setBusy(true)
    try {
      const res = await apiFetch<CiRefreshResult>(`/v1/admin/fixes/${fixId}/refresh-ci`, { method: 'POST', body: JSON.stringify({ shippedIn: n }) })
      const out = describeShippedIn(n, res)
      if (out.tone === 'success') toast.success(out.title, out.description)
      else toast.error(out.title, out.description)
      if (res.ok && res.data?.shipped?.linked) onLinked?.()
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="flex flex-wrap items-end gap-2 border-t border-rule-subtle pt-2 text-xs"
      data-testid="fix-shipped-in"
      onSubmit={(e) => {
        e.preventDefault()
        void link()
      }}
    >
      <p className="w-full text-fg-secondary">This PR closed without merging. If its change shipped in another PR, such as a batch, link that PR.</p>
      <div className="w-28">
        <Input label="Shipped in PR #" inputMode="numeric" value={pr} onChange={(e) => setPr(e.target.value)} placeholder="1339" />
      </div>
      <Btn size="sm" variant="primary" type="submit" disabled={!valid} loading={busy} data-testid="fix-shipped-in-link">
        Link
      </Btn>
    </form>
  )
}
