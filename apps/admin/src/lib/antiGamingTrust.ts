/**
 * FILE: apps/admin/src/lib/antiGamingTrust.ts
 * PURPOSE: "This is me" on Spam & abuse (live walk 2026-12-01). The owner's
 *          own script ("48 reporter tokens from one scripted client (node)")
 *          was flagged and lit the red dot on More pages. A device the owner
 *          marks as theirs is never flagged again (server:
 *          _shared/anti-gaming.ts deviceTrusted).
 */

export interface TrustableDevice {
  flagged_as_suspicious: boolean
  cross_account_flagged: boolean
  trusted_at?: string | null
}

/** The owner marked this device as their own client. */
export function isTrustedDevice(d: Pick<TrustableDevice, 'trusted_at'>): boolean {
  return Boolean(d.trusted_at)
}

/** Offer "This is me" on a flagged device that is not already marked as the owner's. */
export function offersThisIsMe(d: TrustableDevice): boolean {
  return !isTrustedDevice(d) && (d.flagged_as_suspicious || d.cross_account_flagged)
}

/** The confirm text: what marking a device as yours does. */
export const THIS_IS_ME_BODY =
  'Mark this client as your own (a script or test rig you run). Its reports still count, but Mushi Mushi will never flag it again, so it stops showing on Spam & abuse and in the red dot. You can undo this.'
