/**
 * RevenuePage — /revenue, "Payments & revenue" (operator only).
 *
 * Every payment of every Kensaurus app and Tsumagoi, from Stripe (the web) and the App Store and
 * Google Play (through RevenueCat), read from kensaurus-ops on kenji (yen-yen
 * docs/kensaurus-provider-watch.md, "Payments and revenue"):
 *   - first, anything paid for and not given;
 *   - what was kept and refunded, this month and in all, per currency, then per app;
 *   - subscriptions, the newest payments, when each shop last reported, and what the page
 *     cannot see.
 *
 * Read only. A refund is made in Stripe or the store; the page links there.
 *
 * Data: GET /v1/admin/kensaurus/revenue[?fresh=1] → RevenueReadResponse
 * Guard: App.tsx wraps it in OperatorRoute; the server checks the operator list.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { ResponsiveTable } from '../components/ResponsiveTable'
import { Btn, Card, EmptyState, Loading, PageStatus } from '../components/ui'
import { IconRefresh } from '../components/icons'
import { Chip } from '../components/signal/Chip'
import { StatusPill } from '../components/signal/StatusMark'
import { LINK_ACCENT } from '../lib/chipTone'
import { usePageCopy } from '../lib/copy'
import { formatMoney } from '../lib/opsView'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePublishPageContext } from '../lib/pageContext'
import { ageLabel, makeAppNamer } from '../lib/providersView'
import {
  appsWithoutSales,
  blindSpots,
  currencySums,
  exceptionReason,
  MANAGE_LINKS,
  moneyText,
  monthName,
  PAYMENT_STATUS,
  RAIL_NAME,
  revenueLead,
  type RevenueData,
  type RevenueReadResponse,
} from '../lib/revenueView'
import { apiFetch } from '../lib/supabase'
import { useNow } from '../lib/useNow'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'

function useRevenue() {
  const [state, setState] = useState<{
    data: RevenueReadResponse | null
    error: { code: string; message: string } | null
    busy: boolean
  }>({ data: null, error: null, busy: true })

  const load = useCallback(async (fresh: boolean) => {
    setState((s) => ({ ...s, busy: true }))
    const res = await apiFetch<RevenueReadResponse>(fresh ? '/v1/admin/kensaurus/revenue?fresh=1' : '/v1/admin/kensaurus/revenue', { scope: 'none', cache: 'no-store' })
    setState((s) =>
      res.ok && res.data
        ? { data: res.data, error: null, busy: false }
        : { ...s, error: res.error ?? { code: 'ERROR', message: 'Request failed' }, busy: false },
    )
  }, [])

  useEffect(() => {
    void load(false)
  }, [load])

  return { ...state, load }
}

type AppNamer = (app: string) => string

const HEAD = 'px-2 py-1 text-left text-xs font-semibold text-fg-secondary'
const NUM = 'px-2 py-1.5 text-right tabular-nums whitespace-nowrap'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Tokyo' })

/** One figure per currency: what was kept, large, with what was paid and given back under it. */
function Figures({ data }: { data: RevenueData }) {
  const sums = currencySums(data.totals)
  if (sums.length === 0) return null
  const cell = (label: string, m: { count: number; paid: number; refunded: number; kept: number }, currency: string, testId: string) => (
    <div className="flex min-w-0 flex-col gap-1 border-t border-rule-subtle pt-2" data-testid={testId}>
      <span className="text-xs font-semibold text-fg-secondary">{label}</span>
      <span className="text-2xl leading-none font-extrabold tabular-nums text-fg">{formatMoney(m.kept, currency)}</span>
      <span className="text-xs text-fg-secondary tabular-nums">
        {m.count === 0 ? 'No sales yet' : `${m.count} ${m.count === 1 ? 'payment' : 'payments'}, ${formatMoney(m.paid, currency)} paid`}
        {m.refunded > 0 ? `, ${formatMoney(m.refunded, currency)} refunded` : ''}
      </span>
    </div>
  )
  return (
    <Card className="flex flex-col gap-3" data-testid="revenue-figures">
      {sums.map((s) => (
        <div key={s.currency} className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {cell(`Kept in ${monthName(data.month)}, ${s.currency}`, s.month, s.currency, `revenue-month-${s.currency}`)}
          {cell(`Kept in all, ${s.currency}`, s.all, s.currency, `revenue-all-${s.currency}`)}
        </div>
      ))}
    </Card>
  )
}

