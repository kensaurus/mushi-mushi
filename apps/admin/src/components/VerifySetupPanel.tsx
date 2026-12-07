/**
 * Dual-track setup verification: ingest 4/4 (SDK pipeline) vs dispatch 4/4
 * (auto-fix readiness). Surfaces CLI + MCP commands operators can paste.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Card, Btn, Badge, ErrorAlert } from './ui'
import { SignalChip } from './report-detail/ReportSurface'
import { StatusGlyph } from './signal/StatusGlyph'
import { apiFetch } from '../lib/supabase'
import { useSetupStatus, SETUP_STEPS } from '../lib/useSetupStatus'
import { IconCheck, IconTerminal, IconCopy } from './icons'
import { DOCTOR_DISPATCH_ONLY, DOCTOR_INGEST_ONLY } from '../lib/cliSetupCommands'

interface PreflightCheck {
  key: string
  ready: boolean
  label: string
  hint: string
  fixHref: string
}

interface VerifySetupPanelProps {
  projectId: string
  projectName: string
  adminHost?: string | null
  compact?: boolean
  /** Render without the panel's own Card chrome, for call sites that already
   *  sit inside a bordered container. `compact` controls density; this
   *  controls chrome — they are deliberately independent, because an embedded
   *  panel still wants its inner rhythm. Without it the panel drew a second
   *  border/shadow inside its host and the row read as a box in a box. */
  embedded?: boolean
}

/** Panel root: a real Card when standalone, a bare div when embedded. */
function PanelShell({
  embedded,
  className,
  children,
}: {
  embedded: boolean
  className: string
  children: React.ReactNode
}) {
  if (embedded) return <div className={className}>{children}</div>
  return <Card className={className}>{children}</Card>
}

