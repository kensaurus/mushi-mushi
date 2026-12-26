/**
 * FILE: apps/admin/src/components/credits/CreditCountdowns.tsx
 * PURPOSE: The top of /credits (console journeys 2026-10-27): "are my
 *          expiring credits being used?" answered with one row per
 *          key, soonest first: days left, the date, a used-vs-left bar and
 *          one line each. Cursor shares no balance (ADR 0028), so its card
 *          counts fixes; Firecrawl's card shows its real balance.
 *
 *          The page's one primary action sits in the status line: "Turn on
 *          spend-down" for the soonest-expiring Cursor key that is idle and
 *          that this user may change. Every other switch stays further down.
 *          "Every key is being spent" is used only when each Cursor key that
 *          still has credits is paying for an app. An unused key, or one
 *          whose credits have ended, is not being spent.
 */

import { useEntitlements } from '../../lib/useEntitlements'
import { useState } from 'react'
import { Card, PageStatus, ResultChip, Btn } from '../ui'
import { PageEmpty, PanelGroup } from '../ui/page-layout'
import { apiFetch } from '../../lib/supabase'
import { describeByokError } from '../../lib/byokErrors'
import { creditCountdowns, cursorCreditsEndedNote, type CreditCountdown, type FirecrawlPace } from '../../lib/creditPlan'
import type { SpendDownKeyStatus } from '../settings/spendDown'
import { canChangeSpendDown } from './CursorLevers'
import type { FirecrawlBalance } from './FirecrawlLevers'
import { BrandName } from '../ui/titleIcons'
import { agentCreditsTitle, creditsBackLine, type AgentCreditsState } from '../../lib/agentCredits'
import { countdownDisplayTone, countdownStatusTone, expiringSpendStatus, worstFirstStatus } from '../../lib/creditsView'

interface Props {
  keys: SpendDownKeyStatus[] | null
  balance: FirecrawlBalance | null
  canManageOrg: boolean
  now: Date
  onChanged: () => void
  /** The fix agents are out of credits (lib/agentCredits.ts): no "Turn on spend-down", no "room for". */
  outOfCredits?: AgentCreditsState | null
  /** Firecrawl's pace from the watches lower on the page: a balance that runs out first leads the line. */
  firecrawlPace?: Pick<FirecrawlPace, 'perDay' | 'unused'> | null
}

const BAR_TONE: Record<CreditCountdown['tone'], string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
  neutral: 'bg-fg-faint',
}

