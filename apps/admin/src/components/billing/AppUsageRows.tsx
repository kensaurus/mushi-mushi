/**
 * FILE: apps/admin/src/components/billing/AppUsageRows.tsx
 * PURPOSE: The apps a plan covers, one row each: the reports counted in the last 30 days, and where
 *          notices about that app go (AI budget, safety stops). The team's own mail about its diagnoses
 *          goes to one address: the usage-alerts function takes one of these, or the team owner's.
 */

import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Input, Sparkline } from '../ui'
import { ConfigHelp } from '../ConfigHelp'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { consoleDate } from '../../lib/format'
import { sdkHealthHref } from '../../lib/sdkHealth'
import { OWN_KEY_NOTE } from '../../lib/diagnosisAllowance'
import type { BillingProject } from './types'

interface Alerts {
  /** Somebody who may look but not change reads the address; there is no field to fill in. */
  readOnly?: boolean
  onSaved?: () => void
}

const COLUMNS = '@3xl:grid @3xl:grid-cols-[minmax(6rem,1fr)_minmax(0,3fr)_minmax(15rem,1.7fr)] @3xl:items-center @3xl:gap-x-6'
const TWO_COLUMNS = '@3xl:grid @3xl:grid-cols-[minmax(7rem,1fr)_minmax(0,4fr)] @3xl:items-center @3xl:gap-x-6'

export function AppUsageRows({ apps, alerts, drawnAbove = false }: { apps: BillingProject[]; /** The same days are already drawn over the rows. */ drawnAbove?: boolean; /** Left out where no alerts are sent (an account that pays nothing, a guest). */ alerts?: Alerts }) {
  const columns = alerts ? COLUMNS : TWO_COLUMNS
  return (
    <section className="@container" aria-label="Apps on this plan">
      <div className={columns}>
        <h4 className="text-xs font-semibold text-fg">{apps.length === 1 ? 'App' : `${apps.length} apps`}</h4>
        {/* Counted, never billed: these are the reports_ingested usage events (Screens check 2026-12-04). */}
        <p className="text-xs text-fg-secondary">Counted reports · last 30 days</p>
        {alerts && (
          <p className="hidden items-center gap-1 text-xs text-fg-secondary @3xl:flex">
            Alert email <ConfigHelp helpId="billing.alert_email" />
          </p>
        )}
      </div>
      <ul className="mt-1.5 divide-y divide-edge-subtle border-t border-edge-subtle">
        {apps.map((app) => (
          <li key={app.project_id} className={`space-y-1.5 py-2 @3xl:space-y-0 ${columns}`} data-testid="billing-app-row">
            <p className="truncate text-xs font-semibold text-fg" title={app.project_name}>{app.project_name}</p>
            <AppReports app={app} drawnAbove={drawnAbove} />
            {alerts && (alerts.readOnly ? <p className="truncate text-xs text-fg"><PhoneLabel>Alert email: </PhoneLabel>{app.alert_email || "App's owner"}</p> : <AlertEmail app={app} onSaved={alerts.onSaved} />)}
          </li>
        ))}
      </ul>
      {alerts && (
        <div className="border-t border-edge-subtle pt-1.5">
          <p className="text-xs text-fg-secondary">Notices about an app go to its address, or to the app's owner.</p>
          {/* One mail per team and threshold, to one address (usage-alerts). */}
          <p className="text-xs text-fg-secondary">The mail at 50%, 80% and 100% of diagnoses goes to one of these, or the team owner.</p>
        </div>
      )}
    </section>
  )
}

