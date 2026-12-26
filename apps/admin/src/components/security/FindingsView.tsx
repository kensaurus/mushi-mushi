/**
 * FILE: apps/admin/src/components/security/FindingsView.tsx
 * PURPOSE: The Supabase findings beside the one being read. "Ready to ship?" stands over the list and is
 *          what the pane shows first; the tenancy check is the line at its foot. A tick on several
 *          findings puts their shared actions over the list.
 */

import { type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { consoleDate } from '../../lib/format'
import { PANE_FROM_REM } from '../../lib/pageLayout'
import type { ShipRowId, ShipVerdict } from '../../lib/readyToShip'
import { useEntitlements } from '../../lib/useEntitlements'
import { canBulkPick, SEVERITY_LABEL, STATE_LABEL, type SecFindingView } from '../../lib/securityCheckView'
import { securityViewHref } from '../../lib/securityViews'
import { usePaneList, withParam } from '../../lib/usePaneList'
import { useWideBody } from '../../lib/useWideBody'
import { agoWords, shortAge } from '../reports/types'
import { PaneBody, PaneFoot } from '../split/PaneBody'
import { PaneGroup } from '../split/PaneList'
import { ReadOnlyLine } from '../ReadOnlyLine'
import { Badge, Btn } from '../ui'
import { BulkDecideBar } from './BulkDecideDrawer'
import { FindingPane, type SecurityDecision } from './FindingPane'
import { ReadyToShipCard, SHIP_WORD, ShipMarks } from './ReadyToShipCard'

type SharedDb = { apps: string[]; elsewhere: number } | null

interface Props {
  scopeKey: string | null
  /** Loading, an error: takes the whole space. */
  instead?: ReactNode
  verdict: ShipVerdict
  details: Partial<Record<ShipRowId, ReactNode>>
  /** The outcome of the last action, until it is closed. */
  result: ReactNode
  active: readonly SecFindingView[]
  later: readonly SecFindingView[]
  /** What the list says while it holds no finding. */
  nothing: ReactNode
  tenancy: { words: ReactNode; pane: ReactNode } | null
  sharedDb: SharedDb
  busy: boolean
  /** Ids to fix with one press, and whether that is the page's main button. */
  fixable: readonly string[]
  fixIsNext: boolean
  fixingAll: boolean
  onFixAll: () => void
  selected: ReadonlySet<string>
  onSelect: (id: string, on: boolean) => void
  onClear: () => void
  onFixTogether: (fs: readonly SecFindingView[]) => void
  onFix: (f: SecFindingView) => void
  onChooseFix: (f: SecFindingView, remove: string[], reason: string | null) => void
  onRetest: (f: SecFindingView) => void
  onDecide: (action: SecurityDecision, ids: string[], reason: string | null, until: string | null) => void
}

type Row = { id: string; finding: SecFindingView | null }

const READY = 'ready'
const TENANCY = 'tenancy'

export function FindingsView(p: Props) {
  // As the server has it (security-check.ts): a viewer reads the findings and changes none of them.
  const { canEditProject } = useEntitlements()
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const picked = params.get('finding')
  const rows: Row[] = [
    { id: READY, finding: null },
    ...[...p.active, ...p.later].map((f) => ({ id: f.reportId, finding: f })),
    ...(p.tenancy ? [{ id: TENANCY, finding: null }] : []),
  ]
  const inHand = usePaneList<Row>({
    rows,
    idOf: (r) => r.id,
    picked,
    scopeKey: p.scopeKey,
    // On a phone the finding has the page, so the browser's own Back leads to the list again.
    onPick: (id) => setParams((now) => withParam(now, 'finding', id), { replace: wide !== false || picked !== null, preventScrollReset: true }),
    wide,
    noun: 'finding',
  })
  const current = (id: string) => wide === true && inHand.rowId === id
  const to = (id: string) => ({ search: withParam(params, 'finding', id).toString() })

  // A shared database's drift finding is never in a bulk action, even if it was ticked before a reload.
  const canTick = (f: SecFindingView) => canEditProject && canBulkPick(f, p.sharedDb)
  const ticked = p.active.filter((f) => canTick(f) && p.selected.has(f.reportId))
  const tickColumn = p.active.some(canTick)
  const decide = (action: SecurityDecision, ids: string[], reason: string | null, until: string | null) => {
    // Their own decision is done with this one: the next takes its place.
    if (inHand.rowId && ids.includes(inHand.rowId)) inHand.settled(inHand.rowId)
    p.onDecide(action, ids, reason, until)
  }

  // The one finding with a fix is the next step: the button that leads to it is gone once it is open.
  const nextFix = p.fixable.length === 1 && !(wide && inHand.rowId === p.fixable[0]) ? p.fixable[0]! : null

  const row = (f: SecFindingView) => (
    <FindingRow
      key={f.reportId}
      f={f}
      current={current(f.reportId)}
      to={to(f.reportId)}
      ticked={p.selected.has(f.reportId)}
      onTick={canTick(f) ? (on) => p.onSelect(f.reportId, on) : null}
      tickColumn={tickColumn}
      onPick={() => inHand.pick(f.reportId)}
    />
  )

  const head = (
    <div className="layout-nested shrink-0 bg-surface-raised">
      {wide ? null : p.result ? <div className="border-b border-rule-subtle px-4 py-3">{p.result}</div> : null}
      <button
        type="button"
        onClick={() => inHand.pick(READY)}
        aria-current={current(READY) || undefined}
        className={`flex min-h-11 w-full items-center gap-2 border-b border-l-2 border-b-rule-subtle pr-4 pl-3.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:ring-inset ${current(READY) ? 'border-l-accent bg-accent-muted' : 'border-l-transparent hover:bg-surface-overlay/60'}`}
        data-pane-row={READY}
        data-testid="security-ready-row"
      >
        <span className="font-semibold text-fg">Ready to ship?</span>
        <span className="ml-auto inline-flex items-center gap-2 whitespace-nowrap font-medium text-fg"><ShipMarks verdict={p.verdict} /> {SHIP_WORD[p.verdict.state]}</span>
        <span aria-hidden="true" className="text-fg-muted">›</span>
      </button>
      {ticked.length > 0 ? (
        <div className="border-b border-rule-subtle">
          <BulkDecideBar
            count={ticked.length}
            busy={p.busy}
            onClear={p.onClear}
            onDecide={(action, reason, until) => decide(action, ticked.map((f) => f.reportId), reason, until)}
            onFixTogether={ticked.length > 1 ? () => p.onFixTogether(ticked) : null}
          />
        </div>
      ) : !canEditProject ? (
        <div className="border-b border-rule-subtle px-4 py-2 empty:hidden"><ReadOnlyLine /></div>
      ) : p.fixable.length > 1 || (p.fixIsNext && nextFix) ? (
        <div className="flex min-h-10 items-center gap-2 border-b border-rule-subtle px-4 py-1 text-sm">
          <span className="min-w-0 text-fg-secondary">{p.fixable.length} {p.fixable.length === 1 ? 'has' : 'have'} a proposed migration</span>
          <span className="ml-auto shrink-0">
            {nextFix ? (
              <Btn kind="open" size="sm" variant="primary" onClick={() => inHand.pick(nextFix)} data-testid="security-fix-next">
                Review and fix
              </Btn>
            ) : (
              <Btn kind="fix" size="sm" variant={p.fixIsNext ? 'primary' : 'ghost'} onClick={p.onFixAll} disabled={p.busy} aria-busy={p.fixingAll || undefined} data-testid="security-fix-all">
                Fix all ({p.fixable.length})
              </Btn>
            )}
          </span>
        </div>
      ) : null}
      {inHand.missing ? <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary" data-testid="security-finding-missing">The finding in this link is not on the list. It may be closed: see History.</p> : null}
    </div>
  )

  const foot = p.tenancy ? (
    <PaneFoot title="Tenancy" words={p.tenancy.words} shown={current(TENANCY)} onShow={() => inHand.pick(TENANCY)} data-testid="security-tenancy-line" />
  ) : null

  const list = (
    <>
      {p.active.length > 0 ? (
        <PaneGroup title="Open findings" count={p.active.length}>
          <ul aria-label="Open findings" data-testid="security-findings">{p.active.map(row)}</ul>
        </PaneGroup>
      ) : null}
      {p.later.length > 0 ? (
        <PaneGroup title="Set for later" count={p.later.length}>
          <ul aria-label="Set for later" data-testid="security-later">{p.later.map(row)}</ul>
        </PaneGroup>
      ) : null}
      {p.nothing ? <div className="layout-nested px-4 py-3">{p.nothing}</div> : null}
      {wide ? null : foot}
    </>
  )

  const f = inHand.row?.finding ?? null
  const shown = f ? (
    <FindingPane
      // Its half-made choices are its own: another finding starts afresh.
      key={f.reportId}
      f={f}
      gone={inHand.gone}
      mayChange={canEditProject}
      primary={p.fixIsNext && p.fixable.length === 1 && p.fixable[0] === f.reportId}
      busy={p.busy}
      sharedDb={p.sharedDb}
      onFix={() => p.onFix(f)}
      onChooseFix={(remove, reason) => p.onChooseFix(f, remove, reason)}
      onRetest={() => p.onRetest(f)}
      onDecide={(action, reason, until) => decide(action, [f.reportId], reason, until)}
    />
  ) : inHand.rowId === TENANCY && p.tenancy ? <div className="panel-group">{p.tenancy.pane}</div> : (
    // It has the pane to itself: no rule over it.
    <div className="panel-group">
      <ReadyToShipCard
        verdict={p.verdict}
        details={p.details}
        // This is the findings view already: its row leads to the worst finding, or to what the run checked.
        findingsTo={p.active[0] ? { to: `/security?${to(p.active[0].reportId).search}`, linkText: 'Open the first finding' } : { to: securityViewHref('history', params.toString()), linkText: 'What this run checked' }}
      />
    </div>
  )

  return (
    <PaneBody
      bodyRef={bodyRef}
      wide={wide}
      instead={p.instead}
      id="security"
      listName="finding list"
      listRef={inHand.listRef}
      listTestId="security-list"
      head={head}
      list={list}
      foot={foot}
      label={f ? 'The selected finding' : inHand.rowId === TENANCY ? 'Tenancy' : 'Ready to ship?'}
      itemId={inHand.rowId}
      paneTestId="security-pane"
      pane={
        <div className="@container flex min-w-0 flex-col gap-4">
          {p.result}
          {shown}
        </div>
      }
      back={
        picked && !inHand.missing
          ? { label: 'Back to findings', noun: 'finding', onPrevious: inHand.onPrevious, onNext: inHand.onNext, onBack: () => setParams((now) => withParam(now, 'finding', null), { replace: true, preventScrollReset: true }) }
          : null
      }
    />
  )
}

/** One finding on the list: its title, how bad it is, and what stands in its way, in a word each. */
function FindingRow({ f, current, to, ticked, onTick, tickColumn, onPick }: {
  f: SecFindingView
  current: boolean
  to: { search: string }
  ticked: boolean
  onTick: ((on: boolean) => void) | null
  /** Some row can be ticked: every row keeps the box's place, so the titles line up. */
  tickColumn: boolean
  onPick: () => void
}) {
  const sev = f.severity ? SEVERITY_LABEL[f.severity] : null
  return (
    <li
      aria-current={current || undefined}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a, button, input, label') || window.getSelection?.()?.toString()) return
        onPick()
      }}
      // mushi-mushi-allowlist: the box column is one width, so every title starts at the same x
      className={`grid cursor-pointer gap-x-3 gap-y-0.5 border-b border-l-2 border-b-rule-subtle py-2 pr-4 pl-3.5 ${tickColumn ? 'grid-cols-[1rem_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto]'} ${current ? 'border-l-accent bg-accent-muted' : 'border-l-transparent forced-colors:border-l-[Canvas] hover:bg-surface-overlay/60'}`}
      data-pane-row={f.reportId}
      data-testid="security-finding"
      data-state={f.state}
    >
      {tickColumn ? (
        <span className="row-span-2 flex h-6 items-center">
          {onTick ? (
            // A 44px tap area around the box.
            <label className="-m-3.5 inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                aria-label={`Select: ${f.title}`}
                checked={ticked}
                onChange={(e) => onTick(e.target.checked)}
                data-testid="security-pick"
                className="size-4 rounded-sm border-edge accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              />
            </label>
          ) : null}
        </span>
      ) : null}
      <Link
        to={to}
        replace
        title={f.title}
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          onPick()
        }}
        className="line-clamp-2 min-w-0 rounded-xs text-sm leading-6 font-medium text-fg wrap-break-word focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
        data-testid="security-finding-review"
      >
        {f.title}
      </Link>
      <time dateTime={f.firstSeenAt} title={`First seen ${consoleDate(f.firstSeenAt, { time: true })}`} aria-label={`First seen ${agoWords(f.firstSeenAt)}`} className="text-sm leading-6 whitespace-nowrap tabular-nums text-fg-muted">{shortAge(f.firstSeenAt)}</time>
      <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
        {sev ? <Badge tone={sev.tone} dot>{sev.label}</Badge> : null}
        {f.state === 'later' ? <Badge tone={STATE_LABEL.later.tone}>Back on {f.later?.until ?? 'a set day'}</Badge> : f.state !== 'open' ? <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge> : null}
        {f.newSinceAccepted?.length ? <Badge tone="warn">Back open</Badge> : null}
        {f.prChecks ? <Badge tone="warn">Checks failing</Badge> : null}
        {f.state === 'open' && f.lastFix ? <Badge tone="warn">Fix stopped</Badge> : null}
      </span>
    </li>
  )
}
