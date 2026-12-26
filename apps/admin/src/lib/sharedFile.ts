/**
 * FILE: apps/admin/src/lib/sharedFile.ts
 * PURPOSE: The way of a file that was shared to the installed console: the service worker (src/sw.ts)
 *          puts it down, and the page that asks for it takes it away in the same moment. From then on
 *          only the open form has it, so closing the form is the end of it.
 *
 *          One that no page takes (nobody signed in after sharing) is given out for an hour. After that
 *          the service worker removes it the next time the console is opened or a notice comes. Signing
 *          out removes it at once (lib/onDevice.ts).
 */

export const SHARE_CACHE = 'mushi-share'
const KEYS = { audio: '/__mushi_shared_audio', picture: '/__mushi_shared_picture' } as const
type SharedKind = keyof typeof KEYS

/** Long enough to sign in first. */
const KEPT_MS = 60 * 60_000

const isOld = (res: Response) => !(Date.now() - Number(res.headers.get('X-Mushi-Shared-At') ?? 0) < KEPT_MS)

export async function putShared(kind: SharedKind, file: File): Promise<void> {
  const cache = await caches.open(SHARE_CACHE)
  await cache.put(
    KEYS[kind],
    new Response(file, {
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Mushi-Filename': encodeURIComponent(file.name || `shared-${kind}`),
        'X-Mushi-Shared-At': String(Date.now()),
      },
    }),
  )
}

/** The shared file, which is not on the phone any more after this. Null: none, or an old one. */
export async function takeShared(kind: SharedKind): Promise<File | null> {
  if (typeof caches === 'undefined') return null
  try {
    const cache = await caches.open(SHARE_CACHE)
    const res = await cache.match(KEYS[kind])
    if (!res) return null
    const blob = await res.blob()
    await cache.delete(KEYS[kind])
    if (blob.size === 0 || isOld(res)) return null
    return new File([blob], decodeURIComponent(res.headers.get('X-Mushi-Filename') ?? `shared-${kind}`), {
      type: res.headers.get('Content-Type') ?? blob.type ?? 'application/octet-stream',
    })
  } catch {
    return null
  }
}

/** Removes what nobody took within the hour. */
export async function dropOldShared(): Promise<void> {
  try {
    if (!(await caches.has(SHARE_CACHE))) return
    const cache = await caches.open(SHARE_CACHE)
    for (const key of Object.values(KEYS)) {
      const res = await cache.match(key)
      if (res && isOld(res)) await cache.delete(key)
    }
  } catch {
    // Tried again the next time.
  }
}
