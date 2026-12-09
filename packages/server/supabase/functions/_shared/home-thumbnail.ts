/**
 * FILE: packages/server/supabase/functions/_shared/home-thumbnail.ts
 * PURPOSE: A screenshot of an app's live site for its Home card.
 *
 *          Firecrawl `/v2/scrape` with the `screenshot` format, on the
 *          project's OWN Firecrawl key (own, shared or universal; never the
 *          platform env key, ADR 0024). Firecrawl answers with a short-lived
 *          hosted URL; the bytes are downloaded at once (timeout, size cap,
 *          png / jpeg / webp only, and only from a public https address with
 *          no redirect, or inline: web-fetch-provider.ts) and kept in the private `app-thumbnails`
 *          bucket at one fixed object per app, so nothing piles up. The
 *          console reads it through a signed URL. Firecrawl's URL is never
 *          stored.
 *
 *          A page that answered with an error (HTTP 4xx/5xx, or a short page
 *          whose text is an error message such as "This page couldn't
 *          load") is refused: the last good picture stays and the reason is
 *          recorded. On 2026-10-28 Mushi's own card showed a captured error
 *          screen as if it were the app. A Firecrawl antibot error is the
 *          crawl being blocked, not the page failing to load, so it is not
 *          a reason to refuse the picture or to file the page as broken.
 *
 *          One capture per app at a time: `claimCapture` is a conditional
 *          update on `last_attempt_at`, so two tabs (or a Refresh and a view)
 *          cannot both bill the key.
 *
 * No Deno globals; `fetchImpl` is injectable for tests.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { monitorScrapeBody } from './monitor-url.ts'
import { guardedFetch, runtimeResolver, type DnsResolver } from './public-url-guard.ts'
import { canDo, providerCannotMessage, providerFetch, webFetchProviderOf, type WebFetchProvider } from './web-fetch-provider.ts'

export const THUMBNAIL_BUCKET = 'app-thumbnails'
export const THUMBNAIL_TABLE = 'project_home_thumbnails'
export const THUMBNAIL_MAX_BYTES = 5 * 1024 * 1024
export const THUMBNAIL_URL_TTL_SEC = 3600
const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

export interface ThumbnailRow {
  project_id: string
  storage_path: string | null
  page_url: string | null
  captured_at: string | null
  last_attempt_at: string | null
  last_error: string | null
}

/**
 * Take the capture slot for `projectId` when the last attempt is older than
 * `minGapMs`. True when this caller won it.
 */
export async function claimCapture(db: SupabaseClient, projectId: string, now: Date, minGapMs: number): Promise<boolean> {
  const ins = await db.from(THUMBNAIL_TABLE).upsert({ project_id: projectId }, { onConflict: 'project_id', ignoreDuplicates: true })
  if (ins.error) throw new Error(ins.error.message)
  const cutoff = new Date(now.getTime() - minGapMs).toISOString()
  const { data, error } = await db
    .from(THUMBNAIL_TABLE)
    .update({ last_attempt_at: now.toISOString(), updated_at: now.toISOString() })
    .eq('project_id', projectId)
    .or(`last_attempt_at.is.null,last_attempt_at.lt.${cutoff}`)
    .select('project_id')
  if (error) throw new Error(error.message)
  return (data ?? []).length > 0
}

export class ThumbnailError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
  }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const len = Number(res.headers.get('content-length') ?? '0')
  if (len > max) throw new ThumbnailError('TOO_LARGE', 'The screenshot is over 5 MB.')
  if (!res.body) return new Uint8Array(0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      throw new ThumbnailError('TOO_LARGE', 'The screenshot is over 5 MB.')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.byteLength
  }
  return out
}

/**
 * Error-page wording from frameworks (Next.js 16's built-in error screen
 * "This page couldn't load", Next's client exception, React Router's
 * "Unexpected Application Error"), hosts (Vercel, Netlify, Cloudflare),
 * browsers, and the same in Japanese, Chinese and Korean. Many of these
 * answer HTTP 200, so the status code alone misses them.
 */
const ERROR_PAGE_TEXT = new RegExp(
  [
    "this page couldn['’]t load",
    'application error: a (client|server)-side exception',
    'internal server error',
    'bad gateway',
    'service (temporarily )?unavailable',
    'gateway time-?out',
    "this site can['’]t be reached",
    'an error occurred while loading',
    'unexpected application error',
    'deployment_not_found|deployment not found',
    'site not found',
    'web server is down',
    'error 52[0-9]',
    'エラーが発生しました',
    '問題が発生しました',
    'ページを?読み込めませんでした',
    'ページが見つかりません',
    'サーバーエラー',
    '页面加载失败|出错了|页面未找到|找不到页面',
    '오류가 발생했습니다|페이지를 찾을 수 없습니다',
  ].join('|'),
  'i',
)

