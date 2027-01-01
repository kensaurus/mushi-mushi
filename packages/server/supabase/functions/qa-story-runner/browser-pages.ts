/**
 * FILE: packages/server/supabase/functions/qa-story-runner/browser-pages.ts
 * PURPOSE: The entry for the daily browser job (ADR 0175). Some pages draw their text in the
 *          browser, and nothing here can open one: the schedule writes "the page reader is
 *          unavailable" for them (page-reader.ts). The `robot-pages` job of e2e-realworld.yml has a
 *          browser. It asks which pages wait (GET), and sends the text each one shows (POST).
 *
 * The job is trusted with the text of a page and nothing else. The address, the words to look for
 * and the verdict come from here, and every rule is asked again when a text arrives.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { z } from 'npm:zod@3'
import { bodyTooLarge, withinBodyLimit } from '../_shared/body-limit.ts'
import { assertSafeOutboundUrl } from '../_shared/inventory-guards.ts'
import { MONITOR_USER_AGENT, tagMonitorUrl } from '../_shared/monitor-url.ts'
import { qaContentFailures } from '../_shared/qa-story-assertions.ts'
import { parseBody } from '../_shared/validate.ts'
import { isApprovedForSchedule } from './cron-tick.ts'
import type { QaStory, RunResult } from './index.ts'
import { READER_UNAVAILABLE, readerMayRun } from './page-reader.ts'

/** A page waits for the browser when the last thing the schedule said of it, in this time, is that it could not read it. */
const WAITS_FOR_MS = 48 * 60 * 60_000

/** An address or words in the body are refused, not ignored. */
const PageTextSchema = z.object({ story_id: z.string().uuid(), text: z.string() }).strict()

export interface BrowserPagesDeps {
  resolveTargetUrl: (db: SupabaseClient, story: QaStory, projectId: string) => Promise<string | null>
  /** Writes the run row and everything that follows from it, as for a scheduled run. False: not written. */
  storeRun: (db: SupabaseClient, story: QaStory, result: RunResult) => Promise<boolean>
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The page this story waits for, or null when the browser job has no business with it. */
async function waitingPage(db: SupabaseClient, story: QaStory, deps: BrowserPagesDeps): Promise<string | null> {
  if (story.enabled !== true || !isApprovedForSchedule(story) || story.browser_provider !== 'firecrawl_actions') return null
  const { data } = await db
    .from('qa_story_runs')
    .select('status, error_message')
    .eq('story_id', story.id)
    // The schedule times its own runs; a text the browser job brought has no time.
    .not('latency_ms', 'is', null)
    .gte('created_at', new Date(Date.now() - WAITS_FOR_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
  if (data?.[0]?.status !== 'skipped' || data[0].error_message !== READER_UNAVAILABLE) return null
  const url = await deps.resolveTargetUrl(db, story, story.project_id)
  // readerMayRun: only the operator's own apps, and no story that has to click.
  return url && assertSafeOutboundUrl(url).ok && (await readerMayRun(db, story, url)) ? url : null
}

export async function answerBrowserPages(req: Request, db: SupabaseClient, deps: BrowserPagesDeps): Promise<Response> {
  if (req.method === 'GET') {
    const { data, error } = await db
      .from('qa_stories')
      .select('*')
      .eq('enabled', true)
      .eq('approval_status', 'approved')
      .eq('browser_provider', 'firecrawl_actions')
    if (error) return json(500, { ok: false, error: { code: 'READ_FAILED', message: 'The tests could not be read.' } })
    const pages: Array<{ story_id: string; url: string }> = []
    for (const story of (data ?? []) as QaStory[]) {
      const url = await waitingPage(db, story, deps)
      if (url) pages.push({ story_id: story.id, url: tagMonitorUrl(url, 'qa') })
    }
    return json(200, { ok: true, data: { user_agent: MONITOR_USER_AGENT, pages } })
  }
  if (req.method !== 'POST') return json(405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'GET or POST.' } })

  const limited = await withinBodyLimit(req, 'robotPage')
  if (!limited) return bodyTooLarge('robotPage')
  const body = await parseBody(PageTextSchema, limited)
  if (body instanceof Response) return body

  const { data: story, error } = await db.from('qa_stories').select('*').eq('id', body.data.story_id).maybeSingle()
  if (error) return json(500, { ok: false, error: { code: 'READ_FAILED', message: 'The test could not be read.' } })
  // No text is no answer: the story stays as the schedule left it, skipped.
  if (!story || !body.data.text.trim() || !(await waitingPage(db, story as QaStory, deps))) {
    return json(200, { ok: true, data: { stored: false } })
  }

  const failures = qaContentFailures(story as QaStory, body.data.text, '(not found in page text)')
  const passed = failures.length === 0
  const stored = await deps.storeRun(db, story as QaStory, {
    status: passed ? 'passed' : 'failed',
    latency_ms: null,
    summary: `"${(story as QaStory).name}" ${passed ? 'passed' : `failed ${failures.length} assertion(s)`} (opened in a browser, once a day).`,
    assertion_failures: failures,
    provider_session_url: null,
    error_message: null,
    evidence: [],
  })
  if (!stored) return json(500, { ok: false, error: { code: 'WRITE_FAILED', message: 'The result could not be stored.' } })
  return json(200, { ok: true, data: { stored: true } })
}
