/**
 * FILE: apps/admin/src/lib/useFreshScreenshot.ts
 * PURPOSE: A report's screenshot link works for at most an hour (the server
 *          signs it when the report is read). When the picture fails to load,
 *          read the report once more for a fresh link and try again, once.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from './supabase'

export function useFreshScreenshot(reportId: string | null | undefined, url: string | null | undefined) {
  const [src, setSrc] = useState<string | null>(url ?? null)
  const tried = useRef(false)

  useEffect(() => {
    setSrc(url ?? null)
    tried.current = false
  }, [reportId, url])

  const onError = useCallback(async () => {
    if (tried.current || !reportId) return
    tried.current = true
    const res = await apiFetch<{ screenshot_url?: string | null }>(`/v1/admin/reports/${reportId}?seen=0`, { cache: 'no-store' })
    const next = res.ok ? (res.data?.screenshot_url ?? null) : null
    if (next) setSrc(next)
  }, [reportId])

  return { src, onError }
}
