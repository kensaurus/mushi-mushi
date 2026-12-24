/**
 * FILE: packages/server/supabase/functions/_shared/provider-key-end.ts
 * PURPOSE: The saved provider keys Home's Needs you warns about: from 7 days before the end date
 *          a person typed for the key (byok_keys.expires_at) and after it, by the same rule as a
 *          worker's key (worker-key-end.ts). Nothing here renews a key.
 *
 *          A key pasted into six apps is six rows with six secrets. Provider and last characters
 *          tell that they are one key, as the AI keys page does, so it is one entry that names
 *          the apps. Only apps the reader can open are read or named.
 *
 *          No entry for a key that is turned off, or while another key of the same provider works
 *          and does not end as well: nothing stops then.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isRuntimeEligible, type ByokKeyHealthInput } from './byok-key-health.ts'
import { canManageSharedKeys, keyOwnerFilter } from './byok-scope.ts'
import { log as rootLog } from './logger.ts'
import { providerName } from './provider-name.ts'
import { keyEndStage } from './worker-key-end.ts'

const log = rootLog.child('provider-key-end')

const COLUMNS = 'id, project_id, provider_slug, key_hint, status, test_status, cooldown_until, created_at, expires_at'
/** Ids per read: keeps the request URL short however many apps the reader has. */
const ID_CHUNK = 200

type Db = Pick<SupabaseClient, 'from'>

interface KeyRow extends ByokKeyHealthInput {
  id: string
  project_id: string | null
  created_at: string
}

export interface EndingProviderKey {
  /** The byok_keys row that ends first. */
  id: string
  provider: string
  /** The apps that hold this key as their own, by name; empty for a shared key. */
  apps: string[]
  /** Saved for the whole workspace, or for all apps of the reader. */
  shared: boolean
  endsAt: string
  ended: boolean
}

function stageOf(k: KeyRow, now: Date): 'soon' | 'ended' | null {
  if (k.status === 'disabled' || !k.expires_at) return null
  return keyEndStage({ expiresAt: k.expires_at, createdAt: k.created_at }, now)
}

/** Two copies of one key. Without a hint nothing says so. */
const sameKey = (a: KeyRow, b: KeyRow) => a.id === b.id || (a.key_hint != null && a.key_hint === b.key_hint && a.provider_slug === b.provider_slug)

/** Ending keys this app uses, the earliest first. Owners and admins only: they can replace a key. Throws when the keys cannot be read. */
export async function readEndingProviderKeys(
  db: Db,
  project: { id: string; name: string; organization_id: string | null },
  reader: { id: string; role: string | null },
  now: Date,
  /** Every app the reader can open; asked only when a key of this app ends. */
  reachableApps: () => Promise<string[]>,
): Promise<EndingProviderKey[]> {
  if (!canManageSharedKeys(reader.role)) return []
  // A key an owner saved for all their apps serves this one; only that person can replace it.
  const universalUserIds = reader.role === 'owner' && project.organization_id ? [reader.id] : []
  const { data, error } = await db
    .from('byok_keys')
    .select(COLUMNS)
    .or(keyOwnerFilter({ projectId: project.id, organizationId: project.organization_id, universalUserIds }))
    .limit(500)
  if (error) throw new Error(`byok_keys: ${error.message}`)
  const keys = (data ?? []) as unknown as KeyRow[]
  const carriesOn = (k: KeyRow) => isRuntimeEligible(k, now.getTime()) && stageOf(k, now) === null
  const ending = keys
    .filter((k) => stageOf(k, now) && !keys.some((o) => !sameKey(o, k) && o.provider_slug === k.provider_slug && carriesOn(o)))
    .sort((a, b) => Date.parse(a.expires_at!) - Date.parse(b.expires_at!))
  if (ending.length === 0) return []

  const copies = await copiesInOtherApps(db, project.id, ending, now, reachableApps)
  const out: EndingProviderKey[] = []
  const done: KeyRow[] = []
  for (const k of ending) {
    if (done.some((d) => sameKey(d, k))) continue
    done.push(k)
    const own = ending.some((o) => o.project_id && sameKey(o, k))
    const others = own ? copies.filter((c) => sameKey(c.key, k)) : []
    const first = others.reduce((a, c) => (c.key.expires_at && Date.parse(c.key.expires_at) < Date.parse(a.expires_at!) ? c.key : a), k)
    out.push({
      id: k.id,
      provider: providerName(k.provider_slug),
      apps: own ? [...new Set([project.name, ...others.map((c) => c.app)])].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })) : [],
      shared: !own,
      endsAt: first.expires_at!,
      ended: stageOf(first, now) === 'ended',
    })
  }
  return out
}

/**
 * The same keys in the reader's other apps, with each app's name. A copy saved without a date is the
 * same key and ends too; one with a later date is left out. A failed read keeps the row, without them.
 */
async function copiesInOtherApps(db: Db, projectId: string, ending: readonly KeyRow[], now: Date, reachableApps: () => Promise<string[]>): Promise<Array<{ key: KeyRow; app: string }>> {
  const hints = [...new Set(ending.filter((k) => k.project_id && k.key_hint).map((k) => k.key_hint!))]
  if (hints.length === 0) return []
  try {
    const ids = (await reachableApps()).filter((id) => id !== projectId)
    const found: KeyRow[] = []
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const { data, error } = await db.from('byok_keys').select(COLUMNS).in('project_id', ids.slice(i, i + ID_CHUNK)).in('key_hint', hints).limit(500)
      if (error) throw new Error(`byok_keys: ${error.message}`)
      found.push(...((data ?? []) as unknown as KeyRow[]).filter((k) => k.status !== 'disabled' && (!k.expires_at || stageOf(k, now)) && ending.some((e) => sameKey(e, k))))
    }
    if (found.length === 0) return []
    const { data, error } = await db.from('projects').select('id, name').in('id', [...new Set(found.map((k) => k.project_id!))])
    if (error) throw new Error(`projects: ${error.message}`)
    const names = new Map(((data ?? []) as Array<{ id: string; name: string }>).map((p) => [p.id, p.name]))
    return found.flatMap((key) => (names.has(key.project_id!) ? [{ key, app: names.get(key.project_id!)! }] : []))
  } catch (err) {
    log.warn('copies of an ending key not read', { projectId, err: String(err instanceof Error ? err.message : err) })
    return []
  }
}
