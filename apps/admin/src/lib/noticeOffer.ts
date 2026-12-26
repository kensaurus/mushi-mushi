/**
 * FILE: apps/admin/src/lib/noticeOffer.ts
 * PURPOSE: Whether Home offers notices on this device, and which step is missing (ADR 0159,
 *          docs/execplans/console-on-the-phone.md item 5):
 *
 *            device    this device can get notices and doesn't yet
 *            settings  the device signed up before notices followed the bug, so it hears of no bug
 *            install   an iPhone or iPad in the browser: the Home Screen comes first
 *
 *          Nothing is offered when this server sends none, or the browser was told to block them.
 */

import { readNoticeSettings } from './noticeSettings'
import { detectPushSupportInBrowser, getWorkingPushSubscription, serverSendsNotices } from './pwa'

export type NoticeOffer = 'device' | 'settings' | 'install'

/** `newDevice`: also offer it to a device that never signed up. */
export async function readNoticeOffer(newDevice: boolean): Promise<NoticeOffer | null> {
  const support = detectPushSupportInBrowser()
  if (!support.supported) {
    return newDevice && support.reason === 'ios_not_standalone' && (await serverSendsNotices()) ? 'install' : null
  }
  if (await getWorkingPushSubscription()) {
    const res = await readNoticeSettings()
    return res.ok && res.settings === null ? 'settings' : null
  }
  return newDevice && Notification.permission !== 'denied' && (await serverSendsNotices()) ? 'device' : null
}

const closedKey = (userId: string) => `mushi:notice-offer-closed:${userId}`

/** Closed once on this device, it stays closed. Blocked storage: the line shows again. */
export function noticeOfferClosed(userId: string): boolean {
  try {
    return globalThis.localStorage?.getItem(closedKey(userId)) != null
  } catch {
    return false
  }
}

export function closeNoticeOffer(userId: string): void {
  try {
    globalThis.localStorage?.setItem(closedKey(userId), '1')
  } catch {
    // Nothing to remember it with.
  }
}
