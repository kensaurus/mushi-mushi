/**
 * FILE: apps/admin/src/components/design/DriftActionsDrawer.tsx
 * PURPOSE: What the drift score may do on its own, per app and off by default: fail `mushi recipe check
 *          --push` in the app's CI above a threshold, and start a fix for new drift above it (the normal
 *          automatic dispatch, so Autofix and its caps still apply). Owners and admins change it; everyone
 *          else reads it.
 *
 * Data: PUT /v1/admin/projects/:id/design/settings → DesignActionSettingsView
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { cliCommand } from '../../lib/cliSetupCommands'
import type { DesignActionSettingsView } from '../../lib/recipeTypes'
import { apiFetchMutate } from '../../lib/supabase'
import type { PageDataState } from '../../lib/usePageData'
import { Drawer } from '../Drawer'
import { Btn, Callout, Input, Toggle } from '../ui'
import { HelpNote } from '../ui/HelpNote'

interface Props {
  projectId: string
  score: number | null
  settings: Pick<PageDataState<DesignActionSettingsView>, 'data' | 'reload'>
}

/** A whole number 0–100, or an error to show. */
function parseThreshold(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const t = raw.trim()
  if (!/^\d{1,3}$/.test(t) || Number(t) > 100) return { ok: false, error: 'The threshold is a whole number from 0 to 100.' }
  return { ok: true, value: Number(t) }
}

export function DriftActionsDrawer({ onClose, ...form }: Props & { onClose: () => void }) {
  return (
    <Drawer padded open onClose={onClose} title="When the score is too high" width="md">
      <DriftActionsForm {...form} />
    </Drawer>
  )
}

/** @internal Exported for tests; the drawer around it is a portal. */
export function DriftActionsForm({ projectId, score, settings }: Props) {
  const { data, reload } = settings
  const [draft, setDraft] = useState<{ base: number; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null)
  if (!data) return null

  // The draft follows the server value until the person types.
  const text = draft?.base === data.threshold ? draft.text : String(data.threshold)
  const parsed = parseThreshold(text)
  const dirty = parsed.ok && parsed.value !== data.threshold

  const save = async (patch: Partial<Pick<DesignActionSettingsView, 'threshold' | 'failCi' | 'autofix'>>) => {
    setBusy(true)
    setNotice(null)
    try {
      const res = await apiFetchMutate<DesignActionSettingsView>(`/v1/admin/projects/${projectId}/design/settings`, { method: 'PUT', body: JSON.stringify(patch) })
      if (!res.ok) setNotice({ tone: 'danger', text: res.error?.message ?? 'The design settings could not be saved.' })
      else {
        setNotice({ tone: 'ok', text: 'Saved.' })
        setDraft(null)
      }
    } finally {
      setBusy(false)
      reload()
    }
  }

  const off = !data.canEdit || busy
  return (
    <div className="flex flex-col gap-5 text-sm">
      {data.canEdit ? null : <p className="text-fg-secondary">Read-only: only project owners and admins change these.</p>}
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!off && dirty && parsed.ok) void save({ threshold: parsed.value })
        }}
      >
        <div className="flex items-end gap-2">
          <Input label="Threshold (0–100)" inputMode="numeric" className="max-w-24" value={text} disabled={off} aria-invalid={!parsed.ok} onChange={(e) => setDraft({ base: data.threshold, text: e.target.value })} />
          <Btn kind="save" size="sm" variant="ghost" type="submit" disabled={off || !dirty} loading={busy} title={dirty ? 'Save the threshold' : 'Change the threshold first'}>
            Save threshold
          </Btn>
        </div>
        {parsed.ok ? null : <p className="text-danger">{parsed.error}</p>}
        {score === null ? null : <p className="text-fg-secondary">Latest score {score}{score > data.threshold ? ', above the threshold' : ''}</p>}
      </form>
      <div className="flex flex-col gap-3">
        <Toggle label="Fail mushi recipe check --push above the threshold" ariaLabel="Fail the CI check above the threshold" checked={data.failCi} disabled={off} onChange={(v) => void save({ failCi: v })} />
        <Toggle label="Start a fix for new drift above the threshold" ariaLabel="Start a fix for new design drift above the threshold" checked={data.autofix} disabled={off} onChange={(v) => void save({ autofix: v })} />
      </div>
      {data.autofix && !data.autofixEnabled ? (
        <Callout tone="warn" label="Autofix is off for this project">
          <p className="text-sm text-fg-secondary">
            No fix starts until it is on. Its spend and per-day caps apply here too.
          </p>
          <p className="text-sm">
            <Link to="/integrations/config" className={LINK_ACCENT}>Turn it on in Integrations</Link>
          </p>
        </Callout>
      ) : null}
      <HelpNote label="Which CI pushes count">
        A CI push sets the shown score, and may start a fix, only with a CLI key from{' '}
        <code className="wrap-anywhere">{cliCommand('mushi login')}</code>. A push with the SDK key keeps its findings and the CI check, because that key ships inside your app.
      </HelpNote>
      {notice ? <Callout tone={notice.tone}><span role="status">{notice.text}</span></Callout> : null}
    </div>
  )
}
