/**
 * FILE: apps/admin/src/lib/useCursorPayers.ts
 * PURPOSE: Cursor accounts one app may bill, from the project-scoped payer
 *          list. A project change clears the previous app's accounts before
 *          the next list arrives. The key itself is not in the response.
 */

import { useEffect, useState } from 'react'
import { apiFetch } from './supabase'
import { CURSOR_PAYERS_IDLE, type CursorPayersState, type WhoPaysAccount } from './whoPaysChoice'

export function useCursorPayers(projectId: string | null | undefined, opts?: { force?: boolean }): CursorPayersState {
  const force = opts?.force === true
  const [state, setState] = useState<CursorPayersState>(CURSOR_PAYERS_IDLE)
  useEffect(() => {
    if (!projectId) {
      setState(CURSOR_PAYERS_IDLE)
      return
    }
    let alive = true
    setState({ accounts: [], defaultId: null, loading: true, error: null, cursor: force })
    void (async () => {
      if (!force) {
        const agent = await apiFetch<{ agent?: string }>(`/v1/admin/projects/${projectId}/fix-agent`)
        if (!alive) return
        if (!agent.ok || agent.data?.agent !== 'cursor_cloud') {
          setState(CURSOR_PAYERS_IDLE)
          return
        }
      }
      const res = await apiFetch<{ accounts?: WhoPaysAccount[]; defaultId?: string | null }>(`/v1/admin/projects/${projectId}/cursor-payers`)
      if (!alive) return
      if (!res.ok) {
        setState({ accounts: [], defaultId: null, loading: false, error: res.error?.message ?? 'Could not load Cursor accounts.', cursor: true })
        return
      }
      const accounts = Array.isArray(res.data?.accounts) ? res.data.accounts.map((a) => ({ ...a, error: null })) : []
      const defaultId = typeof res.data?.defaultId === 'string' ? res.data.defaultId : (accounts[0]?.id ?? null)
      setState({ accounts, defaultId, loading: false, error: null, cursor: true })
    })()
    return () => {
      alive = false
    }
  }, [projectId, force])
  return state
}
