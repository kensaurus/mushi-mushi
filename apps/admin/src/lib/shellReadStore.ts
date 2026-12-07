/**
 * FILE: apps/admin/src/lib/shellReadStore.ts
 * PURPOSE: The shell reads every page asks for (setup, projects, entitlements, billing,
 *          privacy-status, the team list, the sidebar counts, the latest SDK version) survive a
 *          page load for their short max-age, so a reload, a deep link or a new tab does not
 *          re-read all of them (2026-12-05: about 10 shell calls per page load, half of all the
 *          console's API calls while the database ran out of memory).
 *
 *          apiFetch (supabase.ts) owns when to read and write here. Every entry is keyed by the
 *          signed-in user plus apiFetch's own key (team, project, scope, path), holds only a
 *          successful answer, and is dropped when it is older than its max-age. Every write
 *          the console makes (before and after it lands), invalidateApiCache, a reload
 *          (`cache: 'no-store'`, that path's answers), a 401/403 or an app out of reach, sign-out,
 *          and a change of user or team clear it. It saves round trips only: the server still authorizes
 *          every call that goes out, and nothing here is older than a minute or five.
 *
 *          localStorage, so a second tab benefits too. Any storage error (Safari private mode,
 *          quota) turns it off for that call; it never throws into apiFetch.
 */

const PREFIX = 'mushi.shellRead.v1:'
const MAX_ENTRIES = 40
const MAX_CHARS = 150_000

interface Stored {
  at: number
  value: unknown
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function storeKey(userId: string, key: string): string {
  return `${PREFIX}${userId}|${key}`
}

function ownKeys(s: Storage): string[] {
  const keys: string[] = []
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i)
    if (k?.startsWith(PREFIX)) keys.push(k)
  }
  return keys
}

/** The stored answer when it is younger than `maxAgeMs`, else undefined (an old one is removed). */
export function readShellRead(userId: string, key: string, maxAgeMs: number, now: number = Date.now()): { value: unknown; at: number } | undefined {
  const s = storage()
  if (!s) return undefined
  try {
    const raw = s.getItem(storeKey(userId, key))
    if (!raw) return undefined
    const hit = JSON.parse(raw) as Stored
    if (typeof hit?.at !== 'number' || now - hit.at >= maxAgeMs || now < hit.at) {
      s.removeItem(storeKey(userId, key))
      return undefined
    }
    return { value: hit.value, at: hit.at }
  } catch {
    return undefined
  }
}

/** Keep a successful answer. Large answers and storage errors are skipped. */
export function writeShellRead(userId: string, key: string, value: unknown, now: number = Date.now()): void {
  const s = storage()
  if (!s) return
  try {
    const raw = JSON.stringify({ at: now, value } satisfies Stored)
    if (raw.length > MAX_CHARS) return
    const keys = ownKeys(s)
    if (keys.length >= MAX_ENTRIES) {
      // Oldest first, so the store stays small however many teams and projects are visited.
      const dated = keys.map((k) => {
        try {
          return { k, at: (JSON.parse(s.getItem(k) ?? '{}') as Stored).at ?? 0 }
        } catch {
          return { k, at: 0 }
        }
      })
      dated.sort((a, b) => a.at - b.at)
      for (const { k } of dated.slice(0, keys.length - MAX_ENTRIES + 1)) s.removeItem(k)
    }
    s.setItem(storeKey(userId, key), raw)
  } catch {
    /* quota or private mode: this answer is simply not kept */
  }
}

/** Drop stored answers: all of them, or those whose key contains `pathPart`. */
export function clearShellReads(pathPart?: string): void {
  const s = storage()
  if (!s) return
  try {
    for (const k of ownKeys(s)) if (!pathPart || k.includes(pathPart)) s.removeItem(k)
  } catch {
    /* nothing to clear */
  }
}
