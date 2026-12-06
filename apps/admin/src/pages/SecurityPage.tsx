/**
 * SecurityPage — /security, "Security" (ADR 0095, 0101, 0107).
 *
 * One status: "Ready to ship?" (ADR 0107) over the Supabase check, the AI and
 * agents scan, the endpoint probes, the security proof in CI and the quality
 * gate on AI fixes; a row that did not run is "not checked", never a pass.
 *
 * The security check for Supabase apps: prove it's open, fix it, prove it's
 * closed. One status line and one main action (Scan now). Each finding says
 * what was found, what the live test showed (counts and column names only,
 * never row data), the proposed migration, and its state. A finding closes as
 * "Closed, proven" only when a re-test no longer reproduces it.
 *
 * A person can act on many findings at once: tick them, give one reason, and
 * accept them as meant to be this way or set them for later; or "Fix all".
 * Every action ends on a result panel that stays on the page: what started,
 * what was accepted, what failed and why, what was skipped and why, and what
 * the last scan did not check.
 *
 * Never says "secure": nothing found means nothing was found in the checks
 * that ran, and the page lists the checks that did not run.
 *
 * Data: GET  /v1/admin/projects/:id/security-check
 *       POST /v1/admin/projects/:id/security-check/scan       (202, 6/h)
 *       POST /v1/admin/projects/:id/security-check/verify     { reportId }
 *       POST /v1/admin/projects/:id/security-check/decide     { action, reportIds, reason?, until? } (console only, audited)
 *       PUT  /v1/admin/projects/:id/security-check/settings   (console session only, audited)
 *       POST /v1/admin/fixes/dispatch                         { reportId, projectId }
 *       GET  /v1/admin/projects/:id/ai-probes                 (endpoint probes, ADR 0107)
 *       GET  /v1/admin/projects/:id/security-proof            (CI proof lanes, ADR 0074)
 *       GET  /v1/admin/quality/fixes?projectId=, /v1/admin/projects/:id/quality-policy (ADR 0102)
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageLoadError } from '../components/PageLoadError'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Badge, Btn, EmptyState, Input, Loading, Section, SelectField, Toggle } from '../components/ui'
import { IconShieldCheck } from '../components/icons'
import { Details } from '../components/ui/Details'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { fixTogetherHeadline, fixTogetherNext, fixTogetherRows, startFixTogether } from '../lib/fixTogether'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { LINK_ACCENT } from '../lib/chipTone'
import { useToast } from '../lib/toast'
import { humanizeFixError } from '../lib/humanizeFixError'
import { AiScanSection } from '../components/security/AiScanSection'
import { AiProbesSection } from '../components/security/AiProbesSection'
import { ReadyToShipCard } from '../components/security/ReadyToShipCard'
import { activeAiFindings, aiStatusLine, scanPlan, type AiScanResponse } from '../lib/aiScanView'
import type { AiProbesResponse } from '../lib/aiProbesView'
import { readyToShip, type QualityFixRow } from '../lib/readyToShip'
import type { SecurityProofData } from '../lib/releaseShipView'
import {
  activeFindings,
  ADVICE_ONLY_SHORT,
  adviceOnly,
  canBulkPick,
  canDecide,
  CHECK_LABEL,
  dayAfter,
  driftGroups,
  driftObjects,
  sharedDatabaseLine,
  evidenceLine,
  findingAction,
  fixAllPlan,
  laterFindings,
  lastRunStopped,
  liveTestsLine,
  notCheckedGroups,
  RESULT_LABEL,
  resultSentence,
  SEVERITY_LABEL,
  STATE_LABEL,
  statusLine,
  type SecFindingView,
  type SecResultRow,
  type SecDecided,
  withDecisions,
  type SecurityCheckResponse,
} from '../lib/securityCheckView'

/** While a check runs, the page refreshes itself until the result lands. */
const SCAN_POLL_MS = 4_000
/** After a scan starts, keep refreshing this long even before the run says "running". */
const SCAN_WATCH_MS = 90_000

type Decision = 'accept' | 'later' | 'reopen'

interface ActionResult {
  title: string
  rows: SecResultRow[]
  /** What happens next, in one sentence. */
  next: string | null
  /** The status line when the counts would mislead (a combined fix: one pull request, several findings). */
  headline?: string
}

/** "Fix later" choices, in days from today. */
const LATER_DAYS = [
  { days: 30, label: 'in 30 days' },
  { days: 90, label: 'in 90 days' },
  { days: 180, label: 'in 6 months' },
  { days: 365, label: 'in a year' },
] as const

