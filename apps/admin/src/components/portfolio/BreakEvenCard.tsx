/**
 * BreakEvenCard — how many paying customers each app needs to cover what it
 * costs a month (ADR 0098).
 *
 * One row per app: the monthly cost (measured, billed, or an estimate with its
 * confidence), paying customers now (RevenueCat, Stripe; "Not connected" is
 * never a 0), the target = ceil(cost ÷ margin per payer), progress toward it,
 * the money still uncovered and ≈ installs at the app's own conversion or a
 * cited benchmark. Opening a row shows every cost line with its formula,
 * source, confidence and date, and the arithmetic. Prices come from a bound
 * connector (RevenueCat, Stripe), else the ones entered here, else an assumed
 * median, each labelled. Owners and admins enter prices, the channel mix,
 * table prefixes and their own figure for any line; others read.
 *
 * Data: GET /v1/admin/orgs/:orgId/break-even
 *       PUT /v1/admin/orgs/:orgId/break-even/apps/:projectId  (owners and admins)
 *       PUT /v1/admin/orgs/:orgId/break-even/overrides       (owners and admins)
 *       PUT /v1/admin/orgs/:orgId/break-even/team            (owners and admins)
 */

import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Callout, CodeValue, EmptyState, Section } from '../ui'
import { TimedLoading } from './TimedLoading'
import { PageLoadError } from '../PageLoadError'
import { BarCell } from '../signal/BarCell'
import { ProjectFavicon } from '../ProjectFavicon'
import type { IconFor } from './AppIconChips'
import { usePageData } from '../../lib/usePageData'
import { apiFetchMutate } from '../../lib/supabase'
import { docsUrl } from '../../lib/docsUrl'
import { actionErrorText } from '../../lib/actionErrorText'
import { BENCHMARK_CATEGORIES, CURRENCIES, PRICE_PERIODS, type BenchmarkCategory, type BreakEvenApp, type BreakEvenResponse, type CostLine, type Currency, type PricePeriod } from '../../lib/breakEvenTypes'
import { formatUsd } from './portfolioView'
import { HelpNote } from '../ui/HelpNote'
import { CATEGORY_LABEL, CONNECT_PAYMENTS_PATH, costCell, costImporterCommand, gapCell, hasAnyCost, headline, installsBasis, installsCell, payerSourceText, payersCell, payersConnectHint, pct, priceSourceText, shortDate, SOURCE_LABEL, supabaseBinding, targetCell, withoutDemo, type Cell } from './breakEvenView'

const TD = 'px-2 py-1.5 text-right font-mono tabular-nums'
const TH = 'whitespace-nowrap px-2 py-1 text-right align-bottom text-xs font-semibold text-fg-secondary'
const INPUT = 'w-24 rounded-sm border border-edge bg-surface-root px-2 py-1 text-sm'

function ValueCell({ cell, testId }: { cell: Cell; testId?: string }) {
  if (cell.muted) {
    return <td className={`${TD} ci-nodata text-fg-muted`} title={cell.title} data-testid={testId} data-state="muted">{cell.text}</td>
  }
  if (cell.tone && cell.tone !== 'neutral') {
    return (
      <td className="px-2 py-1.5 text-right" title={cell.title} data-testid={testId}>
        <Badge tone={cell.tone} dot>{cell.text}</Badge>
      </td>
    )
  }
  return <td className={`${TD} text-fg`} title={cell.title} data-testid={testId}>{cell.text}</td>
}

const PERIOD_LABEL: Record<PricePeriod, string> = { month: 'a month', year: 'a year', lifetime: 'lifetime (one-time)', pack: 'pack (one-time)' }
const MAX_PRICES = 12

/** A fee or other deduction reads as −$0.75, never $-0.75. */
function signedUsd(n: number): string {
  return n < 0 ? `−${formatUsd(-n)}` : formatUsd(n)
}

