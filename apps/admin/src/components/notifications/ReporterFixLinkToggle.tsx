/**
 * FILE: apps/admin/src/components/notifications/ReporterFixLinkToggle.tsx
 * PURPOSE: The switch for `reporter_fix_link` (plan A2, §I.5): whether My
 *          reports in the bug widget links a fixed report to the pull request
 *          that fixed it. Off by default, because the PR page shows report
 *          summaries and Mushi Mushi does not know whether the repo is public.
 *
 * Like ReporterNotificationsToggle, a save counts only once the setting reads
 * back changed: an older server drops unknown keys and still answers ok.
 */

import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { HelpNote } from '../ui/HelpNote'
import { Readout } from '../settings/SettingsRow'
import { ResultChip, Toggle } from '../ui'
import { NumbersUnread } from '../ui/numbers-unread'

type Outcome = { ok: boolean; text: string; at: string }
type SettingsRow = { reporter_fix_link?: boolean | null }

export function ReporterFixLinkToggle({ mayChange = true }: { /** False: the saved choice in words. */ mayChange?: boolean }) {
  const [enabled, setEnabled] = useState(false)
  const [read, setRead] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [readAgain, setReadAgain] = useState(0)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  useEffect(() => {
    let live = true
    setRead('loading')
    void apiFetch<SettingsRow>('/v1/admin/settings').then((res) => {
      if (!live) return
      if (res.ok) setEnabled(res.data?.reporter_fix_link === true)
      setRead(res.ok ? 'ok' : 'failed')
    })
    return () => {
      live = false
    }
  }, [readAgain])

  async function save(next: boolean) {
    setSaving(true)
    setOutcome(null)
    const res = await apiFetch('/v1/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ reporter_fix_link: next }),
    })
    if (!res.ok) {
      setSaving(false)
      setOutcome({ ok: false, text: res.error?.message ?? 'Not saved. Try again in a moment.', at: new Date().toISOString() })
      return
    }
    const check = await apiFetch<SettingsRow>('/v1/admin/settings')
    setSaving(false)
    if (!check.ok) {
      setEnabled(next)
      setOutcome({ ok: true, text: "Saved, but Mushi Mushi couldn't confirm it. Reload the page to check.", at: new Date().toISOString() })
      return
    }
    const stored = check.data?.reporter_fix_link === true
    setEnabled(stored)
    setOutcome(
      stored !== next
        ? { ok: false, text: 'Not saved: the server did not keep the change. Try again later.', at: new Date().toISOString() }
        : {
            ok: true,
            text: next ? 'Reporters now see a "See the fix" link on fixed reports.' : 'Reporters no longer see the fix link.',
            at: new Date().toISOString(),
          },
    )
  }

  // Not read is not "off": the switch waits for the answer.
  if (read === 'failed') return <NumbersUnread what="whether reporters get a link to the fix" failed onRetry={() => setReadAgain((n) => n + 1)} />
  const loaded = read === 'ok'

  return (
    <div className="space-y-2">
      {mayChange ? (
        <Toggle
          label="Link reporters to the fix PR"
          checked={enabled}
          disabled={saving || !loaded}
          onChange={(v) => void save(v)}
        />
      ) : loaded && !outcome ? (
        <Readout items={[['Link reporters to the fix PR', enabled ? 'On' : 'Off']]} />
      ) : null}
      <HelpNote>
        Off by default. When it is on, a fixed report in the bug widget links to the pull request that fixed it. That
        page shows the fix, the report&apos;s summary and, for a combined fix, other reports&apos; summaries. Turn it on
        only if your repository is public and that is fine.
      </HelpNote>
      {outcome && (
        <ResultChip tone={outcome.ok ? 'success' : 'error'} at={outcome.at}>
          {outcome.text}
        </ResultChip>
      )}
    </div>
  )
}
