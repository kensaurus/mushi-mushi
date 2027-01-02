/**
 * AiScanSection — the "AI and agents" part of /security (ADR 0101).
 *
 * Agent skills and rules, MCP servers and the code that calls a model, checked
 * with fixed rules (no model). One status line; the page's one Scan now runs
 * this scan too when a GitHub repo is connected (otherwise: Connect GitHub, or
 * the CLI). Facts are filed as bugs with Fix it, Fix all (one result that
 * names what could not start and why), Re-scan and "Meant to be this way?";
 * guesses and low
 * findings are listed under "Worth a look" and never filed. A finding closes
 * as "Closed, proven" only when a complete re-scan no longer finds it.
 *
 * Data: GET  /v1/admin/projects/:id/ai-scan
 *       POST /v1/admin/projects/:id/ai-scan/scan        { reportId? } (202, 6/h; Re-scan here, Scan now on the page)
 *       PUT  /v1/admin/projects/:id/ai-scan/settings    (console session only, audited)
 *       GET  /v1/admin/projects/:id/ai-scan/tokens      (when "Token use" is opened)
 *       POST /v1/admin/fixes/dispatch                   { reportId, projectId } (Fix it)
 *       POST /v1/admin/projects/:id/fixes/together      (Fix all: one pull request, ADR 0111)
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Callout, PageColumns, Section } from '../ui'
import { AcceptReasonButton } from './AcceptReasonDialog'
import { Details } from '../ui/Details'
import { usePageData } from '../../lib/usePageData'
import { CommandText } from './CommandText'
import { apiFetchMutate } from '../../lib/supabase'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useToast } from '../../lib/toast'
import { useEntitlements } from '../../lib/useEntitlements'
import { fixTogetherHeadline, fixTogetherNext, fixTogetherRows, startFixTogether, type FixTogetherRow } from '../../lib/fixTogether'
import {
  acceptExample,
  activeAiFindings,
  AI_SEVERITY_LABEL,
  AI_STATE_LABEL,
  aiStatusLine,
  CLI_COMMAND,
  withoutScanCommand,
  acceptedNote,
  closedCoverage,
  coverageLine,
  filedAiKeys,
  fixedByHand,
  kindsCovered,
  kindsToAccept,
  openedAgainLine,
  runChanges,
  stageLine,
  whereLine,
  withAcceptedKey,
  withoutAcceptedKey,
  worthALook,
  type AiFindingView,
  type AiRunFinding,
  type AiScanResponse,
  type TokenReportView,
} from '../../lib/aiScanView'
import { HelpNote } from '../ui/HelpNote'

/**
 * The page passes `data` and `reload` (it fetches once for its one Scan now)
 * and `onScanStarted`, so a Re-scan here refreshes the page until it lands;
 * used alone, the section fetches its own.
 */
