/**
 * FILE: apps/admin/src/lib/dispatchFix.ts
 * PURPOSE: React hook for dispatching agentic fixes (V5.3 §2.10, M5+M8).
 *          Subscribes to the SSE stream when available, falls back to polling
 *          if the stream errors (so older Edge Function deployments still work).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch, supabase } from './supabase'
import { RESOLVED_API_URL } from './env'
import { openSseStream } from './sseClient'
import { withAguiHandler } from './agui'
import { trackSelf } from './track'
import { dispatchErrorText } from './dispatchConfirm'

type DispatchStatus =
  | 'idle'
  | 'queueing'
  | 'queued'
  | 'running'
  | 'completed'
  | 'completed_no_pr'
  | 'skipped'
  | 'failed'

export interface DispatchState {
  status: DispatchStatus
  dispatchId?: string
  prUrl?: string
  error?: string
}

interface DispatchResponse {
  dispatchId: string
  status:
    | 'queued'
    | 'running'
    | 'completed'
    | 'completed_no_pr'
    | 'failed'
    | 'cancelled'
    | 'skipped'
    | 'skipped_no_sandbox'
  pr_url?: string | null
  error?: string | null
}

interface StatusEventPayload {
  status:
    | 'queued'
    | 'running'
    | 'completed'
    | 'completed_no_pr'
    | 'failed'
    | 'cancelled'
    | 'skipped'
    | 'skipped_no_sandbox'
  fixAttemptId?: string
  prUrl?: string | null
  error?: string | null
}

const POLL_INTERVAL_MS = 2_500
const POLL_MAX_MS = 10 * 60 * 1000
/** One lost read says nothing about the fix, so this many in a row are allowed. */
const MAX_LOST_READS = 5
/** A run that was asked not to open a pull request ends with no reason of its own. */
const NO_PR_FALLBACK = 'The agent finished and opened no pull request. What it did is in this bug’s fix history.'

