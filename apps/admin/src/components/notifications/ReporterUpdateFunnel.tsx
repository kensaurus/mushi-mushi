/**
 * FILE: apps/admin/src/components/notifications/ReporterUpdateFunnel.tsx
 * PURPOSE: Did my users hear back about their bugs? (console journeys
 *          2026-10-27). Reporter updates opened on message counts and an
 *          Inbox/Outbox split; it now leads with a funnel counted in bug
 *          reports: the reporter was told, opened the update, and replied. The
 *          answer is the heading of a picture, one letter for a report
 *          (AnswersGround); what the updates said, and how many went out,
 *          stand under it, because those count updates and not reports.
 *
 *          The numbers come from GET /v1/admin/notifications/stats
 *          (`funnel`, over the latest 500 updates). With no funnel (an older
 *          server, or the replies could not be read) the card is left out:
 *          the status sentence above still says what was sent.
 */

import { Link } from 'react-router-dom'
import { AnswersGround, type AnswerStep } from '../ground/places/AnswersGround'
import { barPct } from '../signal/BarCell'
import { Section } from '../ui'
import { sentTypeWord } from '../../lib/notificationsView'
import { notificationsLinks } from '../../lib/statCardLinks'
import type { ReporterFunnel } from './types'

/** @internal Exported for tests. Share of told reports, rounded; 0 when nothing was told. */
export function funnelPct(value: number, told: number): number {
  if (told <= 0) return 0
  return Math.round((Math.min(value, told) / told) * 100)
}

/** @internal Exported for tests. The one sentence under the bars. */
export function funnelSentence(f: ReporterFunnel): string {
  if (f.told === 0) return 'No reporter has been told about a bug yet.'
  const notOpened = f.told - Math.min(f.opened, f.told)
  if (notOpened === 0) return 'Every reporter opened their update.'
  return `${notOpened} of ${f.told} reporters have not opened their update yet. They see it the next time they open the widget.`
}

/** @internal Exported for tests. The answer over the picture, in reports: one report can get several updates, some of them unopened. */
export function funnelTitle(f: ReporterFunnel): string {
  if (f.told === 0) return 'Nobody has been answered yet'
  if (f.opened <= 0) return 'Nobody has opened an answer yet'
  if (f.opened >= f.told) return f.told === 1 ? 'An answer was opened on the one report' : `An answer was opened on all ${f.told.toLocaleString('en-US')} reports`
  return `An answer was opened on ${f.opened.toLocaleString('en-US')} of ${f.told.toLocaleString('en-US')} reports`
}

/**
 * @internal Exported for tests. What the funnel counts over: the latest 500, or nothing to add
 * when it counts every update (2026-11-19: "over all 2 updates" was the 2 said a seventh time).
 * `sampled` is the server's own answer; the total is the fallback for an older server.
 */
export function funnelScope(totalUpdates?: number | null, sampled?: boolean, sampleSize = 500): string | null {
  if (sampled === false) return null
  if (sampled == null && totalUpdates != null && totalUpdates >= 0 && totalUpdates < sampleSize) return null
  return `over your latest ${sampleSize} updates`
}

/**
 * @internal Exported for tests. Why some reports are not in the funnel: nobody wrote them
 * (live walk 2026-12-01: "Told 500 · Opened 0 (0%)" were errors the SDK caught on its own).
 */
export function leftOutSentence(leftOut?: number | null): string | null {
  if (!leftOut || leftOut <= 0) return null
  const n = leftOut === 1 ? '1 other report' : `${leftOut} other reports`
  return `${n} also got updates, but Mushi Mushi caught ${leftOut === 1 ? 'it' : 'them'} on its own (an error or a check). Nobody wrote ${leftOut === 1 ? 'it' : 'them'}, so ${leftOut === 1 ? 'it is' : 'they are'} not in the picture.`
}