function AppReports({ app, drawnAbove }: { app: BillingProject; drawnAbove: boolean }) {
  const s = summariseUsageSeries(app.usage_series)
  const ownKey = app.byok_uncapped && (app.diagnoses_usage_pct ?? 0) >= 100
  return (
    <div className="min-w-0 text-xs text-fg-secondary">
      {!s ? null : s.total > 0 ? (
        <div className="flex items-center gap-3">
          {/* No room for the drawing on a phone; the numbers say the same. */}
          {drawnAbove ? null : <span className="hidden shrink-0 text-ok @md:block">
            <Sparkline
              values={s.values}
              width={112}
              height={24}
              ariaLabel={`Daily reports trend over the last 30 days. Total ${s.total}, ${s.activeDays} active days, peak ${s.peakReports}${s.peakDayLabel ? ` on ${s.peakDayLabel}` : ''}.`}
            />
          </span>}
          <div className="min-w-0 flex-1 tabular-nums">
            <p className="text-fg">
              {s.total.toLocaleString()} counted report{s.total === 1 ? '' : 's'} · {s.activeDays} active day{s.activeDays === 1 ? '' : 's'}
            </p>
            <p>
              {[
                s.avgPerActiveDay > 0 ? `${s.avgPerActiveDay} / active day` : null,
                s.peakDayLabel && s.peakReports > 0 ? `peak ${s.peakReports.toLocaleString()} on ${s.peakDayLabel}` : null,
                s.lastActiveDaysAgo != null
                  ? `last counted report ${s.lastActiveDaysAgo === 0 ? 'today' : s.lastActiveDaysAgo === 1 ? 'yesterday' : `${s.lastActiveDaysAgo} days ago`}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </div>
      ) : (
        // Whether the app is checking in is SDK health's job (Connect), not Billing's (review 2026-11-18).
        <p data-testid="billing-app-no-reports">
          None.{' '}
          <Link to={sdkHealthHref(app.project_id)} className="text-fg underline underline-offset-2 hover:text-accent">
            Check SDK health
          </Link>
        </p>
      )}
      {ownKey && <p className="text-pretty">{OWN_KEY_NOTE}</p>}
    </div>
  )
}

/** The column's name, where the columns are stacked and have no header over them. */
function PhoneLabel({ children }: { children: string }) {
  return <span className="text-xs text-fg-secondary @3xl:hidden">{children}</span>
}

/** Where notices about this app go (AI budget, safety stops): PUT /v1/admin/billing/alert-email. */
function AlertEmail({ app, onSaved }: { app: BillingProject; onSaved?: () => void }) {
  const toast = useToast()
  const saved = app.alert_email ?? ''
  const [value, setValue] = useState(saved)
  const [saving, setSaving] = useState(false)

  const save = useCallback(async () => {
    setSaving(true)
    const trimmed = value.trim()
    const res = await apiFetch<{ alert_email: string | null }>('/v1/admin/billing/alert-email', {
      method: 'PUT',
      body: JSON.stringify({ project_id: app.project_id, alert_email: trimmed === '' ? null : trimmed }),
    })
    setSaving(false)
    if (!res.ok) {
      toast.error('Could not save alert email', res.error?.message ?? 'Try again.')
      return
    }
    toast.success('Alert email updated', trimmed ? `Notices about ${app.project_name} go to ${trimmed}.` : `Notices about ${app.project_name} go to its owner.`)
    onSaved?.()
  }, [value, app.project_id, toast, onSaved])

  return (
    <div>
      <PhoneLabel>Alert email</PhoneLabel>
      <div className="flex items-center gap-2">
      <Input
        type="email"
        containerClassName="min-w-0 flex-1"
        aria-label={`Alert email for ${app.project_name}`}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="owner@example.com"
        disabled={saving}
      />
      <Btn kind="save" variant="ghost" size="sm" onClick={save} loading={saving} disabled={value.trim() === saved}>
        Save<span className="sr-only"> alert email for {app.project_name}</span>
      </Btn>
      </div>
    </div>
  )
}

interface UsageSeriesSummary {
  values: number[]
  total: number
  activeDays: number
  peakReports: number
  peakDayLabel: string | null
  /** Most recent day with any reports, formatted as "Apr 23" — null when fully idle. */
  lastActiveDayLabel: string | null
  lastActiveDaysAgo: number | null
  /** Average reports / active day, rounded to 1dp. 0 when no active days. */
  avgPerActiveDay: number
}

/**
 * Derive everything the sparkline section needs from a 30-day daily reports
 * series. Built once per render rather than splattered across JSX so the
 * component stays scannable and the math is easy to test.
 */
function summariseUsageSeries(
  series: BillingProject['usage_series'],
): UsageSeriesSummary | null {
  if (!series || !Array.isArray(series.days) || series.days.length === 0) return null
  const values = series.days.map((d) => Math.max(0, Number(d.reports) || 0))
  const total = values.reduce((a, b) => a + b, 0)
  const activeBuckets = series.days.filter((d) => (Number(d.reports) || 0) > 0)
  const activeDays = activeBuckets.length
  const avgPerActiveDay = activeDays > 0 ? Math.round((total / activeDays) * 10) / 10 : 0

  let peakReports = 0
  let peakDayLabel: string | null = null
  for (const d of series.days) {
    const v = Number(d.reports) || 0
    if (v > peakReports) {
      peakReports = v
      peakDayLabel = formatShortDay(d.day)
    }
  }

  let lastActiveDayLabel: string | null = null
  let lastActiveDaysAgo: number | null = null
  for (let i = series.days.length - 1; i >= 0; i--) {
    if ((Number(series.days[i].reports) || 0) > 0) {
      lastActiveDayLabel = formatShortDay(series.days[i].day)
      lastActiveDaysAgo = series.days.length - 1 - i
      break
    }
  }

  return {
    values,
    total,
    activeDays,
    peakReports,
    peakDayLabel,
    lastActiveDayLabel,
    lastActiveDaysAgo,
    avgPerActiveDay,
  }
}

function formatShortDay(yyyyMmDd: string): string | null {
  const [y, m, d] = yyyyMmDd.split('-').map(Number)
  if (!y || !m || !d) return null
  const dt = new Date(Date.UTC(y, m - 1, d))
  return consoleDate(dt, { timeZone: 'UTC' })
}
