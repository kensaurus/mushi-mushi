/**
 * FILE: apps/admin/src/components/reports/SignalsList.tsx
 * PURPOSE: The Bugs page's Signals tab (ADR 0075 §7). Machine guesses (a
 *          code-audit finding, a rage or dead click from Sentry) sit here,
 *          apart from people's reports. Each row has one main button,
 *          "Promote to bug", and a quiet "Dismiss". No Fix button: a new
 *          guess is not diagnosed or counted until a person promotes it. A
 *          guess leaves this tab 14 days after it arrived (the row is kept).
 *
 * Live walk 2026-12-01 (B7): a row said only "Rage clicks (Sentry) · Leaves in
 * 13 days", nothing to decide with, and the same cause showed twice. Each row
 * now carries the evidence already stored (clicks, sessions, device, signed
 * in, the Sentry issue) and rows of one cause are one row with a count.
 *
 * Measured on glot.it (30 days to 2026-11-30): the code audit filed 393
 * reports and 136 were dismissed, against 1 report from a person.
 *
 * Review r7 (S3, 2026-12-10): "No signals." did not say whether anything was
 * collected, and a guess that left after 14 days was forgotten. The tab now
 * says per source what is collected (lib/signalHistory.ts), its empty state
 * follows from that, and guesses that keep coming back over 30 days are
 * listed, rows that already left included.
 *
 * North Star spec (2026-12-14, §3.5, G4, G5, G10): each source is a card that
 * says Collecting or Not run yet (never Failed), with the sessions the web SDK
 * saw; under the list, the last 30 days per screen (SignalHeatStrip), where a
 * day nobody watched never looks like a quiet one and a signal that left the
 * list keeps its day.
 *
 * Panes (ADR 0153, 2026-12-23): one line per signal, and the one in hand beside it with its two
 * buttons (`?signal=`). What is collected, the days per screen and what keeps coming back are one line
 * at the foot of the list, and open in the pane (`?show=collected`); with no signal they are the pane.
 * Where one pane fits, the buttons are on the rows and all of it follows the list.
 *
 * 2026-12-25: the days a signal has left are drawn (SignalDaysLeft) in the pane, and on its row in the
 * last three days.
 */

import { ReadOnlyLine } from '../ReadOnlyLine'
import { useEntitlements } from '../../lib/useEntitlements'
import { fixGateFor } from '../../lib/fixGate'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { clickSignal } from '../../lib/signalWords'
import { signalTrailLines, type SignalTrailHour } from '../../lib/signalTrail'
import { comingBack, emptyCopy, sourceCards, type CollectionSource, type SignalPersistence, type SourceTone } from '../../lib/signalHistory'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePromoteSignal } from '../../lib/promoteSignal'
import { reportTitle } from '../../lib/plainTitle'
import { reportDetailPath } from '../../lib/reportUrl'
import { PANE_FROM_REM, PANE_PAD } from '../../lib/pageLayout'
import { useWideBody } from '../../lib/useWideBody'
import { usePaneList, withParam } from '../../lib/usePaneList'
import { Btn, PageEmpty } from '../ui'
import { BrandIcon } from '../ui/BrandIcon'
import { PaneBody, PaneFoot } from '../split/PaneBody'
import { PaneGroup, PaneRow } from '../split/PaneList'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PageLoadError } from '../PageLoadError'
import type { ReportRow } from './types'
import { SignalPane } from './SignalPane'
import { SignalDaysLeft } from './SignalDaysLeft'
import { SignalHeatStrip } from './SignalHeatStrip'
import { CountVisitsLink } from '../CountVisitsOffNotice'
import { useActiveProjectId } from '../ProjectSwitcher'
import { InfoHint } from '../ui/fields'
import { IconAudit, IconGlobe } from '../icons'
import { Sign } from '../signal/Sign'

const SIGNALS_PAGE_SIZE = 50

/**
 * The state word's colour; the glyph and the words carry the state too. Not run yet and could not
 * read are neutral, never the red of a failure (G5: did not run is not failed).
 */
const TONE_CLASS: Readonly<Record<SourceTone, string>> = {
  off: 'text-fg-secondary',
  on: 'text-ok-foreground',
  found: 'text-ok-foreground',
  unknown: 'text-fg-secondary',
  error: 'text-fg-secondary',
}

