/**
 * FILE: apps/admin/src/components/settings/AcceptanceCheckSettingsCard.tsx
 * PURPOSE: Settings → Web tools → "Acceptance checks" (delegated decision D20). Whether triage
 *          makes an acceptance check from a new report's acceptance criteria: off (default),
 *          review (made, runs once a person approves it) or auto (made and run at once). In every
 *          mode a check counts as proof of a fix only after a person approved it once.
 *
 *          Reads and writes `project_settings.acceptance_check_mode` through GET / PUT
 *          /v1/admin/projects/:id/acceptance-checks/settings. Only an owner or admin changes it;
 *          everyone else sees it read-only. It sits in Web tools because the check runs on
 *          Firecrawl against the app's own web address.
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { ErrorAlert, InfoHint, SegmentedControl, Skeleton } from '../ui'
import { SettingsRow, SettingValue } from './SettingsRow'
import { MODE_LABEL, MODE_NAME, type AcceptanceMode, type AcceptanceSettingsResponse } from '../../lib/acceptanceCheck'

const MODES: readonly AcceptanceMode[] = ['off', 'review', 'auto']
const DOCS_HREF = 'https://kensaur.us/mushi-mushi/docs/admin/acceptance-checks'

export function AcceptanceCheckSettingsCard({ projectId, id }: { projectId: string | null; id?: string }) {
  const toast = useToast()
  const [settings, setSettings] = useState<AcceptanceSettingsResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const path = projectId ? `/v1/admin/projects/${projectId}/acceptance-checks/settings` : null

  const load = useCallback(async () => {
    if (!path) return
    setLoadError(null)
    const res = await apiFetch<AcceptanceSettingsResponse>(path)
    if (!res.ok || !res.data) {
      setLoadError(res.error?.message ?? 'Could not load the acceptance check setting')
      return
    }
    setSettings(res.data)
  }, [path])

  useEffect(() => {
    void load()
  }, [load])

  async function change(mode: AcceptanceMode) {
    if (!path || !settings || mode === settings.mode) return
    setSaving(true)
    const res = await apiFetchMutate(path, { method: 'PUT', body: JSON.stringify({ mode }) })
    setSaving(false)
    if (!res.ok) {
      toast.error('Could not change the setting', res.error?.message)
      return
    }
    setSettings({ ...settings, mode })
    toast.success(`Acceptance checks at triage: ${MODE_NAME[mode]}`)
  }

  if (!projectId) return null
  // Who may not change it, or a server without it yet, reads the choice (ADR 0147: no dead buttons).
  const readOnly = !settings || !settings.ready || !settings.canChange
  return (
    <SettingsRow
      id={id}
      title="Make an acceptance check at triage"
      purpose={
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {/* Short name on screen, the rule in the (i) (text walls round 3); "a person approves" stays visible. */}
          <span>Counts once a person approves</span>
          <InfoHint content="Turns a report's acceptance criteria into a check that runs on your app. It counts as proof of a fix only after a person approves it. A reporter can list acceptance criteria (Acceptance: …). Mushi Mushi writes a check from them and runs it daily against your app's web address. It must fail before the fix goes live and pass after, so it can tell the bug from the fix. A check made at triage proves nothing until a person approves it once on the bug page or in the QA review queue. Off: only when someone asks on the bug page. Review: made, and runs once approved. Auto: made and run at once. Each check uses your AI budget once." />
        </span>
      }
      note={
        settings ? (
          <>
            <span className="block" data-testid="acceptance-mode-line">
              {MODE_LABEL[settings.mode]}{' '}
              <a href={DOCS_HREF} target="_blank" rel="noreferrer" className="underline hover:text-fg-secondary">
                How acceptance checks work
              </a>
            </span>
            {!settings.ready ? (
              <span className="block">This setting becomes available after the next server update.</span>
            ) : !settings.canChange ? (
              <span className="block">Only an owner or admin can change this.</span>
            ) : null}
          </>
        ) : undefined
      }
      action={
        readOnly ? (
          settings ? <SettingValue>{MODE_NAME[settings.mode]}</SettingValue> : loadError ? null : <Skeleton className="h-8 w-40" />
        ) : (
          <SegmentedControl
            ariaLabel="Make an acceptance check at triage"
            value={settings.mode}
            options={MODES.map((m) => ({ id: m, label: MODE_NAME[m] }))}
            disabled={saving}
            onChange={(m) => void change(m)}
          />
        )
      }
      below={loadError ? <ErrorAlert title="Acceptance checks" message={loadError} onRetry={() => void load()} /> : undefined}
    />
  )
}