export function VerifySetupPanel({
  projectId,
  projectName,
  adminHost,
  compact = false,
  embedded = false,
}: VerifySetupPanelProps) {
  const location = useLocation()
  const onCopilotPage =
    location.pathname.startsWith('/setup-copilot') ||
    (location.pathname.startsWith('/onboarding') &&
      ['diagnose', 'copilot'].includes(new URLSearchParams(location.search).get('tab') ?? ''))
  const setup = useSetupStatus(projectId)
  const project = setup.data?.projects.find((p) => p.project_id === projectId)
  const [dispatchLoading, setDispatchLoading] = useState(false)
  const [dispatchError, setDispatchError] = useState<string | null>(null)
  const [dispatchChecks, setDispatchChecks] = useState<PreflightCheck[] | null>(null)
  const [dispatchReady, setDispatchReady] = useState<boolean | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  const requiredSteps = project?.steps.filter((s) => s.required) ?? []
  const ingestComplete = project?.done ?? false
  const ingestRatio = project
    ? `${project.required_complete}/${project.required_total}`
    : '—'

  // The panel is reused across project switches without remounting — reset
  // preflight state so project A's results never render under project B, and
  // tag in-flight requests so a late response for A can't overwrite B's view.
  const requestSeqRef = useRef(0)
  useEffect(() => {
    requestSeqRef.current += 1
    setDispatchChecks(null)
    setDispatchReady(null)
    setDispatchError(null)
    setDispatchLoading(false)
  }, [projectId])

  const runDispatchCheck = useCallback(async () => {
    const seq = ++requestSeqRef.current
    setDispatchLoading(true)
    setDispatchError(null)
    try {
      const res = await apiFetch<{ ready: boolean; checks: PreflightCheck[] }>(
        `/v1/admin/projects/${projectId}/preflight`,
      )
      if (seq !== requestSeqRef.current) return
      if (!res.ok || !res.data) {
        setDispatchError(res.error?.message ?? 'Preflight check failed')
        return
      }
      setDispatchChecks(res.data.checks)
      setDispatchReady(res.data.ready)
    } catch (err) {
      if (seq !== requestSeqRef.current) return
      setDispatchError(err instanceof Error ? err.message : 'Preflight check failed')
    } finally {
      if (seq === requestSeqRef.current) setDispatchLoading(false)
    }
  }, [projectId])

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const copyCmd = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(id)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(null), 2000)
    } catch { /* ignore */ }
  }

  const cliIngest = DOCTOR_INGEST_ONLY
  const cliDispatch = DOCTOR_DISPATCH_ONLY
  const mcpIngest = 'diagnose_setup (mode=ingest)'
  const mcpDispatch = 'diagnose_setup (mode=dispatch)'

  if (!project && setup.loading) {
    return (
      <PanelShell embedded={embedded} className={embedded ? '' : compact ? 'p-3' : 'p-4'}>
        <p className="text-xs text-fg-muted">Loading setup status…</p>
      </PanelShell>
    )
  }

  // 2026-12-04 (owner: "nested boxes", "a lot of chrome"): one line per track, the step list only
  // while something is missing, one main button (check fixes), and the terminal / editor commands
  // under one closed "Check from your terminal" line instead of two black code boxes in a box.
  const missingSteps = requiredSteps.filter((s) => !s.complete)
  return (
    <PanelShell
      embedded={embedded}
      className={`space-y-3 ${embedded ? '' : compact ? 'p-3' : 'p-5'}`.trim()}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-fg">Verify setup</h3>
          <p className="text-xs text-fg-muted mt-0.5">
            Do reports from <span className="font-medium text-fg">{projectName}</span> arrive, and can Mushi start fixes?
          </p>
        </div>
        {!onCopilotPage && (
          <Link to={`/onboarding?tab=diagnose&project=${projectId}`} className="text-xs text-accent hover:underline">
            Open Setup Copilot →
          </Link>
        )}
      </div>

      {/* Reports track */}
      <section className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-xs">
          <SignalChip
            tone={ingestComplete ? 'ok' : 'warn'}
            title={adminHost ? `Checked against ${adminHost}` : undefined}
          >
            {ingestComplete ? 'Reports arrive' : 'Reports not set up'}
          </SignalChip>
          <span className="text-fg-muted tabular-nums" data-testid="verify-ingest-ratio">
            {project ? `${project.required_complete} of ${project.required_total} steps done` : ingestRatio}
          </span>
        </p>
        {missingSteps.length > 0 && (
          <ul className="space-y-1.5">
            {requiredSteps.map((step) => (
              <li key={step.id} className="flex items-start gap-2 text-xs">
                <span className={step.complete ? 'text-ok' : 'text-fg-muted'} aria-hidden>
                  {step.complete ? <IconCheck className="h-3.5 w-3.5" /> : '○'}
                </span>
                <span className={step.complete ? 'text-fg' : 'text-fg-muted'}>{step.label}</span>
                {!step.complete && step.id === SETUP_STEPS.sdkInstalled && step.diagnostic?.last_sdk_endpoint_host && (
                  <Badge className="text-2xs ml-1">seen at {step.diagnostic.last_sdk_endpoint_host}</Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Fixes track: the panel's one main action */}
      <section className="space-y-2 border-t border-edge-subtle pt-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Before the preflight runs, dispatch is unknown: say "not checked", never a bare "—". */}
          <SignalChip tone={dispatchReady === true ? 'ok' : dispatchReady === false ? 'warn' : 'neutral'}>
            {dispatchChecks ? (
              `Fixes ${dispatchChecks.filter((c) => c.ready).length}/${dispatchChecks.length}`
            ) : (
              <span className="inline-flex items-center gap-1" data-testid="verify-dispatch-unchecked">
                Fixes <StatusGlyph tone="off" /> not checked
              </span>
            )}
          </SignalChip>
          <Btn kind="run" size="sm" variant="primary" loading={dispatchLoading} onClick={() => void runDispatchCheck()}>
            Check that fixes can start
          </Btn>
        </div>
        {dispatchError && <ErrorAlert title="Preflight failed" message={dispatchError} />}
        {dispatchChecks && (
          <ul className="space-y-1.5">
            {dispatchChecks.map((c) => (
              <li key={c.key} className="flex items-start gap-2 text-xs">
                <span className={c.ready ? 'text-ok' : 'text-fg-muted'} aria-hidden>
                  {c.ready ? <IconCheck className="h-3.5 w-3.5" /> : '○'}
                </span>
                <span className="min-w-0">
                  <span className={c.ready ? 'text-fg' : 'text-fg-muted'}>{c.label}</span>
                  {!c.ready && <span className="block text-2xs text-fg-muted mt-0.5">{c.hint}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <details className="border-t border-edge-subtle pt-2" data-testid="verify-setup-commands">
        <summary className="cursor-pointer select-none text-2xs font-medium text-fg-secondary hover:text-fg">
          <IconTerminal className="mr-1 inline h-3 w-3 align-text-bottom" aria-hidden />
          Check from your terminal or editor
        </summary>
        <ul className="mt-2 space-y-2 text-2xs text-fg-muted">
          {[
            { id: 'ingest', what: 'Reports', cli: cliIngest, mcp: mcpIngest },
            { id: 'dispatch', what: 'Fixes', cli: cliDispatch, mcp: mcpDispatch },
          ].map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="w-12 shrink-0 text-fg-secondary">{row.what}</span>
              <code className="text-fg">{row.cli}</code>
              <Btn kind="bring" glyph="copy" size="sm" variant="ghost" onClick={() => void copyCmd(row.cli, row.id)} aria-label={`Copy ${row.cli}`}>
                <IconCopy className="h-3.5 w-3.5" aria-hidden />
                {copied === row.id ? 'Copied' : 'Copy'}
              </Btn>
              <span>
                or ask your editor: <code>{row.mcp}</code>
              </span>
            </li>
          ))}
        </ul>
      </details>
    </PanelShell>
  )
}
