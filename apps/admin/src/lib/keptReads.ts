/**
 * FILE: apps/admin/src/lib/keptReads.ts
 * PURPOSE: The last answers of the reads that Home, Bugs and a bug need, kept on the phone by the
 *          installed app (onDevice.ts). apiFetch (supabase.ts) writes each good answer here and reads
 *          one back only when the server cannot be reached; it then says from when it is (`keptAt`).
 *          A kept answer is only ever shown. Whatever changes something goes to the server or fails.
 *
 *          Keyed by the person and apiFetch's own key (team, app, path). Few and not old: see GROUPS
 *          and KEPT_MS.
 */
import { KEPT_CACHE, keepsOnDevice, putOnDevice } from './onDevice'

/** Older than this it helps nobody, and it is removed when it is met. */
const KEPT_MS = 7 * 24 * 60 * 60_000
const AT = 'X-Mushi-Kept-At'

/** What is kept, first match wins, and how many answers of each. */
const GROUPS: ReadonlyArray<{ name: string; max: number; path: RegExp }> = [
  { name: 'bug', max: 30, path: /^\/v1\/admin\/reports\/[0-9a-f-]{36}$/ },
  // Home counts by asking for one row; those must not push out the lists.
  { name: 'count', max: 20, path: /^\/v1\/admin\/reports\?(.*&)?limit=1(&|$)/ },
  { name: 'list', max: 12, path: /^\/v1\/admin\/reports\?/ },
  {
    name: 'frame',
    max: 40,
    path: /^\/v1\/(org|admin\/(projects\/[0-9a-f-]{36}\/home|setup|projects|entitlements|billing|privacy-status|needs-you|reports\/stats|workspace\/[a-z-]+))(\?|$)/,
  },
]

function groupOf(path: string): (typeof GROUPS)[number] | null {
  return GROUPS.find((g) => g.path.test(path)) ?? null
}

export function isKeptPath(path: string): boolean {
  return groupOf(path) !== null
}

function folder(userId: string, group: string): string {
  return `/__mushi_kept/${userId}/${group}/`
}

export async function keepRead(userId: string, key: string, path: string, data: unknown): Promise<void> {
  const group = groupOf(path)
  if (!group || !keepsOnDevice()) return
  try {
    const url = folder(userId, group.name) + encodeURIComponent(key)
    const answer = new Response(JSON.stringify(data), { headers: { [AT]: String(Date.now()) } })
    if (!(await putOnDevice(KEPT_CACHE, url, answer))) return
    // Oldest first: a put on a known key moves it to the end.
    const cache = await window.caches.open(KEPT_CACHE)
    const own = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith(folder(userId, group.name)))
    await Promise.all(own.slice(0, Math.max(0, own.length - group.max)).map((r) => cache.delete(r)))
  } catch {
    // No room, or storage is off: this answer is simply not kept.
  }
}

export async function readKept<T>(userId: string, key: string, path: string, now: number = Date.now()): Promise<{ data: T; at: number } | null> {
  const group = groupOf(path)
  if (!group || !keepsOnDevice()) return null
  try {
    if (!(await window.caches.has(KEPT_CACHE))) return null
    const cache = await window.caches.open(KEPT_CACHE)
    const url = folder(userId, group.name) + encodeURIComponent(key)
    const hit = await cache.match(url)
    if (!hit) return null
    const at = Number(hit.headers.get(AT))
    if (!(at > 0) || now - at > KEPT_MS) {
      await cache.delete(url)
      return null
    }
    return { data: (await hit.json()) as T, at }
  } catch {
    return null
  }
}