/** `primary`: this section holds the page's one primary button (its Fix all, or its one Fix it). */
export function AiScanSection({ projectId, data: given, reload: givenReload, onScanStarted, primary = true }: { projectId: string | null; data?: AiScanResponse | null; reload?: () => void; onScanStarted?: () => void; primary?: boolean }) {
  const path = projectId ? `/v1/admin/projects/${projectId}/ai-scan` : null
  const own = usePageData<AiScanResponse>(given === undefined ? path : null)
  const standalone = given === undefined
  const data = standalone ? own.data : given
  const reload = givenReload ?? own.reload
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  // As the server has it (ai-scan.ts): a viewer reads, and starts, accepts or reopens nothing.
  const { canEditProject } = useEntitlements()
  const [showTokens, setShowTokens] = useState(false)
  const [fixAllResult, setFixAllResult] = useState<{ headline: string; rows: FixTogetherRow[]; next: string | null; failed: boolean } | null>(null)

  if (!projectId || !data) return null

  const scan = async (reportId: string | null) => {
    if (!path) return
    setBusy(reportId ?? 'scan')
    const res = await apiFetchMutate(`${path}/scan`, { method: 'POST', body: JSON.stringify(reportId ? { reportId } : {}) })
    setBusy(null)
    if (res.ok) onScanStarted?.()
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

  // Reopen a finding a person accepted: off the accept list, the report back open, and the next scan files it again.
  const reopen = async (f: AiFindingView) => {
    if (!path || !data.settings) return
    setBusy(f.reportId)
    if (f.key && acceptedNote(data.settings, f.key)) {
      const saved = await apiFetchMutate(`${path}/settings`, { method: 'PUT', body: JSON.stringify({ overrides: withoutAcceptedKey(data.settings, f.key) }) })
      if (!saved.ok) {
        setBusy(null)
        toast.error(saved.error?.message ?? 'Could not reopen it.')
        return
      }
    }
    const res = await apiFetchMutate(`/v1/admin/reports/${encodeURIComponent(f.reportId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'reopened' }) })
    setBusy(null)
    if (res.ok) toast.success('Reopened', 'It is back under To fix.')
    else toast.error(res.error?.message ?? 'Taken off the accept list, but the report could not be reopened. Reopen it on the report.')
    reload()
  }

  const accept = async (f: AiFindingView, reason: string) => {
    if (!path || !data.settings || !f.key) return
    setBusy(f.reportId)
    const kinds = kindsToAccept(data.settings, f)
    const overrides = withAcceptedKey(data.settings, f.key, reason, new Date().toISOString().slice(0, 10), kinds)
    const saved = await apiFetchMutate(`${path}/settings`, { method: 'PUT', body: JSON.stringify({ overrides }) })
    if (!saved.ok) {
      setBusy(null)
      toast.error(saved.error?.message ?? 'Could not accept it.')
      return
    }
    const res = await apiFetchMutate(`/v1/admin/reports/${encodeURIComponent(f.reportId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'dismissed', closed_reason: 'working_as_intended' }) })
    setBusy(null)
    if (res.ok) toast.success('Accepted for this app', kindsCovered(kinds) ?? 'Mushi Mushi lists it here and files no report for it.')
    else toast.error(res.error?.message ?? 'Accepted, but the report could not be dismissed. Dismiss it on the report.')
    reload()
  }

  // "Worth a look" items are not filed. Fix it files this one (it then shows under To fix) and starts the fix.
  const fixListed = async (f: AiRunFinding) => {
    if (!path) return
    setBusy(f.key)
    const filed = await apiFetchMutate<{ reportId: string }>(`${path}/file`, { method: 'POST', body: JSON.stringify({ key: f.key }) })
    if (!filed.ok || !filed.data?.reportId) {
      setBusy(null)
      toast.error(filed.error?.message ?? 'Could not file it.')
      reload()
      return
    }
    const res = await apiFetchMutate('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId: filed.data.reportId, projectId }) })
    setBusy(null)
    if (res.ok) toast.success('Fix started', 'Filed under To fix. A pull request opens on Fixes.')
    else toast.error('Filed under To fix, but the fix could not start', res.error?.message ?? 'Press Fix it on it under To fix.')
    reload()
  }

  // Accepting a listed item files nothing: the key is kept with its reason, audited.
  const acceptListed = async (f: AiRunFinding, reason: string) => {
    if (!path || !data.settings) return
    setBusy(f.key)
    const overrides = withAcceptedKey(data.settings, f.key, reason, new Date().toISOString().slice(0, 10))
    const saved = await apiFetchMutate(`${path}/settings`, { method: 'PUT', body: JSON.stringify({ overrides }) })
    setBusy(null)
    if (saved.ok) toast.success('Accepted for this app', 'Mushi Mushi lists it as accepted and never files it.')
    else toast.error(saved.error?.message ?? 'Could not accept it.')
    reload()
  }

  // Fix all: ONE request (ADR 0111). Findings in the same repo go into one pull request, so
  // three findings in one settings file no longer race as three PRs. The result says which
  // went in, which stayed out and why, and what happens next.
  const fixAll = async (list: AiFindingView[]) => {
    if (!projectId) return
    setBusy('fix-all')
    const titleOf = (id: string) => {
      const f = list.find((x) => x.reportId === id)
      return f ? `${f.title}${f.file ? ` (${f.file})` : ''}` : id.slice(0, 8)
    }
    const res = await startFixTogether(projectId, list.map((f) => f.reportId))
    setBusy(null)
    if (!res.ok) {
      setFixAllResult({ headline: 'Nothing started.', rows: list.map((f) => ({ reportId: f.reportId, title: titleOf(f.reportId), outcome: 'failed', detail: res.message })), next: null, failed: true })
      toast.error('Fix all did not start', res.message)
    } else {
      const rows = fixTogetherRows(res.data, titleOf)
      const headline = fixTogetherHeadline(res.data)
      setFixAllResult({ headline, rows, next: fixTogetherNext(res.data), failed: rows.some((r) => r.outcome !== 'started') })
      if (res.data.groups.length) toast.success(headline, 'Pull requests open on Fixes.')
      else toast.error(headline)
    }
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
  const changes = run ? runChanges(run, findings) : null
  // Listed items a person already filed (any report not closed) show under To fix instead.
  const worth = worthALook(run, filedAiKeys(findings))
  const toApprove = run?.toolsToApprove ?? []
  const fixable = active.filter((f) => (f.state === 'open' || f.state === 'reopened') && !fixedByHand(f))

  const about = (
    <Section title="AI and agents">
      <HelpNote>
        Agent skills and rules, MCP servers and the code that calls a model, checked with fixed rules. No AI decides a finding.
      </HelpNote>
      {/* The page's one status line carries this section's status; repeated here only when the section stands alone. */}
      {standalone && (
        <div className="mt-2">
          <Callout tone={status.tone} label="Status">
            <span data-testid="ai-scan-status">{status.text}</span>
          </Callout>
        </div>
      )}
      {data.available && !data.githubConnected && (
        <p className="mt-2 text-sm text-fg-secondary" data-testid="ai-scan-connect">
          <Link to="/connect" className={`text-sm font-medium ${LINK_ACCENT}`}>Connect GitHub</Link> and Scan now checks your repo too.
        </p>
      )}
      {data.available && (
        // The command, once on the page and out of the status lines (2026-12-05).
        <Details className="mt-2" testId="ai-scan-cli" summary="Scan all of your repo from your own CI">
          <p className="text-fg-secondary">
            Run <code className="rounded bg-surface-raised px-1 text-xs">{CLI_COMMAND}</code> in your repo or CI. It reads every file; Scan now reads up to 300. Only the rule, file and line are sent, never your code.
          </p>
        </Details>
      )}
    </Section>
  )
  // Nothing found and nothing read yet: what the check is comes first.
  const empty = active.length === 0 && toApprove.length === 0 && worth.length === 0 && !run

  return (
    <div data-testid="ai-scan-section">
      <PageColumns
        asideLabel="About this check"
        aside={
          <>
            {empty ? null : about}
            {data.available && (
              <Section title="Token use">
                <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setShowTokens((v) => !v)}>
                  {showTokens ? 'Hide' : 'Show'} where this app's model tokens went
                </Btn>
                {showTokens && <TokenUse projectId={projectId} />}
              </Section>
            )}

            {closed.length > 0 && (
              <Section title="AI and agents: closed">
                <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setShowClosed((v) => !v)}>
                  {showClosed ? 'Hide' : 'Show'} {closed.length} closed
                </Btn>
                {showClosed && (
                  <ul className="mt-2 flex flex-col gap-2">
                    {closed.map((f) => {
                      const note = f.state === 'dismissed' ? acceptedNote(data.settings, f.key) : null
                      const covers = closedCoverage(data.settings, f)
                      return (
                        <li key={f.reportId} className="text-sm" data-testid="ai-scan-closed-row">
                          <Badge tone={AI_STATE_LABEL[f.state].tone}>{AI_STATE_LABEL[f.state].label}</Badge>{' '}
                          <Link to={`/reports/${f.reportId}`} className={LINK_ACCENT}>{f.title}</Link>
                          {f.proof ? <span className="text-fg-secondary"> — {f.proof}</span> : null}
                          {note && (
                            <p className="mt-1 text-fg-secondary" data-testid="ai-scan-accepted-reason">
                              Accepted{note.at ? ` on ${note.at}` : ''}: {note.reason ?? 'no reason given'}
                            </p>
                          )}
                          {covers && <p className="mt-1 text-fg-secondary" data-testid="ai-scan-covers">{covers}</p>}
                          {canEditProject && f.state === 'dismissed' && (
                            <div className="mt-1">
                              <Btn kind="save" glyph="undo" size="sm" variant="ghost" onClick={() => reopen(f)} disabled={busy === f.reportId} aria-busy={busy === f.reportId || undefined}>
                                Reopen
                              </Btn>
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </Section>
            )}
          </>
        }
      >
        {empty ? about : null}
        {active.length > 0 && (
          <Section
            title="To fix"
            action={
              canEditProject && fixable.length > 1 ? (
                <Btn kind="fix" size="sm" variant={primary ? 'primary' : 'ghost'} onClick={() => fixAll(fixable)} loading={busy === 'fix-all'}>
                  Fix all {fixable.length}
                </Btn>
              ) : undefined
            }
          >
            {fixAllResult && (
              <div className="mb-2" data-testid="ai-scan-fix-all-result">
                <Callout tone={fixAllResult.failed ? 'warn' : 'info'} label="Fix all">
                  {fixAllResult.headline}
                  <ul className="mt-1 list-disc pl-5">
                    {fixAllResult.rows.map((r) => (
                      <li key={r.reportId}>
                        {r.outcome === 'started' ? 'Going in' : r.outcome === 'skipped' ? 'Left out' : 'Not started'}: {r.title}. {r.detail}
                      </li>
                    ))}
                  </ul>
                  {fixAllResult.next && <p className="mt-1">{fixAllResult.next}</p>}
                </Callout>
              </div>
            )}
            <ul className="divide-y divide-rule-subtle" data-testid="ai-scan-findings">
              {active.map((f) => (
                <AiFindingRow key={f.reportId} f={f} mayChange={canEditProject} covers={kindsCovered(kindsToAccept(data.settings, f))} quiet={!primary || fixable.length > 1} partialModelCalls={run?.complete?.llm_calls === false} busy={busy === f.reportId} onFix={() => fix(f)} onRetest={() => scan(f.reportId)} onAccept={(reason) => accept(f, reason)} canRetest={Boolean(data.githubConnected)} />
              ))}
            </ul>
          </Section>
        )}

        {toApprove.length > 0 && (
          <Section title="MCP tools waiting for approval">
            {/* Text walls round 3 regression: what needs approval stays on screen, one line plus the tool names as chips. */}
            <HelpNote lead={<>{toApprove.length} tool{toApprove.length === 1 ? '' : 's'} from the latest CLI run need your approval</>} className="text-sm text-fg-secondary" data-testid="ai-scan-tools-to-approve" label="What approval does">
                The latest CLI run listed {toApprove.length} tool{toApprove.length === 1 ? '' : 's'} from this repo's MCP config that no one approved yet. Once approved, a later change to a tool's description or inputs is flagged.
              </HelpNote>
            <div className="mt-1 flex flex-wrap gap-1">
              {toApprove.slice(0, 8).map((t) => (
                <code key={t} className="rounded-sm border border-edge-subtle px-1 font-mono text-2xs text-fg-secondary">{t}</code>
              ))}
              {toApprove.length > 8 ? <span className="text-2xs text-fg-muted">+{toApprove.length - 8}</span> : null}
            </div>
            {canEditProject && (
              <div className="mt-2">
                <Btn kind="save" size="sm" variant="ghost" onClick={approveTools} disabled={busy === 'tools'} aria-busy={busy === 'tools' || undefined}>
                  Approve these tools
                </Btn>
              </div>
            )}
          </Section>
        )}

        {worth.length > 0 && (
          <Section title="Worth a look">
            <p className="text-sm text-fg-secondary">Guesses and small things. They are not filed as bugs.</p>
            <ul className="mt-2 divide-y divide-rule-subtle text-sm" data-testid="ai-scan-worth">
              {worth.slice(0, 30).map((f) => (
                <WorthRow key={f.key} f={f} mayChange={canEditProject} busy={busy === f.key} onFix={() => fixListed(f)} onAccept={(reason) => acceptListed(f, reason)} />
              ))}
            </ul>
          </Section>
        )}

        {run && (
          <Section title="What the last AI and agents scan read">
            {changes && (
              <div className="mb-2 text-sm" data-testid="ai-scan-run-changes">
                <p className="font-medium text-fg">{changes.line}</p>
                {changes.closed.length > 0 && (
                  <ul className="mt-1 flex flex-col gap-1">
                    {changes.closed.map((f) => (
                      <li key={f.reportId}>
                        <Badge tone={AI_STATE_LABEL[f.state].tone}>{AI_STATE_LABEL[f.state].label}</Badge>{' '}
                        <Link to={`/reports/${f.reportId}`} className={LINK_ACCENT}>{f.title}</Link>
                        {whereLine(f) ? <span className="text-xs text-fg-secondary"> {whereLine(f)}</span> : null}
                        {f.proof ? <span className="text-fg-secondary"> — {f.proof}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <p className="text-sm text-fg-secondary" data-testid="ai-scan-coverage">{coverageLine(run)}</p>
            {run.notChecked.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-sm text-fg-secondary" data-testid="ai-scan-not-checked">
                {run.notChecked.map((n) => (
                  <li key={n}>
                    <CommandText text={withoutScanCommand(n)} />
                  </li>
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

      </PageColumns>
    </div>
  )
}

function AiFindingRow({ f, mayChange, covers, quiet, partialModelCalls, busy, onFix, onRetest, onAccept, canRetest }: { f: AiFindingView; mayChange: boolean; covers: string | null; quiet: boolean; partialModelCalls: boolean; busy: boolean; onFix: () => void; onRetest: () => void; onAccept: (reason: string) => void; canRetest: boolean }) {
  const sev = f.severity ? AI_SEVERITY_LABEL[f.severity] ?? null : null
  const where = whereLine(f)
  const again = openedAgainLine(f)
  return (
    <li className="py-3 first:pt-0 last:pb-0" data-testid="ai-scan-finding">
      <Link to={`/reports/${f.reportId}`} className={`text-sm font-medium ${LINK_ACCENT}`}>{f.title}</Link>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
        {sev && <Badge tone={sev.tone}>{sev.label}</Badge>}
        <Badge tone={AI_STATE_LABEL[f.state].tone}>{AI_STATE_LABEL[f.state].label}</Badge>
        {where && <span className="min-w-0 text-fg-secondary wrap-anywhere">{where}</span>}
      </div>
      {again && <p className="mt-1 text-sm font-medium text-fg" data-testid="ai-scan-open-again">{again}</p>}
      {f.why && <p className="mt-1 text-sm text-fg-secondary">{f.why}</p>}
      {f.fix && <p className="mt-1 text-sm text-fg-secondary">Fix: {f.fix}</p>}
      {f.state === 'fixing' && (
        <p className="mt-1 text-sm text-fg-secondary" data-testid="ai-scan-fixing">
          Each step of the fix, and its pull request, is on <Link to="/fixes" className={LINK_ACCENT}>Fixes</Link>. This line changes by itself.
        </p>
      )}
      {f.state === 'merged_rescan_pending' && <p className="mt-1 text-sm text-fg-secondary">The fix merged. Mushi Mushi re-scans your repo now; it closes when the re-scan no longer finds it.</p>}
      {f.state === 'merged_still_open' && <p className="mt-1 text-sm text-fg-secondary">The fix merged, but the last full scan still finds it. Re-scan after it reaches your default branch.</p>}
      {(f.state === 'merged_rescan_pending' || f.state === 'merged_still_open') && f.scanner === 'llm_calls' && partialModelCalls && (
        <p className="mt-1 text-sm text-fg-secondary" data-testid="ai-scan-needs-cli">
          Scan now reads up to 300 source files of a repo this size, so it cannot prove this one closed. Run <code className="rounded bg-surface-raised px-1 text-xs">{CLI_COMMAND}</code> in your CI to close it.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {(f.state === 'open' || f.state === 'reopened') && fixedByHand(f) && (
          <p className="text-sm font-medium text-fg" data-testid="ai-scan-by-hand">
            Fix this one by hand. No agent starts here until a scan no longer finds it.
          </p>
        )}
        {mayChange && (f.state === 'open' || f.state === 'reopened') && !fixedByHand(f) && (
          <Btn kind="fix" size="sm" variant={quiet ? 'ghost' : 'primary'} onClick={onFix} loading={busy}>
            Fix it
          </Btn>
        )}
        {mayChange && (f.state === 'merged_still_open' || f.state === 'merged_rescan_pending') && canRetest && (
          <Btn kind="run" size="sm" variant="ghost" onClick={onRetest} loading={busy}>
            Re-scan
          </Btn>
        )}
        {mayChange && (f.state === 'open' || f.state === 'reopened') && f.key && (
          <AcceptReasonButton busy={busy} placeholder={acceptExample(f.scanner)} covers={covers} onAccept={onAccept} data-testid="ai-scan-accept" />
        )}
      </div>
    </li>
  )
}

/** A "Worth a look" item: not filed; Fix it files it first, or accept it with a reason. */
function WorthRow({ f, mayChange, busy, onFix, onAccept }: { f: AiRunFinding; mayChange: boolean; busy: boolean; onFix: () => void; onAccept: (reason: string) => void }) {
  return (
    <li className="py-3 first:pt-0 last:pb-0" data-testid="ai-scan-worth-row">
      <span className="font-medium text-fg">{f.title}.</span> <span className="text-fg-secondary">{f.message}</span>
      {mayChange && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Btn kind="fix" size="sm" variant="ghost" onClick={onFix} loading={busy}>
            Fix it
          </Btn>
          <AcceptReasonButton busy={busy} placeholder="Read-only and scoped to one project" onAccept={onAccept} data-testid="ai-scan-worth-accept" />
        </div>
      )}
    </li>
  )
}

function TokenUse({ projectId }: { projectId: string }) {
  const { data, error, reload } = usePageData<TokenReportView>(`/v1/admin/projects/${projectId}/ai-scan/tokens`)
  if (error && !data) {
    return (
      <p className="mt-2 text-sm text-fg-secondary" data-testid="ai-scan-tokens-error">
        Token use could not be loaded.{' '}
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => reload()}>
          Try again
        </Btn>
      </p>
    )
  }
  if (!data || !Array.isArray(data.stages)) return <p className="mt-2 text-sm text-fg-secondary">Loading the last 30 days of model calls.</p>
  return (
    <div className="mt-2 text-sm" data-testid="ai-scan-tokens">
      <HelpNote>
        The model calls Mushi Mushi made for this app (diagnosis, fixes, reviews) in the last {data.days} days: {data.calls} calls, ${data.costUsd.toFixed(2)}
        {data.sampled ? ' (the newest 10,000 calls)' : ''}. From Mushi Mushi's own record of each call; no model reads it.
      </HelpNote>
      <HelpNote className="mt-1">These are Mushi Mushi's stages, paid by your AI key. Mushi Mushi tunes them from these numbers; a smaller model replaces one only after it passes that stage's golden set.</HelpNote>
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

