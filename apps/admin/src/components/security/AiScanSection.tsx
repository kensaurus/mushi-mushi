/**
 * AiScanSection — the "AI and agents" part of /security (ADR 0101).
 *
 * Agent skills and rules, MCP servers and the code that calls a model, checked
 * with fixed rules (no model). One status line and one main action (Scan now,
 * when a GitHub repo is connected; otherwise the CLI command). Facts are filed
 * as bugs with Fix it, Re-test and "Meant to be this way?"; guesses and low
 * findings are listed under "Worth a look" and never filed. A finding closes
 * as "Closed, proven" only when a complete re-scan no longer finds it.
 *
 * Data: GET  /v1/admin/projects/:id/ai-scan
 *       POST /v1/admin/projects/:id/ai-scan/scan        { reportId? } (202, 6/h)
 *       PUT  /v1/admin/projects/:id/ai-scan/settings    (console session only, audited)
 *       GET  /v1/admin/projects/:id/ai-scan/tokens      (when "Token use" is opened)
 *       POST /v1/admin/fixes/dispatch                   { reportId, projectId }
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Callout, Input, Section } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { apiFetchMutate } from '../../lib/supabase'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useToast } from '../../lib/toast'
import {
  activeAiFindings,
  AI_SEVERITY_LABEL,
  AI_STATE_LABEL,
  aiStatusLine,
  CLI_COMMAND,
  coverageLine,
  stageLine,
  whereLine,
  withAcceptedKey,
  worthALook,
  type AiFindingView,
  type AiScanResponse,
  type TokenReportView,
} from '../../lib/aiScanView'

export function AiScanSection({ projectId }: { projectId: string | null }) {
  const path = projectId ? `/v1/admin/projects/${projectId}/ai-scan` : null
  const { data, reload } = usePageData<AiScanResponse>(path)
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  const [showTokens, setShowTokens] = useState(false)

  if (!projectId || !data) return null

  const scan = async (reportId: string | null) => {
    if (!path) return
    setBusy(reportId ?? 'scan')
    const res = await apiFetchMutate(`${path}/scan`, { method: 'POST', body: JSON.stringify(reportId ? { reportId } : {}) })
    setBusy(null)
    if (res.ok) toast.success(reportId ? 'Re-scanning now' : 'Scanning now', 'It closes only if a full re-scan no longer finds it.')
    else toast.error(res.error?.message ?? 'The scan could not start.')
    reload()
  }

  const fix = async (f: AiFindingView) => {
    setBusy(f.reportId)
    const res = await apiFetchMutate('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId: f.reportId, projectId }) })
    setBusy(null)
    if (res.ok) toast.success('Fix started', 'A pull request opens on Fixes.')
    else toast.error(res.error?.message ?? 'The fix could not start.')
    reload()
  }

  const accept = async (f: AiFindingView, reason: string) => {
    if (!path || !data.settings || !f.key) return
    setBusy(f.reportId)
    const overrides = withAcceptedKey(data.settings, f.key, reason, new Date().toISOString().slice(0, 10))
    const saved = await apiFetchMutate(`${path}/settings`, { method: 'PUT', body: JSON.stringify({ overrides }) })
    if (!saved.ok) {
      setBusy(null)
      toast.error(saved.error?.message ?? 'Could not accept it.')
      return
    }
    const res = await apiFetchMutate(`/v1/admin/reports/${encodeURIComponent(f.reportId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'dismissed', closed_reason: 'working_as_intended' }) })
    setBusy(null)
    if (res.ok) toast.success('Accepted for this app', 'Mushi lists it here and files no report for it.')
    else toast.error(res.error?.message ?? 'Accepted, but the report could not be dismissed. Dismiss it on the report.')
    reload()
  }

  const approveTools = async () => {
    if (!path) return
    setBusy('tools')
    const res = await apiFetchMutate(`${path}/settings`, { method: 'PUT', body: JSON.stringify({ approveTools: 'latest' }) })
    setBusy(null)
    if (res.ok) toast.success('Tools approved', 'A later change to any of them is flagged.')
    else toast.error(res.error?.message ?? 'Could not approve the tools.')
    reload()
  }

  const status = aiStatusLine(data)
  const findings = data.findings ?? []
  const active = activeAiFindings(findings)
  const closed = findings.filter((f) => !active.includes(f))
  const run = data.lastRun?.summary ?? null
  const worth = worthALook(run)
  const toApprove = run?.toolsToApprove ?? []

  return (
    <div className="flex flex-col gap-4" data-testid="ai-scan-section">
      <Section
        title="AI and agents"
        action={
          data.available && data.githubConnected ? (
            <Btn size="sm" variant="ghost" onClick={() => scan(null)} disabled={busy === 'scan' || data.running} aria-busy={busy === 'scan' || undefined}>
              Scan repo now
            </Btn>
          ) : undefined
        }
      >
        <p className="text-sm text-fg-secondary">
          Agent skills and rules, MCP servers and the code that calls a model, checked with fixed rules. No AI decides a finding.
        </p>
        <div className="mt-2">
          <Callout tone={status.tone} label="Status">
            <span data-testid="ai-scan-status">{status.text}</span>
          </Callout>
        </div>
        {data.available && (
          <p className="mt-2 text-sm text-fg-secondary" data-testid="ai-scan-cli">
            In your repo or CI: <code className="rounded bg-surface-raised px-1 text-xs">{CLI_COMMAND}</code>. Only the rule, file and line are sent, never your code.
          </p>
        )}
      </Section>

      {active.length > 0 && (
        <Section title="To fix">
          <ul className="divide-y divide-rule-subtle" data-testid="ai-scan-findings">
            {active.map((f) => (
              <AiFindingRow key={f.reportId} f={f} busy={busy === f.reportId} onFix={() => fix(f)} onRetest={() => scan(f.reportId)} onAccept={(reason) => accept(f, reason)} canRetest={Boolean(data.githubConnected)} />
            ))}
          </ul>
        </Section>
      )}

      {toApprove.length > 0 && (
        <Section title="MCP tools waiting for approval">
          <p className="text-sm text-fg-secondary">
            The latest CLI run listed {toApprove.length} tool{toApprove.length === 1 ? '' : 's'} from this repo's MCP config that no one approved yet: {toApprove.slice(0, 8).join(', ')}
            {toApprove.length > 8 ? ', …' : ''}. Once approved, a later change to a tool's description or inputs is flagged.
          </p>
          <div className="mt-2">
            <Btn size="sm" variant="ghost" onClick={approveTools} disabled={busy === 'tools'} aria-busy={busy === 'tools' || undefined}>
              Approve these tools
            </Btn>
          </div>
        </Section>
      )}

      {worth.length > 0 && (
        <Section title="Worth a look">
          <p className="text-sm text-fg-secondary">Guesses and small things. They are not filed as bugs.</p>
          <ul className="mt-2 flex flex-col gap-1 text-sm" data-testid="ai-scan-worth">
            {worth.slice(0, 30).map((f) => (
              <li key={f.key}>
                <span className="font-medium text-fg">{f.title}.</span> <span className="text-fg-secondary">{f.message}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {run && (
        <Section title="What the last AI and agents scan read">
          <p className="text-sm text-fg-secondary" data-testid="ai-scan-coverage">{coverageLine(run)}</p>
          {run.notChecked.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-sm text-fg-secondary" data-testid="ai-scan-not-checked">
              {run.notChecked.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          {data.settings && data.settings.rulesOff.length > 0 && (
            <p className="mt-2 text-sm text-fg-secondary">
              Turned off for this app: {data.settings.rulesOff.map((r) => `${r.ruleId}${r.reason ? ` (${r.reason})` : ''}`).join(', ')}. A rule turned off never closes a finding.
            </p>
          )}
        </Section>
      )}

      {data.available && (
        <Section title="Token use">
          <Btn size="sm" variant="ghost" onClick={() => setShowTokens((v) => !v)}>
            {showTokens ? 'Hide' : 'Show'} where this app's model tokens went
          </Btn>
          {showTokens && <TokenUse projectId={projectId} />}
        </Section>
      )}

      {closed.length > 0 && (
        <Section title="AI and agents: closed">
          <Btn size="sm" variant="ghost" onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? 'Hide' : 'Show'} {closed.length} closed
          </Btn>
          {showClosed && (
            <ul className="mt-2 flex flex-col gap-2">
              {closed.map((f) => (
                <li key={f.reportId} className="text-sm">
                  <Badge tone={AI_STATE_LABEL[f.state].tone}>{AI_STATE_LABEL[f.state].label}</Badge>{' '}
                  <Link to={`/reports/${f.reportId}`} className={LINK_ACCENT}>{f.title}</Link>
                  {f.proof ? <span className="text-fg-secondary"> — {f.proof}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
    </div>
  )
}

function AiFindingRow({ f, busy, onFix, onRetest, onAccept, canRetest }: { f: AiFindingView; busy: boolean; onFix: () => void; onRetest: () => void; onAccept: (reason: string) => void; canRetest: boolean }) {
  const [reason, setReason] = useState('')
  const sev = f.severity ? AI_SEVERITY_LABEL[f.severity] ?? null : null
  const where = whereLine(f)
  return (
    <li className="py-3 first:pt-0 last:pb-0" data-testid="ai-scan-finding">
      <div className="flex flex-wrap items-center gap-2">
        {sev && <Badge tone={sev.tone}>{sev.label}</Badge>}
        <Badge tone={AI_STATE_LABEL[f.state].tone}>{AI_STATE_LABEL[f.state].label}</Badge>
        <Link to={`/reports/${f.reportId}`} className={`font-medium ${LINK_ACCENT}`}>{f.title}</Link>
      </div>
      {where && <p className="mt-1 font-mono text-xs text-fg-secondary">{where}</p>}
      {f.why && <p className="mt-1 text-sm text-fg-secondary">{f.why}</p>}
      {f.fix && <p className="mt-1 text-sm text-fg-secondary">Fix: {f.fix}</p>}
      {f.state === 'merged_still_open' && <p className="mt-1 text-sm text-fg-secondary">The fix merged, but the last full scan still finds it. Re-scan after it reaches your default branch.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {(f.state === 'open' || f.state === 'reopened') && (
          <Btn size="sm" onClick={onFix} disabled={busy} aria-busy={busy || undefined}>
            Fix it
          </Btn>
        )}
        {f.state === 'merged_still_open' && canRetest && (
          <Btn size="sm" variant="ghost" onClick={onRetest} disabled={busy} aria-busy={busy || undefined}>
            Re-scan
          </Btn>
        )}
      </div>
      {(f.state === 'open' || f.state === 'reopened') && f.key && (
        <details className="mt-2 text-sm" data-testid="ai-scan-accept">
          <summary className="cursor-pointer text-fg-secondary">Meant to be this way?</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="Our own package, released with this repo" />
            <Btn size="sm" variant="ghost" disabled={busy || !reason.trim()} onClick={() => onAccept(reason.trim())}>
              Accept for this app
            </Btn>
          </div>
        </details>
      )}
    </li>
  )
}

function TokenUse({ projectId }: { projectId: string }) {
  const { data } = usePageData<TokenReportView>(`/v1/admin/projects/${projectId}/ai-scan/tokens`)
  if (!data || !Array.isArray(data.stages)) return <p className="mt-2 text-sm text-fg-secondary">Loading the last 30 days of model calls.</p>
  return (
    <div className="mt-2 text-sm" data-testid="ai-scan-tokens">
      <p className="text-fg-secondary">
        {data.calls} model calls in {data.days} days, ${data.costUsd.toFixed(2)}{data.sampled ? ' (the newest 10,000 calls)' : ''}. From Mushi's own record of each call; no model reads it.
      </p>
      {data.suggestions.length > 0 ? (
        <ul className="mt-2 list-disc pl-5 text-fg-secondary">
          {data.suggestions.map((s) => (
            <li key={`${s.kind}:${s.stage}`}>{s.text}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-fg-secondary">No suggestions from these calls.</p>
      )}
      <ul className="mt-2 flex flex-col gap-1">
        {data.stages.slice(0, 8).map((s) => (
          <li key={s.stage}>
            <span className="font-medium text-fg">{s.stage}</span> <span className="text-fg-secondary">{stageLine(s)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

