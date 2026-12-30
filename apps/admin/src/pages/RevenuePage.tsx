/**
 * RevenuePage — /revenue, "Payments & revenue" (operator only).
 *
 * Every payment of every app, from Stripe (the web) and the App Store and
 * Google Play (through RevenueCat), read from kensaurus-ops on kenji (yen-yen
 * docs/kensaurus-provider-watch.md, "Payments and revenue"):
 *   - first, anything paid for and not given;
 *   - what each app kept and gave back this month, as bars, one scale per currency;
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
import { OpsServiceMissing } from '../components/providers/OpsServiceMissing'
import { Btn, Loading, PageStatus, PanelGroup, Section } from '../components/ui'
import { IconBilling, IconRefresh } from '../components/icons'
import { Chip } from '../components/signal/Chip'
import { barPct } from '../components/signal/BarCell'
import { StatusGlyph } from '../components/signal/StatusGlyph'
import { StatusMark, StatusPill } from '../components/signal/StatusMark'
import { BrandIcon } from '../components/ui/BrandIcon'
import type { BrandId } from '../components/ui/brandMarks'
import { LINK_ACCENT } from '../lib/chipTone'
import { usePageCopy } from '../lib/copy'
import { formatMoney } from '../lib/opsView'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { usePublishPageContext } from '../lib/pageContext'
import { ageLabel, makeAppNamer } from '../lib/providersView'
import {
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

const RAIL_BRAND: Readonly<Record<keyof typeof RAIL_NAME, BrandId>> = { stripe: 'stripe', app_store: 'apple', play_store: 'googleplay' }

/** The shop's logo and name: the three shops are told apart without reading. */
function Shop({ rail }: { rail: keyof typeof RAIL_NAME }) {
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap text-fg-secondary">
      <BrandIcon brand={RAIL_BRAND[rail]} size={14} decorative className="self-center" />
      {RAIL_NAME[rail]}
    </span>
  )
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Tokyo' })

