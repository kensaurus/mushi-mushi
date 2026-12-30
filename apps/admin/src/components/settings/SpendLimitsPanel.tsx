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

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { saveSetting, type SettingMarks } from '../../lib/settingMarks'
import { SettingMarkChip } from './SettingMarkChip'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useEntitlements } from '../../lib/useEntitlements'
import { ErrorAlert, Input } from '../ui'
import { SettingsFormFooter } from './SettingsFormFooter'
import { SettingsList, SettingsRow, SettingValue } from './SettingsRow'
import {
  buildLimitsPatch,
  formatLimit,
  SPEND_LIMITS,
  type SpendLimitField,
  type SpendLimitValues,
} from './spendLimits'

/** `marks`: who set each limit and whether that was verified (ADR 0144); none while not read. */
export function SpendLimitsPanel({ marks = null }: { marks?: SettingMarks | null }) {
  const toast = useToast()
  // The server takes this from an owner or admin; anyone else reads what is saved.
  const maySettle = mayManageActiveOrg(useEntitlements().projectRole)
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

  // A saved limit nobody is on record for (ADR 0144). One cause, so it is said once, over the rows.
  const unmarked = marks ? SPEND_LIMITS.filter((m) => saved[m.field] != null && !marks[`ai_budget.${m.field}`]) : []
  const allUnmarked = unmarked.length === SPEND_LIMITS.filter((m) => saved[m.field] != null).length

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
              title={m.label.replace(/ \(\$\)$/, '')}
              tag={m.short}
              purpose={m.help}
              action={
                <>
                  {marks?.[`ai_budget.${m.field}`] ? <SettingMarkChip marks={marks} keys={[`ai_budget.${m.field}`]} /> : null}
                  {/* The dollar stands at the number it belongs to, not at the end of the name. */}
                  {maySettle && m.unit === 'usd' ? <span aria-hidden="true" className="text-base font-semibold text-fg-secondary">$</span> : null}
                  {maySettle ? (
                    <Input
                      id={`spend-limit-${m.field}`}
                      aria-label={m.unit === 'usd' ? `${m.label}: amount in US dollars` : `${m.label}: number of fixes`}
                      containerClassName="w-40"
                      className="font-semibold tabular-nums"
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
                  ) : (
                    <SettingValue>{saved[m.field] == null ? m.placeholder : `${m.unit === 'usd' ? '$' : ''}${formatLimit(saved[m.field])}`}</SettingValue>
                  )}
                </>
              }
            />
          ))}
          {/* After the limits: who set them is second to what they are. */}
          {unmarked.length > 0 ? (
            <div className="pt-3" data-testid="spend-limits-unmarked">
              <p className="text-sm text-fg-secondary">
                Not verified: nobody is on record for {allUnmarked ? 'these limits' : unmarked.map((m) => m.label).join(', ')}. The next change records who made it.
              </p>
            </div>
          ) : null}
      </SettingsList>
      {maySettle ? (
        <SettingsFormFooter
          dirty={dirty}
          saving={saving}
          changeCount={changeCount}
          onSave={() => void save()}
          onDiscard={discard}
          saveLabel="Save spend limits"
        />
      ) : null}
    </div>
  )
}
