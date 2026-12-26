/**
 * FILE: apps/admin/src/components/reports/SignalPane.tsx
 * PURPOSE: One signal beside the list of signals: where it came from, its whole title, what was seen and
 *          when it leaves, with the two decisions. Drawn from the list's own row, so it costs no read. The
 *          stored report, with all its evidence, is one link away.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { RelativeTime } from '../ui'
import { clickSignal } from '../../lib/signalWords'
import { reportDetailPath } from '../../lib/reportUrl'
import { BugFactsBeside, Fact } from './BugFacts'
import type { ReportRow } from './types'

export function SignalPane({ members, title, origin, evidence, leaves, gone, actions }: {
  /** Every report of this cause, newest first. */
  members: readonly ReportRow[]
  title: string
  origin: ReactNode
  evidence: readonly string[]
  leaves: ReactNode
  /** It left the list while it was being read: what it said stays, its buttons do not. */
  gone: boolean
  actions: ReactNode
}) {
  const row = members[0]!
  // Sentry's own line for clicks is the title in other words.
  const words = clickSignal(row.description) ? null : row.description?.trim()
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="signal-pane" data-signal={row.id}>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-fg-secondary">{origin}</div>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{title}</h3>
      </div>
      {gone ? (
        <p role="status" className="text-sm text-fg-secondary" data-testid="signal-pane-gone">
          This signal is no longer on the list. Open its report to see where it stands now.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
          {members.length > 1 ? (
            <p className="text-sm text-fg-secondary">
              One cause, {members.length} reports: promoting makes the newest one a bug, dismissing closes them all.
            </p>
          ) : null}
        </>
      )}
      <BugFactsBeside
        facts={
          <>
            <Fact label="App">{row.project_name}</Fact>
            <Fact label="Arrived">{row.created_at ? <RelativeTime value={row.created_at} /> : null}</Fact>
            <Fact label="On the list">{leaves}</Fact>
            <Fact label="In Sentry">
              {row.sentry_issue_url ? (
                <a href={row.sentry_issue_url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                  Sentry issue ↗
                </a>
              ) : null}
            </Fact>
          </>
        }
      >
        {evidence.length > 0 || words ? (
          <section className="border-t border-rule-subtle pt-3 @xl:border-t-0 @xl:pt-0">
            <h4 className="mb-1 text-sm font-semibold text-fg">What was seen</h4>
            {words && words !== title ? <p className="text-sm text-fg wrap-break-word whitespace-pre-line">{words}</p> : null}
            {evidence.length > 0 ? <p className="mt-1 text-sm text-fg-secondary">{evidence.join(' · ')}</p> : null}
          </section>
        ) : null}
        {members.length > 1 ? (
          <section>
            <h4 className="mb-1 text-sm font-semibold text-fg">Every report of this cause</h4>
            <ul>
              {members.map((m) => (
                <li key={m.id} className="border-b border-rule-subtle last:border-b-0">
                  <Link to={reportDetailPath(m.id, m.project_id)} className="flex min-h-8 items-center gap-3 text-sm text-fg hover:underline">
                    <span className="min-w-0 truncate">{clickSignal(m.description)?.words(clickSignal(m.description)!.clicks) ?? (m.description ?? title).split('\n')[0]}</span>
                    {m.created_at ? <span className="ml-auto shrink-0 text-fg-muted"><RelativeTime value={m.created_at} /></span> : null}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <Link to={reportDetailPath(row.id, row.project_id)} className="inline-flex min-h-8 items-center self-start text-sm font-semibold text-accent-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
          Open the full report<span aria-hidden="true" className="ml-1">›</span>
        </Link>
      </BugFactsBeside>
    </div>
  )
}
