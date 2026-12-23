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
 */

import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { signalTrailLines, type SignalTrailHour } from '../../lib/signalTrail'
import { comingBack, emptyCopy, sourceCards, type CollectionSource, type SignalPersistence, type SourceTone } from '../../lib/signalHistory'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePromoteSignal } from '../../lib/promoteSignal'
import { reportDetailPath } from '../../lib/reportUrl'
import { Btn, Card, EmptyState } from '../ui'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PageLoadError } from '../PageLoadError'
import type { ReportRow } from './types'
import { SignalHeatStrip } from './SignalHeatStrip'
import { CountVisitsLink } from '../CountVisitsOffNotice'
import { useActiveProjectId } from '../ProjectSwitcher'
import { HelpNote } from '../ui/HelpNote'

const SIGNALS_PAGE_SIZE = 50

/**
 * The state word's colour; the glyph and the words carry the state too. Not run yet and could not
 * read are neutral, never the red of a failure (G5: did not run is not failed).
 */
const TONE_CLASS: Readonly<Record<SourceTone, string>> = {
  off: 'text-fg-secondary',
  on: 'text-ok',
  found: 'text-brand',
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
const DAY_MS = 86_400_000

/**
 * Sentry issues the project's Sentry settings file here (ADR 0076), named as
 * the Sentry card names them (lib/sentryPolicy.ts).
 */
const SIGNAL_KIND_ORIGIN: Readonly<Record<string, string>> = {
  web_vital: 'Slow-page web vital (Sentry)',
  title_pattern: 'Matched your noise titles (Sentry)',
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

/** "Leaves in 3 days", "Leaves today". @internal Exported for tests. */
export function leavesIn(expiresAt: string | null | undefined, now = Date.now()): string | null {
  const t = Date.parse(expiresAt ?? '')
  if (!Number.isFinite(t)) return null
  const days = Math.ceil((t - now) / DAY_MS)
  if (days <= 0) return 'Leaves today'
  return days === 1 ? 'Leaves tomorrow' : `Leaves in ${days} days`
}

function headline(row: ReportRow): string {
  return (row.title ?? row.summary ?? row.description ?? '').split('\n')[0]!.trim() || 'Untitled'
}

/** "Rage click: 3x on button[Play] at /practice …": the count, the element and the page. */
const BEHAVIOUR_RE = /^(rage|dead) (click|tap)s?:\s*(\d+)x\s+on\s+(.+?)(?:\s+at\s+(\S+))?(?:\s+in\s|\s*\(|$)/i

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
 * on what, on which page, how many sessions, the device and whether the
 * person was signed in. Only what is stored; nothing is guessed.
 * @internal Exported for tests.
 */
export function signalEvidence(rows: readonly ReportRow[]): string[] {
  const lead = rows[0]
  if (!lead) return []
  const out: string[] = []
  const m = BEHAVIOUR_RE.exec((lead.description ?? '').trim())
  if (m) {
    const clicks = rows.reduce((n, r) => n + Number(BEHAVIOUR_RE.exec((r.description ?? '').trim())?.[3] ?? 0), 0)
    const verb = m[2]!.toLowerCase() === 'tap' ? 'tap' : 'click'
    out.push(`${clicks} ${verb}${clicks === 1 ? '' : 's'} on ${m[4]!.trim()}`)
    if (m[5]) out.push(`page ${m[5]}`)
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
}

export function SignalsList({ scope, enabled, onChanged }: Props) {
  const toast = useToast()
  const activeProjectId = useActiveProjectId()
  const path = `/v1/admin/reports?kind=signals&status=open&sort=created_at&dir=desc&limit=${SIGNALS_PAGE_SIZE}`
  const { data, loading, error, reload } = usePageData<{ reports: ReportRow[]; total: number }>(enabled ? path : null, {
    deps: [scope],
    scope,
  })
  // Where the guesses went (R8): "143 signals left on 1 Dec: 1 promoted to a bug, …". Nothing from an older API.
  // The same read says what is collected and what keeps coming back (review r7 S3).
  const trail = usePageData<SignalTrailData>(enabled ? '/v1/admin/bug-trail/signals' : null, { deps: [scope], scope })
  const trailLines = signalTrailLines(trail.data?.hours)
  const sources = trail.data?.collection ?? null
  const cards = sourceCards(sources)
  const back = comingBack(trail.data?.persistence)
  // Loaded, but the 30-day sum could not be read (or an older API): say so instead of showing nothing.
  const persistenceUnread = !trail.loading && trail.data != null && !trail.data.persistence
  const reloadTrail = trail.reload
  const changed = useCallback(() => {
    reload()
    reloadTrail()
    onChanged()
  }, [reload, onChanged, reloadTrail])
  const { promote, busyId } = usePromoteSignal(changed)
  const [dismissingId, setDismissingId] = useState<string | null>(null)

  const dismiss = useCallback(
    async (rows: readonly ReportRow[]) => {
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
      if (results.every((r) => r.ok)) {
        toast.success(rows.length > 1 ? `Dismissed ${rows.length}` : 'Dismissed', 'To undo it, open it and change its status.')
        changed()
      } else {
        toast.error('Could not dismiss it', 'Nothing was changed. Try again in a moment.')
      }
    },
    [toast, changed],
  )

  if (loading) return <TableSkeleton rows={5} columns={3} showFilters={false} label="Loading signals" />
  if (error) return <PageLoadError error={error} resource="signals" onRetry={reload} />

  const rows = data?.reports ?? []
  const total = data?.total ?? 0
  const groups = groupSignals(rows)

  return (
    <section aria-label="Signals" className="flex min-w-0 flex-col gap-[var(--page-gap,1.5rem)]" data-testid="mushi-signals">
      {/* What you can act on first: the guesses on the list now (ADR 0147). */}
      <Card>
      <HelpNote className="mb-1" lead={<h2 className="text-sm font-semibold text-fg">On the list now</h2>}>
        Nobody reported these. They are code-audit findings, rage clicks, and the Sentry issues your Sentry settings
        keep out of Bugs (web vitals, noise titles, issues under your minimum). A new one is not diagnosed or counted
        until you promote it. Each leaves after 14 days.
      </HelpNote>
      {rows.length === 0 ? (
        <EmptyState
          {...(trail.loading
            ? { title: 'No signals.', description: 'Checking what is collected.' }
            : trail.error
              ? emptyCopy(null)
              : emptyCopy(sources, { comingBack: back.rows.length > 0 }))}
        />
      ) : (
        <ul className="panel-bleed divide-y divide-rule-subtle border-t border-rule-subtle">
          {groups.map(({ lead: row, members }) => {
            const leaves = leavesIn(row.signal_expires_at)
            const evidence = signalEvidence(members)
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 hover:bg-surface-hover" data-testid="mushi-signal-row">
                <div className="min-w-0 flex-1">
                  <Link
                    to={reportDetailPath(row.id, row.project_id)}
                    className="block truncate text-sm font-medium text-fg hover:underline"
                  >
                    {headline(row)}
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
                          <a href={row.sentry_issue_url} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                            Sentry issue ↗
                          </a>
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  <p className="text-xs text-fg-muted">
                    {[signalOrigin(row), row.project_name, leaves].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <Btn kind="triage" variant="ghost"
                  size="sm"
                  loading={busyId === row.id}
                  disabled={busyId != null}
                  onClick={() => void promote(row.id)}
                  // One bug per cause: the newest report becomes the bug; its twins stay here and leave in 14 days.
                  title={members.length > 1 ? `Promotes the newest of these ${members.length} reports to a bug.` : undefined}
                  data-testid="mushi-signal-promote"
                >
                  Promote to bug
                </Btn>
                <Btn kind="save" glyph="cross" variant="ghost"
                  size="sm"
                  loading={dismissingId === row.id}
                  disabled={dismissingId != null}
                  onClick={() => void dismiss(members)}
                  data-testid="mushi-signal-dismiss"
                >
                  Dismiss
                </Btn>
              </li>
            )
          })}
        </ul>
      )}
      {/* Rows are causes now, so the line names both numbers. */}
      {total > rows.length || groups.length < rows.length ? (
        <p className="mt-2 text-xs text-fg-muted" data-testid="mushi-signals-footer">
          {total > rows.length ? `Showing the newest ${rows.length} of ${total} guesses` : `${rows.length} guesses`}
          {groups.length < rows.length ? `, as ${groups.length} rows (one per cause).` : '.'}
        </p>
      ) : null}
      {trail.data?.trailError && (
        <p className="mt-2 text-xs text-fg-secondary" data-testid="mushi-signals-trail-unread">
          Could not read which signals left the list and how. Try again in a moment.
        </p>
      )}
      {trailLines.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-fg-secondary" aria-label="Signals that left" data-testid="mushi-signals-trail">
          {trailLines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      </Card>
      {cards.length > 0 && (
        // Every source in one row: Collecting, or Not run yet, never "Failed" (North Star spec 2026-12-14, §3.5).
        <Card>
          <h2 className="mb-2 text-sm font-semibold text-fg">Where signals come from</h2>
          <ul className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="What is collected" data-testid="mushi-signals-sources">
            {cards.map((card) => (
              <li key={card.id} className="flex min-w-0 flex-col gap-0.5 text-sm" data-testid="mushi-signal-source" data-state={card.tone} data-outcome={card.outcome}>
                <span className="font-medium text-fg">{card.label}</span>
                <span className={`font-medium ${TONE_CLASS[card.tone]}`} data-testid="mushi-signal-source-state">
                  <span aria-hidden="true">{card.glyph}</span> {card.state}
                </span>
                <span className="text-fg-secondary">
                  {card.note}
                  {card.visitsOff && activeProjectId ? <> <CountVisitsLink projectId={activeProjectId} /></> : null}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <SignalHeatStrip scope={scope} enabled={enabled} visitsOff={cards.some((c) => c.visitsOff)} />
      {back.rows.length > 0 ? (
        <section aria-label="Keeps coming back" className="layout-section" data-testid="mushi-signals-coming-back">
          <h2 className="mb-2 text-sm font-semibold text-fg">
            Keeps coming back: the last 30 days, signals that left the list included
          </h2>
          <ul className="panel-bleed divide-y divide-rule-subtle border-t border-rule-subtle">
            {back.rows.map((r) => (
              <li key={`${r.group.projectId}:${r.group.leadId}`} className="px-4 py-2" data-testid="mushi-signal-coming-back-row">
                <Link
                  to={reportDetailPath(r.group.leadId, r.group.projectId)}
                  className="block truncate text-sm font-medium text-fg hover:underline"
                >
                  {r.group.headline}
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
          Could not add up the signals of the last 30 days. Try again in a moment.
        </p>
      ) : null}
    </section>
  )
}
