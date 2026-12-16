/**
 * FILE: apps/admin/src/components/promises/NorthStarLine.tsx
 * PURPOSE: Whose voice the promise numbers test (owner's console audit, 2026-12-16), above the
 *          promises on Home and Promises: on Mushi Mushi's own app, that its users are its builders;
 *          everywhere, which app is the north-star baseline and why. On Promises the app owner can
 *          pick another baseline (PUT …/north-star-baseline); the data's pick is the default.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { SelectField } from '../ui/forms'
import { apiFetch } from '../../lib/supabase'
import { baselineLine, BUILDERS_LINE, showBuildersLine, type BaselineAnswer } from '../../lib/northStar'

export function NorthStarLine({ projectId, baseline, editable = false, onSaved }: { projectId: string; baseline: BaselineAnswer | null | undefined; editable?: boolean; onSaved?: () => void }) {
  const line = baselineLine(baseline)
  const builders = showBuildersLine(projectId)
  if (!line && !builders) return null
  return (
    <div className="mb-2 space-y-0.5 text-xs" data-testid="north-star-line">
      {builders ? (
        <p className="font-medium text-fg" data-testid="north-star-builders">
          {BUILDERS_LINE}
        </p>
      ) : null}
      {line ? (
        <p className="flex flex-wrap items-center gap-x-2 text-fg-secondary" data-testid="north-star-baseline">
          <span>{line}</span>
          {baseline?.baseline && !baseline.isThis ? (
            <Link to={`/promises?project=${encodeURIComponent(baseline.baseline.projectId)}`} className="text-link hover:underline max-sm:leading-10">
              Open its promises
            </Link>
          ) : null}
        </p>
      ) : null}
      {editable && baseline?.canSet && baseline.apps.length > 1 ? <BaselinePicker projectId={projectId} baseline={baseline} onSaved={onSaved} /> : null}
    </div>
  )
}

/** The owner's pick. "Let the data pick" clears it. */
function BaselinePicker({ projectId, baseline, onSaved }: { projectId: string; baseline: BaselineAnswer; onSaved?: () => void }) {
  const chosen = baseline.baseline?.why === 'owner_chose' ? baseline.baseline.projectId : ''
  const [value, setValue] = useState(chosen)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const save = async () => {
    setBusy(true)
    setMessage(null)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/north-star-baseline`, { method: 'PUT', body: JSON.stringify({ baselineProjectId: value || null }) })
    setBusy(false)
    if (!res.ok) {
      setMessage(res.error?.message ?? 'The baseline app was not saved.')
      return
    }
    setMessage('Saved.')
    onSaved?.()
  }
  return (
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
      {message ? (
        <span className="text-xs text-fg-secondary" role="status">
          {message}
        </span>
      ) : null}
    </div>
  )
}
