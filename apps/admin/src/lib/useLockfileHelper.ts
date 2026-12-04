/**
 * FILE: apps/admin/src/lib/useLockfileHelper.ts
 * PURPOSE: "Add the lockfile workflow" in one click (ADR 0108). The console used
 *          to show the ADR 0019 workflow as YAML to copy, and no app had added
 *          it, so every SDK upgrade PR arrived without its lockfile and failed
 *          a frozen install until someone fixed it by hand.
 *
 * GET  /v1/admin/projects/:pid/sdk-upgrade/lockfile-helper → present | pr_open | missing
 * POST /v1/admin/projects/:pid/sdk-upgrade/lockfile-helper → opens the PR (or reuses it)
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch, apiFetchMutate } from './supabase'
import { describeActionError } from './actionError'

type ServerState =
  | { state: 'present'; repo?: string }
  | { state: 'pr_open' | 'pr_opened'; prUrl: string; prNumber: number; repo?: string }
  | { state: 'missing'; repo?: string }

export type LockfileHelperUi =
  | { kind: 'unknown' }
  | { kind: 'checking' }
  | { kind: 'present'; repo?: string }
  | { kind: 'missing'; repo?: string }
  | { kind: 'opening' }
  | { kind: 'pr'; prUrl: string; prNumber: number; justOpened: boolean; repo?: string }
  | { kind: 'error'; message: string }

/** @internal Exported for tests only. */
export function toLockfileHelperUi(data: ServerState): LockfileHelperUi {
  if (data.state === 'present') return { kind: 'present', repo: data.repo }
  if (data.state === 'missing') return { kind: 'missing', repo: data.repo }
  return { kind: 'pr', prUrl: data.prUrl, prNumber: data.prNumber, justOpened: data.state === 'pr_opened', repo: data.repo }
}

/**
 * `check`: read the repo's state on mount (only where the answer changes what
 * the row shows, so a page of apps does not call GitHub once per row).
 */
export function useLockfileHelper(projectId: string | null | undefined, opts: { check?: boolean } = {}) {
  const [ui, setUi] = useState<LockfileHelperUi>({ kind: 'unknown' })
  const path = projectId ? `/v1/admin/projects/${projectId}/sdk-upgrade/lockfile-helper` : null

  useEffect(() => {
    if (!path || !opts.check) return
    let live = true
    setUi({ kind: 'checking' })
    void apiFetch<ServerState>(path).then((res) => {
      if (!live) return
      setUi(res.ok && res.data ? toLockfileHelperUi(res.data) : { kind: 'unknown' })
    })
    return () => {
      live = false
    }
  }, [path, opts.check])

  const open = useCallback(async () => {
    if (!path) return
    setUi({ kind: 'opening' })
    const res = await apiFetchMutate<ServerState>(path, { method: 'POST' })
    if (!res.ok || !res.data) {
      setUi({ kind: 'error', message: describeActionError(res.error, 'the PR could not be opened') })
      return
    }
    setUi(toLockfileHelperUi(res.data))
  }, [path])

  return { ui, open }
}
