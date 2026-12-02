/**
 * FILE: apps/admin/src/components/cost/BudgetForecastCard.tsx
 * PURPOSE: Month-end spend forecast + optional monthly LLM budget. The budget
 *          is enforced server-side (_shared/llm-budget.ts): at 100% of this
 *          month's spend, LLM calls stop until the 1st (UTC).
 *
 * Takes the 14-day daily spend series and computes two forward projections.
 * Each is spend already logged this UTC month, plus a daily rate for the
 * UTC days still left (today is already inside the logged total):
 *   (1) Linear — logged + (total14d / 14) * daysLeft
 *   (2) 7d EMA — logged + (exponentially weighted average of last 7 days) * daysLeft
 * A month-end figure below money already logged is impossible, so the rate
 * is never applied to days that have already happened. The card says so:
 * both rates start from logged UTC month-to-date spend and are applied to
 * the full UTC days after today.
 * The day count and the days still left come from one UTC instant
 * (monthSoFar). A local midnight read back with getUTCDate() made November
 * 29 days in timezones ahead of UTC.
 *
 * When a monthly_llm_budget_usd is set for the project and the linear
 * forecast reaches 80% of it, says so in words (budgetForecast) so the user
 * can act before the month ends.
 *
 * Budget is stored in project_settings.monthly_llm_budget_usd via
 * PATCH /v1/admin/settings (owner-only, the same field Settings → Spend edits). The user can edit inline.
 *
 * Phase E5, Round 9 (2026-05-21).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Card, Btn } from '../ui'
import { CHIP_TONE } from '../../lib/chipTone'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { describeApiError } from '../../lib/humanizeApiError'
import { useActiveOrgRole } from '../../lib/useActiveOrgRole'
import { ConfirmDialog } from '../ConfirmDialog'
import { parseBudgetInput } from './budgetInput'
import { budgetForecast, monthSoFar } from './budgetForecast'
import type { DailySpendSeries } from './dailySpendSeries'

interface Props {
  projectId: string | null | undefined
  series: DailySpendSeries
  fmtSpend: (usd: number) => string
  /** What the budget charges for calls not yet priced this month. */
  unpricedEstimate?: { usd: number; calls: number } | null
  /**
   * Priced spend already logged since the 1st (UTC): the "This month" tile.
   * Required so a missing total cannot be forecast as zero.
   */
  spendMonthUsd: number
}

/**
 * Month-end dollars: logged spend plus `dailyUsd` for each UTC day still left.
 * Today is already inside the logged total, so it is not projected again.
 * The calendar is monthSoFar, the same instant as the "Month so far" line.
 */
function monthEndUsd(spendMonthUsd: number, dailyUsd: number, now: Date): number {
  const { daysElapsed, daysInMonth } = monthSoFar(now)
  const daysLeft = Math.max(0, daysInMonth - daysElapsed)
  const logged = Number.isFinite(spendMonthUsd) && spendMonthUsd > 0 ? spendMonthUsd : 0
  const rate = Number.isFinite(dailyUsd) && dailyUsd > 0 ? dailyUsd : 0
  return logged + rate * daysLeft
}

/** 7-day Exponential Moving Average (α = 2 / (N+1), N=7). */
function ema7(values: number[]): number {
  const last7 = values.slice(-7)
  if (last7.length === 0) return 0
  const alpha = 2 / (last7.length + 1)
  let ema = last7[0]
  for (let i = 1; i < last7.length; i++) {
    ema = alpha * last7[i] + (1 - alpha) * ema
  }
  return ema
}

