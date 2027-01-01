/**
 * FILE: apps/admin/src/components/settings/LifecycleEmailsToggle.tsx
 * PURPOSE: Account-level switch for the setup emails (day-0 welcome, day-2
 *          nudge, day-7 check-in — docs/plan-gtm.md Workstream B §3) and the
 *          "a bug needs you" emails (ADR 0159).
 *
 *          Reads/writes `GET/PUT /v1/admin/me/lifecycle-emails { enabled }`.
 *          Account-scoped, so it saves on toggle instead of riding the
 *          project settings form's Save button, and sends no tenant headers.
 *          The unsubscribe link in each email flips the same flag.
 */

import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { Toggle } from '../ui'
import { SettingsRow } from './SettingsRow'

interface LifecycleEmailsState {
  enabled: boolean
}

const PATH = '/v1/admin/me/lifecycle-emails'

export function LifecycleEmailsToggle() {
  const toast = useToast()
  const { data, loading, error, reload } = usePageData<LifecycleEmailsState>(PATH, { scope: 'none' })
  const [pending, setPending] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)

  const enabled = pending ?? data?.enabled ?? true

  async function setEnabled(next: boolean) {
    setPending(next)
    setSaving(true)
    const res = await apiFetch<LifecycleEmailsState>(PATH, {
      method: 'PUT',
      body: JSON.stringify({ enabled: next }),
      scope: 'none',
      idempotencyKey: crypto.randomUUID(),
    })
    setSaving(false)
    if (res.ok) {
      toast.success(next ? 'Emails on' : 'Emails off')
      setPending(null)
      reload()
    } else {
      setPending(null)
      toast.error('Could not update these emails', res.error?.message)
    }
  }

  return (
    <SettingsRow
      title="Emails from Mushi Mushi"
      tag="Setup and bugs"
      purpose="A short series while you set up: a welcome with your snippet, a nudge if no report has arrived after two days, and a one-question check-in after a week. Later, a note when a bug needs you and you set up no phone notices and no team channel: at most one a day. No marketing list, no tracking pixels."
      status={
        error ? (
          <p className="text-xs text-danger">
            Couldn&apos;t load this setting.{' '}
            <button type="button" onClick={reload} className="underline underline-offset-2 hover:text-fg">
              Retry
            </button>
          </p>
        ) : undefined
      }
      action={
        <Toggle
          ariaLabel="Emails from Mushi Mushi"
          label={enabled ? 'On' : 'Off'}
          checked={enabled}
          disabled={loading || saving || Boolean(error)}
          onChange={(next) => void setEnabled(next)}
        />
      }
    />
  )
}
