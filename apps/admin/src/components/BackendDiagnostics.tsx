/**
 * FILE: apps/admin/src/components/BackendDiagnostics.tsx
 * PURPOSE: Reusable diagnostics component that checks backend connectivity.
 *          Tests Supabase REST, Auth, and Edge Functions health endpoints.
 *          Used on SetupGatePage, SettingsPage, and OnboardingPage.
 */

import { useState, useCallback } from 'react'
import { Btn } from './ui'
import { NO_CONNECTION, noNetwork } from '../lib/connection'
import { STATUS_WORD, StatusMark, type RunStatus } from './signal/StatusMark'
import {
  isCloudMode,
  RESOLVED_SUPABASE_URL as SUPABASE_URL,
  RESOLVED_SUPABASE_ANON_KEY as SUPABASE_ANON_KEY,
  RESOLVED_API_URL as API_URL,
} from '../lib/env'
import { Sign } from './signal/Sign'

interface Check {
  id: string
  label: string
  description: string
  status: 'pending' | 'running' | 'pass' | 'fail' | 'warn'
  detail?: string
  latencyMs?: number
}

const cloud = isCloudMode()

async function timedFetch(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; ms: number; body?: string }> {
  const t0 = performance.now()
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) })
    const ms = Math.round(performance.now() - t0)
    const body = await res.text().catch(() => '')
    return { ok: res.ok, status: res.status, ms, body }
  } catch (err) {
    const ms = Math.round(performance.now() - t0)
    return { ok: false, status: 0, ms, body: err instanceof Error ? err.message : 'Unknown error' }
  }
}

interface BackendDiagnosticsProps {
  compact?: boolean
  className?: string
}