interface SignalTrailData {
  hours: SignalTrailHour[]
  /** What is collected, per source (review r7 S3). Absent on an older API. */
  collection?: CollectionSource[]
  /** Guesses of the last 30 days by cause, rows that left included. Null when it could not be read. */
  persistence?: SignalPersistence | null
  /** The day-by-day trail could not be read (the route answers 200 so the other parts still show). */
  trailError?: boolean
}

/**
 * Sentry issues the project's Sentry settings file here (ADR 0076), named as
 * the Sentry card names them (lib/sentryPolicy.ts).
 */
const SIGNAL_KIND_ORIGIN: Readonly<Record<string, string>> = {
  web_vital: 'Slow page (Sentry)',
  title_pattern: 'A title you called noise (Sentry)',
  below_threshold: 'Under your event or user minimum (Sentry)',
}

/** Where a signal came from, in a few words. @internal Exported for tests. */
export function signalOrigin(row: Pick<ReportRow, 'source' | 'description' | 'signal_kind'>): string {
  // r4 P2-11: named apart from CI's code count (Promises › Predicted): a different job.
  if (row.source === 'code_audit') return "Mushi Mushi's code audit"
  const byKind = row.signal_kind ? SIGNAL_KIND_ORIGIN[row.signal_kind] : undefined
  if (byKind) return byKind
  const head = (row.description ?? '').slice(0, 10).toLowerCase()
  if (head.startsWith('rage')) return 'Rage clicks (Sentry)'
  if (head.startsWith('dead')) return 'Dead clicks (Sentry)'
  return 'Guess'
}

/** The same in one or two words, for the list's own column; the pane says it whole. */
function shortOrigin(row: Pick<ReportRow, 'source' | 'description' | 'signal_kind'>): string {
  if (row.source === 'code_audit') return 'Code audit'
  if (row.signal_kind === 'web_vital') return 'Slow page'
  if (row.signal_kind === 'title_pattern') return 'Noise title'
  if (row.signal_kind === 'below_threshold') return 'Under minimum'
  return signalOrigin(row).replace(' (Sentry)', '')
}

function OriginIcon({ row }: { row: Pick<ReportRow, 'source'> }) {
  if (row.source === 'sentry') return <BrandIcon brand="sentry" size={14} decorative className="shrink-0" />
  return row.source === 'code_audit' ? <IconAudit className="h-3.5 w-3.5 shrink-0" /> : null
}

/** Who looks: Sentry by its logo, the app's own web SDK, the code audit. */
function SourceIcon({ id }: { id: CollectionSource['id'] }) {
  if (id === 'sdk_rage') return <IconGlobe size={18} className="text-fg-secondary" />
  if (id === 'code_audit') return <IconAudit className="size-4.5 text-fg-secondary" />
  return <BrandIcon brand="sentry" size={18} decorative />
}

function headline(row: ReportRow): string {
  return (row.title || row.summary || row.description || '').split('\n')[0]!.trim()
}

/** The signal's clicks in words, over all reports of one cause. */
function clickWords(rows: readonly ReportRow[], text: string | null | undefined): { what: string; page: string | null } | null {
  const signal = clickSignal(text)
  return signal && { what: signal.words(rows.reduce((n, r) => n + (clickSignal(r.description)?.clicks ?? 0), 0) || signal.clicks), page: signal.page }
}

/** @internal Exported for tests. What a row is called: a click signal in words, never "3x on button[Play]". */
export function signalTitle(rows: readonly ReportRow[]): string {
  const title = headline(rows[0]!)
  const clicks = clickWords(rows, title)
  return clicks ? [clicks.what, clicks.page].filter(Boolean).join(' at ') : (reportTitle(rows[0]) ?? 'Untitled')
}

const PLATFORM_WORD: Readonly<Record<string, string>> = {
  javascript: 'Web',
  web: 'Web',
  browser: 'Web',
  ios: 'iPhone or iPad',
  android: 'Android',
  'react-native': 'Phone app',
  node: 'Server',
}

/**
 * What the stored rows say about a guess, in short phrases: how many clicks
 * on what and on which page, unless its title says so (signalTitle), how many
 * sessions, the device and whether the person was signed in. Only what is
 * stored; nothing is guessed.
 * @internal Exported for tests.
 */
