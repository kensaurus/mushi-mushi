/**
 * FILE: apps/admin/src/components/ui/ConnectionStatus.tsx
 * PURPOSE: The one status line every connection card uses (integrations,
 *          settings keys), each state with its next step beside it.
 *
 *   working        green  "Working"           + optional detail ("verified 2h ago")
 *   attention      amber  "Needs attention"   + the specific problem + a button
 *   expiring       amber  "Expires in N days" + a renew button
 *   paused         neutral "Paused"           + a resume button (a person chose it)
 *   not_connected  neutral "Not connected"    + a connect button
 *   checking       neutral "Not checked yet"  + a test button
 *
 * Truth rule: a card never says "Working" without a verification timestamp.
 * Sentry with no inbound event says "Working" only when automatic import is
 * on, the API probe passed, and a poll has finished recently. A rejected
 * webhook, or a poll that has not run, is still "Needs attention".
 */

import { Btn } from './forms'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import type { ButtonGlyph, ButtonKind } from '../../lib/buttonKind'

export type ConnectionState = 'working' | 'attention' | 'expiring' | 'paused' | 'not_connected' | 'checking'

interface ConnectionStatusAction {
  label: string
  /** What it does (ADR 0130); its icon follows, or a more exact one with `glyph`. */
  kind: ButtonKind
  glyph?: ButtonGlyph
  onClick?: () => void
  to?: string
  /** It opens another site: the button shows the external-link icon (ADR 0130). */
  external?: boolean
}

interface ConnectionStatusProps {
  state: ConnectionState
  /** Overrides the default chip text for the state. */
  label?: string
  /** Its last good check is too old to count (○ "Not checked"), which is not the same as broken. */
  stale?: boolean
  /** One plain-English sentence: what was verified, or what is wrong. */
  detail?: string
  /** ISO timestamp; drives the "Expires in N days" text. */
  expiresAt?: string | null
  action?: ConnectionStatusAction
  className?: string
}

const DAY_MS = 24 * 60 * 60 * 1000

/** A verification older than this no longer proves the connection works. */
const CONNECTION_VERIFIED_FRESH_MS = 7 * DAY_MS
/** Start warning this many days before a credential expires (one window, console-wide). */
export const EXPIRY_WARNING_DAYS = 7

function daysUntil(iso: string | null | undefined, now: number = Date.now()): number | null {
  if (!iso) return null
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  return Math.ceil((at - now) / DAY_MS)
}

/**
 * Pure state derivation shared by every connection card.
 *
 * - not configured                 → not_connected
 * - the last check failed          → attention
 * - the credential already expired → attention
 * - expires within EXPIRY_WARNING_DAYS → expiring
 * - never verified                 → checking ("Connected · not checked yet":
 *                                    configured, so it reads connected, never unknown)
 * - verified longer ago than fresh → attention (re-test)
 * - otherwise                      → working
 */
export function connectionStateFrom(input: {
  configured: boolean
  verifiedAt?: string | null
  lastError?: string | null
  expiresAt?: string | null
  now?: number
  /** Override the freshness window, e.g. for channels only verified by a manual test. */
  staleAfterMs?: number
  /** Override the expiry warning window (default EXPIRY_WARNING_DAYS). */
  expiryWarningDays?: number
}): ConnectionState {
  const now = input.now ?? Date.now()
  if (!input.configured) return 'not_connected'
  if (input.lastError) return 'attention'
  const days = daysUntil(input.expiresAt, now)
  if (days != null && days <= 0) return 'attention'
  if (days != null && days <= (input.expiryWarningDays ?? EXPIRY_WARNING_DAYS)) return 'expiring'
  const verified = input.verifiedAt ? Date.parse(input.verifiedAt) : NaN
  if (!Number.isFinite(verified)) return 'checking'
  if (now - verified > (input.staleAfterMs ?? CONNECTION_VERIFIED_FRESH_MS)) return 'attention'
  return 'working'
}

/**
 * The console's status mark per state (2026-11-18): ✓ working, ✕ needs
 * attention, ⧗ expiring, ‖ paused, ◷ a check still to come, ○ not connected.
 */
const STATUS: Record<ConnectionState, RunStatus> = {
  working: 'passed',
  attention: 'failed',
  expiring: 'slow',
  paused: 'paused',
  not_connected: 'idle',
  checking: 'waiting',
}

function defaultLabel(state: ConnectionState, expiresAt: string | null | undefined): string {
  switch (state) {
    case 'working':
      return 'Working'
    case 'attention':
      return 'Needs attention'
    case 'expiring': {
      const d = daysUntil(expiresAt)
      return d == null ? 'Expires soon' : `Expires in ${d} day${d === 1 ? '' : 's'}`
    }
    case 'paused':
      return 'Paused'
    case 'not_connected':
      return 'Not connected'
    case 'checking':
      // Configured but never verified (connectionStateFrom), so it reads connected, the same
      // words as its Integrations tile (connectionGridModel NEVER_CHECKED_LABEL), 2026-11-18.
      return 'Connected · not checked yet'
  }
}

/**
 * "checking" with the default words is a configured connection nobody tested yet: a hollow ○,
 * never a passed ✓ (DESIGN-SYSTEM "Not checked yet. Never shown as working"; fresh-eyes
 * 2026-11-18 caught a green ✓ beside "NOT CHECKED"). With a caller's label ("Testing…") a
 * check is in flight: running.
 */
function pillStatus(state: ConnectionState, label: string | undefined, stale: boolean): RunStatus {
  if (stale && state === 'attention') return 'idle'
  if (state === 'checking') return label ? 'running' : 'idle'
  return STATUS[state]
}

export function ConnectionStatus({ state, label, stale = false, detail, expiresAt, action, className = '' }: ConnectionStatusProps) {
  const text = label ?? (stale && state === 'attention' ? 'Not checked' : defaultLabel(state, expiresAt))
  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 ${className}`} data-connection-state={state}>
      <StatusPill status={pillStatus(state, label, stale)} label={text} className="shrink-0" />
      {detail ? <span className="text-xs text-fg-secondary leading-snug min-w-0">{detail}</span> : null}
      {action ? (
        <Btn kind={action.kind} glyph={action.glyph}
          size="sm"
          variant={state === 'not_connected' ? 'primary' : 'ghost'}
          to={action.to}
          external={action.external}
          onClick={action.onClick}
          type={action.to ? undefined : 'button'}
        >
          {action.label}
        </Btn>
      ) : null}
    </div>
  )
}
