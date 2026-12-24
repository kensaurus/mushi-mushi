/**
 * FILE: packages/server/supabase/functions/_shared/worker-key-end.ts
 * PURPOSE: The end of a local worker's key. A key made with an end date stops working at that
 *          moment and the machine then only looked offline. This says it before and after:
 *            - keyEndStage    'soon' in the last 7 days, 'ended' after the date;
 *            - replacedByNewerKey  the machine already runs on a newer key, so the old row is quiet;
 *            - readKeyEnds    the end dates of the keys the machines use;
 *            - noticeEndingKeys    one Ops alert per key (ops-sweep.ts, hourly).
 *          Nothing here renews a key or makes it last longer: a person makes a new one.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

const DAY_MS = 86_400_000
export const KEY_END_WARN_MS = 7 * DAY_MS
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

/** "3 January 2027, 09:38 UTC": flags and alerts are read in several time zones. */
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

export interface KeyEndAlert {
  category: 'alerts'
  severity: 'warn'
  kind: 'worker.key_ending'
  title: string
  body: string
  url: string | null
  threadKey: string
  dedupeKey: string
  source: 'mushi'
}

/**
 * One alert per key a machine runs on, 7 days before its end. `emit` answers 'skipped' when the
 * app's workspace has no Ops channel; the key's next app is then asked, always in the same order,
 * so the dedupe key (stored per app) holds.
 */
export async function noticeEndingKeys(db: Db, now: Date, consoleBase: string | null, emit: (projectId: string, alert: KeyEndAlert) => Promise<string>): Promise<number> {
  const { data, error } = await db
    .from('project_api_keys')
    .select('id, owner_user_id, scopes, created_at, expires_at, allowed_project_ids')
    .eq('is_active', true)
    // Ended up to a week ago still counts: the alert of a key that nobody was told about.
    .gte('expires_at', new Date(now.getTime() - KEY_END_WARN_MS).toISOString())
    .lte('expires_at', new Date(now.getTime() + KEY_END_WARN_MS).toISOString())
    .limit(500)
  if (error) return 0
  const keys = ((data ?? []) as Array<{ id: string; owner_user_id: string | null; scopes: string[] | null; created_at: string; expires_at: string; allowed_project_ids: string[] | null }>)
    .map((k) => ({ ...k, stage: keyEndStage({ expiresAt: k.expires_at, createdAt: k.created_at }, now) }))
    .filter((k) => k.stage && k.owner_user_id && (k.scopes ?? []).includes('worker:run'))
  if (keys.length === 0) return 0
  const hosts = await db
    .from('work_hosts')
    .select('id, owner_user_id, api_key_id, host_id, hostname, last_heartbeat_at')
    .in('owner_user_id', [...new Set(keys.map((k) => k.owner_user_id))])
    .is('revoked_at', null)
    .limit(1000)
  if (hosts.error) return 0
  const machines = ((hosts.data ?? []) as Array<{ id: string; owner_user_id: string; api_key_id: string; host_id: string; hostname: string; last_heartbeat_at: string }>)
    .map((h) => ({ id: h.id, ownerUserId: h.owner_user_id, machineId: h.host_id, lastHeartbeatAt: h.last_heartbeat_at, revoked: false, keyId: h.api_key_id, hostname: h.hostname }))
  let sent = 0
  for (const k of keys) {
    const names = [...new Set(machines.filter((m) => m.keyId === k.id && !replacedByNewerKey(m, machines)).map((m) => m.hostname))].sort()
    if (names.length === 0) continue
    const who = names.join(', ')
    const alert: KeyEndAlert = {
      category: 'alerts',
      severity: 'warn',
      kind: 'worker.key_ending',
      title: k.stage === 'ended' ? `Worker key of ${who} ended on ${keyEndDate(k.expires_at)}` : `Worker key of ${who} ends on ${keyEndDate(k.expires_at)}`,
      body: `${k.stage === 'ended' ? 'The machine takes no reports.' : 'After that, the machine takes no reports.'} Make a new key on the Workers tab and put it on the machine; the tab shows the commands.`,
      url: consoleBase ? `${consoleBase}/pipeline?tab=workers` : null,
      threadKey: `worker-key:${k.id}`,
      dedupeKey: `worker-key-end:${k.id}`,
      source: 'mushi',
    }
    for (const projectId of [...(k.allowed_project_ids ?? [])].sort()) {
      const status = await emit(projectId, alert)
      if (status === 'skipped') continue
      if (status === 'created') sent++
      break
    }
  }
  return sent
}
