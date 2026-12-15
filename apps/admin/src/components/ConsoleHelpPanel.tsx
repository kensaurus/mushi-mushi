/**
 * FILE: apps/admin/src/components/ConsoleHelpPanel.tsx
 * PURPOSE: The console help index (Cmd+K answers), shared by every workspace.
 *          It lives on Health › Mushi Mushi's AI & jobs beside the server
 *          doctor, for Mushi staff only (re-check 2026-12-01, U13: it sat in
 *          one app's Settings).
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch, apiFetchMutate } from '../lib/supabase'
import { useEntitlements } from '../lib/useEntitlements'
import { consoleDate } from '../lib/format'
import { HelpNote } from './ui/HelpNote'
import { Btn, Section } from './ui'

interface Status {
  chunkCount: number
  lastUpdated: string | null
  schemaPending?: boolean
}

/**
 * The index is shared by every workspace and the rebuild spends platform
 * embedding budget, so the server lets only super-admins start it, and only
 * they see the card (everyone else saw one ending "Nothing to do here",
 * first-time user test 2026-10-28).
 */
export function ConsoleHelpIndex() {
  const { isSuperAdmin } = useEntitlements()
  return isSuperAdmin ? <ConsoleHelpPanel /> : null
}

function ConsoleHelpPanel() {
  const [status, setStatus] = useState<Status | null>(null)
  const [loading, setLoading] = useState(true)
  const [rebuilding, setRebuilding] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await apiFetch<Status>('/v1/admin/console-knowledge/status')
    if (res.ok && res.data) setStatus(res.data)
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function rebuild() {
    setRebuilding(true)
    setMessage(null)
    const res = await apiFetchMutate<{ upserted?: number; data?: { upserted?: number } }>(
      '/v1/admin/console-knowledge/rebuild',
      { method: 'POST', body: '{}' },
    )
    setRebuilding(false)
    if (res.ok) {
      const upserted = res.data?.upserted ?? res.data?.data?.upserted
      setMessage(`Indexed ${upserted ?? '—'} chunks.`)
      void load()
    } else {
      setMessage(res.error?.message ?? 'Rebuild failed')
    }
  }

  return (
    <Section id="console-help-index" title="Console help index (only you see this)" freshness={{ at: status?.lastUpdated ?? null, isValidating: loading }}>
      <HelpNote className="mb-3">
        Powers Cmd+K natural-language answers (how-to steps and page deep links). It is
        shared by every workspace and rebuilt after admin copy or recipe changes.
      </HelpNote>
      {loading ? (
        <p className="text-xs text-fg-faint">Loading…</p>
      ) : (
        <p className="text-xs text-fg mb-3">
          {status?.schemaPending
            ? 'Migration pending — run deploy first.'
            : `${status?.chunkCount ?? 0} passages · last updated ${status?.lastUpdated ? consoleDate(status.lastUpdated, { time: true }) : 'never'}`}
        </p>
      )}
      <Btn kind="run" variant="ghost" size="sm" disabled={rebuilding || status?.schemaPending} onClick={() => void rebuild()}>
        {rebuilding ? 'Rebuilding…' : 'Rebuild console help index'}
      </Btn>
      {message && <p className="text-2xs text-fg-muted mt-2">{message}</p>}
    </Section>
  )
}