/** A title that is only an error code or a "not found" (soft 404 at HTTP 200). */
const ERROR_TITLE = /^\s*(?:error\s*)?(?:404|500|502|503|504)(?:\s*[:|–—-]\s*.{0,40}|\s+(?:not found|error|bad gateway|service unavailable|gateway time-?out|internal server error))?\s*$|^\s*(?:404[:\s-]*)?(?:page )?not found\s*$|^\s*something went wrong[.!]?\s*$/i

/**
 * Firecrawl stopped because a bot wall blocked the crawl, not because the
 * page failed for a visitor. Messages from Firecrawl's scrapeURL/error.ts:
 * `SCRAPE_PDF_ANTIBOT_ERROR` ("prevented by anti-bot"), the document twin,
 * the prefetch failures ("anti-bot protection blocked"), and
 * `SCRAPE_ALL_ENGINES_FAILED` ("blocking automated access"), which ADR 0029
 * already refuses to treat as the site being down.
 */
const CRAWLER_ANTIBOT = /anti-?bot|SCRAPE_(?:PDF|DOCUMENT)_ANTIBOT_ERROR|SCRAPE_ALL_ENGINES_FAILED|blocking automated access/i

/** True when `error` is Firecrawl saying the crawl was blocked, not that the page failed. */
export function crawlerAntibotError(error: string | null | undefined): boolean {
  return CRAWLER_ANTIBOT.test(error ?? '')
}

/**
 * Why a scraped page is an error screen rather than the app, or null.
 * Signals, strongest first: the HTTP status, Firecrawl's `metadata.error`
 * (an antibot block is the crawl, not the page, so it is skipped),
 * an error title (any page length), then error wording in a short page.
 * Long pages that merely mention an error (docs, FAQs) are not refused by
 * their text. Also used by the free Production Check
 * (`_shared/production-check.ts`).
 */
export function errorPageReason(
  statusCode: unknown,
  markdown: unknown,
  meta: { title?: unknown; error?: unknown } = {},
): string | null {
  if (typeof statusCode === 'number' && statusCode >= 400) return `The page answered ${statusCode}.`
  if (typeof meta.error === 'string' && meta.error.trim() && !crawlerAntibotError(meta.error)) {
    return `The page failed to load (${meta.error.trim().slice(0, 120)}).`
  }
  const title = typeof meta.title === 'string' ? meta.title.trim() : ''
  const titleHit = title.match(ERROR_PAGE_TEXT) ?? title.match(ERROR_TITLE)
  if (titleHit) return `The page showed an error ("${title.slice(0, 80)}").`
  const text = typeof markdown === 'string' ? markdown.trim() : ''
  if (text.length > 0 && text.length < 600) {
    const hit = text.match(ERROR_PAGE_TEXT)
    if (hit) return `The page showed an error ("${hit[0]}").`
  }
  return null
}

export interface CaptureDeps {
  fetchImpl?: typeof fetch
  now?: () => Date
  /** Where the key goes: the cloud unless the key was saved with its own server (resolveFirecrawl's provider). */
  provider?: WebFetchProvider
  /** DNS for the address checks; the runtime's by default. */
  resolver?: DnsResolver | null
}

/**
 * The picture behind the screenshot the provider answered with: inline, or an
 * https address that passes the public-address rules and DNS, no redirect
 * followed (a provider could answer with http://169.254.169.254/…).
 */
async function fetchShot(shot: string, deps: CaptureDeps): Promise<Response> {
  if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(shot)) return await fetch(shot)
  if (!/^https:\/\//i.test(shot)) throw new ThumbnailError('NO_SCREENSHOT', 'Firecrawl returned no screenshot.')
  try {
    const { response } = await guardedFetch(shot, { maxRedirects: 0, fetchImpl: deps.fetchImpl, resolver: deps.resolver === undefined ? runtimeResolver() : deps.resolver, signal: AbortSignal.timeout(15_000) })
    return response
  } catch {
    throw new ThumbnailError('UNSAFE_SCREENSHOT_URL', 'The screenshot address was refused: it is not a public https address, or it redirected.')
  }
}