function SourceMark({ line }: { line: CostLine }) {
  const s = SOURCE_LABEL[line.source]
  return <Badge tone={s.tone} dot title={s.hint}>{s.word}</Badge>
}

/** One cost line in the drill-down, with an owner's figure editable in place. */
function LineRow({ line, canEdit, onOverride }: { line: CostLine; canEdit: boolean; onOverride: (l: CostLine, usd: number | null) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(String(line.monthlyUsd))
  const variable = line.kind === 'variable_per_payer'
  const binding = supabaseBinding(line)
  return (
    <tr className="border-b border-edge-subtle align-top" data-testid="break-even-line">
      <td className="px-2 py-1.5 text-sm text-fg">
        {line.label}
        {line.share && <span className="block text-2xs text-fg-muted">{pct(line.share.fraction)} of {formatUsd(line.share.totalUsd)} shared · {line.share.basis}</span>}
        {typeof line.inputs?.followUp === 'string' && <span className="block text-2xs text-fg-secondary" data-testid="break-even-followup">To fix: {line.inputs.followUp}.</span>}
        {binding && (
          <span className="block text-2xs text-fg-muted" data-testid="break-even-binding">
            Project <span className="font-mono">{binding.ref}</span>{binding.observedAt ? ` · read ${shortDate(binding.observedAt)}` : ''}
            {line.projectId && <> · <Link className="text-link hover:underline" to={`/settings?tab=general&project=${line.projectId}#supabase`}>Wrong project? Change it in the app’s settings</Link></>}
          </span>
        )}
      </td>
      <td className="px-2 py-1.5 text-xs text-fg-secondary">{line.formula}</td>
      <td className="px-2 py-1.5"><SourceMark line={line} /></td>
      <td className="px-2 py-1.5 text-xs text-fg-secondary">{line.confidence}</td>
      <td className="whitespace-nowrap px-2 py-1.5 text-2xs text-fg-muted">{shortDate(line.asOf)}</td>
      <td className={`${TD} text-fg`}>
        {editing ? (
          <span className="inline-flex items-center gap-1">
            <input aria-label={`Your figure for ${line.label}, USD a month`} className={INPUT} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
            <Btn kind="save" size="sm" variant="ghost" onClick={async () => { const n = Number(value); if (Number.isFinite(n) && n >= 0) { await onOverride(line, n); setEditing(false) } }}>Save</Btn>
          </span>
        ) : (
          <>{formatUsd(line.monthlyUsd)}{variable ? '/payer' : ''}</>
        )}
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 text-right">
        {canEdit && !editing && line.origin !== 'override' && <Btn kind="save" size="sm" variant="ghost" onClick={() => setEditing(true)}>Use my figure</Btn>}
        {canEdit && line.origin === 'override' && <Btn kind="save" glyph="undo" size="sm" variant="ghost" onClick={() => onOverride(line, null)}>Clear my figure</Btn>}
      </td>
    </tr>
  )
}

interface PriceRow { amount: string; currency: Currency; period: PricePeriod }

function PriceForm({ app, onSave }: { app: BreakEvenApp; onSave: (body: Record<string, unknown>) => Promise<void> }) {
  const i = app.inputs
  const [rows, setRows] = useState<PriceRow[]>(i.prices.length ? i.prices.map((p) => ({ amount: String(p.amount), currency: p.currency, period: p.period })) : [{ amount: '', currency: 'USD', period: 'month' }])
  const [prefixes, setPrefixes] = useState(i.tablePrefixes.join(', '))
  const [mix, setMix] = useState({ appStore: String(Math.round(i.mix.appStore * 100)), play: String(Math.round(i.mix.play * 100)), stripe: String(Math.round(i.mix.stripe * 100)) })
  const [category, setCategory] = useState<BenchmarkCategory>(i.category)
  const [conv, setConv] = useState(i.conversionOverride === null ? '' : String(Math.round(i.conversionOverride * 10000) / 100))
  const [fx, setFx] = useState(String(Math.round(i.stripeFxShare * 100)))
  const [notSold, setNotSold] = useState(i.notSold === true)
  const n = (s: string) => (s.trim() === '' ? null : Number(s))
  const setRow = (k: number, patch: Partial<PriceRow>) => setRows(rows.map((r, j) => (j === k ? { ...r, ...patch } : r)))
  const save = () => {
    const m = { appStore: (n(mix.appStore) ?? 0) / 100, play: (n(mix.play) ?? 0) / 100, stripe: (n(mix.stripe) ?? 0) / 100 }
    return onSave({
      prices: rows.filter((r) => n(r.amount) !== null).map((r) => ({ amount: n(r.amount), currency: r.currency, period: r.period })),
      tablePrefixes: prefixes.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
      mix: m.appStore + m.play + m.stripe > 0 ? m : null,
      stripeFxShare: Math.min(1, Math.max(0, (n(fx) ?? 0) / 100)),
      category,
      conversionOverride: n(conv) === null ? null : (n(conv) as number) / 100,
      notSold,
    })
  }
  return (
    <fieldset className="flex flex-col gap-2 border-t border-edge-subtle pt-2 text-sm" data-testid="break-even-price-form">
      <legend className="pr-2 text-sm font-medium text-fg">Prices and channels</legend>
      <p className="text-xs text-fg-muted">Prices a connected RevenueCat offering or Stripe product reports are used first. These count when none is read.</p>
      <label className="flex items-center gap-2 text-xs text-fg-secondary">
        <input type="checkbox" checked={notSold} onChange={(e) => setNotSold(e.target.checked)} data-testid="break-even-not-sold" />
        This app is not sold (a free app or a portal): count its cost, with no price and no target
      </label>
      {rows.map((r, k) => (
        <div key={k} className="flex flex-wrap items-end gap-2" data-testid="break-even-price-row">
          <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Price<input aria-label={`Price ${k + 1}, amount`} className={INPUT} inputMode="decimal" value={r.amount} onChange={(e) => setRow(k, { amount: e.target.value })} /></label>
          <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Currency
            <select aria-label={`Price ${k + 1}, currency`} className={INPUT} value={r.currency} onChange={(e) => setRow(k, { currency: e.target.value as Currency })}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
          </label>
          <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Paid
            <select aria-label={`Price ${k + 1}, paid`} className="rounded-sm border border-edge bg-surface-root px-2 py-1 text-sm" value={r.period} onChange={(e) => setRow(k, { period: e.target.value as PricePeriod })}>{PRICE_PERIODS.map((p) => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}</select>
          </label>
          {rows.length > 1 && <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== k))}>Remove</Btn>}
        </div>
      ))}
      {rows.length < MAX_PRICES && <span><Btn kind="save" glyph="plus" size="sm" variant="ghost" onClick={() => setRows([...rows, { amount: '', currency: 'USD', period: 'month' }])}>Add a price</Btn></span>}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">App Store %<input aria-label="App Store share of payers, percent" className={INPUT} inputMode="decimal" value={mix.appStore} onChange={(e) => setMix({ ...mix, appStore: e.target.value })} /></label>
        <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Google Play %<input aria-label="Google Play share of payers, percent" className={INPUT} inputMode="decimal" value={mix.play} onChange={(e) => setMix({ ...mix, play: e.target.value })} /></label>
        <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Stripe %<input aria-label="Stripe share of payers, percent" className={INPUT} inputMode="decimal" value={mix.stripe} onChange={(e) => setMix({ ...mix, stripe: e.target.value })} /></label>
        <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Stripe needing FX %<input aria-label="Share of Stripe payments needing a currency conversion, percent" className={INPUT} inputMode="decimal" value={fx} onChange={(e) => setFx(e.target.value)} /></label>
        <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Category
          <select aria-label="App category for the benchmark" className="rounded-sm border border-edge bg-surface-root px-2 py-1 text-sm" value={category} onChange={(e) => setCategory(e.target.value as BenchmarkCategory)}>
            {BENCHMARK_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Your conversion %<input aria-label="Your own download-to-paid conversion, percent" className={INPUT} inputMode="decimal" placeholder="benchmark" value={conv} onChange={(e) => setConv(e.target.value)} /></label>
        <label className="flex flex-col gap-0.5 text-xs text-fg-secondary">Table prefixes<input aria-label="This app's table prefixes on a shared Supabase project, comma-separated" className="w-48 rounded-sm border border-edge bg-surface-root px-2 py-1 text-sm" placeholder="app_, app2_" value={prefixes} onChange={(e) => setPrefixes(e.target.value)} /></label>
        <Btn kind="save" size="sm" onClick={save}>Save</Btn>
      </div>
      {!i.mixSet && <p className="text-xs text-fg-muted">The mix is a guess from the stores this app is in, until you set it.</p>}
    </fieldset>
  )
}

