/**
 * FILE: packages/server/supabase/functions/_shared/worker-key-end.ts
 * PURPOSE: The end of a local worker's key. A key made with an end date stops working at that
 *          moment and the machine then only looked offline. This says it before and after:
 *            - keyEndStage    'soon' in the last 7 days, 'ended' after the date;
 *            - replacedByNewerKey  the machine already runs on a newer key, so the old row is quiet;
 *            - readKeyEnds    the end dates of the keys the machines use.
 *          Nothing here renews a key or makes it last longer: a person makes a new one.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

const DAY_MS = 86_400_000
const KEY_END_WARN_MS = 7 * DAY_MS
const IN_CHUNK = 100

type Db = Pick<SupabaseClient, 'from'>

export interface KeyEnd {
  expiresAt: string
  createdAt: string
}

/** Null = no end date, or one that is not near. A key made for a week or less is only announced in the second half of its life. */
export function keyEndStage(key: KeyEnd | null | undefined, now: Date): 'soon' | 'ended' | null {
  const end = key ? Date.parse(key.expiresAt) : NaN
  if (!Number.isFinite(end)) return null
  const left = end - now.getTime()
  // The moment itself is already refused (auth.ts keyRowExpired).
  if (left <= 0) return 'ended'
  const life = end - Date.parse(key!.createdAt)
  return left <= (life > 0 ? Math.min(KEY_END_WARN_MS, life / 2) : KEY_END_WARN_MS) ? 'soon' : null
}

/** "3 January 2027, 09:38 UTC": flags are read in several time zones. */
export function keyEndDate(iso: string): string {
  const d = new Date(iso)
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d)
  return `${day}, ${d.toISOString().slice(11, 16)} UTC`
}

export interface MachineRow {
  id: string
  ownerUserId: string
  /** The machine's own id (work_hosts.host_id): the same for every key it ever ran on. */
  machineId: string
  lastHeartbeatAt: string
  revoked: boolean
}

/** Each key makes a row of its own for the same machine. True for a row whose machine has reported since with another key. */
export function replacedByNewerKey(row: MachineRow, all: readonly MachineRow[]): boolean {
  return all.some(
    (o) => o.id !== row.id && !o.revoked && o.ownerUserId === row.ownerUserId && o.machineId === row.machineId && Date.parse(o.lastHeartbeatAt) > Date.parse(row.lastHeartbeatAt),
  )
}

/** The end dates of these keys. No entry = no end date, revoked, or not read: none of them may read as "ended". */
export async function readKeyEnds(db: Db, keyIds: readonly string[]): Promise<Map<string, KeyEnd>> {
  const out = new Map<string, KeyEnd>()
  const ids = [...new Set(keyIds)]
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data, error } = await db.from('project_api_keys').select('id, created_at, expires_at').in('id', ids.slice(i, i + IN_CHUNK)).eq('is_active', true)
    if (error) continue
    for (const k of (data ?? []) as Array<{ id: string; created_at: string; expires_at?: string | null }>) {
      if (k.expires_at) out.set(k.id, { expiresAt: k.expires_at, createdAt: k.created_at })
    }
  }
  return out
}