export function BudgetForecastCard({ projectId, series, fmtSpend, unpricedEstimate, spendMonthUsd }: Props) {
  const toast = useToast()
  const [budget, setBudget] = useState<number | null>(null)
  const [budgetInput, setBudgetInput] = useState('')
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [inputError, setInputError] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // Spend limits are owner/admin-only on the server; members and viewers see
  // the budget but not an editor that can only fail.
  const { canManage } = useActiveOrgRole()

  // Load existing budget
  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    apiFetch<{ monthly_llm_budget_usd?: number | string | null }>(
      `/v1/admin/settings?project_id=${encodeURIComponent(projectId)}`,
    ).then((res) => {
      if (cancelled) return
      if (res.ok && res.data) {
        // numeric columns arrive as strings from PostgREST
        const raw = res.data.monthly_llm_budget_usd
        const value = raw == null ? null : Number(raw)
        setBudget(value)
        if (value !== null) setBudgetInput(String(value))
      }
    })
    return () => { cancelled = true }
  }, [projectId])

  const saveBudget = useCallback(async (budgetToSave: number | null) => {
    if (!projectId) return
    setSaving(true)
    const res = await apiFetchMutate(`/v1/admin/settings?project_id=${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ monthly_llm_budget_usd: budgetToSave }),
    })
    setSaving(false)
    setConfirmClear(false)
    if (res.ok) {
      setBudget(budgetToSave)
      setEditing(false)
      toast.success(
        budgetToSave ? 'Budget saved' : 'Budget removed',
        budgetToSave ? `Monthly budget set to ${fmtSpend(budgetToSave)}` : 'AI calls are no longer capped by a monthly budget.',
      )
    } else if (res.error?.code === 'FORBIDDEN') {
      toast.error('Could not change the budget', 'Only team owners and admins can change the monthly budget. Ask one of them to set it.')
    } else {
      const e = describeApiError(res.error, 'Could not change the budget')
      toast.error(e.title, e.hint)
    }
  }, [projectId, fmtSpend, toast])

  // A typo used to clear the budget (and with it the spend cap) behind a
  // success toast. Invalid input now stays in the editor with a reason, and
  // removing the budget asks first.
  const handleSave = useCallback(() => {
    const parsed = parseBudgetInput(budgetInput)
    if (parsed.kind === 'invalid') {
      setInputError(parsed.message)
      return
    }
    setInputError(null)
    if (parsed.kind === 'clear') {
      if (budget === null) {
        setEditing(false)
        return
      }
      setConfirmClear(true)
      return
    }
    void saveBudget(parsed.value)
  }, [budgetInput, budget, saveBudget])

  // One UTC instant (monthSoFar) so the day count and both forecasts cannot
  // describe two different months. Each forecast is logged spend plus the
  // daily rate for the UTC days still left.
  const now = new Date()
  const { daysElapsed, daysInMonth } = monthSoFar(now)

  const avg14dDaily = series.activeDays > 0 ? series.totalUsd / 14 : 0
  const linearForecast = monthEndUsd(spendMonthUsd, avg14dDaily, now)
  const emaForecast = monthEndUsd(spendMonthUsd, ema7(series.values), now)

  // A forecast is said as a forecast, never as a percent of the budget (budgetForecast).
  const forecast = budgetForecast({ budgetUsd: budget, forecastUsd: linearForecast, fmt: fmtSpend, unpricedEstimate })
  const isOverBudget80 = forecast.tone !== 'ok'
  const isOverBudget100 = forecast.tone === 'over'

  if (series.activeDays === 0) return null

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <p className="text-xs font-semibold text-fg-secondary">Month-end forecast</p>
        {projectId && !canManage && (
          <span className="text-2xs text-fg-muted" title="Only team owners and admins can change the monthly budget.">
            {budget !== null ? `Budget: ${fmtSpend(budget)} / mo` : 'No budget set'}
          </span>
        )}
        {projectId && canManage && (
          <div className="flex items-center gap-2">
            {editing ? (
              <>
                <span className="text-2xs text-fg-muted">Budget: $</span>
                <input
                  ref={inputRef}
                  type="number"
                  min="0"
                  step="0.01"
                  value={budgetInput}
                  onChange={(e) => { setBudgetInput(e.target.value); setInputError(null) }}
                  aria-invalid={inputError != null}
                  aria-describedby={inputError ? 'budget-input-error' : undefined}
                  placeholder="e.g. 50"
                  className="w-20 rounded border border-edge px-2 py-0.5 text-2xs text-fg bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); if (e.key === 'Escape') setEditing(false) }}
                  autoFocus
                />
                <Btn size="sm" variant="primary" onClick={handleSave} loading={saving}>Save</Btn>
                <Btn size="sm" variant="cancel" onClick={() => { setEditing(false); setInputError(null) }}>Cancel</Btn>
              </>
            ) : (
              <Btn size="sm" variant="ghost" onClick={() => { setEditing(true); setTimeout(() => inputRef.current?.focus(), 50) }}>
                {budget !== null ? `Budget: ${fmtSpend(budget)} / mo` : 'Set budget'}
              </Btn>
            )}
          </div>
        )}
      </div>

      <p className="mb-3 text-2xs text-fg-muted">
        Starts with logged UTC month-to-date spend. The 14-day average and the 7-day weighted average are each applied to the full UTC days after today.
      </p>

      {inputError && (
        <p id="budget-input-error" role="alert" className="mb-2 text-2xs text-danger">{inputError}</p>
      )}

      {confirmClear && budget !== null && (
        <ConfirmDialog
          title="Remove the monthly budget?"
          body={`Mushi Mushi stops AI calls when this month's spend reaches the budget. Without one (now ${fmtSpend(budget)} / month), AI spend is not capped until you set a budget again.`}
          confirmLabel="Remove budget"
          tone="danger"
          loading={saving}
          onConfirm={() => saveBudget(null)}
          onCancel={() => (saving ? undefined : setConfirmClear(false))}
        />
      )}

      {/* Budget alert banner */}
      {forecast.alert && (
        <div
          role="alert"
          className={`mb-3 flex items-start gap-2 rounded-md px-3 py-2 text-2xs ${
            isOverBudget100 ? CHIP_TONE.danger : CHIP_TONE.warn
          }`}
        >
          <span aria-hidden="true">{isOverBudget100 ? '🚨' : '⚠️'}</span>
          <span>{forecast.alert}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {/* Month-to-date is the "This month" number in the summary above; this cell says how far
            into the month the forecast starts (2026-11-19: the same $0.0190 twice). */}
        <ForecastCell
          label="Month so far"
          value={`${daysElapsed} of ${daysInMonth} days`}
          hint="UTC"
        />
        <ForecastCell
          label="Linear forecast"
          value={fmtSpend(linearForecast)}
          hint={`${fmtSpend(avg14dDaily)}/day · last ${series.days.length}d`}
          accent={isOverBudget80 ? (isOverBudget100 ? 'text-critical' : 'text-warn') : undefined}
        />
        <ForecastCell
          label="7d EMA forecast"
          value={fmtSpend(emaForecast)}
          hint="Weighted towards recent days"
        />
        <ForecastCell
          label="Peak day (14d)"
          value={fmtSpend(series.peakUsd)}
          hint={series.peakDayLabel ?? '—'}
        />
      </div>

      {/* No bar of forecast ÷ budget: it read as money spent ("$25 at 404%"). Spent of budget is the
          server's number (Personas, Settings); this card only forecasts. */}
    </Card>
  )
}

interface ForecastCellProps {
  label: string
  value: string
  hint: string
  accent?: string
}

function ForecastCell({ label, value, hint, accent }: ForecastCellProps) {
  return (
    <div>
      <p className="text-3xs text-fg-secondary font-semibold">{label}</p>
      <p className={`mt-0.5 text-sm font-semibold ${accent ?? 'text-fg'}`}>{value}</p>
      <p className="mt-0.5 text-3xs text-fg-faint">{hint}</p>
    </div>
  )
}
