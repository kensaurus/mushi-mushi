/**
 * FILE: apps/admin/src/components/notifications/ReporterUpdateFunnel.tsx
 * PURPOSE: Did my users hear back about their bugs? (console journeys
 *          2026-10-27). Reporter updates opened on message counts and an
 *          Inbox/Outbox split; it now leads with a funnel counted in bug
 *          reports: the reporter was told, opened the update, and replied.
 *
 *          The numbers come from GET /v1/admin/notifications/stats
 *          (`funnel`, over the latest 500 updates). With no funnel (an older
 *          server, or the replies could not be read) the card is left out:
 *          the status sentence above still says what was sent.
 */

import { Link } from 'react-router-dom'
import { Section } from '../ui'
import { sentTypeWord } from '../../lib/notificationsView'
import type { ReporterFunnel } from './types'

interface Stage {
  key: 'told' | 'opened' | 'replied'
  label: string
  value: number
}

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
  return `${n} also got updates, but Mushi Mushi caught ${leftOut === 1 ? 'it' : 'them'} on its own (an error or a check). Nobody wrote ${leftOut === 1 ? 'it' : 'them'}, so ${leftOut === 1 ? 'it is' : 'they are'} not counted here.`
}

export function ReporterUpdateFunnel({
  funnel,
  totalUpdates,
  sampled,
  sampleSize,
  byType = {},
  unopenedShownAbove = false,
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
}) {
  const stages: Stage[] = [
    { key: 'told', label: 'Told', value: funnel.told },
    { key: 'opened', label: 'Opened', value: funnel.opened },
    { key: 'replied', label: 'Replied', value: funnel.replied },
  ]
  // One kind is the total again.
  const types = Object.entries(byType).filter(([, n]) => n > 0).sort(([, a], [, b]) => b - a)
  return (
    <Section title="Did reporters hear back?" data-testid="reporter-update-funnel">
      <p className="mb-3 text-sm text-fg-secondary">
        Counted in bug reports a person sent you{funnelScope(totalUpdates, sampled, sampleSize) ? `, ${funnelScope(totalUpdates, sampled, sampleSize)}` : ''}.
      </p>
      <dl className="space-y-2">
        {stages.map((s) => {
          const pct = funnelPct(s.value, funnel.told)
          return (
            <div
              key={s.key}
              // mushi-mushi-allowlist: label / bar / count columns; the label column fits the longest stage name
              className="grid grid-cols-[4.5rem_1fr_6rem] items-center gap-2 text-sm"
            >
              <dt className="text-fg-secondary">{s.label}</dt>
              <div aria-hidden="true" className="h-3 min-w-0 overflow-hidden rounded-xs bg-surface-overlay">
                <div className="h-full rounded-xs bg-accent" style={{ width: `${s.key === 'told' ? (funnel.told > 0 ? 100 : 0) : pct}%` }} />
              </div>
              <dd className="m-0 text-right font-semibold tabular-nums text-fg">
                {s.value}
                {/* A real space: read aloud or copied, "10" and "25%" ran together as "1025%". */}
                {s.key !== 'told' && funnel.told > 0 ? <>{' '}<span className="font-normal text-fg-secondary">{pct}%</span></> : null}
              </dd>
            </div>
          )
        })}
      </dl>
      {unopenedShownAbove && funnel.opened < funnel.told ? null : (
        <p className="mt-3 text-sm text-fg-secondary">{funnelSentence(funnel)}</p>
      )}
      {leftOutSentence(funnel.leftOut) ? (
        <p className="mt-2 text-sm text-fg-secondary" data-testid="reporter-update-funnel-left-out">
          {leftOutSentence(funnel.leftOut)}
        </p>
      ) : null}
      {types.length > 1 ? (
        <p className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-fg-secondary" data-testid="reporter-update-types">
          <span>What they were told:</span>
          {types.map(([type, count]) => (
            <Link key={type} to={`/notifications?tab=inbox&type=${encodeURIComponent(type)}`} className="tap whitespace-nowrap hover:text-fg hover:underline underline-offset-2">
              <span className="font-semibold tabular-nums text-fg">{count}</span> {sentTypeWord(type)}
            </Link>
          ))}
        </p>
      ) : null}
    </Section>
  )
}