function ByApp({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  const quiet = appsWithoutSales(data.totals, appName)
  return (
    <Card className="flex flex-col gap-2" data-testid="revenue-by-app">
      <h2 className="text-sm font-bold text-fg">By app</h2>
      {data.totals.length > 0 && (
        <ResponsiveTable ariaLabel="Revenue by app">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-surface-raised">
                <th scope="col" className={HEAD}>App</th>
                <th scope="col" className={`${HEAD} hidden md:table-cell`}>Sold through</th>
                <th scope="col" className={`${HEAD} text-right`}>This month</th>
                <th scope="col" className={`${HEAD} text-right`}>In all</th>
                <th scope="col" className={`${HEAD} hidden text-right md:table-cell`}>Refunded</th>
              </tr>
            </thead>
            <tbody>
              {data.totals.map((t) => (
                <tr key={`${t.app}-${t.rail}-${t.currency}`} className="border-t border-edge-subtle">
                  <th scope="row" className="px-2 py-1.5 text-left font-bold text-fg">
                    {appName(t.app)}
                    <span className="block text-xs font-normal text-fg-secondary md:hidden">{RAIL_NAME[t.rail]}</span>
                  </th>
                  <td className="hidden px-2 py-1.5 text-fg-secondary md:table-cell">{RAIL_NAME[t.rail]}</td>
                  <td className={`${NUM} text-fg`}>{formatMoney(t.month.kept, t.currency)}</td>
                  <td className={`${NUM} font-bold text-fg`}>{formatMoney(t.all.kept, t.currency)}</td>
                  <td className={`${NUM} hidden text-fg-secondary md:table-cell`}>{t.all.refunded > 0 ? formatMoney(t.all.refunded, t.currency) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResponsiveTable>
      )}
      {quiet.length > 0 && (
        <p className="text-xs text-fg-secondary" data-testid="revenue-quiet-apps">
          No sales yet: {quiet.join(', ')}.
        </p>
      )}
    </Card>
  )
}

function Exceptions({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  if (data.exceptions.length === 0) return null
  return (
    <Card className="flex flex-col gap-2 border-danger-edge" data-testid="revenue-exceptions">
      <h2 className="text-sm font-bold text-danger-foreground">Paid for, not given</h2>
      <ul className="list-none divide-y divide-edge-subtle p-0">
        {data.exceptions.map((e) => (
          <li key={`${e.at}-${e.ref}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-1.5 text-sm">
            <span className="font-bold text-fg">{appName(e.app)}</span>
            <span className="font-bold tabular-nums text-fg">{moneyText(e.amount, e.currency)}</span>
            <span className="text-fg-secondary">{exceptionReason(e.reason)}</span>
            <span className="text-xs text-fg-muted tabular-nums">{day(e.at)}</span>
            {e.ref && <code className="max-w-full truncate text-xs text-fg-muted">{e.ref}</code>}
          </li>
        ))}
      </ul>
    </Card>
  )
}

const SUB_STATES = [
  ['active', 'Paying'],
  ['trial', 'On a free trial'],
  ['cancelling', 'Cancelled, still running'],
  ['past_due', 'Payment failing'],
  ['ended', 'Ended'],
] as const

function Subscriptions({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  return (
    <Card className="flex flex-col gap-2" data-testid="revenue-subscriptions">
      <h2 className="text-sm font-bold text-fg">Subscriptions</h2>
      {data.subscriptions.length === 0 ? (
        <p className="text-sm text-fg-secondary">Nobody has subscribed yet.</p>
      ) : (
        <ul className="list-none divide-y divide-edge-subtle p-0">
          {data.subscriptions.map((s) => (
            <li key={`${s.app}-${s.rail}`} className="flex flex-col gap-0.5 py-1.5 text-sm">
              <span>
                <span className="font-bold text-fg">{appName(s.app)}</span> <span className="text-fg-secondary">{RAIL_NAME[s.rail]}</span>
              </span>
              <span className="text-fg-secondary tabular-nums">
                {SUB_STATES.filter(([k]) => s[k] > 0)
                  .map(([k, label]) => `${label}: ${s[k]}`)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function Payments({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  return (
    <Card className="flex flex-col gap-2" data-testid="revenue-payments">
      <h2 className="text-sm font-bold text-fg">
        {data.payments_total > data.payments.length ? `Newest ${data.payments.length} of ${data.payments_total} payments` : 'Payments'}
      </h2>
      {data.tests_left_out > 0 && (
        <p className="text-xs text-fg-secondary">
          {data.tests_left_out} test {data.tests_left_out === 1 ? 'purchase is' : 'purchases are'} marked below and left out of every total.
        </p>
      )}
      {data.payments.length === 0 ? (
        <p className="text-sm text-fg-secondary">No payments yet.</p>
      ) : (
        <ul className="list-none divide-y divide-edge-subtle p-0" aria-label="Payments, newest first">
          {data.payments.map((p, i) => {
            const status = PAYMENT_STATUS[p.status]
            return (
              <li
                key={p.ref ?? `${p.at}-${i}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm md:flex-nowrap md:items-center"
                data-testid="revenue-payment"
                data-status={p.status}
              >
                {/* On a phone: what and how much on the first line, the rest under it. */}
                <span aria-hidden="true" className="order-2 h-0 basis-full md:hidden" />
                <span className="order-3 text-xs text-fg-secondary tabular-nums md:order-none md:w-24 md:shrink-0">{day(p.at)}</span>
                <span className="min-w-0 flex-1 basis-1/2 md:basis-0">
                  <span className="block truncate font-bold text-fg" title={p.product}>{p.product}</span>
                  <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary">
                    {appName(p.app)}, {RAIL_NAME[p.rail]}
                    {p.test && <Chip>test</Chip>}
                  </span>
                </span>
                <span className="order-4 md:order-none md:w-40 md:shrink-0">
                  <StatusPill status={status.key} label={status.label} strike={false} />
                </span>
                <span className="shrink-0 text-right whitespace-nowrap tabular-nums md:w-28">
                  <span className={`block font-bold ${p.status === 'refunded' || p.status === 'failed' ? 'text-fg-muted' : 'text-fg'}`}>{moneyText(p.amount, p.currency)}</span>
                  {p.refunded > 0 && p.currency && <span className="block text-xs text-fg-secondary">−{formatMoney(p.refunded, p.currency)}</span>}
                </span>
                <span className="order-5 ml-auto text-xs md:order-none md:ml-0 md:w-28 md:shrink-0 md:text-right">
                  {p.link ? (
                    <a href={p.link} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
                      Open in Stripe
                    </a>
                  ) : p.ref ? (
                    <code className="block truncate text-xs text-fg-muted" title={`Order ${p.ref}`}>{p.ref}</code>
                  ) : null}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

function Footer({ data, now }: { data: RevenueData; now: number }) {
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <Card className="flex flex-col gap-2" data-testid="revenue-webhooks">
        <h2 className="text-sm font-bold text-fg">Last heard from</h2>
        <ul className="list-none divide-y divide-edge-subtle p-0 text-sm">
          {data.webhooks.map((w) => {
            const age = ageLabel(w.last_at, now)
            return (
              <li key={w.rail} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="text-fg">{RAIL_NAME[w.rail]}</span>
                <span className="text-fg-secondary tabular-nums" title={w.last_type ?? undefined}>
                  {age ? `${age} ago` : 'Never'}
                </span>
              </li>
            )
          })}
        </ul>
        <p className="text-xs text-fg-secondary">A shop that has gone quiet after steady sales is worth a look.</p>
      </Card>
      <Card className="flex flex-col gap-2" data-testid="revenue-manage">
        <h2 className="text-sm font-bold text-fg">Refund or look up</h2>
        <ul className="list-none divide-y divide-edge-subtle p-0 text-sm">
          {MANAGE_LINKS.map((l) => (
            <li key={l.href} className="flex flex-col py-1.5">
              <a href={l.href} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
                {l.label}
              </a>
              <span className="text-xs text-fg-secondary">{l.note}</span>
            </li>
          ))}
        </ul>
      </Card>
      <Card className="flex flex-col gap-2" data-testid="revenue-blind-spots">
        <h2 className="text-sm font-bold text-fg">Not on this page</h2>
        <ul className="m-0 flex list-disc flex-col gap-1.5 pl-4 text-sm text-fg-secondary">
          {blindSpots(data).map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </Card>
    </div>
  )
}

export function RevenuePage() {
  const { data, error, busy, load } = useRevenue()
  const copy = usePageCopy('/revenue')
  const now = useNow(30_000)
  const setup = useSetupStatus(useActiveProjectId())
  const appName = useMemo(() => {
    const name = makeAppNamer(setup.data?.projects ?? [])
    return (app: string) => (app === 'unknown' ? 'Unknown app' : name(app))
  }, [setup.data?.projects])
  const revenue = data?.revenue ?? null
  const lead = revenue ? revenueLead(revenue) : null
  const updated = ageLabel(data?.fetched_at, now)
  const notConfigured = !revenue && error?.code === 'NOT_FOUND'

  usePublishPageContext({
    route: '/revenue',
    title: 'Payments & revenue',
    summary: lead?.sentence ?? (error ? "Payments couldn't load" : 'Loading payments'),
    questions: ['What did each app earn this month?', 'Was anyone charged and not given what they bought?', 'Which payments were refunded?'],
  })

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-revenue">
      <PageHeaderBar
        title={copy?.title ?? 'Payments & revenue'}
        description={copy?.description}
        helpTitle={copy?.help?.title}
        helpWhatIsIt={copy?.help?.whatIsIt}
        helpUseCases={copy?.help?.useCases}
        helpHowToUse={copy?.help?.howToUse}
      >
        {updated && <span className="text-xs text-fg-muted tabular-nums">Updated {updated} ago</span>}
        <Btn kind="bring" glyph="none" size="sm" variant="ghost" aria-label="Refresh" title="Read the latest payments now" aria-busy={busy || undefined} onClick={() => void load(true)}>
          <IconRefresh size={14} className={busy ? 'motion-safe:animate-spin' : ''} />
        </Btn>
      </PageHeaderBar>

      {busy && !revenue && !error && <Loading text="Loading payments…" />}
      {notConfigured && (
        <EmptyState title="Not connected" description="The server route is not deployed here yet, or its KENSAURUS_OPS_URL / KENSAURUS_OPS_CONSOLE_TOKEN secrets are unset." />
      )}
      {error && !revenue && !notConfigured && <PageLoadError error={error.message} code={error.code} resource="payments" endpoint="/v1/admin/kensaurus/revenue" onRetry={() => void load(true)} />}

      {revenue && lead && (
        <>
          <PagePosture slots={[{ priority: POSTURE_PRIORITY.status, children: <PageStatus ariaLabel="Revenue status" tone={lead.tone} sentence={lead.sentence} /> }]} />
          <Exceptions data={revenue} appName={appName} />
          <Figures data={revenue} />
          <div className="grid gap-3 lg:grid-cols-3">
            <div className="min-w-0 lg:col-span-2">
              <ByApp data={revenue} appName={appName} />
            </div>
            <Subscriptions data={revenue} appName={appName} />
          </div>
          <Payments data={revenue} appName={appName} />
          <Footer data={revenue} now={now} />
        </>
      )}
    </div>
  )
}