/** A line of the arithmetic: money as $ (a deduction as −$0.75), a count or months as a number. */
function formulaValue(f: { usd: number; unit?: 'count' | 'months' }): string {
  if (f.unit === 'count') return f.usd.toLocaleString('en-US')
  if (f.unit === 'months') return `${f.usd.toLocaleString('en-US')} mo`
  return signedUsd(f.usd)
}

function DrillDown({ app, data, canEdit, onOverride, onSaveInputs }: { app: BreakEvenApp; data: BreakEvenResponse; canEdit: boolean; onOverride: (l: CostLine, usd: number | null) => Promise<void>; onSaveInputs: (body: Record<string, unknown>) => Promise<void> }) {
  const r = app.result
  const fees = data.pricing.fees
  const bench = data.pricing.benchmark[app.inputs.category]
  return (
    <div className="flex flex-col gap-3 bg-surface-overlay/40 px-3 py-3" data-testid="break-even-drilldown">
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full min-w-160 text-sm">
          <caption className="sr-only">How {app.name}'s monthly cost is calculated</caption>
          <thead>
            <tr className="border-b border-edge">
              <th scope="col" className={`${TH} text-left`}>Cost line</th>
              <th scope="col" className={`${TH} text-left`}>How</th>
              <th scope="col" className={`${TH} text-left`}>Source</th>
              <th scope="col" className={`${TH} text-left`}>Confidence</th>
              <th scope="col" className={`${TH} text-left`}>As of</th>
              <th scope="col" className={TH}>A month</th>
              <th scope="col" className={TH}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {app.lines.length === 0 && (
              <tr><td colSpan={7} className="px-2 py-2 text-sm text-fg-muted">No cost line yet. Import a bill on the Spend tab, or run the cost importer (below the table).</td></tr>
            )}
            {app.lines.map((l) => <LineRow key={`${l.kind}|${l.component}`} line={l} canEdit={canEdit} onOverride={onOverride} />)}
          </tbody>
        </table>
      </div>
      {app.superseded.length > 0 && (
        <details className="text-xs text-fg-secondary">
          <summary className="cursor-pointer">{app.superseded.length} line{app.superseded.length === 1 ? '' : 's'} not counted (replaced by a better source)</summary>
          <ul className="mt-1 flex flex-col gap-0.5">
            {app.superseded.map((l, i) => <li key={i}>{l.label}: {formatUsd(l.monthlyUsd)} ({SOURCE_LABEL[l.source].word.toLowerCase()}), replaced by {l.supersededBy}.</li>)}
          </ul>
        </details>
      )}
      {r.lines.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium text-fg">The arithmetic</p>
          <ul className="flex flex-col gap-0.5 text-sm" data-testid="break-even-arithmetic">
            {r.lines.map((f) => (
              <li key={f.label} className="flex flex-wrap justify-between gap-2"><span className="text-fg-secondary">{f.label}: {f.formula}</span><span className="tabular-nums text-fg">{formulaValue(f)}</span></li>
            ))}
          </ul>
        </div>
      )}
      {r.caveat && <p className="text-xs text-fg-secondary" data-testid="break-even-caveat">{r.caveat}</p>}
      <div className="flex flex-col gap-0.5 text-xs text-fg-muted">
        <p data-testid="break-even-price-source">Price: {priceSourceText(app)}</p>
        <p>Payers: {r.payers.sources.length ? r.payers.sources.map(payerSourceText).join(' · ') : 'no payments source connected'}.</p>
        {payersConnectHint(app) && (
          <p data-testid="break-even-payers-connect">
            {payersConnectHint(app)} <Link className="text-link hover:underline" to={CONNECT_PAYMENTS_PATH}>Open Connected sources</Link>
          </p>
        )}
        {r.installs && <p>Installs: {r.installs.conversion.label}{r.installs.conversion.url ? <> (<a className="underline" href={r.installs.conversion.url} target="_blank" rel="noreferrer">source</a>)</> : null}</p>}
        {/* text walls round 3: the fee rates (money) stay on screen as short facts; sources and read dates stay in the (i). */}
        <p className="flex flex-wrap gap-x-2" data-testid="break-even-fees">
          <span>Fees:</span>
          <span>App Store {pct(fees.appleSmallBusinessCommission?.value ?? 0)}</span>
          <span>Google Play {pct((fees.playSubscriptionServiceFee?.value ?? 0) + (fees.playBillingFee?.value ?? 0))}</span>
          <span>Stripe {pct(fees.stripeJpCard?.value ?? 0)} + {pct(fees.stripeJpCurrencyConversion?.value ?? 0)} conversion</span>
        </p>
        <HelpNote>
          Fees: App Store {pct(fees.appleSmallBusinessCommission?.value ?? 0)} (<a className="underline" href={fees.appleSmallBusinessCommission?.url} target="_blank" rel="noreferrer">Small Business Program</a>),
          Google Play {pct((fees.playSubscriptionServiceFee?.value ?? 0) + (fees.playBillingFee?.value ?? 0))} on subscriptions (<a className="underline" href={fees.playSubscriptionServiceFee?.url} target="_blank" rel="noreferrer">service + billing fee</a>),
          Stripe {pct(fees.stripeJpCard?.value ?? 0)} + {pct(fees.stripeJpCurrencyConversion?.value ?? 0)} when a currency conversion is needed (<a className="underline" href={fees.stripeJpCard?.url} target="_blank" rel="noreferrer">stripe.com/jp/pricing</a>), read {fees.stripeJpCard?.readDate}.
          {bench && <> Benchmark for {CATEGORY_LABEL[app.inputs.category]}: {pct(bench.value)}, read {bench.readDate}.</>}
        </HelpNote>
      </div>
      {canEdit && <PriceForm app={app} onSave={onSaveInputs} />}
    </div>
  )
}

