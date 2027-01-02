/**
 * FILE: apps/admin/src/components/anti-gaming/DevicePane.tsx
 * PURPOSE: One device that sends reports: its sign, why it was flagged, what a person can decide about it,
 *          and what it is known by. Read beside the list on a wide window, under its row on a narrow one.
 */

import type { ReactNode } from 'react'
import { isTrustedDevice, offersThisIsMe } from '../../lib/antiGamingTrust'
import { consoleDate } from '../../lib/format'
import { flagReasonLine } from '../../lib/flagReason'
import { shortReporterKey } from '../../lib/reporterKey'
import { IconFlag, IconFlagOff } from '../icons'
import { StatusGlyph, TONE_INK, type SignalTone } from '../signal/StatusGlyph'
import { Btn } from '../ui'
import { Details } from '../ui/Details'

export interface ReporterDevice {
  id: string
  project_id: string
  device_fingerprint: string
  fingerprint_hash: string | null
  reporter_tokens: string[]
  ip_addresses: string[]
  report_count: number
  distinct_user_count: number
  flagged_as_suspicious: boolean
  cross_account_flagged: boolean
  flag_reason: string | null
  /** Set when someone pressed "This is me": this client is the owner's own. */
  trusted_at?: string | null
  updated_at: string
  created_at: string
}

/** The server's cross-account flag (CROSS_ACCOUNT_THRESHOLD). A device with 4 accounts is under Flagged, so the number is in the name. */
export const MANY_ACCOUNTS = '5 or more accounts'

function deviceState(d: ReporterDevice): { tone: SignalTone; word: string } {
  if (d.cross_account_flagged) return { tone: 'danger', word: MANY_ACCOUNTS }
  if (d.flagged_as_suspicious) return { tone: 'danger', word: 'Flagged' }
  if (isTrustedDevice(d)) return { tone: 'ok', word: 'Yours' }
  return { tone: 'off', word: 'Tracked' }
}

export function DeviceSign({ device }: { device: ReporterDevice }) {
  const { tone, word } = deviceState(device)
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm font-medium ${TONE_INK[tone]}`}>
      <StatusGlyph tone={tone} /> {word}
    </span>
  )
}

const isFlagged = (d: ReporterDevice) => d.flagged_as_suspicious || d.cross_account_flagged

/** What a row and the pane call it: why it was flagged, or the start of its fingerprint. */
export function deviceTitle(d: ReporterDevice): string {
  return (isFlagged(d) && flagReasonLine(d.flag_reason)) || `Device ${d.device_fingerprint.slice(0, 12)}`
}

export interface DeviceDecisions {
  /** False for a viewer: the page says once who can decide. */
  mayDecide: boolean
  busy: boolean
  onFlag: () => void
  onUnflag: () => void
  onThisIsMe: () => void
  onUntrust: () => void
}

export function DeviceActions({ device: d, mayDecide, busy, onFlag, onUnflag, onThisIsMe, onUntrust }: { device: ReporterDevice } & DeviceDecisions) {
  if (!mayDecide) return null
  return (
    <>
      {offersThisIsMe(d) ? (
        <Btn kind="save" variant="ghost" size="sm" onClick={onThisIsMe} disabled={busy}>
          This is me
        </Btn>
      ) : null}
      {isTrustedDevice(d) ? (
        <Btn kind="save" variant="ghost" size="sm" onClick={onUntrust} disabled={busy} loading={busy}>
          Not mine
        </Btn>
      ) : null}
      {d.flagged_as_suspicious ? (
        <Btn kind="save" variant="ghost" size="sm" onClick={onUnflag} disabled={busy} loading={busy} aria-label="Unflag device" leadingIcon={<IconFlagOff size={14} />}>
          Unflag
        </Btn>
      ) : (
        <Btn kind="destructive" glyph="stop" variant="ghost" size="sm" onClick={onFlag} disabled={busy} loading={busy} aria-label="Flag as suspicious" leadingIcon={<IconFlag size={14} />}>
          Flag
        </Btn>
      )}
    </>
  )
}

/** What it did, as figures; when, and from where; and the ids it is known by, one press away. */
export function DeviceFacts({ device: d }: { device: ReporterDevice }) {
  const was = isFlagged(d) ? null : flagReasonLine(d.flag_reason)
  const facts: Array<[string, ReactNode]> = [
    ['Last report', consoleDate(d.updated_at, { time: true })],
    ['First seen', consoleDate(d.created_at, { time: true })],
    ...(d.ip_addresses.length > 0 ? [[d.ip_addresses.length === 1 ? 'IP address' : 'IP addresses', <code key="ip">{d.ip_addresses.join(', ')}</code>] as [string, ReactNode]] : []),
    ...(was ? [['Was flagged', was] as [string, ReactNode]] : []),
  ]
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="device-facts">
      <p className="figure-row">
        <span><span className="ground-figure">{d.report_count.toLocaleString('en-US')}</span> {d.report_count === 1 ? 'report' : 'reports'}</span>
        <span><span className="ground-figure">{d.reporter_tokens.length.toLocaleString('en-US')}</span> {d.reporter_tokens.length === 1 ? 'reporter token' : 'reporter tokens'}</span>
        {d.distinct_user_count > 0 ? <span><span className="ground-figure">{d.distinct_user_count.toLocaleString('en-US')}</span> {d.distinct_user_count === 1 ? 'user' : 'users'}</span> : null}
      </p>
      <dl className="fact-list">
        {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <Details summary="Tokens and fingerprint" testId="device-ids">
        <ul aria-label="Reporter tokens" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary">
          {d.reporter_tokens.map((t) => <li key={t} title={t}><code>{shortReporterKey(t, 12)}</code></li>)}
        </ul>
        <p className="mt-2 text-xs break-all text-fg-secondary">Fingerprint: <code>{d.device_fingerprint}</code></p>
        {d.fingerprint_hash ? <p className="mt-1 text-xs break-all text-fg-secondary">From the SDK: <code>{d.fingerprint_hash}</code></p> : null}
      </Details>
    </div>
  )
}

export function DevicePane({ device, gone, ...decisions }: { device: ReporterDevice; gone: boolean } & DeviceDecisions) {
  return (
    <div className="@container flex min-w-0 flex-col gap-3" data-testid="device-pane" data-device={device.id}>
      <div className="flex min-w-0 flex-col gap-1">
        {gone ? null : <DeviceSign device={device} />}
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{deviceTitle(device)}</h3>
      </div>
      {gone ? (
        <p role="status" className="text-sm text-fg-secondary" data-testid="device-pane-gone">
          This device is no longer on the list. Show all devices to see where it stands now.
        </p>
      ) : decisions.mayDecide ? (
        <div className="flex flex-wrap items-center gap-2">
          <DeviceActions device={device} {...decisions} />
        </div>
      ) : null}
      <DeviceFacts device={device} />
    </div>
  )
}
