/**
 * FILE: apps/admin/src/lib/keepCode.ts
 * PURPOSE: The installed app keeps its own code on the phone, so it also starts without a connection.
 *          The service worker alone keeps only the page's frame; the browser may throw the rest away.
 *
 *          Kept is what this page loaded, plus Home, Bugs and the bug page. Those three are loaded here
 *          once the page is quiet: a new version was never opened before the first time it is needed.
 *          The files carry their content in their name, so src/sw.ts may answer with them at any time.
 *          Files of an older version go when the frame changes.
 */
import { isStandalone } from './standalone'

/** Must match CODE_CACHE and FRAME_KEY in src/sw.ts. */
const CODE_CACHE = 'mushi-admin-code-v1'
const FRAME_KEY = '/__mushi_frame'
/** `/src/x-Ab12.js` and so on: only files that the build named after their content. */
const CODE_FILE = /\/assets\/[^/]+\.(js|css|woff2)$/

export function codeFilesOf(urls: readonly string[], origin: string): string[] {
  const own = urls.flatMap((u) => {
    const url = new URL(u, origin)
    return url.origin === origin && CODE_FILE.test(url.pathname) ? [url.pathname] : []
  })
  return [...new Set(own)]
}

/** The first script of a page's frame: it names the version. */
export function entryOf(html: string): string | null {
  return /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1] ?? null
}

function loadedUrls(): string[] {
  const inFrame = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[rel="modulepreload"], link[rel="stylesheet"]')]
  return [...inFrame.map((el) => ('src' in el ? el.src : el.href)), ...performance.getEntriesByType('resource').map((e) => e.name)]
}

/** Keeps the frame and `files`; nothing when the server already has a newer version than this page. */
export async function keepCode(frameUrl: string, files: readonly string[], runningEntry: string | null): Promise<void> {
  const frame = await fetch(frameUrl, { cache: 'no-cache', credentials: 'same-origin' })
  if (!frame.ok || !(frame.headers.get('content-type') ?? '').includes('text/html')) return
  const html = await frame.clone().text()
  const entry = entryOf(html)
  if (!entry || !runningEntry || new URL(entry, frameUrl).pathname !== runningEntry) return

  const cache = await window.caches.open(CODE_CACHE)
  const before = await cache.match(FRAME_KEY)
  const sameVersion = before ? entryOf(await before.text()) === entry : false
  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname))
  const saved = await Promise.all(
    files.map(async (path) => {
      if (have.has(path)) return true
      const res = await fetch(path, { credentials: 'same-origin' })
      // A server that answers a missing file with the page itself must not end up here.
      if (!res.ok || !/javascript|css|font|octet-stream/.test(res.headers.get('content-type') ?? '')) return false
      await cache.put(path, res)
      return true
    }),
  )
  // The frame goes last, and only with all its files: until then the older version stays whole.
  if (!saved.every(Boolean)) return
  await cache.put(FRAME_KEY, frame)
  if (sameVersion) return
  const now = new Set([...files, FRAME_KEY])
  await Promise.all([...have].filter((path) => CODE_FILE.test(path) && !now.has(path)).map((path) => cache.delete(path)))
}

/** Called once per page load, after it. */
export async function keepCodeOnPhone(): Promise<void> {
  if (!('caches' in window) || !isStandalone() || !navigator.onLine) return
  // The list of loaded files stops at 250 by default.
  performance.setResourceTimingBufferSize(1_000)
  await Promise.all([import('../pages/DashboardPage'), import('../pages/ReportsPage'), import('../pages/ReportDetailPage')])
  const running = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src
  await keepCode(
    new URL(import.meta.env.BASE_URL, window.location.origin).href,
    codeFilesOf(loadedUrls(), window.location.origin),
    running ? new URL(running).pathname : null,
  )
}