export function useDispatchFix(reportId: string, projectId: string) {
  const [state, setState] = useState<DispatchState>({ status: 'idle' })
  const cancelled = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  // Tracks whether a terminal SSE event arrived for the current dispatch.
  // Reset on each dispatch() call so onClose can decide whether to fall back
  // to polling. Without this, a normal stream end (server restart, idle LB
  // timeout, deploy) leaves the UI stuck on 'queued'/'running' forever.
  const reachedTerminal = useRef(false)

  useEffect(() => () => {
    cancelled.current = true
    abortRef.current?.abort()
  }, [])

  const poll = useCallback(async (dispatchId: string, startedAt: number, lostReads = 0) => {
    if (cancelled.current) return
    if (Date.now() - startedAt > POLL_MAX_MS) {
      setState(s => ({ ...s, status: 'failed', error: s.status === 'running' ? 'No result after 10 minutes. The agent may still be working: the Fixes page shows it.' : 'The fix did not start within 10 minutes' }))
      return
    }
    const res = await apiFetch<DispatchResponse>(`/v1/admin/fixes/dispatch/${dispatchId}`)
    if (!res.ok || !res.data) {
      if (lostReads < MAX_LOST_READS) {
        setTimeout(() => poll(dispatchId, startedAt, lostReads + 1), POLL_INTERVAL_MS)
        return
      }
      setState(s => ({ ...s, status: 'failed', error: 'Could not read whether the fix started' }))
      return
    }
    if (res.data.status === 'completed') {
      reachedTerminal.current = true
      setState({ status: 'completed', dispatchId, prUrl: res.data.pr_url ?? undefined })
      return
    }
    if (res.data.status === 'completed_no_pr') {
      reachedTerminal.current = true
      setState({ status: 'completed_no_pr', dispatchId, error: res.data.error ?? NO_PR_FALLBACK })
      return
    }
    if (res.data.status === 'failed' || res.data.status === 'cancelled') {
      reachedTerminal.current = true
      setState({ status: 'failed', dispatchId, error: res.data.error ?? `Fix ${res.data.status}` })
      return
    }
    if (res.data.status === 'skipped' || res.data.status === 'skipped_no_sandbox') {
      // Terminal: the worker declined (budget, approval, unsupported agent,
      // sandbox policy, no context). Without this branch the poll loop spun
      // for the full 10 minutes and then reported a bogus timeout.
      reachedTerminal.current = true
      setState({ status: 'skipped', dispatchId, error: res.data.error ?? 'Fix skipped: the reason is on the bug' })
      return
    }
    setState(s => ({ ...s, status: res.data!.status as DispatchStatus, dispatchId }))
    setTimeout(() => poll(dispatchId, startedAt), POLL_INTERVAL_MS)
  }, [])

  const subscribeStream = useCallback(async (dispatchId: string) => {
    if (cancelled.current) return
    const { data: session } = await supabase.auth.getSession()
    const bearer = session.session?.access_token
    if (!bearer) {
      poll(dispatchId, Date.now())
      return
    }
    const ctrl = new AbortController()
    abortRef.current = ctrl
    // Guard against double-polling. Even though `openSseStream` now uses
    // `onClose` as its single closure signal, an unexpected throw (bug in the
    // event parser, a downstream consumer mutation, etc.) could still trigger
    // both `onClose` and the catch block. Two parallel poll() loops for the
    // same dispatchId would double the API rate and cause UI flicker.
    let pollStarted = false
    const startPolling = () => {
      if (pollStarted || cancelled.current || reachedTerminal.current) return
      pollStarted = true
      poll(dispatchId, Date.now())
    }
    try {
      await openSseStream({
        url: `${RESOLVED_API_URL}/v1/admin/fixes/dispatch/${dispatchId}/stream`,
        bearer,
        signal: ctrl.signal,
        onEvent: withAguiHandler(
          (env) => {
            if (cancelled.current) return
            switch (env.type) {
              case 'run.status': {
                const payload = env.payload as { status: string }
                if (payload?.status) {
                  setState(s => ({ ...s, status: payload.status as DispatchStatus, dispatchId }))
                }
                break
              }
              case 'run.completed': {
                const payload = env.payload as { output?: { prUrl?: string | null } }
                reachedTerminal.current = true
                setState({ status: 'completed', dispatchId, prUrl: payload?.output?.prUrl ?? undefined })
                break
              }
              case 'run.failed': {
                const payload = env.payload as { code?: string; message?: string }
                reachedTerminal.current = true
                setState({ status: 'failed', dispatchId, error: payload?.message ?? payload?.code ?? 'Failed' })
                break
              }
              default:
                break
            }
          },
          (e) => {
            if (cancelled.current) return
            if (e.event === 'status') {
              try {
                const p = JSON.parse(e.data) as StatusEventPayload
                if (p.status === 'completed') {
                  reachedTerminal.current = true
                  setState({ status: 'completed', dispatchId, prUrl: p.prUrl ?? undefined })
                } else if (p.status === 'completed_no_pr') {
                  reachedTerminal.current = true
                  setState({ status: 'completed_no_pr', dispatchId, error: p.error ?? NO_PR_FALLBACK })
                } else if (p.status === 'failed' || p.status === 'cancelled') {
                  reachedTerminal.current = true
                  setState({ status: 'failed', dispatchId, error: p.error ?? `Fix ${p.status}` })
                } else if (p.status === 'skipped' || p.status === 'skipped_no_sandbox') {
                  reachedTerminal.current = true
                  setState({ status: 'skipped', dispatchId, error: p.error ?? 'Fix skipped: the reason is on the bug' })
                } else {
                  setState(s => ({ ...s, status: p.status as DispatchStatus, dispatchId }))
                }
              } catch {
                // malformed payload — ignore, rely on next event
              }
            }
          },
        ),
        onClose: (reason, err) => {
          if (cancelled.current || reachedTerminal.current) return
          // 'abort' means the user (or unmount) cancelled — never fall back.
          // Both 'error' AND 'end' need polling fallback: a normal close before
          // a terminal event (server restart, LB idle timeout, deploy) would
          // otherwise leave the UI stuck on 'queued'/'running' forever.
          if (reason === 'abort') return
          const detail = reason === 'error'
            ? (err instanceof Error ? err.message : String(err))
            : 'stream closed normally before terminal event'
          console.warn(`SSE stream closed (${reason}): ${detail} — falling back to polling`)
          startPolling()
        },
      })
    } catch {
      startPolling()
    }
  }, [poll])

  const dispatch = useCallback(async (options?: { agentOverride?: string; targetRepoId?: string; instructions?: string; cursorKeyId?: string }): Promise<{ ok: true; dispatchId: string } | { ok: false; error: string }> => {
    cancelled.current = false
    reachedTerminal.current = false
    setState({ status: 'queueing' })
    const res = await apiFetch<{ dispatchId: string; status: string; createdAt: string }>(
      '/v1/admin/fixes/dispatch',
      {
        method: 'POST',
        body: JSON.stringify({
          reportId,
          projectId,
          ...(options?.agentOverride ? { agentOverride: options.agentOverride } : {}),
          // project_repos.id of the repo the PR opens against; omitted, the
          // server uses the project's primary repo.
          ...(options?.targetRepoId ? { targetRepoId: options.targetRepoId } : {}),
          // "Start a fix" instructions: the agent reads them as what a person asked for.
          ...(options?.instructions ? { instructions: options.instructions } : {}),
          ...(options?.cursorKeyId ? { cursorKeyId: options.cursorKeyId } : {}),
        }),
      },
    )
    if (!res.ok || !res.data) {
      // Plain English for the chip; the code used to lead it
      // ("AUTOFIX_DISABLED: Enable Autofix in project settings first").
      const error = dispatchErrorText((res as { error?: { code?: string; message?: string } }).error)
      setState({ status: 'failed', error })
      return { ok: false, error }
    }
    const { dispatchId } = res.data
    trackSelf('fix_dispatched', { report_id: reportId, agent: options?.agentOverride ?? 'default' })
    setState({ status: 'queued', dispatchId })
    void subscribeStream(dispatchId)
    return { ok: true, dispatchId }
  }, [reportId, projectId, subscribeStream])

  const cancel = useCallback(() => {
    cancelled.current = true
    abortRef.current?.abort()
    setState({ status: 'idle' })
  }, [])

  return { state, dispatch, cancel }
}