export function SecurityPage() {
  const projectId = useActiveProjectId()
  const path = projectId ? `/v1/admin/projects/${projectId}/security-check` : null
  const { data, loading, error, reload } = usePageData<SecurityCheckResponse>(path)
  // ADR 0101: the AI and agents scan shares the page's one Scan now.
  const aiPath = projectId ? `/v1/admin/projects/${projectId}/ai-scan` : null
  const ai = usePageData<AiScanResponse>(aiPath)
  // ADR 0107: the endpoint probes, and what "Ready to ship?" reads besides.
  const probes = usePageData<AiProbesResponse>(projectId ? `/v1/admin/projects/${projectId}/ai-probes` : null)
  const proof = usePageData<SecurityProofData>(projectId ? `/v1/admin/projects/${projectId}/security-proof` : null)
  const qFixes = usePageData<{ rows: QualityFixRow[] }>(projectId ? `/v1/admin/quality/fixes?projectId=${projectId}` : null)
  const qPolicy = usePageData<{ installed: boolean; freezes: Array<{ message?: string | null }> }>(projectId ? `/v1/admin/projects/${projectId}/quality-policy` : null)
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  const [watchingSince, setWatchingSince] = useState<number | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [result, setResult] = useState<ActionResult | null>(null)
  // Decisions the server confirmed, shown until the reloaded page data arrives.
  const [decided, setDecided] = useState<SecDecided[]>([])
  useEffect(() => setDecided([]), [data])
  const [confirmFixAll, setConfirmFixAll] = useState(false)

  // A scan's result lands without a reload: refresh while either check runs,
  // and for a short window after one starts (the first read can come back
  // before the run is marked running). A hidden tab does no work.
  const reloadsRef = useRef({ sec: reload, ai: ai.reload, probes: probes.reload })
  reloadsRef.current = { sec: reload, ai: ai.reload, probes: probes.reload }
  const anyRunning = Boolean(data?.running || ai.data?.running || probes.data?.running)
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
      reloadsRef.current.probes()
    }, SCAN_POLL_MS)
    return () => clearInterval(t)
  }, [anyRunning, watchingSince])
  const watchScan = () => setWatchingSince(Date.now())

  // One Scan now runs every check that can run, and says what it skipped and why.
  const scanSteps = scanPlan(data ?? null, ai.data ?? null)
  // One status for the page: the Supabase check and, when it is set up, the AI and agents scan.
  const aiStatus = ai.data?.available ? aiStatusLine(ai.data) : null
  const scan = async () => {
    if (!path || !aiPath) return
    setBusy('scan')
    const started: string[] = []
    const failed: string[] = []
    if (scanSteps.supabase) {
      const res = await apiFetchMutate(`${path}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) started.push('your Supabase data')
      else failed.push(`Supabase: ${res.error?.message ?? 'the check could not start'}`)
    }
    if (scanSteps.ai) {
      const res = await apiFetchMutate(`${aiPath}/scan`, { method: 'POST', body: '{}' })
      if (res.ok) started.push("your repo's agents, MCP servers and model calls")
      else failed.push(`AI and agents: ${res.error?.message ?? 'the scan could not start'}`)
    }
    setBusy(null)
    if (started.length) watchScan()
    const skipped = scanSteps.skipped.length ? ` Not checked: ${scanSteps.skipped.join(' ')}` : ''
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

  const dispatchOne = async (f: SecFindingView): Promise<SecResultRow> => {
    const res = await apiFetchMutate('/v1/admin/fixes/dispatch', { method: 'POST', body: JSON.stringify({ reportId: f.reportId, projectId }) })
    return res.ok
      ? { reportId: f.reportId, title: f.title, outcome: 'started', detail: 'A pull request with the migration opens on Fixes.' }
      : { reportId: f.reportId, title: f.title, outcome: 'failed', detail: res.error?.message ?? 'The fix could not start.' }
  }

  const fixNext = 'Each fix opens a pull request on Fixes. After it merges and the migration is applied, Mushi re-tests it and closes it only if the re-test proves it.'

  const fix = async (f: SecFindingView) => {
    if (!projectId || busy !== null) return
    setBusy(f.reportId)
    let row: SecResultRow
    try {
      row = await dispatchOne(f)
    } finally {
      setBusy(null)
    }
    setResult({ title: 'Fix it', rows: [row], next: row.outcome === 'started' ? fixNext : null })
    reload()
  }

  // "Made outside your migrations": save which objects to remove (the rest are written down), then start the fix.
  const chooseAndFix = async (f: SecFindingView, remove: string[], reason: string | null) => {
    if (!path || !projectId || busy !== null) return
    setBusy(f.reportId)
    const rows: SecResultRow[] = []
    try {
      const saved = driftObjects(f.migration).filter((o) => o.remove).map((o) => o.target)
      const same = saved.length === remove.length && remove.every((t) => saved.includes(t))
      if (!same) {
        const res = await apiFetchMutate<{ results: SecResultRow[] }>(`${path}/decide`, { method: 'POST', body: JSON.stringify({ action: 'remove', reportIds: [f.reportId], objects: remove, reason }) })
        if (res.ok) rows.push(...((res.data?.results ?? []) as SecResultRow[]))
        else rows.push({ reportId: f.reportId, title: f.title, outcome: 'failed', detail: `${res.error?.message ?? 'The choice was not saved.'} No fix started.` })
      }
      // A choice that did not save never starts a fix with the old draft.
      if (rows.every((r) => r.outcome === 'chosen')) rows.push(await dispatchOne(f))
    } finally {
      setBusy(null)
    }
    setResult({ title: 'Fix it', rows, next: rows.some((r) => r.outcome === 'started') ? fixNext : null })
    reload()
  }

  // ADR 0111: several findings go into ONE pull request (the fewest, when they do not fit in one).
  // The server checks each one (already being fixed, closed, not fixable) and says why it stayed out.
  const fixTogether = async (fs: readonly SecFindingView[], title: string, alsoSkipped: SecResultRow[] = []) => {
    if (!projectId || busy !== null || fs.length === 0) return
    setBusy('fix-all')
    let rows: SecResultRow[] = []
    let next: string | null = null
    let headline: string | undefined
    try {
      if (fs.length === 1) rows = [await dispatchOne(fs[0]!)]
      else {
        const res = await startFixTogether(projectId, fs.map((f) => f.reportId))
        const titleOf = (id: string) => fs.find((f) => f.reportId === id)?.title ?? id.slice(0, 8)
        if (!res.ok) rows = fs.map((f) => ({ reportId: f.reportId, title: f.title, outcome: 'failed' as const, detail: res.message }))
        else {
          rows = fixTogetherRows(res.data, titleOf)
          next = fixTogetherNext(res.data)
          headline = fixTogetherHeadline({ ...res.data, skipped: [...res.data.skipped, ...alsoSkipped.map((r) => ({ reportId: r.reportId, code: 'not_fixable' as const, reason: r.detail }))] })
        }
      }
    } finally {
      setBusy(null)
    }
    setResult({ title, rows: [...rows, ...alsoSkipped], next: next ?? (rows.some((r) => r.outcome === 'started') ? fixNext : null), ...(headline ? { headline } : {}) })
    setSelected(new Set())
    reload()
  }

  const fixAll = async () => {
    if (!projectId || !data) return
    const plan = fixAllPlan(data.findings ?? [])
    setConfirmFixAll(false)
    await fixTogether(plan.fix, 'Fix all', plan.skip.map((s) => ({ reportId: s.f.reportId, title: s.f.title, outcome: 'skipped' as const, detail: s.why })))
  }

  // One request: the app's choice and each finding's report change together (POST …/decide).
  const decide = async (action: Decision, ids: string[], reason: string | null, until: string | null) => {
    if (!path || ids.length === 0 || busy !== null) return
    setBusy(ids.length === 1 ? ids[0]! : 'bulk')
    const rows: SecResultRow[] = []
    let failed: string | null = null
    try {
      // The server takes 100 at a time.
      for (let i = 0; i < ids.length && !failed; i += 100) {
        const res = await apiFetchMutate<{ results: SecResultRow[] }>(`${path}/decide`, { method: 'POST', body: JSON.stringify({ action, reportIds: ids.slice(i, i + 100), ...(reason ? { reason } : {}), ...(until ? { until } : {}) }) })
        if (res.ok) rows.push(...((res.data?.results ?? []) as SecResultRow[]))
        else failed = res.error?.message ?? 'Nothing changed.'
      }
    } finally {
      setBusy(null)
    }
    if (failed && rows.length === 0) {
      setResult(null)
      toast.error(failed)
      reload()
      return
    }
    if (failed) toast.error(failed)
    const title = action === 'accept' ? 'Meant to be this way' : action === 'later' ? 'Fix later' : 'Reopen'
    const next = action === 'accept'
      ? 'Accepted findings are listed under Closed and never filed again. Reopen one there to undo it.'
      : action === 'later'
        ? `They stay on this page under Set for later, and come back open on ${until}.`
        : 'Reopened findings count as open again. The next scan re-tests them.'
    setResult({ title, rows, next: rows.some((r) => r.outcome !== 'skipped') ? next : null })
    setSelected(new Set())
    // Show what the server confirmed now; the reload replaces it with the fresh page data.
    setDecided(rows.filter((r) => r.outcome === 'accepted' || r.outcome === 'later' || r.outcome === 'reopened').map((r) => ({ reportId: r.reportId, outcome: r.outcome, reason, until })))
    reload()
  }

  const view = withDecisions(data ?? null, decided)
  const status = statusLine(view)
  const missing = (q: { data: unknown; error: string | null }) => Boolean(q.error && !q.data)
  const verdict = readyToShip({
    supabase: { data: view, missing: Boolean(error && !data) },
    ai: { data: ai.data ?? null, missing: missing(ai) },
    probes: { data: probes.data ?? null, missing: missing(probes) },
    proof: { data: proof.data ?? null, missing: missing(proof) },
    qualityFixes: { data: qFixes.data ?? null, missing: missing(qFixes) },
    qualityPolicy: { data: qPolicy.data ?? null, missing: missing(qPolicy) },
    now: new Date(),
  })
  const findings = view?.findings ?? []
  const active = activeFindings(findings)
  const later = laterFindings(findings)
  const closed = findings.filter((f) => !active.includes(f) && !later.includes(f))
  const notChecked = data?.lastRun?.summary?.notChecked ?? []
  const accepted = (data?.lastRun?.summary?.findings ?? []).filter((f) => f.accepted)
  const plan = fixAllPlan(findings)
  // One primary button on the page: the next step. Open Supabase findings first, then the
  // AI and agents ones; with nothing to fix, Scan now.
  const aiFixable = activeAiFindings(ai.data?.findings ?? []).filter((f) => f.state === 'open' || f.state === 'reopened').length
  const primary: 'supabase' | 'ai' | 'scan' = plan.fix.length ? 'supabase' : aiFixable ? 'ai' : 'scan'
  // A shared database's drift finding is never in a bulk action, even if it was ticked before a reload.
  const sharedDb = data?.sharedDatabase ?? null
  const selectable = active.filter((f) => canBulkPick(f, sharedDb))
  const picked = selectable.filter((f) => selected.has(f.reportId))
  const toggle = (id: string, on: boolean) => setSelected((cur) => {
    const next = new Set(cur)
    if (on) next.add(id)
    else next.delete(id)
    return next
  })

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-security">
      <PageHeaderBar
        title="Security"
        icon={<IconShieldCheck />}
        purpose="Find what your Supabase data and your AI setup leave open, fix it, and prove it's closed."
        helpTitle="About Security"
        helpWhatIsIt="Mushi reads your connected Supabase project's settings (read-only), then tests them live with your public key: can anyone read a table, list a bucket, or, with two test logins, read another user's rows. Critical means a live test proved it. It also scans your repo's agent setup and model calls, and, if you agree, sends fixed prompt-injection probes to your own model endpoint. A finding closes only when a re-test proves it closed."
        helpHowToUse="Read Ready to ship? first: one row per check, and where to go for any that blocks or did not run. Scan now runs every check your connections allow. Fix the open findings from the top, or Fix all. Tick the ones that are meant to be this way and accept them with one reason, or set them for later. After a fix merges and the migration is applied, Mushi re-tests it."
      >
        {scanSteps.supabase || scanSteps.ai ? (
          <Btn size="sm" variant={primary === 'scan' ? 'primary' : 'ghost'} onClick={scan} disabled={busy === 'scan' || scanSteps.running} aria-busy={busy === 'scan' || undefined}>
            Scan now
          </Btn>
        ) : null}
      </PageHeaderBar>

      {!projectId && <EmptyState title="Pick an app" description="The security check runs on one app at a time. Choose an app in the switcher." />}
      {projectId && loading && !data && <Loading text="Loading the security check" />}
      {projectId && error && !data && <PageLoadError resource="security check" error={error} onRetry={reload} />}

      <PagePosture
        slots={[
          {
            id: 'ready-to-ship',
            priority: POSTURE_PRIORITY.status,
            show: Boolean(data),
            children: (
              <ReadyToShipCard
                verdict={verdict}
                details={{
                  supabase: <span data-testid="security-status">{status.text}</span>,
                  ...(aiStatus ? { ai_scan: <span data-testid="security-status-ai">{aiStatus.text}</span> } : {}),
                }}
              />
            ),
          },
        ]}
      />

      {result && <ResultPanel result={result} notChecked={notChecked} onClose={() => setResult(null)} />}

      {data?.available && !data.supabaseConnected && (
        <EmptyState
          title="Connect Supabase first"
          description="Mushi tests only a project you connect with your own access token. That proves the project is yours."
          action={
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <Link to="/connect" className={`font-medium ${LINK_ACCENT}`}>Connect Supabase</Link>
              {/* ADR 0115: a token another app in the workspace already saved can be reused there. */}
              <Link to="/settings?tab=byok#key-supabase" className={`text-sm ${LINK_ACCENT}`}>Use a token another app saved</Link>
            </span>
          }
        />
      )}

      {active.length > 0 && (
        <Section
          title="Open findings"
          action={plan.fix.length > 1 ? (
            <Btn size="sm" variant={primary === 'supabase' ? 'primary' : 'ghost'} onClick={() => setConfirmFixAll(true)} disabled={busy !== null} aria-busy={busy === 'fix-all' || undefined} data-testid="security-fix-all">
              Fix all ({plan.fix.length})
            </Btn>
          ) : null}
        >
          {picked.length > 0 && (
            <BulkBar count={picked.length} busy={busy !== null} onClear={() => setSelected(new Set())} onDecide={(action, reason, until) => decide(action, picked.map((f) => f.reportId), reason, until)} onFixTogether={picked.length > 1 ? () => void fixTogether(picked, 'Fix selected together') : null} />
          )}
          <ul className="divide-y divide-rule-subtle" data-testid="security-findings">
            {active.map((f) => (
              <FindingRow
                key={f.reportId}
                f={f}
                primary={primary === 'supabase' && plan.fix.length === 1 && plan.fix[0]?.reportId === f.reportId}
                busy={busy !== null}
                picked={selected.has(f.reportId)}
                onPick={canBulkPick(f, sharedDb) ? (on) => toggle(f.reportId, on) : null}
                onFix={() => fix(f)}
                onChooseFix={(remove, reason) => chooseAndFix(f, remove, reason)}
                onRetest={() => retest(f)}
                onDecide={(action, reason, until) => decide(action, [f.reportId], reason, until)}
                sharedDb={sharedDb}
              />
            ))}
          </ul>
        </Section>
      )}

      {later.length > 0 && (
        <Section title="Set for later">
          <ul className="flex flex-col gap-2" data-testid="security-later">
            {later.map((f) => (
              <li key={f.reportId} className="text-sm">
                <Badge tone={STATE_LABEL.later.tone}>Back on {f.later?.until ?? 'a set day'}</Badge>{' '}
                <Link to={`/reports/${f.reportId}`} className={LINK_ACCENT}>{f.title}</Link>
                {f.later?.reason ? <span className="text-fg-secondary"> — {f.later.reason}</span> : null}{' '}
                <Btn size="sm" variant="ghost" disabled={busy !== null} onClick={() => decide('reopen', [f.reportId], null, null)}>
                  Bring back now
                </Btn>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* ADR 0101: agent skills, MCP servers and model calls, right under the Supabase findings to fix. */}
      <AiScanSection projectId={projectId} data={ai.data ?? null} reload={ai.reload} onScanStarted={watchScan} primary={primary === 'ai'} />

      {/* ADR 0107: prompt-injection probes against the app's own model endpoint; findings land under To fix above. */}
      <AiProbesSection projectId={projectId} data={probes.data ?? null} reload={probes.reload} onRunStarted={watchScan} />

      {data?.lastRun && (
        <Section title="What this run checked">
          <p className="text-sm text-fg-secondary">
            {data.running
              ? 'A check is running. What it checked appears here when it finishes.'
              : data.lastRun.status === 'error'
                ? lastRunStopped(data.lastRun)
                : `Checked: ${(data.lastRun.summary?.checked ?? []).map((c) => CHECK_LABEL[c] ?? c).join(', ') || 'nothing'}.`}
          </p>
          {notChecked.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-sm text-fg-secondary" data-testid="security-not-checked">
              {/* Checks skipped for the same reason share one line: the live walk (2026-12-05) found one
                  "no public key" reason printed once per live test. */}
              {notCheckedGroups(notChecked, Boolean(data.settings?.publicKeySet)).map((g) => (
                <li key={g.checks.join('|')}>
                  <span className="font-medium text-fg">Not checked: {g.checks.map((c) => CHECK_LABEL[c] ?? c).join(', ')}.</span> {g.reason}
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
            <ul className="mt-2 flex flex-col gap-2" data-testid="security-closed">
              {closed.map((f) => (
                <li key={f.reportId} className="text-sm">
                  <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge>{' '}
                  <Link to={`/reports/${f.reportId}`} className={LINK_ACCENT}>{f.title}</Link>
                  {f.proof ? <span className="text-fg-secondary"> — {f.proof}</span> : null}
                  {f.state === 'accepted' && f.accepted?.reason ? <span className="text-fg-secondary"> — {f.accepted.reason}</span> : null}
                  {f.state === 'accepted' && (
                    <>
                      {' '}
                      <Btn size="sm" variant="ghost" disabled={busy !== null} onClick={() => decide('reopen', [f.reportId], null, null)}>
                        Reopen
                      </Btn>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {confirmFixAll && (
        <ConfirmDialog
          title={`Fix ${plan.fix.length} findings together?`}
          body={`Mushi fixes every open finding that has a proposed migration in one pull request for you to review before it merges (more than 6 make a second one).${plan.skip.length ? ` ${plan.skip.length} other finding${plan.skip.length === 1 ? ' is' : 's are'} left as ${plan.skip.length === 1 ? 'it is' : 'they are'}; the result says why.` : ''}`}
          confirmLabel="Start the fix"
          onConfirm={fixAll}
          onCancel={() => setConfirmFixAll(false)}
        />
      )}

      {data?.available && data.supabaseConnected && data.settings && projectId && <LiveTestSettings projectId={projectId} settings={data.settings} summary={data.lastRun?.summary ?? null} onSaved={reload} />}
    </div>
  )
}

/** The outcome of the last action: stays on the page until closed. */
function ResultPanel({ result, notChecked, onClose }: { result: ActionResult; notChecked: ReadonlyArray<{ check: string; reason: string }>; onClose: () => void }) {
  return (
    <Section title={`Result: ${result.title}`} action={<Btn size="sm" variant="ghost" onClick={onClose}>Close</Btn>}>
      <div data-testid="security-result" className="flex flex-col gap-2 text-sm">
        <p className="font-medium text-fg" data-testid="security-result-sentence">{result.headline ?? resultSentence(result.rows)}</p>
        <ul className="flex flex-col gap-1.5">
          {result.rows.map((r) => (
            <li key={r.reportId} data-testid="security-result-row">
              <Badge tone={RESULT_LABEL[r.outcome].tone}>{RESULT_LABEL[r.outcome].label}</Badge>{' '}
              <Link to={`/reports/${r.reportId}`} className={LINK_ACCENT}>{r.title}</Link>
              <span className="text-fg-secondary"> — {r.detail}</span>
              {r.outcome === 'started' && <> <Link to="/fixes" className={LINK_ACCENT}>Open Fixes</Link></>}
            </li>
          ))}
        </ul>
        {result.next && <p className="text-fg-secondary">{result.next}</p>}
        {/* Why each was skipped is said once, under What this run checked. */}
        {notChecked.length > 0 && (
          <p className="text-fg-secondary">
            The last scan did not run {notChecked.length === 1 ? '1 check' : `${notChecked.length} checks`}: see What this run checked.
          </p>
        )}
      </div>
    </Section>
  )
}

function LaterPicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  return (
    <SelectField label="Comes back" value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
      {LATER_DAYS.map((o) => (
        <option key={o.days} value={o.days}>{o.label}</option>
      ))}
    </SelectField>
  )
}

/** Shown while findings are ticked: one reason, then accept them all or put them all off. */
function BulkBar({ count, busy, onClear, onDecide, onFixTogether = null }: { count: number; busy: boolean; onClear: () => void; onDecide: (action: Decision, reason: string, until: string | null) => void; onFixTogether?: (() => void) | null }) {
  const [reason, setReason] = useState('')
  const [days, setDays] = useState<number>(90)
  const why = reason.trim()
  return (
    <div className="mb-3 flex flex-wrap items-end gap-2 rounded border border-rule-subtle p-2 text-sm" data-testid="security-bulk">
      <span className="self-center font-medium text-fg">{count} selected</span>
      {/* ADR 0111: the main action for several findings: one pull request that fixes them all. */}
      {onFixTogether && (
        <Btn size="sm" variant="primary" disabled={busy} aria-busy={busy || undefined} onClick={onFixTogether} data-testid="security-fix-together">
          Fix {count} together
        </Btn>
      )}
      <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="Server-only tables: no one else can reach them" />
      <Btn size="sm" disabled={busy || !why} aria-busy={busy || undefined} onClick={() => onDecide('accept', why, null)}>
        Accept {count} as meant to be
      </Btn>
      <LaterPicker value={days} onChange={setDays} />
      <Btn size="sm" variant="ghost" disabled={busy || !why} onClick={() => onDecide('later', why, dayAfter(days))}>
        Fix {count} later
      </Btn>
      <Btn size="sm" variant="ghost" disabled={busy} onClick={onClear}>
        Clear
      </Btn>
    </div>
  )
}


function FindingRow({ f, primary, busy, picked, onPick, onFix, onChooseFix, onRetest, onDecide, sharedDb = null }: { f: SecFindingView; primary: boolean; busy: boolean; picked: boolean; onPick: ((on: boolean) => void) | null; onFix: () => void; onChooseFix: (remove: string[], reason: string | null) => void; onRetest: () => void; onDecide: (action: Decision, reason: string, until: string | null) => void; sharedDb?: { apps: string[]; elsewhere: number } | null }) {
  // A database other apps share. A scan that sorted the objects by owner (f.drift) offers only this app's
  // own for removal and lists the unclaimed ones read-only; an older report stays read-only as a whole.
  const attributed = f.ruleId === 'live_only' && f.drift != null
  const driftReadOnly = f.ruleId === 'live_only' && sharedDb !== null && !attributed
  const ownedOnly = attributed ? new Set(f.drift!.owned) : null
  const action = driftReadOnly || (attributed && !f.migration) ? null : findingAction(f)
  const [reason, setReason] = useState('')
  // "Made outside your migrations": tick the objects that should not exist; Fix it drops those and writes the rest down.
  const objects = f.ruleId === 'live_only' && f.state === 'open' ? driftObjects(f.migration).filter((o) => !ownedOnly || ownedOnly.has(o.target)) : []
  const unclaimed = attributed && f.state === 'open' ? f.drift!.unclaimed : []
  const saved = f.ruleId === 'live_only' && f.state === 'open' ? (f.savedRemove ?? []) : []
  // Nothing to remove starts ticked: a removal is always a person's own tick, never a default.
  const [remove, setRemove] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmFix, setConfirmFix] = useState(false)
  const [fixWhy, setFixWhy] = useState('')
  const changed = objects.some((o) => o.remove !== remove.has(o.target))
  const [days, setDays] = useState<number>(90)
  const sev = f.severity ? SEVERITY_LABEL[f.severity] : null
  const why = reason.trim()
  return (
    <li className="py-3 first:pt-0 last:pb-0" data-testid="security-finding">
      <div className="flex flex-wrap items-center gap-2">
        {onPick && (
          // A 44px tap area around the box.
          <label className="-m-3 inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              aria-label={`Select: ${f.title}`}
              checked={picked}
              onChange={(e) => onPick(e.target.checked)}
              data-testid="security-pick"
              className="h-3.5 w-3.5 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            />
          </label>
        )}
        {sev && <Badge tone={sev.tone}>{sev.label}</Badge>}
        {/* Under "Open findings" an open one says nothing more; a fix in progress or not live yet does (2026-12-05). */}
        {f.state !== 'open' && <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge>}
        <Link to={`/reports/${f.reportId}`} className={`font-medium ${LINK_ACCENT}`}>{f.title}</Link>
      </div>
      <p className="mt-1 text-sm text-fg-secondary">{evidenceLine(f)}</p>
      {f.newSinceAccepted && f.newSinceAccepted.length > 0 && (
        <p className="mt-1 text-sm text-fg" data-testid="security-new-since-accepted">
          Back open: you accepted it for the objects it named then, and the scan now also finds {f.newSinceAccepted.join(', ')}. Accept it again if {f.newSinceAccepted.length === 1 ? 'this one is' : 'these are'} meant to be this way too.
        </p>
      )}
      {f.prChecks && (
        <p className="mt-1 text-sm text-warn wrap-anywhere" data-testid="security-pr-checks">
          Checks failing on PR #{f.prChecks.prNumber}{f.prChecks.failing.length ? `: ${f.prChecks.failing.join(', ')}` : ''}. Mushi merges nothing until they pass.{' '}
          {f.fixPrUrl && (
            <a href={f.fixPrUrl} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
              See the checks
            </a>
          )}
        </p>
      )}
      {f.state === 'open' && f.lastFix && (
        <p className="mt-1 text-sm text-warn wrap-anywhere" data-testid="security-fix-stopped">
          {/* The worker's raw error ("Agent says this needs a person: Mushi verdict: needs_human ... [cut]")
              stays on the attempt; here it is said in words, or not at all (live walk 2026-12-05). */}
          The last fix stopped.{lastFixReason(f.lastFix.why)}{' '}
          <Link to={`/fixes?view=attempts&fix=${encodeURIComponent(f.lastFix.attemptId)}`} className={LINK_ACCENT}>
            See the attempt
          </Link>
        </p>
      )}
      {f.remediation && (
        <p className="mt-1 text-sm">
          <a href={f.remediation} target="_blank" rel="noreferrer" className={LINK_ACCENT}>Supabase's steps for this</a>
        </p>
      )}
      {f.state === 'merged_not_live' && <p className="mt-1 text-sm text-fg-secondary">The fix merged, but your live project still shows it. Apply the migration, then re-test.</p>}
      {/* G7 (2026-12-06): on a shared database scanned before Mushi could sort objects by app, the
          proposed migration listed other apps' objects as "keep" blocks; pasted or read by an agent,
          it would write their policies into this repo. It is not offered until a scan sorts them. */}
      {f.migration && !driftReadOnly && (
        <details className="mt-2 text-sm">
          {/* Options only: said in the summary, not as a paragraph repeated on every such finding (2026-12-05). */}
          <summary className="cursor-pointer text-fg-secondary">
            Proposed migration
            {f.state === 'open' && adviceOnly(f.migration) && <span data-testid="security-advice-only">{ADVICE_ONLY_SHORT}</span>}
          </summary>
          <pre className="mt-1 overflow-x-auto rounded bg-surface-raised p-2 text-xs">{f.migration}</pre>
        </details>
      )}
      {/* The drift list (2026-12-05): what Fix it does in one plain sentence, then the objects
          behind a disclosure, grouped by table, one tick box each, names that wrap on a phone. The
          live walk found 100 raw schema.table.policy rows, each with a box and a Keep badge, and
          the page scrolling sideways at 390. */}
      {objects.length > 0 && driftReadOnly && (
        <div className="mt-2 text-sm" data-testid="security-drift-shared">
          <p className="text-fg" data-testid="security-drift-shared-line">{sharedDatabaseLine(sharedDb!)}</p>
          <p className="mt-1 text-fg-secondary" data-testid="security-drift-shared-rescan">
            Press Scan now to sort them by app; until then Mushi proposes no migration for them.
          </p>
          <Details className="mt-1" summary={`See the ${objectsWord(objects.length)}`}>
            <DriftList objects={objects} />
          </Details>
        </div>
      )}
      {objects.length > 0 && !driftReadOnly && saved.length > 0 && (
        <p className="mt-2 text-sm text-fg" data-testid="security-drift-saved">
          {f.savedRemoveConfirmed
            ? `Saved to remove earlier: ${objectsWord(saved.length)}, marked in the list below. Tick ${saved.length === 1 ? 'it' : 'them'} again to keep that choice; otherwise Fix it keeps ${saved.length === 1 ? 'it' : 'them'} and asks why.`
            : `Waiting for your confirmation: ${objectsWord(saved.length)} ${saved.length === 1 ? 'was' : 'were'} saved to remove before this page asked again, marked in the list below. Nothing drops ${saved.length === 1 ? 'it' : 'them'} until you tick ${saved.length === 1 ? 'it' : 'them'} there and press Fix it.`}
        </p>
      )}
      {objects.length > 0 && !driftReadOnly && (
        <div className="mt-2 text-sm">
          <p className="text-fg-secondary">
            {attributed
              ? `This app's own ${objectsWord(objects.length)} (its migrations and name prefix match them): live, but in none of your repo's SQL files.`
              : `${objectsWord(objects.length, true)} live but in none of your repo's SQL files.`}{' '}
            Fix it writes them into a migration as they are, so your repo matches. Tick any that should not exist to remove it instead.
          </p>
          <Details className="mt-1" summary={`Review the ${objectsWord(objects.length)}${remove.size ? ` (${remove.size} to remove)` : ''}`}>
            <fieldset data-testid="security-drift-objects">
              <legend className="sr-only">Tick the ones to remove</legend>
              <DriftList
                objects={objects}
                saved={saved}
                tick={(target) => (
                  <input
                    type="checkbox"
                    aria-label={`Remove ${target}`}
                    checked={remove.has(target)}
                    disabled={busy}
                    onChange={(e) => setRemove((cur) => {
                      const next = new Set(cur)
                      if (e.target.checked) next.add(target)
                      else next.delete(target)
                      return next
                    })}
                    data-testid="security-drift-remove"
                    className="h-3.5 w-3.5 shrink-0 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                  />
                )}
              />
            </fieldset>
          </Details>
        </div>
      )}
      {attributed && f.state === 'open' && (unclaimed.length > 0 || f.drift!.excludedCount > 0) && (
        <div className="mt-2 text-sm" data-testid="security-drift-unclaimed">
          <p className="text-fg" data-testid="security-drift-shared-line">{sharedDatabaseLine({ apps: f.drift!.sharedWith, elsewhere: 0 }, true)}{f.drift!.ownerNote ? ` ${f.drift!.ownerNote}` : ''}</p>
          {unclaimed.length > 0 && (
            <>
              {/* The names fold away like the list above: a person reads the count, opens it to check one. */}
              <Details className="mt-1" summary={`Not in any connected app's migrations (${f.drift!.unclaimedCount}): listed, never removed`}>
                <ul className="flex flex-col gap-0.5">
                  {unclaimed.slice(0, 20).map((t) => <li key={t} className="min-w-0 wrap-break-word">{t}</li>)}
                </ul>
                {f.drift!.unclaimedCount > 20 && <p className="text-xs text-fg-muted">and {f.drift!.unclaimedCount - 20} more</p>}
              </Details>
            </>
          )}
          {f.drift!.excludedCount > 0 && <p className="mt-1 text-xs text-fg-muted">{f.drift!.excludedCount} more are in {f.drift!.sharedWith.length === 1 ? `${f.drift!.sharedWith[0]}'s` : "the other apps'"} migrations, so they are theirs and left out here.</p>}
        </div>
      )}
      {action && (
        <div className="mt-2">
          <Btn size="sm" variant={action === 'fix' && primary ? 'primary' : 'ghost'} onClick={action === 'fix' ? (objects.length ? () => setConfirmFix(true) : onFix) : onRetest} disabled={busy} aria-busy={busy || undefined} data-testid="security-fix">
            {action === 'fix' ? 'Fix it' : 'Re-test'}
          </Btn>
        </div>
      )}
      {confirmFix && (
        <ConfirmDialog
          title={`Fix it: remove ${remove.size}, keep ${objects.length - remove.size}?`}
          body="Mushi opens one pull request with a migration for you to review. Nothing changes live until you merge it and apply the migration."
          confirmLabel="Start the fix"
          confirmDisabled={changed && !fixWhy.trim()}
          onConfirm={() => {
            setConfirmFix(false)
            onChooseFix(objects.filter((o) => remove.has(o.target)).map((o) => o.target), fixWhy.trim() || null)
          }}
          onCancel={() => setConfirmFix(false)}
        >
          <div className="flex flex-col gap-2 text-sm" data-testid="security-drift-confirm">
            {remove.size > 0 && <p><span className="font-medium text-fg">Remove (dropped):</span> {objects.filter((o) => remove.has(o.target)).map((o) => o.target).join(', ')}</p>}
            {objects.length - remove.size > 0 && <p><span className="font-medium text-fg">Keep (written down as it is live):</span> {objects.filter((o) => !remove.has(o.target)).map((o) => o.target).join(', ')}</p>}
            <p className="text-fg-secondary" data-testid="security-drift-checks-note">
              Adding a migration can make checks that count files fail. Mushi updates the migration counts your READMEs state in the same pull request. If another check still fails, the pull request shows which one, and Mushi merges nothing until checks pass.
            </p>
            {changed && <Input label="Why (kept in the audit log)" value={fixWhy} onChange={(e) => setFixWhy(e.target.value.slice(0, 300))} placeholder="Nothing calls it any more" />}
          </div>
        </ConfirmDialog>
      )}
      {canDecide(f) && (
        <details className="mt-2 text-sm" data-testid="security-accept">
          <summary className="cursor-pointer text-fg-secondary">Meant to be this way?</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="A public product catalog" />
            <Btn size="sm" variant="ghost" disabled={busy || !why} onClick={() => onDecide('accept', why, null)}>
              Accept for this app
            </Btn>
            <LaterPicker value={days} onChange={setDays} />
            <Btn size="sm" variant="ghost" disabled={busy || !why} onClick={() => onDecide('later', why, dayAfter(days))}>
              Fix later
            </Btn>
          </div>
        </details>
      )}
    </li>
  )
}

