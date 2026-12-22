/**
 * FILE: apps/admin/src/components/credits/CreditBoughtSection.tsx
 * PURPOSE: The top of Spend credits (owner's request, 2026-12-17): per Cursor account this period, one
 *          funnel (pull requests written → approved → shipped → confirmed), what each pool's credit went
 *          to (writing, reviewing, planning, and what no run claims), the credit per shipped fix, and
 *          what is stuck. Bars and counts, the meaning in tooltips; no sentence restates a number.
 */

import { Link } from 'react-router-dom'
import { InfoHint } from '../ui'
import { BarCell } from '../signal/BarCell'
import { StackedShareBar, type ShareSegment } from '../charts/StackedShareBar'
import { BrandName, BrandRow, CURSOR_POOL_BRANDS } from '../ui/titleIcons'
import { POOL_NAME, ROLE_NAME, measuredWords, points, resetWords, type AccountBought, type CreditBoughtData, type PoolSpend } from '../../lib/creditBought'

const MEASURE_HINT =
  "Cursor reports no cost per run. A run gets its share of the meter's rise while it ran, so other use of the account then lands on it too: each share is at most. Runs whose end was not stored are not measured."
const UNLINKED_HINT = 'Not linked to a run: audits, which are not recorded per run, and other use of the account, such as an editor.'

function poolSegments(p: PoolSpend): ShareSegment[] {
  return [
    { key: 'write', label: ROLE_NAME.write, value: p.byRole.write, barClass: 'bg-brand', textClass: 'text-brand', glyph: '●' },
    { key: 'review', label: ROLE_NAME.review, value: p.byRole.review, barClass: 'bg-info', textClass: 'text-info', glyph: '■' },
    { key: 'plan', label: ROLE_NAME.plan, value: p.byRole.plan, barClass: 'bg-warn', textClass: 'text-warn', glyph: '▲' },
    ...(p.unclaimed === null ? [] : [{ key: 'unclaimed', label: 'Not linked to a run', value: p.unclaimed, barClass: 'bg-fg-faint', textClass: 'text-fg-muted', glyph: '○' }]),
  ]
}

function Funnel({ a }: { a: AccountBought }) {
  const f = a.funnel
  const max = Math.max(f.written, 1)
  const steps = [
    { key: 'written', label: 'Written', value: f.written, tone: 'neutral' as const },
    { key: 'approved', label: 'Approved', value: f.approved, tone: 'info' as const },
    { key: 'shipped', label: 'Shipped', value: f.shipped, tone: 'ok' as const },
    { key: 'confirmed', label: 'Confirmed', value: f.confirmed, tone: 'ok' as const },
  ]
  return (
    <dl className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm" data-testid="credit-bought-funnel">
      {steps.map((s, i) => (
        <div key={s.key} className="flex items-center gap-2" data-step={s.key}>
          {i > 0 ? <span aria-hidden className="text-fg-faint">→</span> : null}
          <dt className="text-fg-secondary">{s.label}</dt>
          <dd>
            <BarCell value={s.value} max={max} tone={s.tone} text={String(s.value)} label={`Pull requests ${s.label.toLowerCase()}`} widthClass="w-12" />
          </dd>
        </div>
      ))}
      <span className="flex items-center gap-1 text-2xs text-fg-muted" data-testid="credit-bought-attempts">
        <span className="rounded-sm border border-edge-subtle px-1">pull requests, not attempts</span>
        <InfoHint content={`${f.attempts} fix runs made these ${f.written} pull requests${f.noPr ? `; ${f.noPr} opened none` : ''}. Shipped counts every way a fix merged, the console included. Confirmed: the bug reads verified after it shipped.`} />
      </span>
    </dl>
  )
}

