/**
 * FILE: apps/admin/src/lib/withheldRedemption.ts
 * PURPOSE: How a withheld Mushi Mushi Bounties redemption reads on Spam & abuse. The walk saw
 *          "@e2e-tester · $10 gift card · Requested 22 May" with Approve beside it, 203 days on,
 *          reading as a live payout waiting today (walk r9 #45). The row now says how long it
 *          has waited and, when the handle is an end-to-end test handle, that it looks like a
 *          test account's request. Presentation only: nothing here approves, denies or changes it.
 */

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * True for a handle that starts "e2e-" or "e2e_", the handle the end-to-end suite signs up with.
 * Narrow on purpose: a person picks their own handle, so a loose rule ("test", "qa") could call a
 * real person's payout a test.
 */
export function isE2eTestHandle(handle: string | null | undefined): boolean {
  return /^e2e[-_]/i.test(handle ?? '')
}

/** "waiting 203 days" from the request time; "waiting since today" under a day. Null for a bad date. */
export function withheldWaitWords(requestedAt: string, now: number = Date.now()): string | null {
  const t = Date.parse(requestedAt)
  if (!Number.isFinite(t)) return null
  const days = Math.floor((now - t) / DAY_MS)
  if (days < 1) return 'waiting since today'
  return `waiting ${days} ${days === 1 ? 'day' : 'days'}`
}
