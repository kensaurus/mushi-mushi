/**
 * FILE: apps/admin/src/components/settings/KeyCells.tsx
 * PURPOSE: The cells of the AI keys table (ADR 0147): the state as a shape and a word with one line
 *          under it, what was used in 30 days, and the facts a key's "Details" opens. The words come
 *          from keyRowFacts.ts; what a key may do is ByokPanel's.
 */

import type { ReactNode } from 'react'
import { StatusGlyph, TONE_INK } from '../signal/StatusGlyph'
import { TargetMeter } from '../ui'
import { consoleDate } from '../../lib/format'
import { creditsLine, spendLine, type ProviderCredits, type ProviderSpend } from './byokCredits'
import type { PoolKey } from './byokPool'
import { CursorMeter } from './CursorUsageLine'
import { keyState, type KeyNote } from './keyRowFacts'
import type { KeyStatusView } from './keyStatus'

const NOTE = 'block text-2xs font-normal'

export function StateCell({ view, note, onOpen }: { view: KeyStatusView; note: KeyNote | null; onOpen?: (what: 'details' | 'spend') => void }) {
  const { tone, word } = keyState(view)
  const ink = note?.tone === 'warn' ? 'text-warn' : 'text-fg-faint'
  return (
    <div title={view.detail} data-testid="byok-key-state">
      <span className={`inline-flex items-center gap-1.5 font-medium ${TONE_INK[tone]}`}>
        <StatusGlyph tone={tone} />
        {word}
      </span>
      {note?.opens && onOpen ? (
        <button
          type="button"
          className={`${NOTE} ${ink} text-left underline decoration-dotted underline-offset-2 hover:decoration-solid max-sm:py-2 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none`}
          onClick={() => onOpen(note.opens!)}
        >
          {note.text}
        </button>
      ) : note ? (
        <span className={`${NOTE} ${ink}`}>{note.text}</span>
      ) : null}
    </div>
  )
}

const count = new Intl.NumberFormat('en-US')

/**
 * What this app spent through the service in 30 days. The server counts per service, not per key, so
 * only the first key of a service carries the number.
 */
function SpendFigure({ spend }: { spend: ProviderSpend | undefined }) {
  const calls = spend?.calls ?? 0
  return (
    <div title={spendLine(spend)}>
      <span className="font-semibold text-fg tabular-nums">${(spend?.costUsd ?? 0).toFixed(2)}</span>{' '}
      <span className="text-2xs text-fg-faint tabular-nums">
        {calls === 0 ? 'no calls' : `${count.format(calls)} ${calls === 1 ? 'call' : 'calls'}`}
        {spend?.unpricedCalls ? `, ${count.format(spend.unpricedCalls)} not priced yet` : ''}
      </span>
    </div>
  )
}

/** What a key has left, where its service says: a meter with a limit, a line without one. */
function BalanceFigure({ credits }: { credits: ProviderCredits }) {
  const line = creditsLine(credits)
  if (credits.kind === 'credits' && credits.remaining !== null && credits.limit !== null && credits.limit > 0) {
    const used = Math.min(1, Math.max(0, 1 - credits.remaining / credits.limit))
    const resets = consoleDate(credits.periodEnd, { timeZone: 'UTC' })
    return (
      <div title={line.text} className="space-y-1">
        <TargetMeter value={used} barClass={line.tone === 'low' ? 'bg-st-failed' : used >= 0.8 ? 'bg-st-slow' : 'bg-part-teal-2'} label={line.text} />
        <p className="text-2xs text-fg-secondary tabular-nums">
          {Math.round(used * 100)}% used{resets ? `, resets ${resets}` : ''}
        </p>
      </div>
    )
  }
  return <p className={`text-2xs ${line.tone === 'low' ? 'text-warn' : line.tone === 'error' ? 'text-danger' : 'text-fg-faint'}`}>{line.text}</p>
}

interface UsedCellProps {
  /** Null on the row of a service with no key. */
  keyRow: PoolKey | null
  /** The service reports calls for this app (Anthropic, OpenAI, OpenRouter). */
  counted: boolean
  /** The 30-day read: undefined while it loads, null when it failed. */
  spend: ProviderSpend[] | null | undefined
  provider: string
  /** The first key of its service, which carries the service's number. */
  first: boolean
  credits?: ProviderCredits
  /** Say a missing balance here for screen readers; off when the key's details say it on screen. */
  sayMissingBalance: boolean
  now: number
}

export function UsedCell({ keyRow, counted, spend, provider, first, credits, sayMissingBalance, now }: UsedCellProps) {
  if (provider === 'cursor' && keyRow) return <CursorMeter keyRow={keyRow} now={now} />
  const balance = credits && credits.kind !== 'unavailable' && !(credits.kind === 'credits' && credits.remaining === null) ? <BalanceFigure credits={credits} /> : null
  const missing = credits?.kind === 'unavailable' && sayMissingBalance ? <span className="sr-only">{credits.reason}</span> : null
  if (!counted) {
    return (
      <>
        {balance ?? (
          <span data-nothing="" className="text-fg-faint" title="Mushi Mushi does not count this service's calls.">
            —
          </span>
        )}
        {missing}
      </>
    )
  }
  return (
    <>
      {!first ? (
        <span className="text-2xs text-fg-faint">Counted above</span>
      ) : spend === undefined ? (
        <span data-nothing="" className="text-fg-faint">—</span>
      ) : spend === null ? (
        <span className="text-2xs text-fg-faint">Could not be read</span>
      ) : (
        <SpendFigure spend={spend.find((s) => s.provider === provider)} />
      )}
      {balance}
      {missing}
    </>
  )
}

/** A key's details: one fact per line, the name of the fact on the left. Empty facts are left out. */
export function KeyFacts({ facts }: { facts: ReadonlyArray<readonly [label: string, value: ReactNode] | null> }) {
  return (
    <dl className="space-y-1 text-sm">
      {facts
        .filter((f): f is readonly [string, ReactNode] => f !== null && f[1] != null && f[1] !== '')
        .map(([label, value]) => (
          <div key={label} className="sm:flex sm:gap-4">
            <dt className="w-28 shrink-0 text-2xs leading-5 text-fg-faint">{label}</dt>
            <dd className="max-w-reading min-w-0 break-words text-fg-secondary">{value}</dd>
          </div>
        ))}
    </dl>
  )
}
