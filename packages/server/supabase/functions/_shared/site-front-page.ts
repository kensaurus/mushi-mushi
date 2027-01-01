/**
 * FILE: packages/server/supabase/functions/_shared/site-front-page.ts
 * PURPOSE: Does the site answer at all? One plain request to the watched address, for the hours the
 *          live-site watch could not run (no Firecrawl key, a refused key, no credits). Whether a
 *          site answers needs no paid key. It says nothing about the other pages, so it never
 *          clears the watch's own "did not run" (check-outcome.ts) or its last check time.
 *
 *          site-watch-poll stores it in `site_watches.last_summary.frontPage`; the next check
 *          Firecrawl runs replaces the whole summary. Home's site light reads it (project-home.ts).
 */

import { publicFetch } from './safe-fetch.ts'

export interface FrontPageCheck {
  /** `down`: no answer, a server error, or no such page. `refused`: any other 4xx, so nobody knows what a visitor sees. */
  state: 'up' | 'down' | 'refused'
  /** The HTTP status; null when nothing answered. */
  status: number | null
  at: string
}

const isDown = (status: number) => status >= 500 || status === 404 || status === 410
const TIMEOUT_MS = 8_000
const SECOND_TRY_MS = 3_000

interface FrontPageDeps {
  get?: (url: string) => Promise<{ status: number }>
  sleep: (ms: number) => Promise<void>
  now: () => Date
}

const plainGet = (url: string) => publicFetch(url, { timeoutMs: TIMEOUT_MS, maxBytes: 64 * 1024 })

/** Down only after a second failing request. Null: an address Mushi may not request (not https, a private host, too many redirects). */
export async function checkFrontPage(url: string, deps: FrontPageDeps): Promise<FrontPageCheck | null> {
  const once = async (): Promise<Omit<FrontPageCheck, 'at'> | null> => {
    try {
      const { status } = await (deps.get ?? plainGet)(url)
      return { state: status < 400 ? 'up' : isDown(status) ? 'down' : 'refused', status }
    } catch (err) {
      const why = String(err)
      if (why.includes('outbound-blocked') && !why.includes('DNS_FAILED')) return null
      return { state: 'down', status: null }
    }
  }
  let seen = await once()
  if (seen?.state === 'down') {
    await deps.sleep(SECOND_TRY_MS)
    seen = await once()
  }
  return seen && { ...seen, at: deps.now().toISOString() }
}