export function BackendDiagnostics({ compact, className = '' }: BackendDiagnosticsProps) {
  // Plain names: a new user on Set up read "Authentication (GoTrue)" and
  // "LLM pipeline and report ingest" (first-time user test, 2026-10-28).
  const [checks, setChecks] = useState<Check[]>([
    { id: 'supabase', label: cloud ? "Mushi Mushi's database" : 'Your Supabase database', description: 'Where your bugs and settings are kept', status: 'pending' },
    { id: 'auth', label: 'Sign-in', description: 'Logging in and signing up', status: 'pending' },
    { id: 'edge', label: 'Bug intake and AI', description: 'Receives bug reports and runs the AI', status: 'pending' },
  ])
  const [running, setRunning] = useState(false)

  const update = useCallback((id: string, patch: Partial<Check>) => {
    setChecks((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)))
  }, [])

  const runChecks = useCallback(async () => {
    // Without a network nothing is known about the services.
    if (noNetwork()) {
      setChecks((prev) => prev.map((c) => ({ ...c, status: 'pending' as const, detail: NO_CONNECTION, latencyMs: undefined })))
      return
    }
    setRunning(true)
    setChecks((prev) => prev.map((c) => ({ ...c, status: 'running' as const, detail: undefined, latencyMs: undefined })))

    // Check 1: Supabase REST — any HTTP response (even 401) means the API is reachable
    update('supabase', { status: 'running' })
    const rest = await timedFetch(`${SUPABASE_URL}/rest/v1/`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
    })
    const restReachable = rest.status > 0
    update('supabase', {
      status: restReachable ? 'pass' : 'fail',
      latencyMs: rest.ms,
      detail: restReachable ? `${rest.ms}ms` : `Unreachable — ${rest.body?.slice(0, 100)}`,
    })

    // Check 2: Auth (GoTrue)
    update('auth', { status: 'running' })
    const auth = await timedFetch(`${SUPABASE_URL}/auth/v1/health`, {
      headers: SUPABASE_ANON_KEY ? { apikey: SUPABASE_ANON_KEY } : {},
    })
    const authReachable = auth.ok || auth.status === 401
    update('auth', {
      status: authReachable ? 'pass' : 'fail',
      latencyMs: auth.ms,
      detail: authReachable ? `${auth.ms}ms` : `HTTP ${auth.status || 'unreachable'} — ${auth.body?.slice(0, 100)}`,
    })

    // Check 3: Edge Functions health
    update('edge', { status: 'running' })
    const edge = await timedFetch(`${API_URL}/health`)
    if (edge.ok) {
      update('edge', { status: 'pass', latencyMs: edge.ms, detail: `${edge.ms}ms` })
    } else {
      const altEdge = await timedFetch(`${SUPABASE_URL}/functions/v1/api/health`)
      update('edge', {
        status: altEdge.ok ? 'pass' : 'fail',
        latencyMs: altEdge.ok ? altEdge.ms : edge.ms,
        detail: altEdge.ok
          ? `${altEdge.ms}ms (via fallback path)`
          : `HTTP ${edge.status || 'unreachable'} — Edge Functions may not be deployed. Run: npx supabase functions deploy api`,
      })
    }

    setRunning(false)
  }, [update])

  const allPassed = checks.every((c) => c.status === 'pass')
  const anyFailed = checks.some((c) => c.status === 'fail')
  const anyPending = checks.some((c) => c.status === 'pending')

  // The console's status marks (2026-11-18): running pulses, ✓ pass, ✕ fail, ⧗ warn, ○ not run.
  const CHECK_STATUS: Record<Check['status'], RunStatus> = { pass: 'passed', fail: 'failed', warn: 'slow', running: 'running', pending: 'idle' }
  const statusIcon = (status: Check['status']) => <StatusMark status={CHECK_STATUS[status]} label={STATUS_WORD[CHECK_STATUS[status]]} />
  const overall: RunStatus = running ? 'running' : anyPending ? 'idle' : allPassed ? 'passed' : anyFailed ? 'failed' : 'slow'

  if (compact) {
    return (
      <div className={`flex items-center gap-2 ${className}`}>
        <StatusMark status={overall} />
        <span className="text-sm text-fg-secondary">
          {anyPending ? 'Not checked yet' : allPassed ? 'Working: every service answered' : 'Needs attention: a service did not answer'}
        </span>
        <button
          type="button"
          onClick={runChecks}
          disabled={running}
          className="text-sm text-accent-foreground hover:text-accent disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface rounded-sm motion-safe:transition-opacity motion-safe:active:scale-[0.97]"
        >
          {running ? 'Checking…' : anyPending ? 'Run check' : 'Re-check'}
        </button>
      </div>
    )
  }

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-fg-secondary">
          {cloud ? 'Mushi Mushi Cloud' : 'Connection Health'}
        </h3>
        <Btn kind="run" variant="ghost" size="sm" onClick={runChecks} disabled={running} loading={running}>
          {anyPending ? 'Run the checks' : 'Check again'}
        </Btn>
      </div>

      <div className="divide-y divide-edge-subtle">
        {checks.map((check) => (
          <div key={check.id} className="flex items-start gap-2.5 py-2">
            <span className="mt-0.5 text-sm leading-none">{statusIcon(check.status)}</span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-fg">{check.label}</span>
                {check.latencyMs !== undefined && check.status === 'pass' && (
                  <span className="text-2xs text-fg-faint">{check.latencyMs}ms</span>
                )}
              </div>
              <p className="text-xs text-fg-muted">{check.description}</p>
              {check.detail && (check.status === 'fail' || check.status === 'pending') && (
                <p className={`text-xs mt-1 wrap-break-word ${check.status === 'fail' ? 'text-danger' : 'text-fg-secondary'}`}>{check.detail}</p>
              )}
            </div>
          </div>
        ))}
      </div>

      {allPassed && (
        <p className="text-xs text-ok flex items-center gap-1.5">
          <Sign char="✓" /> All systems are reachable and healthy
        </p>
      )}
    </div>
  )
}