export function signalEvidence(rows: readonly ReportRow[]): string[] {
  const lead = rows[0]
  if (!lead) return []
  const out: string[] = []
  const clicks = clickSignal(headline(lead)) ? null : clickWords(rows, lead.description)
  if (clicks) {
    out.push(clicks.what)
    if (clicks.page) out.push(`page ${clicks.page}`)
  }
  const sessions = new Set(rows.map((r) => r.session_id).filter(Boolean)).size || Math.max(0, ...rows.map((r) => r.unique_sessions ?? 0))
  if (sessions > 0) out.push(`${sessions} session${sessions === 1 ? '' : 's'}`)
  const platforms = [
    ...new Set(rows.map((r) => PLATFORM_WORD[(r.environment?.platform ?? '').toLowerCase()] ?? null).filter((p): p is string => Boolean(p))),
  ]
  if (platforms.length > 0) out.push(platforms.join(', '))
  // Only a stored person proves "signed in"; nothing stored is not "signed out".
  if (rows.some((r) => r.end_user_id)) out.push('signed in')
  return out
}

export interface SignalGroup {
  lead: ReportRow
  members: ReportRow[]
}

/**
 * One row per cause: the same fingerprint, or the same headline in the same
 * app ("Play button may not respond during practice" showed twice). Keeps the
 * server's order (newest first).
 * @internal Exported for tests.
 */
export function groupSignals(rows: readonly ReportRow[]): SignalGroup[] {
  const byKey = new Map<string, SignalGroup>()
  const out: SignalGroup[] = []
  for (const r of rows) {
    const key = r.report_group_id ? `g:${r.report_group_id}` : `t:${r.project_id}:${headline(r).toLowerCase().replace(/\s+/g, ' ')}`
    const existing = byKey.get(key)
    if (existing) {
      existing.members.push(r)
      continue
    }
    const group = { lead: r, members: [r] }
    byKey.set(key, group)
    out.push(group)
  }
  return out
}

interface Props {
  /** The page's fetch scope (combinedFetchScope). */
  scope: 'enumeration' | 'project'
  enabled: boolean
  /** After a promote or dismiss, so the tab counts refresh. */
  onChanged: () => void
  /** How many signals the list shows (one per cause), so the tab says the same; null while it holds only the newest. */
  onListed?: (signals: number | null) => void
}

