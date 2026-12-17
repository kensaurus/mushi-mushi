/**
 * FILE: apps/admin/src/components/settings/FixRoleModels.tsx
 * PURPOSE: The Cursor model for each part of a fix (ADR 0140): Plan, Write and Review, each
 *          "Auto" (the optimiser decides) unless an owner picks one. Shown under "Who writes the
 *          fixes" while that is Cursor, and only on apps with the fix_role_router release flag.
 *
 *          GET /v1/admin/projects/:id/fix-roles   on, can_change, roles.{plan,write,review}
 *          PUT /v1/admin/projects/:id/fix-roles   { role, model | null }
 *
 *          The last pick sits beside each picker as a mark: the model (struck through when the plan
 *          step was skipped), a bar for its quality estimate and a λ chip for the price of credit
 *          (never 0: credit rolls over). The numbers behind it (p̂ and its 90% interval, θ, cost,
 *          λ_opp, λ_pace, the plan step's uplift against its threshold) are in its tooltip; no
 *          sentence restates them. Plan also has "When it pays / Always / Never".
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { FILTER_SELECT_CLASS, Tooltip } from '../ui'
import { BarCell } from '../signal/BarCell'

type Role = 'plan' | 'write' | 'review'
const ROLES: ReadonlyArray<{ id: Role; label: string }> = [
  { id: 'plan', label: 'Plan' },
  { id: 'write', label: 'Write' },
  { id: 'review', label: 'Review' },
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

const num = (v: number | null | undefined, digits = 2) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '–')

/**
 * @internal Exported for tests. The cost per run in its pool's unit (percent of the pool once
 * metered, else list-price dollars), marked "est." when no price exists yet (the dearest known).
 */
export function costText(last: Pick<LastPick, 'cost_value' | 'cost_source' | 'cost_unit'>): string {
  if (last.cost_value === null || last.cost_value === undefined) return '–'
  const est = last.cost_source === 'estimated' ? ' est.' : ''
  return last.cost_unit === 'pct' ? `${last.cost_value.toFixed(2)}% of pool${est}` : `$${last.cost_value.toFixed(2)}${est}`
}

function PickMark({ last, role }: { last: LastPick; role: Role }) {
  const skipped = role === 'plan' && last.plan_ran === false
  const tip = (
    <span className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-2xs tabular-nums" data-testid="fix-role-why">
      <span>Model</span><code>{last.model}</code>
      <span>Chosen by</span><span>{last.source === 'optimiser' ? 'optimiser' : last.source === 'setting' ? 'this setting' : 'the dispatch'}</span>
      <span>p̂ (90%)</span><span>{num(last.quality_mean, 3)} ({num(last.ci_low, 2)}–{num(last.ci_high, 2)})</span>
      <span>θ draw</span><span>{num(last.quality_sample, 3)}</span>
      <span>Cost per run</span><span>{costText(last)}</span>
      <span>λ = max(λ_opp, λ_pace)</span><span>{num(last.lambda, 3)} = max({num(last.lambda_opp, 3)}, {num(last.lambda_pace, 3)})</span>
      <span>Pool</span><span>{last.pool === 'first' ? 'Cursor models' : last.pool === 'other' ? 'Other models' : '–'}</span>
      {role === 'review' && last.risk_tier ? <span>Risk tier</span> : null}
      {role === 'review' && last.risk_tier ? <span>{last.risk_tier}</span> : null}
      {role === 'review' && last.why ? <span>Review worth</span> : null}
      {role === 'review' && last.why ? <span>{last.why}</span> : null}
      {role === 'plan' && typeof last.plan_ran === 'boolean' ? <span>Plan ran</span> : null}
      {role === 'plan' && typeof last.plan_ran === 'boolean' ? (
        <span>{last.plan_ran ? 'yes' : 'no'}: uplift {num(last.plan_uplift, 3)} vs λ·c {num(last.plan_threshold, 3)}</span>
      ) : null}
    </span>
  )
  return (
    <Tooltip content={tip}>
      <span tabIndex={0} className="inline-flex items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" aria-label={`Last pick ${last.model_id}${skipped ? ', plan skipped' : ''}, lambda ${num(last.lambda, 3)}`}>
        <code className={`text-2xs font-semibold ${skipped ? 'text-fg-muted line-through' : 'text-fg'}`}>{last.model_id}</code>
        {typeof last.quality_mean === 'number' ? <BarCell value={last.quality_mean} max={1} tone="info" widthClass="w-8" label={`quality ${num(last.quality_mean, 3)}`} /> : null}
        <span className="rounded-sm border border-edge-subtle px-1 text-2xs font-semibold tabular-nums text-fg-secondary" data-testid="fix-role-lambda">
          λ {num(last.lambda, 3)}
        </span>
      </span>
    </Tooltip>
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

  const load = useCallback(async () => {
    const res = await apiFetch<FixRoles>(path, { cache: 'no-store' })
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
    toast.success('Saved', model ? `${model} for ${role} from the next fix.` : `The optimiser picks the ${role} model from the next fix.`)
  }

  if (!state?.on || !state.roles) return null
  const disabled = state.can_change !== true
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5" data-testid="fix-role-models">
      {ROLES.map(({ id, label }) => {
        const r = state.roles![id]
        // A saved spec with params (`claude-opus-5-5?effort=high`) is its own option beside the bare ids.
        const options = r.setting && !r.choices.includes(r.setting) ? [r.setting, ...r.choices] : r.choices
        return (
          <span key={id} className="inline-flex max-w-full flex-wrap items-center gap-1.5" data-testid={`fix-role-${id}`}>
            <span className="text-2xs font-semibold text-fg-secondary">{label}</span>
            <select
              aria-label={`${label} model`}
              className={FILTER_SELECT_CLASS}
              value={r.setting ?? ''}
              disabled={disabled || saving === id}
              onChange={(e) => void choose(id, e.currentTarget.value || null)}
            >
              <option value="">Auto</option>
              {options.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            {id === 'plan' ? (
              <select
                aria-label="When to plan"
                className={FILTER_SELECT_CLASS}
                value={state.plan_mode ?? ''}
                disabled={disabled || saving === 'plan'}
                onChange={(e) => void choosePlanMode((e.currentTarget.value || null) as PlanMode)}
              >
                {PLAN_MODES.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            ) : null}
            {!r.setting && r.last ? <PickMark last={r.last} role={id} /> : null}
          </span>
        )
      })}
    </div>
  )
}
