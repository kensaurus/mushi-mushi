/// <reference lib="webworker" />
/**
 * FILE: apps/admin/src/sw.ts
 * PURPOSE: Service worker for the installed admin PWA (plan
 *          docs/execplans/dead-code-voice-agent-loop.md, C1 "PWA" + C5
 *          "Developer Web Push"). Built by vite-plugin-pwa in `injectManifest`
 *          mode: `self.__WB_MANIFEST` is replaced at build time with the
 *          precache list from `injectManifest.globPatterns` (app shell only —
 *          index.html, favicon, icons — never the lazy route chunks).
 *
 * Responsibilities:
 *  1. Web Share Target — Android Chrome POSTs what was shared
 *     (multipart/form-data) to `<base>voice/share`. We stash the file in the
 *     Cache API under a fixed key and 303-redirect: a recording (field
 *     `audio`) to `<base>voice?shared=1`, a picture (field `picture`) to
 *     `<base>reports?shared=picture`, the report form. Nothing is sent from
 *     here. The address keeps its old name: installed apps know it. A file
 *     that no page takes is removed after an hour (lib/sharedFile.ts).
 *  2. Push — `push` shows a notification; `notificationclick` focuses an
 *     open console tab (navigating it) or opens a new one at `data.url`.
 *  3. App shell — network-first for navigations with the precached
 *     index.html as the offline fallback; cache-first for the few precached
 *     static files.
 *  4. The installed app's own code, kept by the page (lib/keepCode.ts):
 *     cache-first for files named after their content, and its frame before
 *     the precached one. The API and storage are untouched.
 *
 * No Workbox runtime imports on purpose: the precache is a dozen entries and
 * a hand-rolled install/activate keeps the SW bundle a few KB (the
 * `check:bundle` budget applies to the main bundle, not the SW, but there is
 * no reason to ship 30 KB of Workbox for this).
 */

import { setIconNumber } from './lib/iconNumber'
import { pictureProblem } from './lib/pictureCheck'
import { dropOldShared, putShared } from './lib/sharedFile'
import { MAX_UPLOAD_BYTES } from './lib/voiceRecorder'

// The import makes this file a module, so the `self` declaration below shadows
// the WorkerGlobalScope one from lib.webworker instead of colliding with it
// (the vite-pwa TypeScript recipe).

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>
}

interface PrecacheEntry {
  url: string
  revision: string | null
}

const PRECACHE_VERSION = 'v1'
const PRECACHE_NAME = `mushi-admin-shell-${PRECACHE_VERSION}`

/** Mirrored in `lib/keepCode.ts` — keep both in sync. */
const CODE_CACHE = 'mushi-admin-code-v1'
const FRAME_KEY = '/__mushi_frame'
/** A self-hosted server's address, read by the page before its code (public/runtime-config.js). */
const CONFIG_FILE = 'runtime-config.js'

const manifest: PrecacheEntry[] = self.__WB_MANIFEST ?? []

/** Base path the SW is registered under, e.g. `/mushi-mushi/admin/` or `/`. */
function basePath(): string {
  const scope = new URL(self.registration.scope).pathname
  return scope.endsWith('/') ? scope : `${scope}/`
}

/** Resolve a precache entry to an absolute URL, revision as a cache-buster. */
function precacheUrl(entry: PrecacheEntry): string {
  const url = new URL(entry.url, self.registration.scope)
  if (entry.revision) url.searchParams.set('__WB_REVISION__', entry.revision)
  return url.href
}

function shellIndexUrl(): string | null {
  const entry = manifest.find((e) => e.url === 'index.html' || e.url.endsWith('/index.html'))
  return entry ? precacheUrl(entry) : null
}

// ── install / activate: app-shell precache ─────────────────────────────────

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE_NAME)
      await Promise.all(
        manifest.map(async (entry) => {
          const url = precacheUrl(entry)
          try {
            const res = await fetch(url, { cache: 'reload', credentials: 'same-origin' })
            if (res.ok) await cache.put(url, res)
          } catch {
            // Precache is best-effort: a single miss must not block install.
          }
        }),
      )
      // First install: take over at once (nothing to replace). An update
      // waits until the page posts SKIP_WAITING from its "New version —
      // Reload" banner (lib/swUpdate.ts), so a deploy never reloads a page
      // mid-load or mid-form.
      if (!self.registration.active) await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(
        names
          .filter((name) => name.startsWith('mushi-admin-shell-') && name !== PRECACHE_NAME)
          .map((name) => caches.delete(name)),
      )
      await self.clients.claim()
    })(),
  )
})

// ── fetch: share target + app shell ────────────────────────────────────────

