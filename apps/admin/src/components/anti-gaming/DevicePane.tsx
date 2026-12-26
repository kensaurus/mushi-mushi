/**
 * FILE: apps/admin/src/components/anti-gaming/DevicePane.tsx
 * PURPOSE: One device that sends reports: its sign, why it was flagged, what a person can decide about it,
 *          and what it is known by. Read beside the list on a wide window, under its row on a narrow one.
 */

import type { ReactNode } from 'react'
import { isTrustedDevice, offersThisIsMe } from '../../lib/antiGamingTrust'
import { consoleDate } from '../../lib/format'
import { shortReporterKey } from '../../lib/reporterKey'
import { IconFlag, IconFlagOff } from '../icons'
import { BugFactsBeside, Fact } from '../reports/BugFacts'
import { StatusGlyph, TONE_INK, type SignalTone } from '../signal/StatusGlyph'
import { Btn } from '../ui'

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

function deviceState(d: ReporterDevice): { tone: SignalTone; word: string } {
  if (d.cross_account_flagged) return { tone: 'danger', word: 'Cross-account' }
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
  return (isFlagged(d) && d.flag_reason?.trim()) || `Device ${d.device_fingerprint.slice(0, 12)}`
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

function Known({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-1 text-sm font-semibold text-fg">
        {title} <span className="font-normal tabular-nums text-fg-muted">{count}</span>
      </h4>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary">{children}</ul>
    </section>
  )
}

/** What the device is known by. */
export function DeviceFacts({ device: d }: { device: ReporterDevice }) {
  return (
    <BugFactsBeside
      facts={
        <>
          <Fact label="Reports">{d.report_count}</Fact>
          <Fact label="Users">{d.distinct_user_count > 0 ? d.distinct_user_count : null}</Fact>
          <Fact label="Was flagged">{isFlagged(d) ? null : d.flag_reason?.trim()}</Fact>
          <Fact label="First seen">{consoleDate(d.created_at, { time: true })}</Fact>
          <Fact label="Last activity">{consoleDate(d.updated_at, { time: true })}</Fact>
        </>
      }
    >
      <Known title="Reporter tokens" count={d.reporter_tokens.length}>
        {d.reporter_tokens.map((t) => (
          <li key={t} title={t}><code>{shortReporterKey(t, 12)}</code></li>
        ))}
      </Known>
      <Known title="IP addresses" count={d.ip_addresses.length}>
        {d.ip_addresses.map((ip) => (
          <li key={ip}><code>{ip}</code></li>
        ))}
      </Known>
      <section>
        <h4 className="mb-1 text-sm font-semibold text-fg">Fingerprint</h4>
        <p className="text-xs break-all text-fg-secondary"><code>{d.device_fingerprint}</code></p>
        {d.fingerprint_hash ? (
          <p className="mt-1 text-xs break-all text-fg-secondary">
            From the SDK: <code>{d.fingerprint_hash}</code>
          </p>
        ) : null}
      </section>
    </BugFactsBeside>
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