function Stuck({ a }: { a: AccountBought }) {
  const s = a.stuck
  const items = [
    { key: 'approved', label: 'Approved, not merged', n: s.approvedNotMerged, to: '/fixes?status=review_merge' },
    { key: 'owner', label: 'Waiting for you', n: s.waitingForOwner, to: '/sign-offs' },
    { key: 'closed', label: 'Closed without merging', n: s.closedUnmerged, to: '/fixes?view=attempts' },
  ].filter((x) => x.n > 0)
  if (items.length === 0) return null
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="credit-bought-stuck">
      <span className="font-medium text-warn-foreground">
        <span aria-hidden>◷ </span>Stuck
      </span>
      {items.map((x) => (
        <Link key={x.key} to={x.to} className="inline-flex min-h-6 items-center gap-1 text-fg hover:underline max-sm:min-h-10" data-stuck={x.key}>
          {x.label} <span className="font-semibold tabular-nums">{x.n}</span>
        </Link>
      ))}
    </p>
  )
}

function Account({ a }: { a: AccountBought }) {
  const name = a.label ?? 'Cursor account'
  if (!a.period || !a.pools) {
    return (
      <li className="py-2 text-sm text-fg-secondary" data-testid="credit-bought-account" data-read="no">
        <span className="font-medium text-fg"><BrandName brand="cursor">{name}</BrandName></span>: its meter was not read yet
      </li>
    )
  }
  const measured = measuredWords(a.runs)
  return (
    <li className="space-y-2 py-3" data-testid="credit-bought-account" data-read="yes">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-semibold text-fg"><BrandName brand="cursor">{name}</BrandName></span>
        <span className="text-xs text-fg-secondary">until {resetWords(a.period.to)}</span>
        {measured ? (
          <span className="flex items-center gap-1 text-2xs text-fg-muted" data-testid="credit-bought-measured">
            <span className="rounded-sm border border-edge-subtle px-1">{measured}</span>
            <InfoHint content={MEASURE_HINT} />
          </span>
        ) : null}
      </p>
      <Funnel a={a} />
      <div className="grid gap-3 sm:grid-cols-2">
        {(['first', 'other'] as const).map((k) => {
          const p = a.pools![k]
          return (
            <div key={k} className="min-w-0 space-y-1" data-testid="credit-bought-pool" data-pool={k}>
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="inline-flex items-baseline gap-1.5 font-medium text-fg">
                  <BrandRow brands={CURSOR_POOL_BRANDS[k]} size={14} />
                  {POOL_NAME[k]}
                </span>
                <span className="tabular-nums text-fg-secondary">{p.meter === null ? 'meter not read' : `${Math.round(p.meter)}% of the plan used`}</span>
                {p.perShipped !== null && !p.notMeasured ? <span className="text-xs tabular-nums text-fg-secondary">{`· at most ${points(p.perShipped)} of the plan per shipped fix`}</span> : null}
              </p>
              {p.notMeasured ? (
                <p className="text-sm text-fg-secondary" data-testid="credit-bought-pool-not-measured">
                  {`Not measured: ${p.untrusted.toFixed(1)} of its points are on runs with no stored end`}
                </p>
              ) : (
                <div className="flex items-center gap-1">
                  <StackedShareBar className="min-w-0 flex-1" segments={poolSegments(p)} ariaLabel={`${POOL_NAME[k]}: what the credit went to, in points of the plan`} />
                  <InfoHint content={UNLINKED_HINT} />
                </div>
              )}
            </div>
          )
        })}
      </div>
      <Stuck a={a} />
    </li>
  )
}

export function CreditBoughtSection({ data }: { data: CreditBoughtData }) {
  if (data.accounts.length === 0) return <p className="text-sm text-fg-secondary">No Cursor account fixes bugs for your apps yet.</p>
  return (
    <div data-testid="credit-bought">
      <ul className="divide-y divide-rule-subtle">
        {data.accounts.map((a) => (
          <Account key={a.keyId} a={a} />
        ))}
      </ul>
      {data.notRouted.attempts > 0 ? (
        <p className="flex items-center gap-1 text-xs text-fg-secondary" data-testid="credit-bought-not-routed">
          {`Not counted above: ${data.notRouted.attempts} fix runs (${data.notRouted.prs} pull requests) with no routing record`}
          <InfoHint content="They started before the role router, or on a path it does not route, so their credit is not known." />
        </p>
      ) : null}
    </div>
  )
}
