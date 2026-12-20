/**
 * FILE: apps/admin/src/components/settings/SpendLimitsPanel.tsx
 * PURPOSE: Settings → General → Spend limits. Edits the monthly AI budget and
 *          the auto-fix limits through PATCH /v1/admin/settings (project
 *          admins only; the server re-validates every value).
 *
 *          The limits bound what Mushi spends on its own. A fix a person
 *          starts runs past the spend and daily limits, but the approval
 *          threshold applies to every fix. The monthly AI budget stops all AI
 *          calls for the project until the 1st (UTC).
 */

import { saveSetting, type SettingMarks } from '../../lib/settingMarks'
import { SettingMarkChip } from './SettingMarkChip'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { ErrorAlert, Input } from '../ui'
import { SettingsFormFooter } from './SettingsFormFooter'
import { SettingsList, SettingsRow } from './SettingsRow'
import {
  buildLimitsPatch,
  formatLimit,
  SPEND_LIMITS,
  type SpendLimitField,
  type SpendLimitValues,
} from './spendLimits'

/** `marks`: who set each limit and whether that was verified (ADR 0144); none while not read. */
export function SpendLimitsPanel({ marks = null }: { marks?: SettingMarks | null } = {}) {
  const toast = useToast()
  const [saved, setSaved] = useState<SpendLimitValues | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Partial<Record<SpendLimitField, string>>>({})
  const [errors, setErrors] = useState<Partial<Record<SpendLimitField, string>>>({})
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoadError(null)
    const res = await apiFetch<SpendLimitValues>('/v1/admin/settings')
    if (res.ok) setSaved(res.data ?? {})
    else setLoadError(res.error?.message ?? 'Could not load the spend limits')
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const valueOf = (field: SpendLimitField) => drafts[field] ?? formatLimit(saved?.[field])
  const changeCount = SPEND_LIMITS.filter(
    (m) => drafts[m.field] !== undefined && drafts[m.field] !== formatLimit(saved?.[m.field]),
  ).length
  const dirty = changeCount > 0

  function discard() {
    setDrafts({})
    setErrors({})
  }

  const proof = useVerifyItsYou()

  async function save() {
    const { patch, errors: found } = buildLimitsPatch(drafts, saved ?? {})
    setErrors(found)
    if (Object.keys(found).length > 0) return
    if (Object.keys(patch).length === 0) {
      discard()
      return
    }
    setSaving(true)
    const res = await saveSetting(proof.ask, 'Spend limits: higher, or removed', () => apiFetch('/v1/admin/settings', { method: 'PATCH', body: JSON.stringify(patch) }))
    setSaving(false)
    if (!res) return
    if (res.ok) {
      toast.success('Spend limits saved')
      setSaved({ ...(saved ?? {}), ...patch })
      discard()
    } else {
      toast.error('Could not save the spend limits', res.error?.message)
    }
  }

  if (loadError) return <ErrorAlert message={loadError} onRetry={() => void load()} />
  if (!saved) return null

  return (
    <div className="space-y-3">
      {proof.dialog}
      <SettingsList
        id="spend-limits"
        title="Spend limits"
        description="Caps on what this project spends. Mushi Mushi stops when a limit is reached and says why on the report or fix."
      >
          {SPEND_LIMITS.map((m) => (
            // No icon (seven limit rows drew the same one) and a narrow field: a
            // one-digit number stretched about 1090 px (round-3 review 2026-11-19).
            <SettingsRow
              key={m.field}
              title={m.label}
              tag={m.short}
              purpose={m.help}
              action={
                <>
                  <SettingMarkChip marks={marks} keys={[`ai_budget.${m.field}`]} />
                  <Input
                    id={`spend-limit-${m.field}`}
                    aria-label={m.unit === 'usd' ? `${m.label}: amount in US dollars` : `${m.label}: number of fixes`}
                    containerClassName="w-40"
                    inputMode={m.unit === 'usd' ? 'decimal' : 'numeric'}
                    placeholder={m.placeholder}
                    value={valueOf(m.field)}
                    error={errors[m.field]}
                    onChange={(e) => {
                      const next = e.target.value
                      setDrafts((d) => ({ ...d, [m.field]: next }))
                      setErrors((er) => ({ ...er, [m.field]: undefined }))
                    }}
                  />
                </>
              }
            />
          ))}
      </SettingsList>
      <SettingsFormFooter
        dirty={dirty}
        saving={saving}
        changeCount={changeCount}
        onSave={() => void save()}
        onDiscard={discard}
        saveLabel="Save spend limits"
      />
    </div>
  )
}
