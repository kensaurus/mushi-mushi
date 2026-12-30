/**
 * FILE: apps/admin/src/components/credits/CreditBoughtSection.tsx
 * PURPOSE: Spend credits, under the countdowns (owner's request, 2026-12-17): per Cursor account this period, one
 *          funnel (pull requests written, approved, shipped, confirmed), what each pool's credit went
 *          to (writing, reviewing, planning, and what no run claims), the credit per shipped fix, and
 *          what is stuck. Bars and counts, the meaning in tooltips; no sentence restates a number.
 */

import { Link } from 'react-router-dom'
import { InfoHint } from '../ui'
import { StackedShareBar, type ShareSegment } from '../charts/StackedShareBar'
import { BrandName, BrandRow, CURSOR_POOL_BRANDS } from '../ui/titleIcons'
import { POOL_NAME, ROLE_NAME, measuredWords, points, resetWords, type AccountBought, type CreditBoughtData, type PoolSpend } from '../../lib/creditBought'
import { Sign } from '../signal/Sign'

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

const STEPS = [
  { key: 'written', label: 'written' },
  { key: 'approved', label: 'approved' },
  { key: 'shipped', label: 'shipped' },
  { key: 'confirmed', label: 'confirmed' },
] as const

/** How far the pull requests got: every bar on one scale, the first step being the whole. */
function Funnel({ a }: { a: AccountBought }) {
  const f = a.funnel
  return (
    <div className="space-y-1" data-testid="credit-bought-funnel">
      <dl className="grid grid-cols-2 gap-x-1 gap-y-3 sm:grid-cols-4">
        {STEPS.map((s) => (
          <div key={s.key} className="flex min-w-0 flex-col justify-end" data-step={s.key}>
            <div className="flex items-baseline gap-1.5">
              <dd className="order-first ground-figure text-fg">{f[s.key]}</dd>
              <dt className="truncate text-sm text-fg-secondary">{s.label}</dt>
            </div>
            <div className="h-2.5 bg-surface-overlay" aria-hidden="true">
              <div className={`h-full ${s.key === 'confirmed' ? 'bg-ok' : 'bg-brand'}`} style={{ width: `${f.written > 0 ? Math.min(100, (f[s.key] / f.written) * 100) : 0}%` }} data-bar="" />
            </div>
          </div>
        ))}
      </dl>
      <span className="flex items-center gap-1 text-2xs text-fg-secondary" data-testid="credit-bought-attempts">
        <span>pull requests, not attempts</span>
        <InfoHint content={`${f.attempts} fix runs made these ${f.written} pull requests${f.noPr ? `; ${f.noPr} opened none` : ''}. Shipped counts every way a fix merged, the console included. Confirmed: the bug reads verified after it shipped.`} />
      </span>
    </div>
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
        <Sign char="◷" />{' '}Stuck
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
            <span>{measured}</span>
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
                <span className="tabular-nums text-fg-secondary">
                  {p.meter === null ? 'meter not read' : <><span className="ground-figure text-fg">{Math.round(p.meter)}%</span> of the plan used</>}
                </span>
                {p.perShipped !== null && !p.notMeasured ? <span className="text-xs tabular-nums text-fg-secondary">{`at most ${points(p.perShipped)} of the plan per shipped fix`}</span> : null}
              </p>
              {p.notMeasured ? (
                <p className="text-sm text-fg-secondary" data-testid="credit-bought-pool-not-measured">
                  {`Not measured: ${p.untrusted.toFixed(1)} of its points are on runs with no stored end`}
                </p>
              ) : (
                <div className="flex items-center gap-1">
                  <StackedShareBar className="min-w-0 flex-1" segments={poolSegments(p)} of={p.meter === null ? undefined : 100} ariaLabel={`${POOL_NAME[k]}: what the credit went to, in points of the plan`} />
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
