/**
 * FILE: packages/server/supabase/functions/qa-story-runner/page-reader.ts
 * PURPOSE: When the Firecrawl account has no credits (firecrawl-credits.ts) or the app has no
 *          Firecrawl key, a story that only loads a page and checks its text still runs. Jina Reader
 *          (r.jina.ai) renders the page in a browser and returns it as markdown, and the story's own
 *          text checks score it.
 *
 *          Without a key Jina answers 401 to servers whose shared address has a bad reputation;
 *          the edge functions' address has been refused since December 2026. `JINA_API_KEY` (free,
 *          made by a person at jina.ai/api-key) lifts that.
 *
 *          Only for the hosted operator's own apps (owner, 2026-12-14): a tenant never agreed to
 *          another processor reading its pages. A story with page actions (click, type…) needs a
 *          real browser and stays a quiet skip.
 *
 *          Two rules keep an answer honest. The reader keeps copies of pages, so each read asks for
 *          a fresh one: an old copy would hide a page that broke. And one missing text is read
 *          again before the story counts as failed, so a slow page raises no alarm.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isOperatorProject } from '../_shared/operator-gate.ts'
import { qaContentFailures } from '../_shared/qa-story-assertions.ts'

/** Firecrawl actions that only wait or capture: a reader that renders the page covers them. */
const PASSIVE_ACTIONS = new Set(['wait', 'screenshot', 'scrape'])

/** `qa_story_runs.error_message` of a run the reader could not do now (rate limit, outage). */
export const READER_UNAVAILABLE = 'page_reader_unavailable'

/** True when the story's script asks for a page action a reader cannot perform. */
export function storyNeedsBrowser(script: string | null): boolean {
  if (!script || script.startsWith('http')) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(script)
  } catch {
    return false
  }
  const actions = Array.isArray(parsed) ? parsed : (parsed as { actions?: unknown } | null)?.actions
  if (!Array.isArray(actions)) return false
  return actions.some((a) => !PASSIVE_ACTIONS.has(String((a as { type?: unknown } | null)?.type ?? '')))
}

/** May this story run through the reader: a passive story on a public https page of an operator's app. */
export async function readerMayRun(
  db: SupabaseClient,
  story: { project_id: string; script: string | null },
  targetUrl: string | null,
): Promise<boolean> {
  if (!targetUrl || !/^https:\/\//i.test(targetUrl) || storyNeedsBrowser(story.script)) return false
  return await isOperatorProject(db, story.project_id)
}

export interface ReaderResult {
  status: 'passed' | 'failed' | 'skipped'
  latency_ms: number
  summary: string
  assertion_failures: ReturnType<typeof qaContentFailures>
  provider_session_url: null
  error_message: string | null
  evidence: []
}

const VIA = 'read through Jina Reader, without Firecrawl'

/** How long to wait before the second read of a page that missed a text. */
const SECOND_READ_AFTER_MS = 5_000

/** Read `targetUrl` and score the story's text checks; a failed read is done once more. */
export async function runPageReader(
  story: { name: string; script: string | null; prompt: string | null },
  targetUrl: string,
  fetchImpl: typeof fetch = fetch,
  secondReadAfterMs: number = SECOND_READ_AFTER_MS,
): Promise<ReaderResult> {
  const first = await readOnce(story, targetUrl, fetchImpl)
  if (first.status !== 'failed') return first
  await new Promise((done) => setTimeout(done, secondReadAfterMs))
  return await readOnce(story, targetUrl, fetchImpl)
}

/** Load `targetUrl` through Jina Reader and score the story's text checks against it. */
async function readOnce(
  story: { name: string; script: string | null; prompt: string | null },
  targetUrl: string,
  fetchImpl: typeof fetch,
): Promise<ReaderResult> {
  const start = Date.now()
  const key = Deno.env.get('JINA_API_KEY')
  const unavailable = (why: string, next = 'Scheduled runs try again later.'): ReaderResult => ({
    status: 'skipped',
    latency_ms: Date.now() - start,
    summary: `Not run: the page reader is unavailable (${why}). ${next}`,
    assertion_failures: [],
    provider_session_url: null,
    error_message: READER_UNAVAILABLE,
    evidence: [],
  })
  let res: Response
  try {
    res = await fetchImpl(`https://r.jina.ai/${targetUrl}`, {
      headers: {
        'X-Return-Format': 'markdown',
        'X-Timeout': '20',
        'X-No-Cache': 'true',
        'User-Agent': 'MushiQARunner/1.0 (reader)',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    return unavailable(err instanceof Error ? err.name : 'fetch failed')
  }
  // The reader's own trouble (rate limit, outage) is not the app's: skip quietly, never "failed".
  if (res.status === 429 || res.status >= 500) return unavailable(`HTTP ${res.status}`)
  // 401/402: refused without a key, or the key is wrong or used up. Trying again later changes nothing.
  if (res.status === 401 || res.status === 402) {
    return unavailable(`HTTP ${res.status}`, 'This page draws its text in the browser. Set a working JINA_API_KEY on the server, or add a Firecrawl key.')
  }
  const text = await res.text()
  if (!res.ok) return unavailable(`HTTP ${res.status}`)
  const failures = qaContentFailures(story, text, '(not found in page text)')
  const passed = failures.length === 0
  return {
    status: passed ? 'passed' : 'failed',
    latency_ms: Date.now() - start,
    summary: passed ? `"${story.name}" passed (${VIA}).` : `"${story.name}" failed ${failures.length} assertion(s) (${VIA}).`,
    assertion_failures: failures,
    provider_session_url: null,
    error_message: null,
    evidence: [],
  }
}
