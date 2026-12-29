/**
 * FILE: apps/admin/src/components/settings/FixRoleModels.tsx
 * PURPOSE: The Cursor model for each part of a fix (ADR 0140): Plan, Write and Review, each
 *          "Auto" (the optimiser decides) unless an owner picks one. Shown under "Who writes the
 *          fixes" while that is Cursor, and only on apps with the operators' feature fix_role_router.
 *
 *          GET /v1/admin/projects/:id/fix-roles   on, can_change, roles.{plan,write,review}
 *          PUT /v1/admin/projects/:id/fix-roles   { role, model | null }
 *
 *          One settings row per part: what it does on the left, the choice at the right edge, and
 *          between them the model the last fix used, by its name. How that pick was made (how often
 *          its fixes are expected to pass, what a run costs) is a sentence behind the (i), in words:
 *          never a symbol or a bare number (owner, 2026-12-18). Plan also has "When it pays / Always /
 *          Never".
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { consoleDate } from '../../lib/format'
import { useToast } from '../../lib/toast'
import { InfoHint } from '../ui'
import { NumbersUnread } from '../ui/numbers-unread'
import { cursorModelName } from './reviewFollowups'
import { BrandName, modelBrand } from '../ui/titleIcons'
import { SettingValue } from './SettingsRow'
import { BrandIcon } from '../ui/BrandIcon'

type Role = 'plan' | 'write' | 'review'
const ROLES: ReadonlyArray<{ id: Role; label: string; does: string }> = [
  { id: 'plan', label: 'Plan', does: 'Finds the cause and lists the steps.' },
  { id: 'write', label: 'Write', does: 'Writes the fix and its test.' },
  { id: 'review', label: 'Review', does: 'Reads the pull request before you do.' },
]

interface LastPick {
  source: 'optimiser' | 'setting' | 'override'
  model: string
  model_id: string
  pool: 'first' | 'other' | null
  lambda: number | null
  lambda_opp?: number | null
  lambda_pace?: number | null
  quality_mean: number | null
  quality_sample: number | null
  ci_low?: number | null
  ci_high?: number | null
  cost_value: number | null
  /** 'pct': percent of the pool per run (a metered pool); 'usd': list-price dollars. */
  cost_unit?: 'pct' | 'usd' | null
  cost_source: string | null
  /** What the pick weighed, this model among it; `cost_inherited_from`: the release its cost was copied from. */
  candidates?: Array<{ model: string; cost_inherited_from?: string }> | null
  risk_tier?: number | null
  /** The pick's stored reason; for an optimiser review, V_tier with its n and source. */
  why?: string | null
  report_kind?: string | null
  plan_ran?: boolean | null
  plan_uplift?: number | null
  plan_threshold?: number | null
  created_at: string
}

interface RoleState {
  setting: string | null
  choices: string[]
  last: LastPick | null
}

type PlanMode = 'on' | 'off' | null

interface FixRoles {
  on: boolean
  can_change?: boolean
  roles?: Record<Role, RoleState>
  plan_mode?: PlanMode
}

/**
 * @internal Exported for tests. What one run costs, in its pool's unit: a share of the account's
 * included credit once metered, else list-price dollars; "about" when no price exists yet.
 */
export function costText(last: Pick<LastPick, 'cost_value' | 'cost_source' | 'cost_unit'>): string | null {
  if (last.cost_value === null || last.cost_value === undefined) return null
  const about = last.cost_source === 'estimated' ? 'about ' : ''
  return last.cost_unit === 'pct' ? `${about}${last.cost_value.toFixed(2)}% of the account's credit` : `${about}$${last.cost_value.toFixed(2)}`
}

/** Why the last fix used this model, in sentences a person can check. */
function pickWords(role: Role, last: LastPick): string {
  const name = cursorModelName(last.model)
  const by = last.source === 'optimiser' ? 'Mushi Mushi picked' : last.source === 'setting' ? 'This setting picked' : 'Whoever started the fix picked'
  const day = consoleDate(last.created_at)
  const out = [`${by} ${name}${day ? ` on ${day}` : ''}.`]
  if (typeof last.quality_mean === 'number') {
    const n = Math.round(last.quality_mean * 100)
    out.push(role === 'review' ? `It expects about ${n} in 100 of its reviews to be right.` : `It expects about ${n} in 100 of its fixes to pass.`)
  }
  const cost = costText(last)
  const costFrom = last.candidates?.find((c) => c.model === last.model_id)?.cost_inherited_from
  if (cost) out.push(costFrom ? `A run is expected to cost ${cost}, ${last.cost_source === 'blend' ? 'partly from ' : ''}the figure for ${cursorModelName(costFrom)}.` : `A run costs ${cost}.`)
  if (last.source === 'optimiser') out.push('It weighs the two against the credit you have left.')
  if (role === 'plan' && last.plan_ran === false) out.push('No plan was written: it was not expected to be worth its cost.')
  return out.join(' ')
}

