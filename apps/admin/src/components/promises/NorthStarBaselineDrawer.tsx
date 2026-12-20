/**
 * FILE: apps/admin/src/components/promises/NorthStarBaselineDrawer.tsx
 * PURPOSE: The app owner picks which of their apps is the north-star baseline (owner's console audit,
 *          2026-12-16): the app whose promise numbers stand for their users. "Let the data pick" goes
 *          back to the app with the most reports from its users in 30 days.
 *          PUT /v1/admin/projects/:id/north-star-baseline (owner only, audited). In a drawer: Promises
 *          is a status page and sets nothing up on the page itself (IA rule 5).
 */

import { saveSetting, type SettingMarks } from '../../lib/settingMarks'
import { SettingMarkChip } from '../settings/SettingMarkChip'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { useState } from 'react'
import { Btn } from '../ui'
import { Drawer } from '../Drawer'
import { SelectField } from '../ui/forms'
import { apiFetch } from '../../lib/supabase'
import type { BaselineAnswer } from '../../lib/northStar'

export function NorthStarBaselineDrawer({ projectId, baseline, onSaved, marks }: { projectId: string; baseline: BaselineAnswer; onSaved?: () => void; marks?: SettingMarks | null }) {
  const proof = useVerifyItsYou()
  const [open, setOpen] = useState(false)
  const chosen = baseline.baseline?.why === 'owner_chose' ? baseline.baseline.projectId : ''
  const [value, setValue] = useState(chosen)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const save = async () => {
    setBusy(true)
    setMessage(null)
    const pick = baseline.apps.find((a) => a.projectId === value)?.name ?? 'the one the data picks'
    const res = await saveSetting(proof.ask, `Baseline app: ${pick}`, () =>
      apiFetch(`/v1/admin/projects/${projectId}/north-star-baseline`, { method: 'PUT', body: JSON.stringify({ baselineProjectId: value || null }) }),
    )
    setBusy(false)
    if (!res) return
    if (!res.ok) {
      setMessage(res.error?.message ?? 'The baseline app was not saved.')
      return
    }
    setMessage('Saved.')
    onSaved?.()
  }
  return (
    <>
      <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="north-star-change">
        Change the baseline app
      </Btn>
      <SettingMarkChip marks={marks} keys={['north_star_baseline']} />
      {proof.dialog}
      <Drawer padded open={open} onClose={() => setOpen(false)} title="North-star baseline" ariaLabel="North-star baseline">
        <div className="flex flex-wrap items-end gap-2" data-testid="north-star-picker">
          <SelectField label="Baseline app" value={value} onChange={(e) => setValue(e.target.value)} className="w-64 max-w-full" data-testid="north-star-select">
            <option value="">Let the data pick (most reports from its users)</option>
            {baseline.apps.map((a) => (
              <option key={a.projectId} value={a.projectId}>
                {`${a.name} (${a.userReports} from its users)`}
              </option>
            ))}
          </SelectField>
          <Btn kind="save" size="sm" loading={busy} disabled={value === chosen} onClick={() => void save()} data-testid="north-star-save">
            Save
          </Btn>
        </div>
        {message ? (
          <p className="mt-1 text-xs text-fg-secondary" role="status">
            {message}
          </p>
        ) : null}
      </Drawer>
    </>
  )
}