/** "100 objects" / "100 objects exist" (the drift list's count, in its own words). */
function objectsWord(n: number, exist = false): string {
  return `${n} ${n === 1 ? 'object' : 'objects'}${exist ? (n === 1 ? ' exists' : ' exist') : ''}`
}

/** The drift objects grouped by table (functions together), each name on its own line, wrapping. */
/** The stopped fix's reason in words (" The agent needs a decision from you."), or "" when no rule knows it. */
function lastFixReason(why: string): string {
  const h = humanizeFixError(why)
  return h && h.known !== false ? ` ${h.title}` : ''
}

function DriftList({ objects, tick, saved = [] }: { objects: ReadonlyArray<{ target: string }>; tick?: (target: string) => ReactNode; saved?: readonly string[] }) {
  return (
    <div className="flex flex-col gap-2">
      {driftGroups(objects).map((g) => (
        <div key={g.label}>
          <p className="text-xs font-medium text-fg-secondary wrap-break-word">{g.label}</p>
          <ul className="flex flex-col">
            {g.items.map((o) => (
              <li key={o.target} className="min-w-0">
                {tick ? (
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 sm:min-h-8">
                    {tick(o.target)}
                    <span className="min-w-0 wrap-break-word" title={o.target}>{o.name}</span>
                    {saved.includes(o.target) && <span className="shrink-0 text-2xs text-fg-muted" data-testid="security-drift-saved-mark">saved to remove</span>}
                  </label>
                ) : (
                  <span className="block min-w-0 wrap-break-word py-0.5" title={o.target}>{o.name}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

function LiveTestSettings({ projectId, settings, summary, onSaved }: { projectId: string; settings: NonNullable<SecurityCheckResponse['settings']>; summary: NonNullable<SecurityCheckResponse['lastRun']>['summary']; onSaved: () => void }) {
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
        <summary className="cursor-pointer text-sm text-fg-secondary" data-testid="security-live-tests">
          {liveTestsLine(settings, summary)}
        </summary>
        <div className="mt-3 flex flex-col gap-4 text-sm">
          {!settings.publicKeySet && summary?.liveTests?.problem && (
            <p className="text-fg-secondary" data-testid="security-key-problem">{summary.liveTests.problem}</p>
          )}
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
            <p className="text-fg-secondary">Account A is the login Mushi signs in as, for example to send endpoint probes. Add account B to also check whether one signed-in user can read another user's rows; B needs at least one row of its own. Use test accounts, never real ones. The logins are kept in Vault.</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Input label="Account A email" value={a.email} onChange={(e) => setA({ ...a, email: e.target.value })} autoComplete="off" />
              <Input label="Account A password" type="password" value={a.password} onChange={(e) => setA({ ...a, password: e.target.value })} autoComplete="new-password" />
              <Input label="Account B email (optional)" value={b.email} onChange={(e) => setB({ ...b, email: e.target.value })} autoComplete="off" />
              <Input label="Account B password (optional)" type="password" value={b.password} onChange={(e) => setB({ ...b, password: e.target.value })} autoComplete="new-password" />
            </div>
            <div className="mt-2 flex gap-2">
              <Btn size="sm" variant="ghost" disabled={saving || !a.email || !a.password || !b.email !== !b.password} onClick={() => save({ testLogins: b.email ? { a, b } : { a } }, b.email ? 'Test logins saved.' : 'Test login A saved. Add account B to check one user reading another.').then(() => { setA({ email: '', password: '' }); setB({ email: '', password: '' }) })}>
                Save test logins
              </Btn>
              {(settings.testLoginsSet || settings.testLoginASet) && (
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
