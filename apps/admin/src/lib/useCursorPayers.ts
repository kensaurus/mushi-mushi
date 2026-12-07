/**
 * FILE: apps/admin/src/lib/useCursorPayers.ts
 * PURPOSE: The saved Cursor accounts a fix dialog can offer under Who pays.
 *          Loads them when this app's fixes run on Cursor, or when a retry
 *          forces Cursor. The key itself never leaves this hook.
 */

import { useEffect, useState } from 'react'
import { apiFetch } from './supabase'
import { whoPaysAccounts, type WhoPaysAccount } from './whoPaysChoice'

export function useCursorPayers(projectId: string | null | undefined, opts?: { force?: boolean }): WhoPaysAccount[] {
  const force = opts?.force === true
  const [rows, setRows] = useState<WhoPaysAccount[]>([])
  useEffect(() => {
    if (!projectId) {
      setRows([])
      return
    }
    let alive = true
    void (async () => {
      if (!force) {
        const agent = await apiFetch<{ agent?: string }>(`/v1/admin/projects/${projectId}/fix-agent`)
        if (!alive) return
        if (!agent.ok || agent.data?.agent !== 'cursor_cloud') {
          setRows([])
          return
        }
      }
      const keys = await apiFetch<{ keys?: Record<string, unknown>[] }>('/v1/admin/byok/keys')
      if (!alive) return
      setRows(keys.ok && Array.isArray(keys.data?.keys) ? whoPaysAccounts(keys.data.keys) : [])
    })()
    return () => {
      alive = false
    }
  }, [projectId, force])
  return rows
}
