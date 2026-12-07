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
 */

import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { signalTrailLines, type SignalTrailHour } from '../../lib/signalTrail'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePromoteSignal } from '../../lib/promoteSignal'
import { reportDetailPath } from '../../lib/reportUrl'
import { Btn, EmptyState } from '../ui'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { PageLoadError } from '../PageLoadError'
import type { ReportRow } from './types'

const SIGNALS_PAGE_SIZE = 50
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
  if (row.source === 'code_audit') return 'Code audit'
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
  const path = `/v1/admin/reports?kind=signals&status=open&sort=created_at&dir=desc&limit=${SIGNALS_PAGE_SIZE}`
  const { data, loading, error, reload } = usePageData<{ reports: ReportRow[]; total: number }>(enabled ? path : null, {
    deps: [scope],
    scope,
  })
  // Where the guesses went (R8): "143 signals left on 1 Dec: 1 promoted to a bug, …". Nothing from an older API.
  const trail = usePageData<{ hours: SignalTrailHour[] }>(enabled ? '/v1/admin/bug-trail/signals' : null, { deps: [scope], scope })
  const trailLines = signalTrailLines(trail.data?.hours)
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
    <section aria-label="Signals" data-testid="mushi-signals">
      <p className="mb-3 text-sm text-fg-secondary text-pretty">
        Nobody reported these. They are code-audit findings, rage clicks, and the Sentry issues your Sentry settings
        keep out of Bugs (web vitals, noise titles, issues under your minimum). A new one is not diagnosed or counted
        until you promote it. Each leaves after 14 days.
      </p>
      {trailLines.length > 0 && (
        <ul className="mb-3 space-y-0.5 text-xs text-fg-muted" aria-label="Signals that left" data-testid="mushi-signals-trail">
          {trailLines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {rows.length === 0 ? (
        <EmptyState title="No signals." description="Guesses Mushi Mushi makes on its own show up here for 14 days." />
      ) : (
        <ul className="divide-y divide-edge-subtle rounded-md border border-edge-subtle bg-surface-raised">
          {groups.map(({ lead: row, members }) => {
            const leaves = leavesIn(row.signal_expires_at)
            const evidence = signalEvidence(members)
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid="mushi-signal-row">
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
                <Btn kind="save"
                  size="sm"
                  intent="triage"
                  loading={busyId === row.id}
                  disabled={busyId != null}
                  onClick={() => void promote(row.id)}
                  // One bug per cause: the newest report becomes the bug; its twins stay here and leave in 14 days.
                  title={members.length > 1 ? `Promotes the newest of these ${members.length} reports to a bug.` : undefined}
                  data-testid="mushi-signal-promote"
                >
                  Promote to bug
                </Btn>
                <Btn kind="quiet"
                  size="sm"
                  intent="neutral"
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
    </section>
  )
}