export function ReporterUpdateFunnel({
  funnel,
  totalUpdates,
  sampled,
  sampleSize,
  byType = {},
  unopenedShownAbove = false,
  sent = null,
}: {
  funnel: ReporterFunnel
  /** Updates sent in all (the stats total), so "latest 500" never reads over 2. */
  totalUpdates?: number | null
  /** The server says the funnel read only the latest `sampleSize` updates. */
  sampled?: boolean
  sampleSize?: number
  /** How many updates of each kind were sent; each opens those in Sent. */
  byType?: Record<string, number>
  /** The banner already says how many are not opened: the bars carry it, no sentence. */
  unopenedShownAbove?: boolean
  /** The same page's counts in updates: one report can get several. */
  sent?: { total: number; unread: number; last24h: number } | null
}) {
  const share = (n: number) => `${funnelPct(n, funnel.told)}%`
  const steps: AnswerStep[] = [
    { key: 'told', label: 'Told', value: funnel.told, share: null },
    { key: 'opened', label: 'Opened', value: funnel.opened, share: funnel.told > 0 ? share(funnel.opened) : null },
    { key: 'replied', label: 'Replied', value: funnel.replied, share: funnel.told > 0 ? share(funnel.replied) : null },
  ]
  // One kind is the total again.
  const types = Object.entries(byType).filter(([, n]) => n > 0).sort(([, a], [, b]) => b - a)
  const most = types[0]?.[1] ?? 0
  const scope = funnelScope(totalUpdates, sampled, sampleSize)
  const leftOut = leftOutSentence(funnel.leftOut)
  const waiting = !unopenedShownAbove && funnel.opened < funnel.told
  return (
    <>
      <AnswersGround steps={steps} title={funnelTitle(funnel)} facts={`Counted in bug reports a person sent you${scope ? `, ${scope}` : ''}.`} />
      {types.length > 1 || sent || leftOut || waiting ? (
        <Section title="What they were told" data-testid="reporter-update-funnel">
          <div className="grid gap-x-10 gap-y-5 md:grid-cols-3">
            {types.length > 1 ? (
              <ul className="space-y-1 md:col-span-2" data-testid="reporter-update-types">
                {types.map(([type, count]) => (
                  <li key={type}>
                    <Link to={`/notifications?tab=inbox&type=${encodeURIComponent(type)}`} style={{ gridTemplateColumns: `${String(most).length + 0.5}ch 9.5rem minmax(0, 1fr)` }} className="group grid min-h-8 items-center gap-x-3 text-base max-sm:min-h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
                      <span className="text-right font-bold tabular-nums text-fg">{count.toLocaleString('en-US')}</span>{' '}
                      <span className="text-sm font-medium text-fg underline-offset-2 group-hover:underline">{sentTypeWord(type)}</span>
                      <span aria-hidden="true" className="h-2.5 min-w-0 bg-surface-overlay">
                        <span className={`ci-grow-x block h-full ${type === 'fixed' ? 'bg-ok' : 'bg-fg-secondary'}`} style={{ width: `${barPct(count, most)}%` }} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex min-w-0 flex-col gap-3">
              {sent ? (
                <p className="figure-row" data-testid="reporter-update-sent">
                  <Link to={notificationsLinks.total} className="underline-offset-2 hover:underline"><span className="ground-figure">{sent.total.toLocaleString('en-US')}</span> sent</Link>
                  <Link to={notificationsLinks.unread} className="underline-offset-2 hover:underline"><span className="ground-figure">{sent.unread.toLocaleString('en-US')}</span> not opened</Link>
                  {sent.last24h > 0 ? <Link to={notificationsLinks.last24h} className="underline-offset-2 hover:underline"><span className="ground-figure">{sent.last24h.toLocaleString('en-US')}</span> today</Link> : null}
                </p>
              ) : null}
              {waiting ? <p className="text-sm text-fg-secondary">{funnelSentence(funnel)}</p> : null}
              {leftOut ? <p className="text-sm text-fg-secondary" data-testid="reporter-update-funnel-left-out">{leftOut}</p> : null}
            </div>
          </div>
        </Section>
      ) : null}
    </>
  )
}