/**
 * Screenshot `pageUrl` with `key` and store it. Records the outcome on the
 * thumbnail row (path and time, or the error) and returns the stored path.
 */
export async function captureThumbnail(
  db: SupabaseClient,
  projectId: string,
  pageUrl: string,
  key: string,
  deps: CaptureDeps = {},
): Promise<string> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const now = deps.now ?? (() => new Date())
  const provider = deps.provider ?? webFetchProviderOf(null)
  try {
    // A self-hosted Firecrawl takes no screenshots: say so instead of failing at the provider.
    if (!canDo(provider, 'screenshot')) throw new ThumbnailError('PROVIDER_CANNOT', providerCannotMessage('screenshot'))
    const res = await providerFetch(
      provider,
      '/v2/scrape',
      {
        key,
        // The Home card's picture of the live app: a watch-kind page load.
        body: monitorScrapeBody('watch', {
          url: pageUrl,
          formats: [{ type: 'screenshot', fullPage: false, quality: 70, viewport: { width: 1280, height: 800 } }, 'markdown'],
          onlyMainContent: false,
          timeout: 30_000,
        }),
        signal: AbortSignal.timeout(40_000),
      },
      { fetchImpl, resolver: deps.resolver },
    )
    if (res.status === 401 || res.status === 403) throw new ThumbnailError('FIRECRAWL_AUTH_FAILED', 'Firecrawl refused the key.')
    if (res.status === 402) throw new ThumbnailError('FIRECRAWL_NO_CREDITS', 'The Firecrawl account is out of credits.')
    if (!res.ok) throw new ThumbnailError(`FIRECRAWL_HTTP_${res.status}`, `Firecrawl answered ${res.status}.`)
    const json = (await res.json()) as { data?: { screenshot?: unknown; markdown?: unknown; metadata?: { statusCode?: unknown; title?: unknown; error?: unknown } } }
    const meta = json.data?.metadata
    const broken = errorPageReason(meta?.statusCode, json.data?.markdown, { title: meta?.title, error: meta?.error })
    if (broken) throw new ThumbnailError('ERROR_PAGE', `${broken} The last good picture was kept.`)
    // An antibot error is the crawl, not the page. With no real page text, keep the last picture
    // instead of storing the wall. A page that did come back is kept.
    const crawlError = typeof meta?.error === 'string' ? meta.error : null
    const pageText = typeof json.data?.markdown === 'string' ? json.data.markdown.trim() : ''
    if (crawlerAntibotError(crawlError) && pageText.length < 200) {
      throw new ThumbnailError('CRAWL_BLOCKED', 'The crawler was blocked before it could read the page. The last good picture was kept.')
    }
    const shot = json.data?.screenshot
    if (typeof shot !== 'string') throw new ThumbnailError('NO_SCREENSHOT', 'Firecrawl returned no screenshot.')

    const img = await fetchShot(shot, { ...deps, fetchImpl })
    if (!img.ok) throw new ThumbnailError('DOWNLOAD_FAILED', `The screenshot download answered ${img.status}.`)
    const type = (img.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const ext = IMAGE_TYPES[type]
    if (!ext) throw new ThumbnailError('NOT_AN_IMAGE', `The screenshot is ${type || 'of no type'}, not png, jpeg or webp.`)
    const bytes = await readCapped(img, THUMBNAIL_MAX_BYTES)

    // One object per app; a type change leaves the old one, so clear both names.
    const path = `${projectId}/home.${ext}`
    const up = await db.storage.from(THUMBNAIL_BUCKET).upload(path, bytes, { contentType: type, upsert: true })
    if (up.error) throw new ThumbnailError('UPLOAD_FAILED', up.error.message)
    const stale = Object.values(IMAGE_TYPES).filter((e) => e !== ext).map((e) => `${projectId}/home.${e}`)
    await db.storage.from(THUMBNAIL_BUCKET).remove(stale).catch(() => {})

    const at = now().toISOString()
    const { error } = await db
      .from(THUMBNAIL_TABLE)
      .update({ storage_path: path, page_url: pageUrl, captured_at: at, last_error: null, updated_at: at })
      .eq('project_id', projectId)
    if (error) throw new ThumbnailError('DB_ERROR', error.message)
    return path
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 300)
    await db
      .from(THUMBNAIL_TABLE)
      .update({ last_error: message, updated_at: now().toISOString() })
      .eq('project_id', projectId)
      .then(() => undefined, () => undefined)
    throw err
  }
}
