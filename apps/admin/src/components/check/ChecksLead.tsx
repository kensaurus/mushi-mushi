/**
 * FILE: apps/admin/src/components/check/ChecksLead.tsx
 * PURPOSE: The first part of the checks page: the check that needs you most, with the page's one filled
 *          button, and every check as one mark that opens it.
 */

import { useNavigate } from 'react-router-dom'
import type { CheckCard } from '../../lib/checkCards'
import type { CheckCardState } from '../../lib/checkCardStatus'
import type { CheckAlert } from '../../lib/checkSignals'
import { ProblemRows } from '../problems/ProblemRows'
import { StateMarks, type StateMark } from '../signal/StateMarks'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import type { RunStatus } from '../signal/StatusMark'
import { Btn, RelativeTime } from '../ui'
import type { PageStatusTone } from '../ui/page-status'

/** A check that needs you has the sign and the colour of its count. */
export const ALERT_TONE = { critical: 'danger', serious: 'warn' } as const satisfies Record<CheckAlert['severity'], SignalTone>

/** One word per state, so the marks can be counted: a row says "4 findings", the marks say how many checks have some. */
const STATE_MARK: Record<CheckCardState, { word: string } & ({ tone: SignalTone } | { status: RunStatus })> = {
  failed: { tone: 'danger', word: 'failed' },
  findings: { tone: 'warn', word: 'with findings' },
  unavailable: { status: 'idle', word: 'could not be read' },
  not_checked: { status: 'idle', word: 'not run yet' },
  not_set_up: { status: 'idle', word: 'not set up' },
  watching: { status: 'running', word: 'watching' },
  pass: { status: 'passed', word: 'passing' },
}

export function ChecksLead({ cards, alerts, tone, sentence }: { cards: readonly CheckCard[]; alerts: readonly CheckAlert[]; /** Without an alert: how things stand, in one line. */ tone: PageStatusTone; sentence: string }) {
  const navigate = useNavigate()
  const byPath = new Map(cards.map((c) => [c.path, c]))
  const alertOf = new Map(alerts.map((a) => [a.path, a]))
  const worst = alerts[0]
  const card = worst ? byPath.get(worst.path)! : null
  // The order of the lists below: what needs you, then the rest as they are ranked.
  const ordered = [...alerts.map((a) => byPath.get(a.path)!), ...cards.filter((c) => !alertOf.has(c.path))]
  const marks = ordered.map((c): StateMark => {
    const base = { id: c.path, label: c.item.label, onOpen: () => void navigate(c.path) }
    if (alertOf.get(c.path)?.stale) return { ...base, tone: 'warn', word: 'run too long ago' }
    if (!c.view) return { ...base, status: 'idle', word: 'still being read' }
    // The list under it has its own heading for these (ChecksPage, IDLE_GROUPS).
    if (c.view.state === 'not_checked' && c.view.lastRunAt) return { ...base, status: 'idle', word: 'checked in part, or long ago' }
    return { ...base, ...STATE_MARK[c.view.state] }
  })
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4" data-testid="checks-status">
      {worst && card ? (
        <div className="min-w-0 flex-1 basis-80">
          <ProblemRows
            testId="checks-alert"
            problems={[
              {
                id: worst.path.slice(1),
                tone: ALERT_TONE[worst.severity],
                title: `${card.item.label}: ${worst.word.charAt(0).toLowerCase()}${worst.word.slice(1)}`,
                detail: (
                  <>
                    {worst.note.replace(/\.$/, '')}.{card.view?.lastRunAt ? <> Last run <RelativeTime value={card.view.lastRunAt} />.</> : null}
                  </>
                ),
                action: (variant) => (
                  <Btn kind="open" size="md" variant={variant} to={worst.path}>
                    {`Open ${card.item.label}`}
                  </Btn>
                ),
              },
            ]}
          />
        </div>
      ) : (
        <p className="flex min-w-0 flex-1 basis-80 items-start gap-2 text-sm text-fg-secondary" data-testid="checks-calm">
          <StatusGlyph tone={tone === 'neutral' ? 'off' : tone} className="mt-1" />
          {sentence}
        </p>
      )}
      <StateMarks label="Every check" marks={marks} className="max-w-md" />
    </div>
  )
}
