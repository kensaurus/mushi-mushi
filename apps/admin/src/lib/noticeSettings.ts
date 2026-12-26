/**
 * FILE: apps/admin/src/lib/noticeSettings.ts
 * PURPOSE: A person's notice settings (GET / PUT /v1/push/settings, ADR 0159). The time zone of the first
 *          device makes them: quiet hours need it, and only a browser knows it.
 */

import { getWorkingPushSubscription } from './pwa'
import { apiFetch, apiFetchMutate } from './supabase'

export interface NoticeSettings {
  serious: boolean
  ready: boolean
  stuck: boolean
  critical_at_night: boolean
  time_zone: string
  quiet_from: number
  quiet_to: number
}

export interface NoticeSettingsFailure {
  ok: false
  message: string
  /** The server doesn't know this browser's zone: the person picks one. */
  pickZone: boolean
}
export type NoticeSettingsResult = { ok: true; settings: NoticeSettings | null } | NoticeSettingsFailure

const PATH = '/v1/push/settings'
type Answer = { settings: NoticeSettings | null }

export function deviceTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat('en-GB').resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

/** Every zone this browser knows, with the ones in use even when it doesn't list them. */
export function timeZones(...inUse: Array<string | null>): string[] {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return [...new Set([...inUse.filter((z): z is string => Boolean(z)), ...known])].sort()
}

export async function saveNoticeSettings(change: Partial<NoticeSettings>): Promise<{ ok: true; settings: NoticeSettings } | NoticeSettingsFailure> {
  const res = await apiFetchMutate<Answer>(PATH, { method: 'PUT', scope: 'none', body: JSON.stringify(change) })
  if (res.ok && res.data?.settings) return { ok: true, settings: res.data.settings }
  return { ok: false, message: res.error?.message ?? 'Your notice settings could not be saved.', pickZone: res.error?.code === 'UNKNOWN_TIME_ZONE' }
}

/** Null: this person has none yet. */
export async function readNoticeSettings(): Promise<NoticeSettingsResult> {
  const res = await apiFetch<Answer>(PATH, { scope: 'none', cache: 'no-store' })
  if (!res.ok) return { ok: false, message: res.error?.message ?? 'Your notice settings could not be read.', pickZone: false }
  return { ok: true, settings: res.data?.settings ?? null }
}

/** A finished fix reaches this device as a notice: it is signed up, and the person left that one on. */
export async function fixNoticesComeHere(): Promise<boolean> {
  if (!(await getWorkingPushSubscription())) return false
  const read = await readNoticeSettings()
  return read.ok && read.settings?.ready === true
}

/** The settings, made now when this device gets notices and there are none. Null: no device yet. */
export async function ensureNoticeSettings(): Promise<NoticeSettingsResult> {
  const read = await readNoticeSettings()
  if (!read.ok || read.settings) return read
  if (!(await getWorkingPushSubscription())) return { ok: true, settings: null }
  return saveNoticeSettings({ time_zone: deviceTimeZone() ?? 'UTC' })
}