/** The model the last fix used, while the choice is Auto. */
function LastModel({ last, role }: { last: LastPick; role: Role }) {
  const skipped = role === 'plan' && last.plan_ran === false
  return (
    <span className="inline-flex items-center gap-1 text-sm font-semibold text-fg" data-testid={`fix-role-last-${role}`}>
      {/* The model's name; how it was set up (its context, its effort) is in the (i). */}
      {skipped ? 'Skipped last time' : <span><span className="sr-only">Last used </span>{cursorModelName(last.model.split('?')[0]!)}</span>}
      <InfoHint content={pickWords(role, last)} />
    </span>
  )
}

const PLAN_MODES: ReadonlyArray<{ id: '' | 'on' | 'off'; label: string }> = [
  { id: '', label: 'When it pays' },
  { id: 'on', label: 'Always' },
  { id: 'off', label: 'Never' },
]

export function FixRoleModels({ projectId }: { projectId: string }) {
  const toast = useToast()
  const path = `/v1/admin/projects/${projectId}/fix-roles`
  const [state, setState] = useState<FixRoles | null>(null)
  const [saving, setSaving] = useState<Role | null>(null)

  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    const res = await apiFetch<FixRoles>(path, { cache: 'no-store' })
    setFailed(!(res.ok && res.data))
    if (res.ok && res.data) setState(res.data)
  }, [path])

  useEffect(() => {
    void load()
  }, [load])

  async function choosePlanMode(mode: PlanMode) {
    if (!state || saving) return
    const previous = state
    setState({ ...state, plan_mode: mode })
    setSaving('plan')
    const res = await apiFetch(path, { method: 'PUT', body: JSON.stringify({ plan_mode: mode }) })
    setSaving(null)
    if (!res.ok) {
      setState(previous)
      toast.error('Not saved', res.error?.message)
      return
    }
    toast.success('Saved', 'From the next fix.')
  }

  async function choose(role: Role, model: string | null) {
    if (!state?.roles || saving) return
    const previous = state
    setState({ ...state, roles: { ...state.roles, [role]: { ...state.roles[role], setting: model } } })
    setSaving(role)
    const res = await apiFetch(path, { method: 'PUT', body: JSON.stringify({ role, model }) })
    setSaving(null)
    if (!res.ok) {
      setState(previous)
      toast.error('Not saved', res.error?.message)
      return
    }
    toast.success('Saved', model ? `${cursorModelName(model)} for ${role} from the next fix.` : `Mushi Mushi picks the ${role} model from the next fix.`)
  }

  if (!state && failed) return <NumbersUnread what="which model does which part of a fix" failed onRetry={() => void load()} />
  if (!state?.on || !state.roles) return null
  const disabled = state.can_change !== true
  const field = 'h-8 rounded-sm border border-edge bg-surface-raised px-2 text-sm text-fg max-sm:h-10 disabled:opacity-60'
  return (
    <div data-testid="fix-role-models">
      <ol className="role-path">
        {ROLES.map(({ id, label, does }) => {
          const r = state.roles![id]
          // A saved spec with params (`claude-opus-5-5?effort=high`) is its own option beside the bare ids.
          const options = r.setting && !r.choices.includes(r.setting) ? [r.setting, ...r.choices] : r.choices
          const skipped = id === 'plan' && !r.setting && r.last?.plan_ran === false
          const model = skipped ? null : (r.setting ?? r.last?.model ?? null)
          return (
            <li key={id} data-testid={`fix-role-${id}`} data-skipped={skipped || undefined}>
              <span className="role-face" aria-hidden="true"><BrandIcon brand={modelBrand(model) ?? 'cursor'} size={40} decorative /></span>
              <div className="min-w-0">
                <h3 className="ground-word">{label}</h3>
                <p className="text-sm text-fg-secondary">{does}</p>
              </div>
              <div className="role-pick">
                {!r.setting && r.last ? <LastModel last={r.last} role={id} /> : null}
                {id === 'plan' ? (
                  // Who may not change it reads one phrase below: "Auto, when it pays".
                  disabled ? null : (
                    <select
                      aria-label="When to plan"
                      className={`${field} w-36`}
                      value={state.plan_mode ?? ''}
                      disabled={saving === 'plan'}
                      onChange={(e) => void choosePlanMode((e.currentTarget.value || null) as PlanMode)}
                    >
                      {PLAN_MODES.map((m) => (
                        <option key={m.id} value={m.id}>{m.label}</option>
                      ))}
                    </select>
                  )
                ) : null}
                {disabled ? (
                  // Who may not change it reads the choice (ADR 0147: no dead buttons).
                  <span><SettingValue><BrandName brand={modelBrand(r.setting)} size={14}>{r.setting ? cursorModelName(r.setting) : 'Auto'}{id === 'plan' ? `, ${PLAN_MODES.find((m) => m.id === (state.plan_mode ?? ''))!.label.toLowerCase()}` : ''}</BrandName></SettingValue></span>
                ) : (
                  <select
                    aria-label={`${label} model`}
                    className={`${field} w-48`}
                    value={r.setting ?? ''}
                    disabled={saving === id}
                    onChange={(e) => void choose(id, e.currentTarget.value || null)}
                  >
                    <option value="">Auto</option>
                    {options.map((m) => (
                      <option key={m} value={m}>{cursorModelName(m)}</option>
                    ))}
                  </select>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
