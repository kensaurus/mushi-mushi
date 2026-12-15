/**
 * FILE: apps/admin/src/components/settings/FixRoleModels.tsx
 * PURPOSE: The Cursor model for each part of a fix (ADR 0140): Plan, Write and Review, each
 *          "Auto" (the optimiser decides) unless an owner picks one. Shown under "Who writes the
 *          fixes" while that is Cursor, and only on apps with the fix_role_router release flag.
 *
 *          GET /v1/admin/projects/:id/fix-roles   on, can_change, roles.{plan,write,review}
 *          PUT /v1/admin/projects/:id/fix-roles   { role, model | null }
 *
 *          The last pick sits beside each picker as a mark: the model, a bar for its quality
 *          estimate and a λ chip for the price of credit (0 = credit that would expire unused).
 *          The numbers behind it are in its tooltip; no sentence restates them.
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
  rho: number | null
  quality_mean: number | null
  quality_sample: number | null
  cost_value: number | null
  cost_unit: 'pct' | 'usd' | null
  cost_source: string | null
  created_at: string
}

interface RoleState {
  setting: string | null
  choices: string[]
  last: LastPick | null
}

interface FixRoles {
  on: boolean
  can_change?: boolean
  roles?: Record<Role, RoleState>
}

const num = (v: number | null | undefined, digits = 2) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '–')

/** @internal Exported for tests. The cost as its unit says, or "unknown" when it has no price yet. */
export function costText(last: Pick<LastPick, 'cost_value' | 'cost_unit'>): string {
  if (last.cost_value === null || last.cost_value === undefined) return 'unknown'
  return last.cost_unit === 'pct' ? `${last.cost_value.toFixed(2)}% of pool` : `$${last.cost_value.toFixed(2)} list`
}

function PickMark({ last }: { last: LastPick }) {
  const lambda = last.lambda ?? 0
  const tip = (
    <span className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-2xs tabular-nums" data-testid="fix-role-why">
      <span>Model</span><code>{last.model}</code>
      <span>Chosen by</span><span>{last.source === 'optimiser' ? 'optimiser' : last.source === 'setting' ? 'this setting' : 'the dispatch'}</span>
      <span>Quality (mean / draw)</span><span>{num(last.quality_mean, 3)} / {num(last.quality_sample, 3)}</span>
      <span>Cost per run</span><span>{costText(last)}</span>
      <span>λ (price of credit)</span><span>{num(last.lambda, 3)}</span>
      <span>ρ (pace ÷ room)</span><span>{num(last.rho)}</span>
      <span>Pool</span><span>{last.pool === 'first' ? 'Cursor models' : last.pool === 'other' ? 'Other models' : '–'}</span>
    </span>
  )
  return (
    <Tooltip content={tip}>
      <span tabIndex={0} className="inline-flex items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" aria-label={`Last pick ${last.model_id}, lambda ${num(last.lambda, 3)}`}>
        <code className="text-2xs font-semibold text-fg">{last.model_id}</code>
        {typeof last.quality_mean === 'number' ? <BarCell value={last.quality_mean} max={1} tone="info" widthClass="w-8" label={`quality ${num(last.quality_mean, 3)}`} /> : null}
        <span className={`rounded-sm border px-1 text-2xs font-semibold tabular-nums ${lambda > 0 ? 'border-warn/50 text-warn' : 'border-edge-subtle text-fg-muted'}`} data-testid="fix-role-lambda">
          λ {num(last.lambda, 2)}
        </span>
      </span>
    </Tooltip>
  )
}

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
          <span key={id} className="inline-flex items-center gap-1.5" data-testid={`fix-role-${id}`}>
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
            {!r.setting && r.last ? <PickMark last={r.last} /> : null}
          </span>
        )
      })}
    </div>
  )
}