export function SignalsList({ scope, enabled, onChanged, onListed }: Props) {
  const toast = useToast()
  const activeProjectId = useActiveProjectId()
  const role = useEntitlements()
  const path = `/v1/admin/reports?kind=signals&status=open&sort=created_at&dir=desc&limit=${SIGNALS_PAGE_SIZE}`
  const { data, loading, error, reload } = usePageData<{ reports: ReportRow[]; total: number }>(enabled ? path : null, {
    deps: [scope],
    scope,
  })
  // Where the guesses went (R8): "143 guesses left on 1 Dec: 1 promoted to a bug, …". Nothing from an older API.
  // The same read says what is collected and what keeps coming back (review r7 S3).
  const trail = usePageData<SignalTrailData>(enabled ? '/v1/admin/bug-trail/signals' : null, { deps: [scope], scope })
  const trailLines = signalTrailLines(trail.data?.hours)
  const sources = trail.data?.collection ?? null
  const cards = sourceCards(sources)
  const back = comingBack(trail.data?.persistence)
  // Loaded, but the 30-day sum could not be read (or an older API): say so instead of showing nothing.
  const persistenceUnread = !trail.loading && trail.data != null && !trail.data.persistence
  const rows = data?.reports ?? []
  const total = data?.total ?? 0
  const groups = groupSignals(rows)
  const listed = data && total <= rows.length ? groups.length : null
  useEffect(() => onListed?.(listed), [listed, onListed])
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [params, setParams] = useSearchParams()
  const inHand = usePaneList({
    rows: groups,
    idOf: (g) => g.lead.id,
    // The newest report of a cause leads it, so a new one changes the lead. Every one of its reports names it.
    has: (g, id) => g.members.some((m) => m.id === id),
    picked: params.get('signal'),
    scopeKey: `${scope}:${activeProjectId ?? ''}`,
    onPick: (id) => setParams((now) => withParam(withParam(now, 'show', null), 'signal', id), { replace: true }),
    wide,
    noun: 'guess',
  })
  // An answer can come after the person moved on: it looks at the row in hand then, not at the click.
  const inHandNow = useRef(inHand)
  useEffect(() => {
    inHandNow.current = inHand
  })
  /** A decision on this cause was saved: the next one takes its place in the pane. */
  const changed = (id: string) => {
    inHand.settled(id)
    reload()
    trail.reload()
    onChanged()
  }
  const { promote, busyId } = usePromoteSignal(changed)
  const [dismissingId, setDismissingId] = useState<string | null>(null)

  const dismiss = async (rows: readonly ReportRow[]) => {
    const lead = rows[0]
    if (!lead) return
    setDismissingId(lead.id)
    // A guess has no reporter to tell. A check's wrong guess is a false alarm (a silent close).
    // One row is one cause: dismissing it dismisses every report of that cause.
    const results = await Promise.all(
      rows.map((row) =>
        apiFetch(`/v1/admin/reports/${encodeURIComponent(row.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'dismissed', ...(row.source === 'code_audit' ? { closed_reason: 'false_alarm' } : {}) }),
        }),
      ),
    )
    setDismissingId(null)
    const left = rows.filter((_, i) => !results[i]!.ok)
    const next = left[0]
    if (!next) {
      toast.success(rows.length > 1 ? `Dismissed ${rows.length}` : 'Dismissed', 'To undo it, open it and change its status.')
      changed(lead.id)
    } else if (left.length === rows.length) {
      toast.error('Could not dismiss it', 'Nothing was changed. Try again in a moment.')
    } else {
      // Some reports of the cause left the list and some did not: the pane stays on the cause, by a report that is still there.
      const { pick, row } = inHandNow.current
      if (row?.members.some((m) => m.id === lead.id)) pick(next.id)
      reload()
      trail.reload()
      onChanged()
      toast.warn(`Dismissed ${rows.length - left.length} of ${rows.length}`, `${left.length} could not be dismissed and ${left.length === 1 ? 'is' : 'are'} still on the list.`, {
        label: 'Try again',
        onClick: () => void dismiss(left),
      })
    }
  }

  const collectedShown = params.get('show') === 'collected' || !inHand.row
  const decide = ({ lead, members }: SignalGroup, primary: boolean) => fixGateFor(lead.project_id, activeProjectId, role) !== 'can' ? null : (
    <>
      <Btn
        kind="triage"
        variant={primary ? 'primary' : 'ghost'}
        size="sm"
        loading={busyId === lead.id}
        disabled={busyId != null}
        onClick={() => void promote(lead.id)}
        // One bug per cause: the newest report becomes the bug; its twins stay here and leave in 14 days.
        title={members.length > 1 ? `Promotes the newest of these ${members.length} reports to a bug.` : undefined}
        data-testid="mushi-signal-promote"
      >
        Promote to bug
      </Btn>
      <Btn
        kind="save"
        glyph="cross"
        variant="ghost"
        size="sm"
        loading={dismissingId === lead.id}
        disabled={dismissingId != null}
        onClick={() => void dismiss(members)}
        data-testid="mushi-signal-dismiss"
      >
        Dismiss
      </Btn>
    </>
  )

  const collected = (
    <div className="flex min-w-0 flex-col gap-[var(--page-gap,1.5rem)]" data-testid="mushi-signals-collected">
      {cards.length > 0 && (
        // A row per source, its state at the right edge: Collecting, or Not run yet, never "Failed" (North Star spec 2026-12-14, §3.5).
        <section aria-label="Where guesses come from">
          <h2 className="section-title mb-1">Where guesses come from</h2>
          <ul className="divide-y divide-rule-subtle" aria-label="What is collected" data-testid="mushi-signals-sources">
            {cards.map((card) => (
              // mushi-mushi-allowlist: the icon column is one width, so every source's name starts at the same x
              <li key={card.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-2.5 text-sm" data-testid="mushi-signal-source" data-state={card.tone} data-outcome={card.outcome}>
                <span aria-hidden="true" className="row-span-2 pt-0.5"><SourceIcon id={card.id} /></span>
                <span className="font-semibold text-fg text-pretty">{card.label}</span>
                <span className={`font-semibold whitespace-nowrap ${TONE_CLASS[card.tone]}`} data-testid="mushi-signal-source-state">
                  <Sign char={card.glyph} /> {card.state}
                </span>
                <span className={`col-span-2 ${card.tone === 'found' ? 'text-fg' : 'text-fg-secondary'}`}>
                  {card.note}
                  {card.visitsLink && activeProjectId ? <> <CountVisitsLink projectId={activeProjectId} /></> : null}
                  {card.link ? <> <Link to={card.link.to} className="text-link hover:underline">{card.link.label}</Link></> : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <SignalHeatStrip scope={scope} enabled={enabled} visitsOff={cards.some((c) => c.visitsOff)} />
      {back.rows.length > 0 ? (
        <section aria-label="Keeps coming back" className="layout-section" data-testid="mushi-signals-coming-back">
          <h2 className="section-title">Keeps coming back</h2>
          <p className="mb-2 text-sm text-fg-secondary">The last 30 days, guesses that left the list included.</p>
          <ul className="panel-bleed divide-y divide-rule-subtle border-t border-rule-subtle">
            {back.rows.map((r) => (
              <li key={`${r.group.projectId}:${r.group.leadId}`} className="px-4 py-2" data-testid="mushi-signal-coming-back-row">
                <Link
                  to={reportDetailPath(r.group.leadId, r.group.projectId)}
                  className="block truncate text-sm font-medium text-fg hover:underline"
                >
                  {clickSignal(r.group.headline)?.words(clickSignal(r.group.headline)!.clicks) ?? r.group.headline}
                </Link>
                <p className="text-xs text-fg-secondary">
                  {r.line} · {r.status}
                </p>
                <p className="text-xs text-fg-muted">{r.label}</p>
              </li>
            ))}
          </ul>
          {back.more > 0 || back.oneDay > 0 ? (
            <p className="mt-1 text-xs text-fg-muted">
              {[back.more > 0 ? `${back.more} more came back on two or more days` : null, back.oneDay > 0 ? `${back.oneDay} came on one day only` : null]
                .filter(Boolean)
                .join('; ')}
              .
            </p>
          ) : null}
        </section>
      ) : persistenceUnread ? (
        <p className="layout-section text-sm text-fg-secondary" data-testid="mushi-signals-coming-back-unread">
          Could not add up the guesses of the last 30 days. Try again in a moment.
        </p>
      ) : null}
      {trail.data?.trailError || trailLines.length > 0 ? (
        <section aria-label="Guesses that left the list" className="layout-section">
          <h2 className="section-title mb-1">Guesses that left the list</h2>
          {trail.data?.trailError && (
            <p className="text-sm text-fg-secondary" data-testid="mushi-signals-trail-unread">
              Could not read which guesses left the list and how. Try again in a moment.
            </p>
          )}
          {trailLines.length > 0 && (
            <ul className="space-y-1 text-sm text-fg-secondary" aria-label="Guesses that left the list" data-testid="mushi-signals-trail">
              {trailLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  )

  const list = (
    <>
      {scope === 'project' ? <div className="layout-nested px-4 py-2 empty:hidden"><ReadOnlyLine /></div> : null}
      <PaneGroup
        title="On the list now"
        count={groups.length}
        after={
          <>
            {groups.length < rows.length ? <span className="text-sm font-normal text-fg-secondary" data-testid="mushi-signals-guesses">from {rows.length} guesses<span className="phone:hidden">, one row per cause</span></span> : null}
            <InfoHint content="Nobody reported these. They are problems found in the code, rage clicks (the same spot clicked again and again), and the Sentry issues your Sentry settings keep out of Bugs (slow pages, titles you called noise, issues under your minimum). A new one is not diagnosed or counted until you promote it. Each leaves after 14 days." />
          </>
        }
      >
        {rows.length === 0 ? (
          <div className="layout-nested px-4 py-3">
            <PageEmpty
              {...(trail.loading
                ? { title: 'No guesses.', sentence: 'Checking what is collected.' }
                : emptyCopy(trail.error ? null : sources, { comingBack: back.rows.length > 0 }))}
            />
          </div>
        ) : (
          <ul aria-label="On the list now">
            {groups.map((group) => {
              const { lead: row, members } = group
              if (wide) {
                return (
                  <PaneRow
                    key={row.id}
                    id={row.id}
                    data-testid="mushi-signal-row"
                    current={!collectedShown && inHand.rowId === row.id}
                    mark={
                      <span className="inline-flex max-w-full items-center gap-1.5 text-sm text-fg-secondary" title={signalOrigin(row)}>
                        <OriginIcon row={row} />
                        <span className="truncate">{shortOrigin(row)}</span>
                      </span>
                    }
                    title={signalTitle(members)}
                    fullTitle={signalTitle(members)}
                    note={members.length > 1 ? <span data-testid="mushi-signal-count">{members.length} reports</span> : undefined}
                    to={{ search: withParam(withParam(params, 'show', null), 'signal', row.id).toString() }}
                    end={<SignalDaysLeft expiresAt={row.signal_expires_at} where="list" />}
                    onPick={() => inHand.pick(row.id)}
                  />
                )
              }
              const evidence = signalEvidence(members)
              return (
                <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-rule-subtle px-4 py-2 hover:bg-surface-overlay/60" data-testid="mushi-signal-row">
                <div className="min-w-0 flex-1">
                  <Link
                    to={reportDetailPath(row.id, row.project_id)}
                    className="block truncate text-sm font-medium text-fg hover:underline"
                  >
                    {signalTitle(members)}
                    {members.length > 1 ? (
                      <span className="ml-1.5 font-normal text-fg-muted" data-testid="mushi-signal-count">
                        · {members.length} reports
                      </span>
                    ) : null}
                  </Link>
                  {evidence.length > 0 || row.sentry_issue_url ? (
                    <p className="text-xs text-fg-secondary" data-testid="mushi-signal-evidence">
                      {evidence.join(' · ')}
                      {row.sentry_issue_url ? (
                        <>
                          {evidence.length > 0 ? ' · ' : ''}
                          <a href={row.sentry_issue_url} target="_blank" rel="noreferrer" className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
                            Sentry issue ↗
                          </a>
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  <p className="flex flex-wrap items-center gap-x-3 text-xs text-fg-muted">
                    {[signalOrigin(row), row.project_name].filter(Boolean).join(' · ')}
                    <SignalDaysLeft expiresAt={row.signal_expires_at} where="row" />
                  </p>
                </div>
                <span className="flex flex-wrap items-center gap-2 max-sm:basis-full">{decide(group, false)}</span>
              </li>
              )
            })}
          </ul>
        )}
      {total > rows.length ? (
        <p className="px-4 py-2 text-xs text-fg-muted" data-testid="mushi-signals-footer">
          Showing the newest {rows.length} of {total} guesses.
        </p>
      ) : null}
      </PaneGroup>
      {wide ? null : <div className={`layout-nested @container ${PANE_PAD}`}>{collected}</div>}
    </>
  )

  return (
    <section aria-label="Trouble nobody reported" className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="mushi-signals">
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={
          loading && !data ? (
            <TableSkeleton rows={5} columns={3} showFilters={false} label="Loading the guesses" />
          ) : error ? (
            <PageLoadError error={error} resource="the guesses" onRetry={reload} />
          ) : null
        }
        id="signals"
        listName="list of guesses"
        listRef={inHand.listRef}
        list={list}
        foot={
          inHand.row ? (
            <PaneFoot
              title="What is collected"
              words={collectedWords(cards.filter((c) => c.outcome === 'collecting').length, cards.length, back.rows.length)}
              shown={collectedShown}
              onShow={() => setParams((now) => withParam(now, 'show', 'collected'), { replace: true })}
              data-testid="mushi-signals-collected-line"
            />
          ) : null
        }
        label={collectedShown ? 'Trouble nobody reported: what is collected' : 'The selected guess'}
        itemId={collectedShown ? 'collected' : inHand.rowId}
        paneTestId="signals-side-pane"
        pane={
          collectedShown || !inHand.row ? (
            collected
          ) : (
            <SignalPane
              members={inHand.row.members}
              title={signalTitle(inHand.row.members)}
              origin={
                <>
                  <OriginIcon row={inHand.row.lead} />
                  {signalOrigin(inHand.row.lead)}
                </>
              }
              evidence={signalEvidence(inHand.row.members)}
              leaves={<SignalDaysLeft expiresAt={inHand.row.lead.signal_expires_at} where="pane" />}
              gone={inHand.gone}
              actions={decide(inHand.row, true)}
            />
          )
        }
      />
    </section>
  )
}

/** "2 of 4 sources collecting · 3 keep coming back". */
function collectedWords(on: number, all: number, back: number): string {
  if (all === 0) return 'Not checked yet'
  return [`${on} of ${all} sources collecting`, back > 0 ? `${back} ${back === 1 ? 'keeps' : 'keep'} coming back` : null].filter(Boolean).join(' · ')
}
