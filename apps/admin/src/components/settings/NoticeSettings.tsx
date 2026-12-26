/**
 * FILE: apps/admin/src/components/settings/NoticeSettings.tsx
 * PURPOSE: Which notices a person gets on their devices, and when (ADR 0159). The switches count for every
 *          device this person signed up, so they show on each of them. Each change is saved at once.
 *          Before the first device there is nothing to choose, and only the device's own row shows.
 */

import { useCallback, useEffect, useState } from 'react'
import { ensureNoticeSettings, saveNoticeSettings, deviceTimeZone, timeZones, type NoticeSettings as Settings, type NoticeSettingsFailure } from '../../lib/noticeSettings'
import { PUSH_SENDS } from '../../lib/pwa'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'
import { useToast } from '../../lib/toast'
import { Btn, ResultChip, SelectField, Toggle } from '../ui'
import { PushNotifyCard } from '../voice/PushNotifyCard'
import { SettingsList, SettingsRow } from './SettingsRow'
import { StopNoticesEverywhere } from './StopNoticesEverywhere'

const HOURS = Array.from({ length: 24 }, (_, h) => h)
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`

const KINDS = [
  { key: 'serious', title: 'A serious bug', purpose: 'Somebody reported a critical or high bug, and the diagnosis is there.' },
  { key: 'ready', title: 'A fix is ready', purpose: 'A pull request waits for your review.' },
  { key: 'stuck', title: 'A fix is stuck', purpose: 'It failed, or it needs a decision from you.' },
] as const

export function NoticeSettings() {
  const toast = useToast()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [problem, setProblem] = useState<NoticeSettingsFailure | null>(null)
  const [saving, setSaving] = useState(false)
  /** A new number makes a row read its devices again. */
  const [changes, setChanges] = useState(0)
  const [stops, setStops] = useState(0)

  const load = useCallback(async () => {
    const res = await ensureNoticeSettings()
    setSettings(res.ok ? res.settings : null)
    setProblem(res.ok ? null : res)
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  async function change(part: Partial<Settings>) {
    const before = settings
    if (before) setSettings({ ...before, ...part })
    setSaving(true)
    const res = await saveNoticeSettings(part)
    setSaving(false)
    if (res.ok) {
      setSettings(res.settings)
      setProblem(null)
    } else {
      setSettings(before)
      toast.error('Not saved', res.message)
    }
  }

  const here = deviceTimeZone()
  const quiet = settings !== null && settings.quiet_from !== settings.quiet_to
  const hour = (label: string, value: number, key: 'quiet_from' | 'quiet_to') => (
    <SelectField aria-label={label} className="w-28" value={String(value)} disabled={saving} onChange={(e) => void change({ [key]: Number(e.target.value) })}>
      {HOURS.map((h) => (
        <option key={h} value={h}>
          {hh(h)}
        </option>
      ))}
    </SelectField>
  )

  const zone = (value: string) => (
    <SelectField aria-label="Your time zone" className="w-56" value={value} disabled={saving} onChange={(e) => void change({ time_zone: e.target.value })}>
      {value ? null : <option value="">Choose one</option>}
      {timeZones(value || null, value ? here : null).map((tz) => (
        <option key={tz}>{tz}</option>
      ))}
    </SelectField>
  )

  return (
    <SettingsList title="Notices on your devices" id={SETTINGS_SECTION_IDS.notices}>
      <SettingsRow title="This device" purpose={PUSH_SENDS} action={<PushNotifyCard key={stops} compact onChanged={() => { void load(); setChanges((n) => n + 1) }} />} />
      <StopNoticesEverywhere key={`all-${changes}`} onStopped={() => { setStops((n) => n + 1); setChanges((n) => n + 1) }} />
      {problem ? (
        <SettingsRow
          title="Your notices"
          status={<ResultChip tone="error">{problem.message}</ResultChip>}
          action={
            problem.pickZone ? (
              zone('')
            ) : (
              <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => void load()}>
                Try again
              </Btn>
            )
          }
        />
      ) : null}
      {settings ? (
        <>
          {KINDS.map((k) => (
            <SettingsRow
              key={k.key}
              title={k.title}
              purpose={k.purpose}
              action={<Toggle ariaLabel={k.title} checked={settings[k.key]} disabled={saving} onChange={(on) => void change({ [k.key]: on })} />}
            />
          ))}
          <SettingsRow
            title="Quiet hours"
            purpose={quiet ? 'What comes in between is told once they end, in one notice.' : 'Off: both hours are the same.'}
            action={
              <>
                {hour('Quiet from', settings.quiet_from, 'quiet_from')}
                <span className="text-sm text-fg-secondary">until</span>
                {hour('Quiet until', settings.quiet_to, 'quiet_to')}
              </>
            }
          />
          {quiet ? (
            <SettingsRow
              title="Critical bugs in quiet hours"
              purpose="A critical bug may wake you."
              action={<Toggle ariaLabel="Critical bugs in quiet hours" checked={settings.critical_at_night} disabled={saving} onChange={(on) => void change({ critical_at_night: on })} />}
            />
          ) : null}
          <SettingsRow
            title="Your time zone"
            purpose={here && here !== settings.time_zone ? `This device is in ${here}.` : 'Quiet hours follow it.'}
            action={zone(settings.time_zone)}
          />
        </>
      ) : null}
    </SettingsList>
  )
}