const DAYS_TONE: Record<CreditCountdown['tone'], string> = {
  ok: 'text-fg',
  warn: 'text-warn-foreground',
  danger: 'text-danger-foreground',
  neutral: 'text-fg-muted',
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * Who can switch on an idle key the viewer cannot: a universal key only by
 * the person who added it (ADR 0031), a shared key by an organization owner
 * or admin. "The key's owner or a team admin" was wrong for the first
 * (2026-10-31: a team admin could not change another member's key).
 */
function whoCanTurnOn(idle: ReadonlyArray<SpendDownKeyStatus | undefined>): string {
  const universal = idle.filter((k) => k?.scope === 'universal').length
  if (universal === idle.length) {
    return `Only the person who added ${idle.length === 1 ? 'it' : 'them'} can turn spend-down on or change the date.`
  }
  return universal === 0
    ? 'Only an organization owner or admin can turn it on.'
    : 'The person who added each key, or an organization owner or admin for shared keys, can turn it on.'
}

export function CreditCountdowns({ keys, balance, canManageOrg, now, onChanged, outOfCredits = null, firecrawlPace = null }: Props) {
  const { projectRole } = useEntitlements()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)
  if (keys == null) return <p className="text-xs text-fg-muted">Reading your keys…</p>

  const out = outOfCredits?.out ? outOfCredits : null
  const cards = creditCountdowns({ cursorKeys: keys, firecrawl: balance, outOfCredits: out, firecrawlPace, now })
  const idle = cards.filter((c) => c.idle)
  const turnOn = idle
    .map((c) => keys.find((k) => k.id === c.id))
    .find((k): k is SpendDownKeyStatus => k != null && canChangeSpendDown(k, canManageOrg, projectRole))

  async function enable(k: SpendDownKeyStatus) {
    setBusy(true)
    const res = await apiFetch(`/v1/admin/byok/keys/${k.id}/spend-down`, { method: 'PATCH', body: JSON.stringify({ enabled: true }) })
    setBusy(false)
    setNotice(
      res.ok
        ? { ok: true, message: 'Spend-down on.' }
        : { ok: false, message: describeByokError(res.error, 'Not saved. Retry in a moment.').message },
    )
    if (res.ok) onChanged()
  }

  if (keys.length === 0 && cards.length === 0) {
    // With no key at all, "None of your keys has an expiry date" spoke of keys that do not exist
    // (Screens check r8, run b8b5a817, /credits: "the leading key message gives the wrong setup sequence").
    return (
      <PageEmpty
        title="No Cursor key yet"
        sentence="Add one with its expiry date, and Mushi Mushi spends its credits on your bugs before they lapse."
        action={<Btn kind="open" variant="primary" to="/settings?tab=byok">Add a Cursor key</Btn>}
        data-testid="credit-countdowns"
      />
    )
  }
  if (cards.length === 0) {
    return (
      <PageStatus
        tone="neutral"
        sentence="None of your keys has an expiry date yet. With one, its credits fix bugs before they lapse."
        ariaLabel="Expiring credits"
        action={<Btn kind="open" size="sm" variant="primary" to="/settings?tab=byok">Set an expiry date</Btn>}
        data-testid="credit-countdowns"
      />
    )
  }

  // Only a key with credits left is "being spent": with every card ended, the line said "Every
  // key … is being spent. The soonest … expires in 0 days." over two "Credits ended" cards
  // (scorecard 2026-12-02).
  const allEnded = cards.every((c) => isExpired(c))
  // Spend-down on is not the same as credits being spent: an unused key and
  // a key whose credits have ended are not fixing bugs (the rows already say so).
  const spendStatus = !out && idle.length === 0 && !allEnded ? expiringSpendStatus(cards, keys) : null
  const keySentence = out
    ? `${agentCreditsTitle(out)}. ${creditsBackLine(out) ?? ''} Spend-down cannot help until then; the card below says what to do now.`.replace('  ', ' ')
    : idle.length > 0
      ? `${plural(idle.length, 'Cursor key has', 'Cursor keys have')} an expiry date but spend-down is off. ${
          // Only ask for what this person can do: the switch is greyed out
          // for a key someone else owns (2026-10-28).
          turnOn ? 'Turn it on so the credits fix bugs.' : whoCanTurnOn(idle.map((c) => keys.find((k) => k.id === c.id)))
        }`
      : allEnded
        ? `The credits on ${cards.length === 1 ? 'your key with an expiry date have' : `all ${cards.length} keys with an expiry date have`} ended, so nothing is being spent. Add a new key or expiry date in Settings → AI keys.`
        : spendStatus!.sentence
  const keyTone = allEnded && !out && idle.length === 0 ? 'warn' : spendStatus ? spendStatus.tone : countdownStatusTone(Boolean(out), idle.length)
  // The worst condition leads: a Firecrawl balance that runs out before its reset (scorecard C4).
  const status = worstFirstStatus({ sentence: keySentence, tone: keyTone }, cards)
  const firecrawlShort = cards.some((c) => c.provider === 'firecrawl' && c.runsOut)

  return (
    <PanelGroup data-testid="credit-countdowns">
      <PageStatus
        // Spend-down off is a nudge (amber); only out of credits is a failure (red). Round-2 review.
        tone={status.tone}
        sentence={status.sentence}
        ariaLabel="Expiring credits"
        action={
          turnOn ? (
            <Btn kind="save" size="sm" variant="primary" loading={busy} onClick={() => void enable(turnOn)}>
              Turn on spend-down
            </Btn>
          ) : firecrawlShort ? (
            // A forecast with no way to act on it (Screens check 2026-12-05): the daily page limits spend Firecrawl.
            <Btn kind="open" size="sm" variant="ghost" to="/settings#crawl-pages">
              Lower the daily page limit
            </Btn>
          ) : null
        }
      />
      {notice && <ResultChip tone={notice.ok ? 'success' : 'error'}>{notice.message}</ResultChip>}
      <Card className="flex flex-col gap-1.5">
      <ul aria-label="Credits by expiry date" className="divide-y divide-rule-subtle">
        {liveFirst(cards).map((c) => (
          <li key={c.id} className="min-w-0">
            <CountdownRow card={c} />
          </li>
        ))}
      </ul>
      {cursorCreditsEndedNote(keys, now) ? (
        <p className="text-xs text-fg-secondary" data-testid="cursor-credits-ended-note">
          {cursorCreditsEndedNote(keys, now)}
        </p>
      ) : null}
      {cards.some((c) => c.provider === 'cursor') && (
        <p className="text-xs text-fg-muted">Cursor doesn&apos;t report a balance, so its rows count fixes instead of credits.</p>
      )}
      </Card>
    </PanelGroup>
  )
}

/** An expired key's credits are gone: nothing to count against. */
function isExpired(card: CreditCountdown): boolean {
  return card.verb === 'expires' && card.daysLeft === 0
}

/**
 * @internal Exported for tests. Live keys first, expired ones after them, each
 * keeping its order: an expired key led the row with "0 days" and an empty bar.
 */
function liveFirst<T extends CreditCountdown>(cards: readonly T[]): T[] {
  return [...cards.filter((c) => !isExpired(c)), ...cards.filter(isExpired)]
}

/** One row a key: whose it is, when it ends, how much of today is used, and the days left at the end of the line. */
const ROW = 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[minmax(0,1.3fr)_9rem_minmax(0,1.6fr)_5rem]'

function CountdownRow({ card }: { card: CreditCountdown }) {
  const tone = countdownDisplayTone(card)
  const pct = card.of && card.of > 0 ? Math.min(100, Math.round((card.used / card.of) * 100)) : 0
  if (isExpired(card)) {
    // Expired: say so, hatch the bar (nothing left to measure), no "0 of 100 fixes sent today".
    return (
      <div className={ROW} data-testid="credit-countdown-expired">
        <p className="min-w-0 text-sm font-medium text-fg-secondary [overflow-wrap:anywhere]" title={card.name}>
          <BrandName brand={card.provider}>{card.name}</BrandName>
        </p>
        {/* "Credits ended", never "Expired": the key itself may still work (Integrations says Working). */}
        <p className="text-xs font-semibold text-fg-secondary max-sm:text-right">Credits ended</p>
        <div className="min-w-0 max-sm:col-span-2">
          <div aria-hidden="true" className="ci-nodata h-1.5 w-full rounded-full border border-edge-subtle" />
          <p className="mt-1 text-xs text-fg-muted">{card.leftLine}</p>
        </div>
      </div>
    )
  }
  // Under two days it counts hours, as the worker flag above it does.
  const hours = card.hoursLeft != null && card.hoursLeft < 48 && card.daysLeft > 0
  return (
    <div className={ROW}>
      {/* Wraps instead of cutting the key hint (an account name and the first characters of its key). */}
      <p className="min-w-0 text-sm font-medium text-fg [overflow-wrap:anywhere]" title={card.name}>
        <BrandName brand={card.provider}>{card.name}</BrandName>
      </p>
      <p className="shrink-0 text-right leading-none sm:order-last">
        <span className={`text-lg font-semibold tabular-nums ${DAYS_TONE[tone]}`} data-tone={tone}>{hours ? card.hoursLeft : card.daysLeft}</span>
        <span className="ml-1 text-2xs text-fg-muted">{hours ? 'h' : card.daysLeft === 1 ? 'day' : 'days'}</span>
      </p>
      <p className="text-xs text-fg-muted max-sm:col-span-2">
        {card.daysLeft === 0 ? (card.verb === 'expires' ? 'Credits ended' : 'Resets today') : `${card.verb === 'expires' ? 'Expires' : 'Resets'} ${card.date}`}
      </p>
      <div className="min-w-0 max-sm:col-span-2">
        <div
          role="meter"
          aria-label={card.meterLabel ?? card.usedLine}
          aria-valuemin={0}
          aria-valuemax={card.of ?? 0}
          aria-valuenow={card.used}
          className="h-1.5 w-full overflow-hidden rounded-full bg-surface-overlay"
        >
          <div className={`h-full rounded-full ${BAR_TONE[tone]}`} style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1 text-xs text-fg-secondary">
          {card.usedLine}
          {card.leftLine ? <span className="text-fg-muted"> · {card.leftLine}</span> : null}
        </p>
      </div>
    </div>
  )
}
