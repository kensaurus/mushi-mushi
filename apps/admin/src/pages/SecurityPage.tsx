/**
 * SecurityPage — /security, "Security" (ADR 0095).
 *
 * The security check for Supabase apps: prove it's open, fix it, prove it's
 * closed. One status line and one main action (Scan now). Each finding says
 * what was found, what the live test showed (counts and column names only,
 * never row data), the proposed migration, and its state. A finding closes as
 * "Closed, proven" only when a re-test no longer reproduces it.
 *
 * Never says "secure": nothing found means nothing was found in the checks
 * that ran, and the page lists the checks that did not run.
 *
 * Data: GET  /v1/admin/projects/:id/security-check
 *       POST /v1/admin/projects/:id/security-check/scan       (202, 6/h)
 *       POST /v1/admin/projects/:id/security-check/verify     { reportId }
 *       PUT  /v1/admin/projects/:id/security-check/settings   (console session only, audited)
 *       POST /v1/admin/fixes/dispatch                         { reportId, projectId }
 */

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { Badge, Btn, Callout, EmptyState, Input, Loading, Section, Toggle } from '../components/ui'
import { IconShieldCheck } from '../components/icons'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { LINK_ACCENT } from '../lib/chipTone'
import { useToast } from '../lib/toast'
import { AiScanSection } from '../components/security/AiScanSection'
import { aiStatusLine, scanPlan, worstTone, type AiScanResponse } from '../lib/aiScanView'
import {
  activeFindings,
  CHECK_LABEL,
  evidenceLine,
  findingAction,
  SEVERITY_LABEL,
  STATE_LABEL,
  statusLine,
  type SecFindingView,
  type SecurityCheckResponse,
  withAccepted,
} from '../lib/securityCheckView'

/** While a check runs, the page refreshes itself until the result lands. */
const SCAN_POLL_MS = 4_000
/** After a scan starts, keep refreshing this long even before the run says "running". */
const SCAN_WATCH_MS = 90_000