function KnownTotalForm({ current, onSave }: { current: number | null; onSave: (usd: number | null) => Promise<void> }) {
  const [v, setV] = useState(current === null ? '' : String(current))
  return (
    <span className="inline-flex items-center gap-1">
      <input aria-label="Your estimate of what the team pays a month, USD" className={INPUT} inputMode="decimal" placeholder="USD a month" value={v} onChange={(e) => setV(e.target.value)} />
      <Btn kind="save" size="sm" variant="ghost" onClick={() => onSave(v.trim() === '' ? null : Number(v))}>Save</Btn>
    </span>
  )
}

/**
 * The cost importer runs on the owner's machine with their own vendor keys
 * (ADR 0098); Mushi only needs a key it accepts. This mints that key (an
 * account key with write access, shown once, revocable under MCP → Setup →
 * Account keys) and shows the command with this team's id filled in.
 */
function CostImporterPanel({ orgId }: { orgId: string }) {
  const [key, setKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mint = async () => {
    setBusy(true)
    setError(null)
    const res = await apiFetchMutate<{ key: string }>('/v1/admin/mcp/mint-org-key', { method: 'POST', body: JSON.stringify({ scopes: ['mcp:write'], label: 'cost-importer' }) })
    setBusy(false)
    if (res.ok && res.data?.key) setKey(res.data.key)
    else setError(actionErrorText(res.ok ? null : res.error, 'The key could not be created.'))
  }
  return (
    <details className="text-sm text-fg-secondary" data-testid="break-even-importer">
      <summary className="cursor-pointer font-medium text-fg">Run the cost importer</summary>
      <div className="mt-2 flex flex-col gap-2">
        <p>It reads what your apps use from Supabase, GitHub, Sentry and AWS with your own keys, on your computer, and posts measured cost lines here. Mushi Mushi never holds those keys.</p>
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            <span>Create a key for it. It is shown once; revoke it under MCP → Setup → Account keys.</span>{' '}
            {!key && <Btn kind="save" glyph="key" size="sm" variant="ghost" loading={busy} onClick={() => void mint()}>Create an importer key</Btn>}
            {key && <span className="mt-1 block" data-testid="break-even-importer-key"><CodeValue value={key} /></span>}
            {error && <span className="mt-1 block text-danger" role="alert">{error}</span>}
          </li>
          <li>
            <span>Write your app mapping (repositories, Sentry projects, Supabase table prefixes, buckets) to <code>~/mushi-cost-import.json</code>, as in <a className="text-link hover:underline" href={docsUrl('/operating/cost-importer')} target="_blank" rel="noreferrer">the importer guide</a>.</span>
          </li>
          <li>
            <span>Run it: first a dry run, then for real.</span>
            <span className="mt-1 block"><CodeValue value={costImporterCommand(orgId)} multiline /></span>
          </li>
        </ol>
      </div>
    </details>
  )
}

const NO_IDS: ReadonlySet<string> = new Set()

export function BreakEvenCard({ orgId, iconFor, demoIds = NO_IDS }: { orgId: string; iconFor?: IconFor; demoIds?: ReadonlySet<string> }) {
  const path = `/v1/admin/orgs/${orgId}/break-even`
  const page = usePageData<BreakEvenResponse>(path)
  const { loading, error, reload } = page
  const data = useMemo(() => (page.data ? withoutDemo(page.data, demoIds) : null), [page.data, demoIds])
  const [open, setOpen] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null)
  const canEdit = data?.canEdit === true

  const mutate = async (url: string, body: unknown, ok: string, fail: string) => {
    setNotice(null)
    const res = await apiFetchMutate<unknown>(url, { method: 'PUT', body: JSON.stringify(body) })
    setNotice(res.ok ? { tone: 'info', text: ok } : { tone: 'danger', text: actionErrorText(res.error, fail) })
    reload()
  }
  const onOverride = (l: CostLine, usd: number | null) =>
    mutate(`${path}/overrides`, { projectId: l.projectId, component: l.component, vendor: l.vendor, monthlyUsd: usd, note: null }, usd === null ? 'Your figure is cleared.' : 'Your figure is saved and now wins over the estimate.', 'The figure could not be saved.')
  const onSaveInputs = (projectId: string) => (body: Record<string, unknown>) => mutate(`${path}/apps/${projectId}`, body, 'Price saved.', 'The price could not be saved.')
  const onKnownTotal = (usd: number | null) => mutate(`${path}/team`, { knownMonthlyUsd: usd, knownAsOf: usd === null ? null : new Date().toISOString().slice(0, 10), note: null }, 'Your estimate is saved.', 'The total could not be saved.')

  const maxTarget = data ? data.apps.reduce((m, a) => Math.max(m, a.result.target ?? 0), 0) : 0

  return (
    <Section title="Break-even: paying customers each app needs" id="portfolio-break-even">
      {error && <PageLoadError error={error} resource="break-even" endpoint={path} onRetry={reload} />}
      <TimedLoading waiting={loading && !data && !error} text="Adding up each app's costs…" what="Break-even" onRetry={reload} testId="portfolio-break-even-not-checked" />
      {notice && <Callout tone={notice.tone}><span role="status">{notice.text}</span></Callout>}
      {data && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-fg-secondary" data-testid="break-even-headline">{headline(data)}</p>
          {data.readErrors.length > 0 && (
            <Callout tone="warn">
              <span role="status">Some sources could not be read, so these figures are incomplete: {data.readErrors.join('; ')}.</span>
            </Callout>
          )}
          {!hasAnyCost(data) ? (
            <EmptyState
              title="Import a bill or run the estimator to set a target"
              description="A target needs a monthly cost. Import a Vercel, AWS or Supabase bill on the Spend tab, or run the cost importer (below), which reads your usage and posts measured cost lines here."
            />
          ) : (
            <div className="relative min-w-0 overflow-x-auto">
              <table className="w-full min-w-200 text-sm" data-testid="break-even-table">
                <caption className="sr-only">Break-even per app: monthly cost, paying customers now, the target and the gap</caption>
                <thead>
                  <tr className="border-b border-edge">
                    <th scope="col" className={`${TH} text-left`}>App</th>
                    <th scope="col" className={TH} title="What the app costs a month. Estimates show their confidence.">Monthly cost</th>
                    <th scope="col" className={TH}>Paying now</th>
                    <th scope="col" className={TH} title="ceil(monthly cost ÷ (net price per payer − variable cost per payer))">Target payers</th>
                    <th scope="col" className={`${TH} text-left`}>Progress</th>
                    <th scope="col" className={TH} title="Cost − paying now × margin per payer">Still uncovered</th>
                    <th scope="col" className={TH} title="More payers needed ÷ download-to-paid conversion">≈ Installs needed</th>
                    <th scope="col" className={TH}><span className="sr-only">How it was calculated</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.apps.map((a) => {
                    const r = a.result
                    const isOpen = open === a.projectId
                    const basis = installsBasis(a)
                    return (
                      <Fragment key={a.projectId}>
                        <tr className="ci-rise border-b border-edge-subtle hover:bg-surface-overlay/60" data-testid="break-even-row">
                          <td className="max-w-56 px-2 py-1.5 font-semibold text-fg">
                            <span className="flex min-w-0 items-center gap-1.5">
                              {iconFor && <ProjectFavicon {...iconFor(a.projectId)} size={14} />}
                              <span className="truncate">{a.name}</span>
                            </span>
                          </td>
                          <td className="px-2 py-1.5 text-right" title={costCell(a).title} data-testid="break-even-cost">
                            {costCell(a).muted ? <span className="text-fg-muted">—</span> : (
                              <span className="inline-flex items-center justify-end gap-2">
                                <span className="tabular-nums text-fg">{costCell(a).text}</span>
                                {a.cost?.estimated && <Badge tone={a.cost.confidence === 'low' ? 'warn' : 'info'} dot>est. · {a.cost.confidence}</Badge>}
                              </span>
                            )}
                          </td>
                          <ValueCell cell={payersCell(a)} testId="break-even-payers" />
                          <ValueCell cell={targetCell(a)} testId="break-even-target" />
                          <td className="px-2 py-1.5" data-testid="break-even-progress">
                            {r.progress !== null && r.target !== null && r.payers.state === 'known' ? (
                              <BarCell value={r.progress * 100} max={100} tone={r.state === 'covered' ? 'ok' : 'accent'} text={`${r.payers.count} / ${r.target}`} widthClass="w-24" />
                            ) : r.target !== null && maxTarget > 0 ? (
                              <span className="text-xs text-fg-muted">? / {r.target}</span>
                            ) : (
                              <span className="text-xs text-fg-muted">—</span>
                            )}
                          </td>
                          <ValueCell cell={gapCell(a)} testId="break-even-gap" />
                          <td className="px-2 py-1.5 text-right" title={installsCell(a).title} data-testid="break-even-installs">
                            {r.installs ? (
                              <span className="inline-flex items-center justify-end gap-2">
                                <span className="tabular-nums text-fg">{installsCell(a).text}</span>
                                <Badge tone={basis === 'benchmark' ? 'neutral' : 'info'}>{basis}</Badge>
                              </span>
                            ) : <span className="text-fg-muted">—</span>}
                          </td>
                          <td className="px-2 py-1.5 text-right">
                            <Btn kind="open" glyph="down" size="sm" variant="ghost" aria-expanded={isOpen} aria-controls={`be-${a.projectId}`} onClick={() => setOpen(isOpen ? null : a.projectId)}>
                              {isOpen ? 'Hide' : 'How?'}
                            </Btn>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr id={`be-${a.projectId}`}>
                            <td colSpan={8} className="p-0">
                              <DrillDown app={a} data={data} canEdit={canEdit} onOverride={onOverride} onSaveInputs={onSaveInputs(a.projectId)} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
                <tfoot>
                  {data.unattributed.lines.length > 0 && (
                    <tr className="border-t border-edge text-fg-secondary" title={data.unattributed.lines.map((l) => `${l.label}: ${formatUsd(l.monthlyUsd)}`).join(' · ')}>
                      <td className="px-2 py-1.5">Team costs not tied to one app</td>
                      <td className={TD}>{formatUsd(data.unattributed.usd)}</td>
                      <td colSpan={6} />
                    </tr>
                  )}
                  <tr className="border-t border-edge font-semibold text-fg" data-testid="break-even-total">
                    <td className="px-2 py-1.5" title="Every app, plus the team costs not tied to one app. Targets cover the app rows only.">Total</td>
                    <td className={TD}>{formatUsd(data.totals.monthlyCostUsd)}</td>
                    <td className={TD}>{data.totals.payersNow === null ? <Link className="font-sans font-normal text-link hover:underline" to={CONNECT_PAYMENTS_PATH} title="Connect RevenueCat or Stripe so paying customers count">Not connected: connect</Link> : data.totals.payersNow}</td>
                    <td className={TD}>{data.totals.target ?? '—'}</td>
                    <td className="px-2 py-1.5" />
                    <td className={TD}>{data.totals.gapUsd === null ? '—' : `${formatUsd(data.totals.gapUsd)}/mo`}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary" data-testid="break-even-calibration">
            {data.calibration ? (
              <span>
                Your figure (estimate): {formatUsd(data.calibration.knownMonthlyUsd)} a month{data.calibration.knownAsOf ? `, set ${data.calibration.knownAsOf}` : ''}. The lines add up to {formatUsd(data.calibration.attributedUsd)}.{' '}
                {data.calibration.residualUsd >= 0
                  ? <><strong className="text-fg">{formatUsd(data.calibration.residualUsd)} not yet imported</strong>{data.calibration.notBilled.length ? <>. No imported bill yet from {data.calibration.notBilled.join(', ')}, or from any vendor with no line.</> : <>: vendors with no line yet.</>}</>
                  : <><strong className="text-fg">The lines are {formatUsd(-data.calibration.residualUsd)} over</strong> your figure: an estimate, or your figure, is off.</>}
              </span>
            ) : (
              <span>Add your estimate of what the team pays a month to see how much is not imported yet.</span>
            )}
            {canEdit && <KnownTotalForm current={data.calibration?.knownMonthlyUsd ?? null} onSave={onKnownTotal} />}
          </div>
          {canEdit && <CostImporterPanel orgId={orgId} />}
          {data.followUps.length > 0 && (
            <div className="text-xs text-fg-secondary" data-testid="break-even-followups">
              <p className="font-medium text-fg">To make the figures exact</p>
              <ul className="list-disc pl-5">{data.followUps.map((f) => <li key={f}>{f}.</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}