async function handleShareTarget(request: Request): Promise<Response> {
  const base = basePath()
  try {
    const form = await request.formData()
    const pictures = form.getAll('picture').filter((f): f is File => f instanceof File)
    if (pictures.length > 0) {
      const problem = pictureProblem(pictures[0])
      if (!problem) await putShared('picture', pictures[0])
      return Response.redirect(`${base}reports?shared=${problem ?? (pictures.length > 1 ? 'first' : 'picture')}`, 303)
    }
    const file = form.get('audio')
    if (file instanceof File && file.size > 0 && file.size <= MAX_UPLOAD_BYTES) {
      await putShared('audio', file)
      return Response.redirect(`${base}voice?shared=1`, 303)
    }
    const title = String(form.get('title') ?? '')
    const text = String(form.get('text') ?? '')
    const params = new URLSearchParams({ shared: '0' })
    if (title || text) params.set('text', `${title} ${text}`.trim().slice(0, 500))
    return Response.redirect(`${base}voice?${params.toString()}`, 303)
  } catch {
    return Response.redirect(`${base}voice?shared=0`, 303)
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  const base = basePath()

  // 1. Web Share Target (manifest share_target.action = `<base>voice/share`).
  if (request.method === 'POST' && url.pathname === `${base}voice/share`) {
    event.respondWith(handleShareTarget(request))
    return
  }

  if (request.method !== 'GET') return

  // 2. Navigations: network first, precached shell as the offline fallback.
  if (request.mode === 'navigate') {
    event.waitUntil(dropOldShared())
    event.respondWith(
      (async () => {
        try {
          return await fetch(request)
        } catch (err) {
          const indexUrl = shellIndexUrl()
          const kept = await caches.match(FRAME_KEY, { cacheName: CODE_CACHE })
          const cached = kept ?? (indexUrl ? await caches.match(indexUrl) : undefined)
          if (cached) return cached
          throw err
        }
      })(),
    )
    return
  }

  // 3. The installed app's code. A file's name changes with its content, so a kept one is never old.
  if (url.pathname.startsWith(`${base}assets/`)) {
    event.respondWith(caches.match(url.pathname, { cacheName: CODE_CACHE }).then((kept) => kept ?? fetch(request)))
    return
  }
  // The server's address may change, so the kept one is only for when it cannot be asked.
  if (url.pathname === `${base}${CONFIG_FILE}`) {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(request)
          if (res.ok && (await caches.has(CODE_CACHE))) await (await caches.open(CODE_CACHE)).put(url.pathname, res.clone())
          return res
        } catch (err) {
          const kept = await caches.match(url.pathname, { cacheName: CODE_CACHE })
          if (kept) return kept
          throw err
        }
      })(),
    )
    return
  }

  // 4. Precached static files: cache first.
  const entry = manifest.find((e) => new URL(e.url, self.registration.scope).pathname === url.pathname)
  if (entry) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(precacheUrl(entry))
        return cached ?? fetch(request)
      })(),
    )
  }
})

// ── push ───────────────────────────────────────────────────────────────────

interface PushPayload {
  title?: string
  body?: string
  url?: string
  tag?: string
  icon?: string
  aiGenerated?: boolean
  waiting?: number
}

function parsePushPayload(event: PushEvent): PushPayload {
  if (!event.data) return {}
  try {
    const json = event.data.json() as unknown
    if (json && typeof json === 'object') return json as PushPayload
  } catch {
    // fall through to text
  }
  try {
    return { body: event.data.text() }
  } catch {
    return {}
  }
}

/** Relative `url` values resolve under the console base; absolute ones pass through. */
function resolveNotificationUrl(raw: string | undefined): string {
  const base = basePath()
  if (!raw) return new URL(base, self.location.origin).href
  try {
    return new URL(raw).href // absolute (e.g. a GitHub PR)
  } catch {
    const rel = raw.startsWith('/') ? raw.slice(1) : raw
    return new URL(`${base}${rel}`, self.location.origin).href
  }
}

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event)
  const base = basePath()
  const title = payload.title?.trim() || 'Mushi Mushi'
  const options: NotificationOptions & { renotify?: boolean } = {
    body: payload.body ?? '',
    tag: payload.tag,
    icon: payload.icon ?? `${base}icons/icon-192.png`,
    // Android draws the badge (status bar, notification header) from its alpha
    // only. The colour app icon there rendered as a filled square, so the
    // badge is the mark as a white silhouette on transparent.
    badge: `${base}icons/badge-96.png`,
    // ai_generated: the server marked part of the body as AI-written (EU AI Act Art. 50(2)).
    data: { url: resolveNotificationUrl(payload.url), ai_generated: payload.aiGenerated === true },
    renotify: Boolean(payload.tag),
  }
  // The number on the icon, as Home counts it (lib/useIconNumber.ts). A server that does not say leaves it.
  if (typeof payload.waiting === 'number') setIconNumber(payload.waiting)
  event.waitUntil(Promise.all([self.registration.showNotification(title, options), dropOldShared()]))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data as { url?: string } | undefined
  const target = data?.url ?? resolveNotificationUrl(undefined)
  const sameOrigin = target.startsWith(self.location.origin)
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (sameOrigin) {
        const existing = windows.find((w) => w.url.startsWith(self.location.origin))
        if (existing) {
          await existing.focus()
          if ('navigate' in existing && existing.url !== target) {
            await existing.navigate(target).catch(() => undefined)
          }
          return
        }
      }
      await self.clients.openWindow(target)
    })(),
  )
})

// The update flow is "prompt": an updated SW waits after install until the
// page's "New version — Reload" banner posts SKIP_WAITING, then claims the
// clients on activate (see above) and the page reloads once.
self.addEventListener('message', (event) => {
  // Only act on messages from our own pages. A service worker's message port
  // is reachable from any client it controls, so the sender is checked before
  // the payload is trusted (CodeQL js/missing-origin-check). `event.source` is
  // the Client that posted; its url carries the origin.
  const source = event.source as Client | null
  if (!source || typeof source.url !== 'string') return
  try {
    if (new URL(source.url).origin !== self.location.origin) return
  } catch {
    return
  }

  if (event.data && (event.data as { type?: string }).type === 'SKIP_WAITING') {
    void self.skipWaiting()
  }
})