export function SecurityPage() {
  const projectId = useActiveProjectId()
  const path = projectId ? `/v1/admin/projects/${projectId}/security-check` : null
  const { data, loading, error, reload } = usePageData<SecurityCheckResponse>(path)
  // ADR 0101: the AI and agents scan shares the page's one Scan now.
  const aiPath = projectId ? `/v1/admin/projects/${projectId}/ai-scan` : null
  const ai = usePageData<AiScanResponse>(aiPath)
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  const [watchingSince, setWatchingSince] = useState<number | null>(null)

  // A scan's result lands without a reload: refresh while either check runs,
  // and for a short window after one starts (the first read can come back
  // before the run is marked running). A hidden tab does no work.
  const reloadsRef = useRef({ sec: reload, ai: ai.reload })
  reloadsRef.current = { sec: reload, ai: ai.reload }
  const anyRunning = Boolean(data?.running || ai.data?.running)
  useEffect(() => {
    if (watchingSince == null) return
    const t = setTimeout(() => setWatchingSince(null), SCAN_WATCH_MS)
    return () => clearTimeout(t)
  }, [watchingSince])
  useEffect(() => {
    if (!anyRunning && watchingSince == null) return
    const t = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      reloadsRef.current.sec()
      reloadsRef.current.ai()
    }, SCAN_POLL_MS)
    return () => clearInterval(t)
  }, [anyRunning, watchingSince])
  const watchScan = () => setWatchingSince(Date.now())

  // One Scan now runs every check that can run, and says what it skipped and why.
  const plan = scanPlan(data ?? null, ai.data ?? null)
  // One status for the page: the Supabase check and, when it is set up, the AI and agents scan.
  const aiStatus = ai.data?.available ? aiStatusLine(ai.data) : null
  const scan = async () => {
    if (!path || !aiPath) return
    setBusy('scan')
    const started: string[] = []
    const failed: string[] = []
    if (plan.supabase) {
      const res = await apiFetchMutate(`${path}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) started.push('your Supabase data')
      else failed.push(`Supabase: ${res.error?.message ?? 'the check could not start'}`)
    }
    if (plan.ai) {
      const res = await apiFetchMutate(`${aiPath}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) started.push("your repo's agents, MCP servers and model calls")
      else failed.push(`AI and agents: ${res.error?.message ?? 'the scan could not start'}`)
    }
    setBusy(null)
    if (started.length) watchScan()
    const skipped = plan.skipped.length ? ` Not checked: ${plan.skipped.join(' ')}` : ''
    if (started.length) toast.success(`Checking ${started.join(' and ')}`, `The result appears here in a minute.${skipped}`)
    if (failed.length) toast.error(failed.join(' '))
    reload()
    ai.reload()
  }

  const retest = async (f: SecFindingView) => {
    if (!path) return
    setBusy(f.reportId)
    const res = await apiFetchMutate(`${path}/verify`, { method: 'POST', body: JSON.stringify({ reportId: f.reportId }) })
    setBusy(null)
    if (res.ok) {
      watchScan()
      toast.success('Re-testing now', 'It closes only if the re-test no longer finds it.')
    }
    else toast.error(res.error?.message ?? 'The re-test could not start.')
    reload()
  }

  const fix = async (f: SecFindingView) => {
    if (!projectId) return
    setBusy(f.reportId)
    const res = await apiFetchMutate('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId: f.reportId, projectId }) })
    setBusy(null)
    if (res.ok) toast.success('Fix started', 'A pull request with the migration opens on Fixes.')
    else toast.error(res.error?.message ?? 'The fix could not start.')
    reload()
  }

  // A person accepts one target as meant to be this way: audited in the
  // settings, and the open report is dismissed as "works as intended". It is
  // never shown as "Closed, proven" (ADR 0095 §9).
  const accept = async (f: SecFindingView, reason: string) => {
    if (!path || !projectId || !data?.settings || !f.target) return
    setBusy(f.reportId)
    const overrides = withAccepted(data.settings, `${f.target.kind}:${f.target.name}`, reason, new Date().toISOString().slice(0, 10))
    const saved = await apiFetchMutate(`${path}/settings`, { method: 'PUT', body: JSON.stringify({ overrides }) })
    if (!saved.ok) {
      setBusy(null)
      toast.error(saved.error?.message ?? 'Could not accept it.')
      reload()
      return
    }
    const res = await apiFetchMutate(`/v1/admin/reports/${encodeURIComponent(f.reportId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'dismissed', closed_reason: 'working_as_intended' }) })
    setBusy(null)
    if (res.ok) toast.success('Accepted for this app', 'Mushi lists it on this page and files no report for it.')
    else toast.error(res.error?.message ?? 'Accepted, but the report could not be dismissed. Dismiss it on the report.')
    reload()
  }

  const status = statusLine(data ?? null)
  const findings = data?.findings ?? []
  const active = activeFindings(findings)
  const closed = findings.filter((f) => !active.includes(f))
  const notChecked = data?.lastRun?.summary?.notChecked ?? []
  const accepted = (data?.lastRun?.summary?.findings ?? []).filter((f) => f.accepted)

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-security">
      <PageHeaderBar
        title="Security"
        icon={<IconShieldCheck />}
        purpose="Find what your Supabase data and your AI setup leave open, fix it, and prove it's closed."
        helpTitle="About Security"
        helpWhatIsIt="Mushi reads your connected Supabase project's settings (read-only), then tests them live with your public key: can anyone read a table, list a bucket, or, with two test logins, read another user's rows. Critical means a live test proved it. A fix is a migration in a pull request; the finding closes only when a re-test proves it closed."
        helpHowToUse="Scan now runs every check your connections allow: your Supabase data, and your repo's agent skills, MCP servers and model calls. Fix the open findings from the top. After a fix merges, Mushi re-tests it."
      >
        {plan.supabase || plan.ai ? (
          <Btn size="sm" onClick={scan} disabled={busy === 'scan' || plan.running} aria-busy={busy === 'scan' || undefined}>
            Scan now
          </Btn>
        ) : null}
      </PageHeaderBar>

      {!projectId && <EmptyState title="Pick an app" description="The security check runs on one app at a time. Choose an app in the switcher." />}
      {projectId && loading && !data && <Loading text="Loading the security check" />}
      {projectId && error && !data && <PageLoadError resource="security check" error={error} onRetry={reload} />}

      {data && (
        <Callout tone={worstTone(status.tone, aiStatus?.tone ?? 'neutral')} label="Status">
          <span data-testid="security-status">{aiStatus ? `Supabase data: ${status.text}` : status.text}</span>
          {aiStatus && (
            <span className="block" data-testid="security-status-ai">
              AI and agents: {aiStatus.text}
            </span>
          )}
        </Callout>
      )}

      {data?.available && !data.supabaseConnected && (
        <EmptyState
          title="Connect Supabase first"
          description="Mushi tests only a project you connect with your own access token. That proves the project is yours."
          action={<Link to="/connect" className={`font-medium ${LINK_ACCENT}`}>Connect Supabase</Link>}
        />
      )}

      {active.length > 0 && (
        <Section title="Open findings">
          <ul className="divide-y divide-rule-subtle" data-testid="security-findings">
            {active.map((f) => (
              <FindingRow key={f.reportId} f={f} busy={busy === f.reportId} onFix={() => fix(f)} onRetest={() => retest(f)} onAccept={(reason) => accept(f, reason)} />
            ))}
          </ul>
        </Section>
      )}

      {/* ADR 0101: agent skills, MCP servers and model calls, right under the Supabase findings to fix. */}
      <AiScanSection projectId={projectId} data={ai.data ?? null} reload={ai.reload} onScanStarted={watchScan} />

      {data?.lastRun && (
        <Section title="What this run checked">
          <p className="text-sm text-fg-secondary">
            Checked: {(data.lastRun.summary?.checked ?? []).map((c) => CHECK_LABEL[c] ?? c).join(', ') || 'nothing'}.
          </p>
          {notChecked.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-sm text-fg-secondary" data-testid="security-not-checked">
              {notChecked.map((n) => (
                <li key={n.check}>
                  <span className="font-medium text-fg">Not checked: {CHECK_LABEL[n.check] ?? n.check}.</span> {n.reason}
                </li>
              ))}
            </ul>
          )}
          {accepted.length > 0 && (
            <p className="mt-2 text-sm text-fg-secondary" data-testid="security-accepted">
              Turned off or accepted for this app, so not filed: {accepted.map((a) => (a.accepted?.at ? `${a.title} (since ${a.accepted.at})` : a.title)).join('; ')}.
            </p>
          )}
        </Section>
      )}

      {closed.length > 0 && (
        <Section title="Closed">
          <Btn size="sm" variant="ghost" onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? 'Hide' : 'Show'} {closed.length} closed
          </Btn>
          {showClosed && (
            <ul className="mt-2 flex flex-col gap-2">
              {closed.map((f) => (
                <li key={f.reportId} className="text-sm">
                  <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge>{' '}
                  <Link to={`/reports/${f.reportId}`} className={LINK_ACCENT}>{f.title}</Link>
                  {f.proof ? <span className="text-fg-secondary"> — {f.proof}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {data?.available && data.supabaseConnected && data.settings && projectId && <LiveTestSettings projectId={projectId} settings={data.settings} onSaved={reload} />}

    </div>
  )
}

function FindingRow({ f, busy, onFix, onRetest, onAccept }: { f: SecFindingView; busy: boolean; onFix: () => void; onRetest: () => void; onAccept: (reason: string) => void }) {
  const action = findingAction(f)
  const [reason, setReason] = useState('')
  const sev = f.severity ? SEVERITY_LABEL[f.severity] : null
  return (
    <li className="py-3 first:pt-0 last:pb-0" data-testid="security-finding">
      <div className="flex flex-wrap items-center gap-2">
        {sev && <Badge tone={sev.tone}>{sev.label}</Badge>}
        <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge>
        <Link to={`/reports/${f.reportId}`} className={`font-medium ${LINK_ACCENT}`}>{f.title}</Link>
      </div>
      <p className="mt-1 text-sm text-fg-secondary">{evidenceLine(f)}</p>
      {f.state === 'merged_not_live' && <p className="mt-1 text-sm text-fg-secondary">The fix merged, but your live project still shows it. Apply the migration, then re-test.</p>}
      {f.migration && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-fg-secondary">Proposed migration</summary>
          <pre className="mt-1 overflow-x-auto rounded bg-surface-raised p-2 text-xs">{f.migration}</pre>
        </details>
      )}
      {action && (
        <div className="mt-2">
          <Btn size="sm" variant={action === 'fix' ? 'primary' : 'ghost'} onClick={action === 'fix' ? onFix : onRetest} disabled={busy} aria-busy={busy || undefined}>
            {action === 'fix' ? 'Fix it' : 'Re-test'}
          </Btn>
        </div>
      )}
      {f.state === 'open' && f.target && (
        <details className="mt-2 text-sm" data-testid="security-accept">
          <summary className="cursor-pointer text-fg-secondary">Meant to be this way?</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="A public product catalog" />
            <Btn size="sm" variant="ghost" disabled={busy || !reason.trim()} onClick={() => onAccept(reason.trim())}>
              Accept for this app
            </Btn>
          </div>
        </details>
      )}
    </li>
  )
}

function LiveTestSettings({ projectId, settings, onSaved }: { projectId: string; settings: NonNullable<SecurityCheckResponse['settings']>; onSaved: () => void }) {
  const toast = useToast()
  const [publicKey, setPublicKey] = useState('')
  const [a, setA] = useState({ email: '', password: '' })
  const [b, setB] = useState({ email: '', password: '' })
  const [saving, setSaving] = useState(false)

  const save = async (body: Record<string, unknown>, done: string) => {
    setSaving(true)
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/security-check/settings`, { method: 'PUT', body: JSON.stringify(body) })
    setSaving(false)
    if (res.ok) {
      toast.success(done)
      onSaved()
    } else toast.error(res.error?.message ?? 'Could not save.')
  }

  return (
    <Section title="Live tests">
      <details>
        <summary className="cursor-pointer text-sm text-fg-secondary">
          {settings.liveTests ? 'On' : 'Off'} · public key {settings.publicKeySet ? 'saved' : 'read from Supabase'} · test logins {settings.testLoginsSet ? 'saved' : 'not set'}
          {settings.rulesOff.length > 0 ? ` · ${settings.rulesOff.length} rule${settings.rulesOff.length === 1 ? '' : 's'} turned off` : ''}
        </summary>
        <div className="mt-3 flex flex-col gap-4 text-sm">
          <Toggle
            label="Run live tests on my connected project"
            checked={settings.liveTests}
            disabled={saving}
            onChange={(v) => save({ liveTests: v }, v ? 'Live tests are on.' : 'Live tests are off. Findings can no longer be proven or closed by a live test.')}
          />
          <div className="flex flex-wrap items-end gap-2">
            <Input label="Publishable (anon) key, if Mushi can't read it" value={publicKey} onChange={(e) => setPublicKey(e.target.value)} placeholder="sb_publishable_…" />
            <Btn size="sm" variant="ghost" disabled={saving || !publicKey.trim()} onClick={() => save({ publicKey: publicKey.trim() }, 'Public key saved.').then(() => setPublicKey(''))}>
              Save key
            </Btn>
          </div>
          <div>
            <p className="text-fg-secondary">Two test accounts let Mushi check whether one signed-in user can read another user's rows. Use test accounts, never real ones. Account B needs at least one row of its own. The logins are kept in Vault.</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Input label="Account A email" value={a.email} onChange={(e) => setA({ ...a, email: e.target.value })} autoComplete="off" />
              <Input label="Account A password" type="password" value={a.password} onChange={(e) => setA({ ...a, password: e.target.value })} autoComplete="new-password" />
              <Input label="Account B email" value={b.email} onChange={(e) => setB({ ...b, email: e.target.value })} autoComplete="off" />
              <Input label="Account B password" type="password" value={b.password} onChange={(e) => setB({ ...b, password: e.target.value })} autoComplete="new-password" />
            </div>
            <div className="mt-2 flex gap-2">
              <Btn size="sm" variant="ghost" disabled={saving || !a.email || !a.password || !b.email || !b.password} onClick={() => save({ testLogins: { a, b } }, 'Test logins saved.').then(() => { setA({ email: '', password: '' }); setB({ email: '', password: '' }) })}>
                Save test logins
              </Btn>
              {settings.testLoginsSet && (
                <Btn size="sm" variant="ghost" disabled={saving} onClick={() => save({ testLogins: null }, 'Test logins removed.')}>
                  Remove test logins
                </Btn>
              )}
            </div>
          </div>
          {settings.rulesOff.length > 0 && (
            <p className="text-fg-secondary" data-testid="security-rules-off">
              Turned off for this app: {settings.rulesOff.map((r) => `${r.ruleId}${r.reason ? ` (${r.reason})` : ''}`).join(', ')}. A rule turned off never closes a finding.
            </p>
          )}
        </div>
      </details>
    </Section>
  )
}
