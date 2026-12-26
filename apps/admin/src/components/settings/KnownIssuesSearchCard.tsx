/**
 * FILE: apps/admin/src/components/settings/KnownIssuesSearchCard.tsx
 * PURPOSE: Settings → Web tools → "Search the web for known fixes". The
 *          per-project opt-in for "Others who hit this" on error reports
 *          (_shared/known-issues.ts): after classification, the report's
 *          error message, with IDs, URLs and long numbers removed, goes to
 *          Firecrawl to search GitHub and Stack Overflow. Off by default,
 *          because Firecrawl is a third party.
 *
 *          Reads and writes `known_issues_search_enabled` through
 *          GET / PATCH /v1/admin/settings (project admins only on write).
 *          It sits outside FirecrawlPanel's BYOK lock: Mushi's shared
 *          Firecrawl key powers it too.
 */

import { useCallback, useEffect, useState } from 'react'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useEntitlements } from '../../lib/useEntitlements'
import { ErrorAlert, InfoHint, Toggle } from '../ui'
import { SettingsRow, SettingValue } from './SettingsRow'

interface KnownIssuesSettings {
  known_issues_search_enabled?: boolean
}

export function KnownIssuesSearchCard({ projectId, id }: { projectId: string | null; id?: string }) {
  const toast = useToast()
  // The server takes this from an owner or admin; anyone else reads what is saved.
  const maySettle = mayManageActiveOrg(useEntitlements().projectRole)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  // False when the server has no such column yet (migration not applied).
  const [available, setAvailable] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoadError(null)
    const res = await apiFetch<KnownIssuesSettings>('/v1/admin/settings')
    if (!res.ok) {
      setLoadError(res.error?.message ?? 'Could not load the known-fix search setting')
      return
    }
    const value = res.data?.known_issues_search_enabled
    setAvailable(typeof value === 'boolean')
    setEnabled(value === true)
  }, [])

  useEffect(() => {
    void load()
  }, [load, projectId])

  async function change(next: boolean) {
    setSaving(true)
    const res = await apiFetch('/v1/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ known_issues_search_enabled: next }),
    })
    setSaving(false)
    if (!res.ok) {
      toast.error('Could not change the known-fix search', res.error?.message)
      return
    }
    setEnabled(next)
    toast.success(next ? 'Known-fix search is on' : 'Known-fix search is off')
  }

  return (
    <SettingsRow
      id={id}
      title="Search the web for known fixes"
      purpose={
        // One line + (i): the full rule ran four lines (round-3 review 2026-11-19).
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {/* Short name on screen, the rule in the (i) (text walls round 3). */}
          <span>On GitHub and Stack Overflow, through Firecrawl</span>
          <InfoHint content="Off by default. Searches GitHub and Stack Overflow for fixes to the same error, through Firecrawl. When on, Mushi Mushi sends the error message from each error report to Firecrawl, with IDs, URLs and long numbers removed, to search GitHub and Stack Overflow (issues, merged fixes, docs) for known fixes, after classification and when someone presses Search again. The top results appear on the report under “Others who hit this”. A fix started with little code context sends the same error message to find related fixes. The report's summary and description never go to Firecrawl." />
        </span>
      }
      note={maySettle ? undefined : 'Only an owner or admin can change this.'}
      action={
        maySettle ? (
          <Toggle
            ariaLabel="Search the web for known fixes"
            checked={enabled === true}
            disabled={enabled === null || saving || !available}
            onChange={(next) => void change(next)}
          />
        ) : enabled !== null && available ? (
          <SettingValue>{enabled ? 'On' : 'Off'}</SettingValue>
        ) : null
      }
      below={
        <>
          {!available && enabled !== null ? (
            <p className="text-xs text-fg-faint">This setting becomes available after the next server update.</p>
          ) : null}
          {loadError ? <ErrorAlert title="Known-fix search" message={loadError} onRetry={() => void load()} /> : null}
        </>
      }
    />
  )
}