/** What each app kept and gave back this month, one drawing per currency: yen and dollars never share a scale. */
function Kept({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  const sums = currencySums(data.totals)
  if (sums.length === 0) return null
  const month = monthName(data.month)
  return (
    <Section title={`Kept in ${month}`} icon={<IconBilling size={14} />}>
      <div className="flex flex-col gap-5" data-testid="revenue-by-app">
        {sums.map((s) => {
          const rows = data.totals.filter((t) => t.currency === s.currency).sort((a, b) => b.month.paid - a.month.paid || b.all.kept - a.all.kept)
          const top = Math.max(0, ...rows.map((t) => t.month.paid))
          const back = rows.some((t) => t.month.refunded > 0)
          return (
            <div key={s.currency} data-testid={`revenue-month-${s.currency}`}>
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="font-ground text-3xl leading-none font-bold tabular-nums text-fg">{formatMoney(s.month.kept, s.currency)}</span>
                <span className="text-sm text-fg-secondary tabular-nums" data-testid={`revenue-all-${s.currency}`}>
                  {s.month.count === 0 ? 'no sales yet' : `${s.month.count} ${s.month.count === 1 ? 'payment' : 'payments'}${s.month.refunded > 0 ? `, ${formatMoney(s.month.refunded, s.currency)} given back` : ''}`} · {formatMoney(s.all.kept, s.currency)} kept in all
                </span>
              </p>
              <ul className="mt-2 list-none divide-y divide-rule-subtle p-0" aria-label={`${s.currency} by app, ${month}`}>
                {rows.map((t) => (
                  // mushi-mushi-allowlist: app, its bar on the shared scale, this month and all time: columns that line up
                  <li key={`${t.app}-${t.rail}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-1.5 text-sm sm:grid-cols-[11rem_minmax(0,1fr)_7rem_9rem] lg:grid-cols-[15rem_minmax(0,1fr)_7rem_9rem] sm:items-center" data-testid="revenue-app-row">
                    <span className="min-w-0"><span className="font-semibold text-fg">{appName(t.app)}</span> <Shop rail={t.rail} /></span>
                    <span className="order-3 col-span-2 flex h-3 min-w-0 sm:order-none sm:col-span-1" role="img" aria-label={`${formatMoney(t.month.kept, t.currency)} kept${t.month.refunded > 0 ? `, ${formatMoney(t.month.refunded, t.currency)} given back` : ''}`}>
                      <span className="bg-ok" style={{ width: `${barPct(t.month.kept, top)}%` }} />
                      <span className="ci-nodata border-y border-r border-fg-secondary" hidden={t.month.refunded <= 0} style={{ width: `${barPct(t.month.refunded, top)}%` }} />
                    </span>
                    <span className="text-right font-semibold whitespace-nowrap tabular-nums text-fg">{formatMoney(t.month.kept, t.currency)}</span>
                    <span className="order-4 col-span-2 whitespace-nowrap text-fg-secondary tabular-nums sm:order-none sm:col-span-1 sm:text-right">{formatMoney(t.all.kept, t.currency)} in all</span>
                  </li>
                ))}
              </ul>
              {back ? (
                <p className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-fg-secondary">
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="size-2.5 bg-ok" />kept</span>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="ci-nodata size-2.5 border border-fg-secondary" />given back</span>
                </p>
              ) : null}
            </div>
          )
        })}
      </div>
    </Section>
  )
}

/** Where the payment can be looked at: its own page in Stripe, else the place that knows its shop's orders. */
function exceptionLink(e: RevenueData['exceptions'][number], data: RevenueData): { href: string; label: string } {
  const own = data.payments.find((p) => e.ref && p.ref === e.ref)?.link
  if (own) return { href: own, label: 'Open it in Stripe' }
  const place = MANAGE_LINKS.find((l) => l.label === (e.provider === 'stripe' ? 'Stripe payments' : 'RevenueCat'))!
  return { href: place.href, label: `Look it up in ${e.provider === 'stripe' ? 'Stripe' : 'RevenueCat'}` }
}

function Exceptions({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  if (data.exceptions.length === 0) return null
  return (
    <Section title="Paid for, not given">
      <ul className="list-none divide-y divide-rule-subtle p-0" data-testid="revenue-exceptions">
        {data.exceptions.map((e, i) => {
          const link = exceptionLink(e, data)
          return (
            <li key={`${e.at}-${e.ref}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
              <StatusGlyph tone="danger" />
              <span className="font-semibold text-fg">{appName(e.app)}</span>
              <span className="font-semibold tabular-nums text-fg">{moneyText(e.amount, e.currency)}</span>
              <span className="text-fg-secondary">{exceptionReason(e.reason)}</span>
              <span className="text-fg-secondary tabular-nums">{day(e.at)}</span>
              {e.ref && <code className="max-w-full truncate text-xs text-fg-secondary">{e.ref}</code>}
              {i > 0 ? <a href={link.href} target="_blank" rel="noreferrer" className={`${LINK_ACCENT} sm:ml-auto`}>{link.label}</a> : null}
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

const SUB_STATES = [
  ['active', 'Paying', 'passed'],
  ['trial', 'On a free trial', 'waiting'],
  ['cancelling', 'Cancelled, still running', 'slow'],
  ['past_due', 'Payment failing', 'failed'],
  ['ended', 'Ended', 'cancelled'],
] as const

function Subscriptions({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  return (
    <Section title="Subscriptions">
      <div data-testid="revenue-subscriptions">
      {data.subscriptions.length === 0 ? (
        <p className="text-sm text-fg-secondary">Nobody has subscribed yet.</p>
      ) : (
        <ul className="list-none divide-y divide-rule-subtle p-0">
          {data.subscriptions.map((s) => (
            // With room, the states stand beside the app, from where the bars above start.
            <li key={`${s.app}-${s.rail}`} className="flex flex-col gap-x-4 gap-y-0.5 py-1.5 text-sm lg:flex-row lg:items-baseline">
              <span className="lg:w-60 lg:shrink-0">
                <span className="font-bold text-fg">{appName(s.app)}</span> <Shop rail={s.rail} />
              </span>
              <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-fg-secondary tabular-nums">
                {SUB_STATES.filter(([k]) => s[k] > 0).map(([k, label, status]) => (
                  <span key={k} className="inline-flex items-center gap-1.5"><StatusMark status={status} /> {label} <b className="text-base text-fg">{s[k]}</b></span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      </div>
    </Section>
  )
}

function Payments({ data, appName }: { data: RevenueData; appName: AppNamer }) {
  return (
    <Section title="Payments" action={data.payments_total > data.payments.length ? <span className="text-sm text-fg-secondary tabular-nums">Newest {data.payments.length} of {data.payments_total}</span> : undefined}>
      <div className="flex flex-col gap-2" data-testid="revenue-payments">
      {data.tests_left_out > 0 && (
        <p className="text-xs text-fg-secondary">
          {data.tests_left_out} test {data.tests_left_out === 1 ? 'purchase is' : 'purchases are'} marked below and left out of every total.
        </p>
      )}
      {data.payments.length === 0 ? (
        <p className="text-sm text-fg-secondary">No payments yet.</p>
      ) : (
        <ul className="list-none divide-y divide-rule-subtle p-0" aria-label="Payments, newest first">
          {data.payments.map((p, i) => {
            const status = PAYMENT_STATUS[p.status]
            return (
              <li
                key={p.ref ?? `${p.at}-${i}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm lg:flex-nowrap lg:items-center"
                data-testid="revenue-payment"
                data-status={p.status}
              >
                {/* On a phone: what and how much on the first line, the rest under it. */}
                <span aria-hidden="true" className="order-2 h-0 basis-full lg:hidden" />
                <span className="order-3 text-xs text-fg-secondary tabular-nums lg:order-none lg:w-24 lg:shrink-0">{day(p.at)}</span>
                {/* With room, what was bought and where stand side by side: one line for each payment. */}
                <span className="min-w-0 flex-1 basis-1/2 lg:basis-0 xl:flex xl:items-center xl:gap-3">
                  <span className="block truncate font-bold text-fg xl:flex-1" title={p.product}>{p.product}</span>
                  <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary xl:flex-1">
                    {appName(p.app)} <Shop rail={p.rail} />
                    {p.test && <Chip>test</Chip>}
                  </span>
                </span>
                <span className="order-4 lg:order-none lg:w-40 lg:shrink-0">
                  <StatusPill status={status.key} label={status.label} strike={false} />
                </span>
                <span className="shrink-0 text-right whitespace-nowrap tabular-nums lg:w-28">
                  <span className={`block font-bold ${p.status === 'refunded' || p.status === 'failed' ? 'text-fg-muted' : 'text-fg'}`}>{moneyText(p.amount, p.currency)}</span>
                  {p.refunded > 0 && p.currency && <span className="block text-xs text-fg-secondary">−{formatMoney(p.refunded, p.currency)}</span>}
                </span>
                <span className="order-5 ml-auto text-xs lg:order-none lg:ml-0 lg:w-28 lg:shrink-0 lg:text-right">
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
      </div>
    </Section>
  )
}

function Footer({ data, now }: { data: RevenueData; now: number }) {
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <Section title="Last heard from">
        <div data-testid="revenue-webhooks">
        <ul className="list-none divide-y divide-rule-subtle p-0 text-sm">
          {data.webhooks.map((w) => {
            const age = ageLabel(w.last_at, now)
            return (
              <li key={w.rail} className="flex items-baseline justify-between gap-3 py-1.5">
                <Shop rail={w.rail} />
                <span className="text-fg-secondary tabular-nums" title={w.last_type ?? undefined}>
                  {age ? `${age} ago` : 'Never'}
                </span>
              </li>
            )
          })}
        </ul>
        <p className="text-xs text-fg-secondary">A shop that has gone quiet after steady sales is worth a look.</p>
        </div>
      </Section>
      <Section title="Refund or look up">
        <div data-testid="revenue-manage">
        <ul className="list-none divide-y divide-rule-subtle p-0 text-sm">
          {MANAGE_LINKS.map((l) => (
            <li key={l.href} className="flex flex-col py-1.5">
              <a href={l.href} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
                {l.label}
              </a>
              <span className="text-xs text-fg-secondary">{l.note}</span>
            </li>
          ))}
        </ul>
        </div>
      </Section>
      <Section title="Not on this page">
        <div data-testid="revenue-blind-spots">
        <ul className="m-0 flex list-disc flex-col gap-1.5 pl-4 text-sm text-fg-secondary">
          {blindSpots(data).map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
        </div>
      </Section>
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
  const first = revenue?.exceptions[0] ? exceptionLink(revenue.exceptions[0], revenue) : null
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
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title={copy?.title ?? 'Payments & revenue'}
        description={copy?.description}
        helpTitle={copy?.help?.title}
        helpWhatIsIt={copy?.help?.whatIsIt}
        helpUseCases={copy?.help?.useCases}
        helpHowToUse={copy?.help?.howToUse}
      >
        {updated && <span className="text-xs text-fg-secondary tabular-nums">Updated {updated} ago</span>}
        <Btn kind="bring" glyph="none" size="sm" variant="ghost" aria-label="Refresh" title="Read the latest payments now" aria-busy={busy || undefined} onClick={() => void load(true)}>
          <IconRefresh size={14} className={busy ? 'motion-safe:animate-spin' : ''} />
        </Btn>
      </PageHeaderBar>
      </div>

      {busy && !revenue && !error && <Loading text="Loading payments…" />}
      {notConfigured && (
        <OpsServiceMissing />
      )}
      {error && !revenue && !notConfigured && <PageLoadError error={error.message} code={error.code} resource="payments" endpoint="/v1/admin/kensaurus/revenue" onRetry={() => void load(true)} />}

      {revenue && lead && (
        <>
          <div data-first-section="">
          <PanelGroup>
          {/* A good month is said by the figures below, once; a line above them repeated both amounts. */}
          {lead.tone === 'ok' ? null : <PagePosture
            slots={[{
              priority: POSTURE_PRIORITY.status,
              children: (
                <PageStatus
                  ariaLabel="Revenue status"
                  tone={lead.tone}
                  sentence={lead.sentence}
                  action={first ? <Btn kind="open" external variant="primary" onClick={() => window.open(first.href, '_blank', 'noreferrer')} data-testid="revenue-first-action">Open the {appName(revenue.exceptions[0]!.app)} payment</Btn> : undefined}
                />
              ),
            }]}
          />}
          <Exceptions data={revenue} appName={appName} />
          <Kept data={revenue} appName={appName} />
          <Subscriptions data={revenue} appName={appName} />
          <Payments data={revenue} appName={appName} />
          <Footer data={revenue} now={now} />
          </PanelGroup>
          </div>
        </>
      )}
    </div>
  )
}
