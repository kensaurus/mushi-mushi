/**
 * FILE: apps/admin/src/components/check/CheckRows.tsx
 * PURPOSE: The checks page's lists: one row per check with its mark, its name, what is wrong and its facts.
 */

import { Link } from 'react-router-dom'
import type { CheckCard } from '../../lib/checkCards'
import type { CheckCardState } from '../../lib/checkCardStatus'
import { staleness, type CheckAlert } from '../../lib/checkSignals'
import { consoleDate } from '../../lib/format'
import { UpgradePill } from '../billing/UpgradeNudge'
import { ChangeChip } from '../signal/AgeChips'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { Skeleton } from '../ui'
import { ALERT_TONE } from './ChecksLead'

/** The mark of a check that does not need you: ● watching pulses, ✓ pass, ○ the rest. One that does has its count's sign, ▲ or ◆ (ALERT_TONE). */
const STATE_STATUS: Record<CheckCardState, RunStatus> = {
  failed: 'failed',
  findings: 'slow',
  unavailable: 'idle',
  not_checked: 'idle',
  not_set_up: 'idle',
  watching: 'running',
  pass: 'passed',
}

/** The last run's age, in words. One over STALE_DAYS old is an alert, and its row says "Run too old". */
function RunAge({ lastRunAt, now }: { lastRunAt: string | null | undefined; now: number }) {
  const age = staleness(lastRunAt, now)
  if (!age) return null
  const words = age.short === 'now' ? 'just now' : `${age.short} ago`
  return (
    <span className="whitespace-nowrap tabular-nums text-fg-secondary" title={lastRunAt ? `Last run ${consoleDate(lastRunAt, { time: true })}` : undefined} data-testid="checks-age">
      <span className="sr-only">Last run </span>
      {words}
    </span>
  )
}

export interface CheckRowProps {
  card: CheckCard
  gated: boolean
  change: { text: string; worse: boolean } | null
  now: number
  /** The check needs you: its word and its reason stand in for the plain state. */
  alert?: CheckAlert
  /** The list's heading already names the state. */
  headed?: boolean
}

/** `first`: no heading above the rows, so they start at the section's rule. */
export function CheckRows({ label, rows, first = false }: { label: string; rows: readonly CheckRowProps[]; first?: boolean }) {
  return (
    <div className={`@container panel-bleed -mb-3 ${first ? '-mt-2.5' : ''}`}>
      <ul className="list-none divide-y divide-rule-subtle p-0" aria-label={label}>
        {rows.map((row) => (
          <CheckRow key={row.card.path} {...row} />
        ))}
      </ul>
    </div>
  )
}

/** Mark, icon, name, what it covers, facts. The name and the facts keep their columns from list to list. */
const ROW =
  'relative grid min-h-11 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 px-4 py-2 hover:bg-surface-hover @2xl:grid-cols-[auto_auto_11rem_minmax(0,1fr)_auto]'
const NAME = 'rounded-sm text-sm font-semibold text-fg after:absolute after:inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60'
const FACTS = 'col-start-4 row-start-1 flex shrink-0 @2xl:col-start-5 items-center justify-end gap-2 text-sm text-fg-secondary'

/** One check, the same row in every list. The whole row opens the check. */
function CheckRow({ card, gated, change, now, alert, headed = false }: CheckRowProps) {
  const { path, item, view } = card
  const Icon = item.icon
  const tone = alert ? ALERT_TONE[alert.severity] : null
  // What is wrong, or a detail that is no run time ("No AI calls in 24h"). What the check does stands only
  // where there is no result to read yet: not set up, or never run.
  const unread = view?.state === 'not_set_up' || view?.state === 'not_checked'
  const about = alert ? alert.note : unread ? item.description : view && !view.lastRunAt ? view.detail : null
  const setup = view?.state === 'not_set_up' ? view.setupTo : null
  return (
    <li className={ROW} data-testid={`checks-${alert ? 'alert' : 'card'}-${path.slice(1)}`} data-state={view?.state ?? 'loading'} data-severity={alert?.severity}>
      {tone ? <StatusGlyph tone={tone} /> : view ? <StatusMark status={STATE_STATUS[view.state]} /> : <Skeleton className="h-3 w-3 shrink-0 rounded-full" />}
      <Icon className="h-4 w-4 shrink-0 text-fg-secondary" />
      <Link to={path} className={NAME}>
        {item.label}
      </Link>
      {/* On a phone the line sits under the name, two lines at most; beside it from a wide list on, cut to one line. */}
      {about && <p className="text-xs leading-snug text-fg-secondary col-span-2 col-start-3 row-start-2 line-clamp-2 @2xl:col-span-1 @2xl:col-start-4 @2xl:row-start-1 @2xl:line-clamp-1" title={about} data-testid="checks-about">
        {about}
      </p>}
      <span className={FACTS}>
        {gated && item.requiresFeature && <UpgradePill flag={item.requiresFeature} />}
        <ChangeChip change={change} testId="checks-change" />
        <RunAge lastRunAt={view?.lastRunAt} now={now} />
        {!headed && (
          // App blueprint and Design system wait on a slow read (7–30 s, 2026-10-30); a blank corner read as broken.
          <span className={`whitespace-nowrap font-semibold ${tone ? TONE_INK[tone] : 'text-fg-secondary'}`} title={view?.detail ?? undefined} data-testid="checks-state">{alert?.word ?? view?.chip ?? 'Checking…'}</span>
        )}
        {setup === path && (
          <span className="font-medium text-link" aria-hidden="true">
            Set up
          </span>
        )}
        {setup && setup !== path && (
          <Link to={setup} className="relative z-10 rounded-sm font-medium text-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 before:absolute before:-inset-3" aria-label={`Set up ${item.label}`}>
            Set up
          </Link>
        )}
      </span>
    </li>
  )
}
