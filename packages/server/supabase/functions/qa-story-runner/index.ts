// ============================================================
// qa-story-runner — QA Coverage Suite browser agent runner
//
// Invoked by pg_cron (every minute that may have work). Scans for qa_stories whose
// schedule_cron is due, executes them via the configured browser
// provider (firecrawl_actions for Deno Edge; local/browserbase via
// an external CLI trigger), writes qa_story_runs rows (screenshots and
// pages are not stored yet, so no evidence rows), and triggers A2A push notifications for failures.
//
// Architecture
// ────────────
// Edge functions run in Deno and cannot launch a local Chromium.
// The runner therefore:
//   1. For `firecrawl_actions` provider stories: runs them inline
//      using the Firecrawl REST API (HTTP-only, Deno-compatible).
//   2. For `browserbase` provider stories: calls the Browserbase REST
//      API to create a session and delegate to a pre-deployed script
//      stored in the story's `script` column (Browserbase executes it
//      on their cloud Chromium via the Stagehand / Playwright bridge).
//   3. For `local` provider stories: marks status='skipped' with a
//      reason that the local provider requires the CLI runner. The
//      operator's local mushi-dev server picks these up via long-polling.
//
// Cron
// ────
// Registered in the migration as every-minute via:
//   SELECT cron.schedule('qa-story-runner', '* * * * *', $$...$$)
// The function itself gates execution on approval_status = 'approved' and
// whether each story's schedule_cron aligns with the current time (via a
// simple cron-match check) so we don't need one pg_cron job per story.
// Since 2026-11-11 the job posts only when mushi.qa_story_runner_has_work()
// finds a story that may be due this minute or a stale manual run (migration
// 20261111091825_cron_edge_work_gates), about 340 calls a day instead of
// 1,440; a call with nothing due returns before writing cron_runs.
//
// Rate limits
// ───────────
// Per-project concurrency is capped at MAX_CONCURRENT_PER_PROJECT
// to prevent a user with 100 stories from monopolising edge function
// compute. Stories are queued as FIFO; skipped ones get a 'skipped'
// run row with the reason.
//
// Text assertions (assertContains, quoted prompt phrases, mustNotContain)
// are scored in _shared/qa-story-assertions.ts. An empty scrape fails when
// the story has any of those. It used to be stored as passed.
// ============================================================

import { cleanText } from '../_shared/clean-text.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { isTransientDbConnectionError } from '../_shared/error-codes.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { authorizeServiceRoleOrGithubOidc, ROBOT_PAGES_OIDC_POLICY } from '../_shared/github-oidc.ts'
import { parseBody, QaStoryRunnerBodySchema, type QaStoryRunnerBody } from '../_shared/validate.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { resolveLlmKey } from '../_shared/byok.ts'
import { discordText, slackText } from '../_shared/chat-text.ts'
import { sendBotMessage, sendSlackText, buildQaStoryRunBlocks, sendDiscordNotification } from '../_shared/slack.ts'
import { dispatchPluginEventDetached } from '../_shared/plugins.ts'
import { safeFetch } from '../_shared/inventory-guards.ts'
import { monitorScrapeBody } from '../_shared/monitor-url.ts'
import { qaContentFailures } from '../_shared/qa-story-assertions.ts'
import { sweepAbandonedManualRuns } from './abandoned-runs.ts'
import { edgeCannotRun, skippedAlreadyToday } from './skip-once-a-day.ts'
import { AUTH_REJECTED_SUMMARY, BROWSERBASE_KEY_MISSING, DID_NOT_RUN_ERRORS, FIRECRAWL_AUTH_REJECTED, FIRECRAWL_KEY_MISSING, FIRECRAWL_NO_CREDITS, isAuthRejectedResponse, isNoCreditsResponse, NO_CREDITS_SUMMARY, pausedForNoCredits } from './firecrawl-credits.ts'
import { cronTickTime, isApprovedForSchedule } from './cron-tick.ts'
import { READER_UNAVAILABLE, readerMayRun, runPageReader } from './page-reader.ts'
import { answerBrowserPages } from './browser-pages.ts'
import { providerCannotMessage } from '../_shared/web-fetch-provider.ts'

/**
 * Stands in for a Firecrawl key saved with its own server: a self-hosted
 * Firecrawl has no page-action engine, and the key must never go to the cloud
 * (web-fetch-provider.ts). runFirecrawl answers with the reason instead.
 */
export const SELF_HOSTED_FIRECRAWL_KEY = '\u0000self-hosted-firecrawl'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const rlog = log.child('qa-story-runner')
const MAX_CONCURRENT_PER_PROJECT = 3

export interface QaStory {
  id: string
  project_id: string
  name: string
  prompt: string | null
  script: string | null
  script_lang: string
  browser_provider: string
  schedule_cron: string
  enabled: boolean
  /** Scheduled runs require 'approved'. Manual runs do not read this. */
  approval_status: string
  capture_video: boolean
  byok_provider: string | null
  /** Explicit scrape target set by the user in the console. Takes precedence over prompt/env. */
  target_url: string | null
  /** Notification state — updated at end of each run */
  last_run_status: string | null
  consecutive_failures: number
  slack_failure_ts: string | null
  last_notified_at: string | null
}

export interface RunResult {
  status: 'passed' | 'failed' | 'error' | 'timeout' | 'skipped'
  /** Null when the page was opened elsewhere (browser-pages.ts) and nobody measured it. */
  latency_ms: number | null
  summary: string | null
  assertion_failures: Array<{ step: string; expected: string | null; actual: string | null }>
  provider_session_url: string | null
  error_message: string | null
  evidence: Array<{ kind: string; data: string; mime: string; step_label?: string }>
}

// ── Cron matching ─────────────────────────────────────────────────────────
function cronMatches(expression: string, now: Date): boolean {
  // Minimal 5-field cron matcher (min, hour, dom, month, dow).
  // We only need minute-level precision for story scheduling.
  const fields = expression.trim().split(/\s+/)
  if (fields.length < 5) return true // invalid → always run

  function matchField(field: string, val: number): boolean {
    if (field === '*') return true
    if (field.startsWith('*/')) {
      const step = parseInt(field.slice(2), 10)
      return step > 0 && val % step === 0
    }
    return field.split(',').some((v) => parseInt(v, 10) === val)
  }

  const [min, hour, dom, mon, dow] = fields
  return (
    matchField(min, now.getUTCMinutes()) &&
    matchField(hour, now.getUTCHours()) &&
    matchField(dom, now.getUTCDate()) &&
    matchField(mon, now.getUTCMonth() + 1) &&
    matchField(dow, now.getUTCDay())
  )
}

// ── Target URL resolution ─────────────────────────────────────────────────
// Priority: story.target_url → URL in script → first https:// in prompt →
//           project_settings.crawler_base_url / synthetic_monitor_target_url →
//           DEFAULT_BASE_URL env. Returns null if nothing found (caller writes error).
async function resolveTargetUrl(
  db: SupabaseClient,
  story: QaStory,
  projectId: string,
): Promise<string | null> {
  // 1. Explicit target set in console
  if (story.target_url) return story.target_url

  // 2. Script field starts with a URL
  if (story.script?.startsWith('http')) return story.script

  // 3. First https:// URL extracted from prompt (skip localhost — Firecrawl can't reach it)
  if (story.prompt) {
    const match = story.prompt.match(/https?:\/\/[^\s"']+/)
    if (match) {
      const url = match[0].replace(/[.,;)]+$/, '') // strip trailing punctuation
      if (!url.includes('localhost') && !url.includes('127.0.0.1')) return url
    }
  }

  // 4. Project-level base URLs from project_settings
  const { data: ps } = await db
    .from('project_settings')
    .select('crawler_base_url, synthetic_monitor_target_url')
    .eq('project_id', projectId)
    .maybeSingle()

  if (ps?.crawler_base_url) return ps.crawler_base_url
  if (ps?.synthetic_monitor_target_url) return ps.synthetic_monitor_target_url

  // 5. Env fallback
  const envUrl = Deno.env.get('DEFAULT_BASE_URL')
  if (envUrl && !envUrl.includes('localhost')) return envUrl

  return null
}

// ── BYOK key resolution ────────────────────────────────────────────────────
// Always derive the provider from browser_provider (not story.byok_provider).
// story.byok_provider is an optional override when a story needs a different
// key pool than the default for its provider.
const BROWSER_PROVIDER_TO_BYOK: Record<string, 'firecrawl' | 'browserbase'> = {
  firecrawl_actions: 'firecrawl',
  browserbase: 'browserbase',
}

async function resolveStoryApiKey(
  db: SupabaseClient,
  story: QaStory,
  projectId: string,
): Promise<string | undefined> {
  // story.byok_provider is an explicit override; otherwise derive from browser_provider
  const slug = (story.byok_provider ?? BROWSER_PROVIDER_TO_BYOK[story.browser_provider]) as
    | 'firecrawl' | 'browserbase' | undefined

  if (!slug) return undefined

  try {
    const result = await resolveLlmKey(db, projectId, slug)
    if (result && slug === 'firecrawl' && result.baseUrl) return SELF_HOSTED_FIRECRAWL_KEY
    if (result) return result.key
    rlog.warn('no_byok_key_configured — story will fail; add key via Settings → AI keys', {
      provider: slug,
      storyId: story.id,
    })
  } catch (err) {
    rlog.warn('byok_resolution_error — continuing without key', {
      err: errorForLog(err),
      storyId: story.id,
    })
  }
  return undefined
}

// ── Helpers ───────────────────────────────────────────────────────────────

/** Returns true when the story script has { directFetch: true }. */
function isDirectFetchMode(story: QaStory): boolean {
  if (!story.script || story.script.startsWith('http')) return false
  try {
    const parsed = JSON.parse(story.script) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return (parsed as { directFetch?: boolean }).directFetch === true
    }
  } catch { /* ignore */ }
  return false
}

/**
 * Firecrawl, or the page reader when the Firecrawl account has no credits and the story may use
 * it (page-reader.ts): a passive story on an operator's app keeps running instead of going quiet.
 */
async function firecrawlOrReader(db: SupabaseClient, story: QaStory, key: string, targetUrl: string): Promise<RunResult> {
  const r = await runFirecrawl(story, key, targetUrl)
  if (r.error_message !== FIRECRAWL_NO_CREDITS || !(await readerMayRun(db, story, targetUrl))) return r
  return await readWithoutFirecrawl(story, targetUrl)
}

/**
 * Load the page directly first: most pages carry their text in the HTML, and that needs no other
 * service. A page that draws its text in the browser goes to the page reader. When the reader
 * cannot be used, a page that is down is still an error of the page, not a quiet skip.
 */
async function readWithoutFirecrawl(story: QaStory, targetUrl: string): Promise<RunResult> {
  const direct = await runDirectFetch(story, targetUrl)
  if (direct.status === 'passed') return { ...direct, summary: `"${story.name}" passed (page loaded directly, without a browser).` }
  const read = await runPageReader(story, targetUrl)
  const pageIsDown = /^HTTP (404|410|5\d\d)\b/.test(direct.error_message ?? '')
  return read.error_message === READER_UNAVAILABLE && pageIsDown ? direct : read
}

// ── Direct-fetch runner (no Firecrawl, no browser) ───────────────────────
//
// For SSG/SSR pages (static exports, CDN-served HTML), a plain HTTP GET is
// faster and more reliable than Firecrawl's headless browser.
// Activated by `directFetch: true` in the story's script JSON.
//
// Uses Deno's built-in fetch() with a 20-second timeout via AbortController.
// Checks the same text assertions as Firecrawl against the raw HTML body.
// No Firecrawl API key needed.
export async function runDirectFetch(story: QaStory, targetUrl: string): Promise<RunResult> {
  const start = Date.now()

  try {
    // The target comes from a tenant-authored story (target_url or a URL in
    // its prompt), so it goes through safeFetch: public https hosts only, each
    // redirect re-checked. Without it the pass/fail result was an oracle for
    // internal addresses. https-only like the crawler and synthetic monitor:
    // a plain-http target answers with a clear outbound-blocked error.
    const res = await safeFetch(
      targetUrl,
      { headers: { 'User-Agent': 'MushiQARunner/1.0 (directFetch)' } },
      { timeoutMs: 20_000, url: {} },
    )

    if (!res.ok) {
      return {
        status: 'error',
        latency_ms: Date.now() - start,
        summary: `HTTP ${res.status} from ${targetUrl}`,
        assertion_failures: [],
        provider_session_url: null,
        error_message: `HTTP ${res.status} ${res.statusText}`,
        evidence: [],
      }
    }

    const html = await res.text()
    const assertionFailures = qaContentFailures(story, html, '(not found in HTML)')

    // directFetch returns no screenshot evidence — the run status + assertion
    // failures are the signal. Storing raw HTML inline would exceed column limits.
    const passed = assertionFailures.length === 0
    return {
      status: passed ? 'passed' : 'failed',
      latency_ms: Date.now() - start,
      summary: passed
        ? `"${story.name}" passed.`
        : `"${story.name}" failed ${assertionFailures.length} assertion(s).`,
      assertion_failures: assertionFailures,
      provider_session_url: null,
      error_message: null,
      evidence: [],
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return {
      status: isAbort ? 'timeout' : 'error',
      latency_ms: Date.now() - start,
      summary: isAbort ? `Fetch timed out after 20s for ${targetUrl}` : `Fetch error`,
      assertion_failures: [],
      provider_session_url: null,
      error_message: err instanceof Error ? err.message : String(err),
      evidence: [],
    }
  }
}

// ── Firecrawl inline runner (Deno-compatible) ─────────────────────────────
//
// script column supports two formats:
//   1. Array  — raw Firecrawl actions (legacy): [...actions]
//   2. Object — structured spec: { actions?: [...], assertContains?: string[], mustNotContain?: string[], waitFor?: number, htmlOnly?: boolean, directFetch?: boolean }
//
// Pass criteria are assertContains (or quoted strings in the prompt) and
// mustNotContain, both case-insensitive substrings of the scraped markdown.
// The old NL prompt regex (30-60 char prose phrases) produced too many false
// failures on SPA-rendered pages and is replaced by quoted-string extraction
// when no assertContains is present. An empty scrape does not skip the checks.
export async function runFirecrawl(story: QaStory, apiKey: string, targetUrl: string): Promise<RunResult> {
  if (apiKey === SELF_HOSTED_FIRECRAWL_KEY) {
    const why = providerCannotMessage('actions')
    return { status: 'error', latency_ms: 0, summary: `${why} Run this story with Browserbase or locally (mushi qa run).`, assertion_failures: [], provider_session_url: null, error_message: 'provider_cannot: self-hosted Firecrawl has no page actions', evidence: [] }
  }
  const start = Date.now()
  const evidence: RunResult['evidence'] = []

  try {
    // Parse script — supports array (legacy) or structured object:
    //
    //   { actions?, assertContains?, mustNotContain?, waitFor?, htmlOnly? }
    //
    // htmlOnly=true  → rawHtml format, no headless browser (fast, for SSR/SSG pages)
    // htmlOnly=false → full browser mode with actions + screenshot
    //
    // SCREENSHOT HANDLING: action `{ type: 'screenshot' }` writes to
    // `data.data.actions.screenshots[]`; the top-level `formats: ['screenshot']`
    // writes to `data.data.screenshot`. We always try `data.screenshot` first.
    let actions: Array<Record<string, unknown>> = [
      { type: 'wait', milliseconds: 3000 },
      { type: 'screenshot' },
    ]
    let waitFor = 5000
    // htmlOnly skips the headless browser entirely — ideal for SSR/SSG pages
    // that have all content in the initial HTML. Avoids SCRAPE_TIMEOUT on
    // complex JS bundles.
    let htmlOnly = false

    if (story.script && !story.script.startsWith('http')) {
      try {
        const parsed = JSON.parse(story.script) as unknown
        if (Array.isArray(parsed)) {
          // Legacy: bare actions array
          actions = parsed as Array<Record<string, unknown>>
        } else if (parsed && typeof parsed === 'object') {
          // Structured spec object
          const spec = parsed as {
            actions?: Array<Record<string, unknown>>
            waitFor?: number
            htmlOnly?: boolean
          }
          // Only these keys are copied into the Firecrawl body.
          // assertContains / mustNotContain are scored locally, and
          // test-gen-from-story also stores `playwrightSource` here so the
          // spec survives when no PR is opened. Do not spread unknown keys.
          if (Array.isArray(spec.actions)) actions = spec.actions
          if (typeof spec.waitFor === 'number') waitFor = spec.waitFor
          if (typeof spec.htmlOnly === 'boolean') htmlOnly = spec.htmlOnly
        }
      } catch {
        // Unparseable — use defaults (browser mode)
      }
    }

    // Ensure the screenshot action is present when using browser mode —
    // Firecrawl uses it as a rendering-complete signal, preventing SCRAPE_TIMEOUT.
    if (!htmlOnly) {
      const hasScreenshotAction = actions.some(
        (a) => (a as { type?: string }).type === 'screenshot',
      )
      if (!hasScreenshotAction) actions = [...actions, { type: 'screenshot' }]
    }

    const fcBody: Record<string, unknown> = {
      url: targetUrl,
      // v2: a screenshot is a format object (v1 took the string 'screenshot').
      formats: htmlOnly ? ['rawHtml'] : ['markdown', { type: 'screenshot', fullPage: false }],
    }
    if (!htmlOnly) {
      fcBody.actions = actions
      fcBody.waitFor = waitFor
    }

    // Cloud only: a key saved with its own server never reaches this line (SELF_HOSTED_FIRECRAWL_KEY above).
    // v2: Firecrawl removed /v1/scrape (ENDPOINT_REMOVED on 105 runs to 2026-12-13).
    const res = await fetch('https://api.firecrawl.dev/v2/scrape', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      // Marked as Mushi's QA traffic (mushi_monitor=qa + User-Agent), see monitor-url.ts.
      body: JSON.stringify(monitorScrapeBody('qa', fcBody)),
    })

    if (!res.ok) {
      const errText = await res.text()
      // No credits is the account, not the app: a skip that changes nothing and notifies no one.
      if (isNoCreditsResponse(res.status, errText)) {
        return {
          status: 'skipped',
          latency_ms: Date.now() - start,
          summary: NO_CREDITS_SUMMARY,
          assertion_failures: [],
          provider_session_url: null,
          error_message: FIRECRAWL_NO_CREDITS,
          evidence: [],
        }
      }
      // A refused key is the account too: the run did not happen, so it is a skip, never "error".
      if (isAuthRejectedResponse(res.status)) {
        return {
          status: 'skipped',
          latency_ms: Date.now() - start,
          summary: AUTH_REJECTED_SUMMARY,
          assertion_failures: [],
          provider_session_url: null,
          error_message: FIRECRAWL_AUTH_REJECTED,
          evidence: [],
        }
      }
      return {
        status: 'error',
        latency_ms: Date.now() - start,
        summary: `Firecrawl request failed: ${res.status}`,
        assertion_failures: [],
        provider_session_url: null,
        error_message: errText,
        evidence: [],
      }
    }

    const data = await res.json() as {
      success?: boolean
      data?: {
        markdown?: string
        rawHtml?: string
        screenshot?: string
        // Action screenshots land in data.actions.screenshots
        actions?: { screenshots?: string[] }
      }
    }

    // Use rawHtml as fallback content source for htmlOnly mode
    const markdown = data?.data?.markdown ?? data?.data?.rawHtml ?? ''
    const screenshot = data?.data?.screenshot
      ?? data?.data?.actions?.screenshots?.[0]
      ?? ''

    // Empty markdown used to skip this and the run was stored as passed.
    const assertionFailures = qaContentFailures(story, markdown)

    if (screenshot) {
      const b64 = screenshot.replace(/^data:image\/\w+;base64,/, '')
      evidence.push({ kind: 'screenshot', data: b64, mime: 'image/png', step_label: 'firecrawl' })
    }
    if (markdown) {
      evidence.push({
        kind: 'dom',
        data: btoa(unescape(encodeURIComponent(markdown))),
        mime: 'text/markdown',
      })
    }

    const passed = assertionFailures.length === 0
    return {
      status: passed ? 'passed' : 'failed',
      latency_ms: Date.now() - start,
      summary: passed ? `"${story.name}" passed.` : `"${story.name}" failed ${assertionFailures.length} assertion(s).`,
      assertion_failures: assertionFailures,
      provider_session_url: null,
      error_message: null,
      evidence,
    }
  } catch (err) {
    return {
      status: 'error',
      latency_ms: Date.now() - start,
      summary: `Firecrawl runner error`,
      assertion_failures: [],
      provider_session_url: null,
      error_message: err instanceof Error ? err.message : String(err),
      evidence: [],
    }
  }
}

// ── Browserbase delegation (REST-based, Deno-compatible) ──────────────────
async function runBrowserbase(story: QaStory, apiKey: string): Promise<RunResult> {
  const start = Date.now()
  // Edge functions can't launch Playwright. Instead, we create a session
  // and return a link — the actual script execution happens via Browserbase's
  // own scheduling API or is deferred to the CLI runner.
  try {
    const res = await fetch('https://api.browserbase.com/v1/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bb-api-key': apiKey,
      },
      body: JSON.stringify({ keepAlive: false }),
    })
    if (!res.ok) {
      return {
        status: 'skipped',
        latency_ms: Date.now() - start,
        summary: 'Browserbase session creation requires CLI runner for full Playwright execution.',
        assertion_failures: [],
        provider_session_url: null,
        error_message: `HTTP ${res.status}`,
        evidence: [],
      }
    }
    const session = await res.json() as { id?: string; status?: string }
    const sessionUrl = session.id
      ? `https://app.browserbase.com/sessions/${session.id}`
      : null

    return {
      status: 'skipped',
      latency_ms: Date.now() - start,
      summary: 'Browserbase story delegated to CLI runner for full Playwright execution.',
      assertion_failures: [],
      provider_session_url: sessionUrl,
      error_message: null,
      evidence: [],
    }
  } catch (err) {
    return {
      status: 'error',
      latency_ms: Date.now() - start,
      summary: 'Browserbase delegation failed',
      assertion_failures: [],
      provider_session_url: null,
      error_message: err instanceof Error ? err.message : String(err),
      evidence: [],
    }
  }
}

// ── One story run, shared by manual and scheduled runs ───────────────────
// Both paths used to carry their own copy of this dispatch and of the run-row
// write, and the copies drifted (2026-12-14): a manual run never wrote the
// provider, and its error wording differed. One function each now.

/** Runs one story on its browser provider and returns the result. Writes nothing. */
async function dispatchStory(db: SupabaseClient, story: QaStory): Promise<RunResult> {
  const pid = story.project_id
  // Resolve API key: always derived from browser_provider (byok_provider is
  // an optional override for non-default key pools).
  const resolvedApiKey = await resolveStoryApiKey(db, story, pid)
  // Resolve the target URL: story.target_url → prompt URL → project settings → env.
  // Fail the run explicitly if nothing resolves — this surfaces a clear error
  // instead of silently scraping localhost.
  const resolvedTargetUrl = await resolveTargetUrl(db, story, pid)
  const provider = story.browser_provider

  if (!resolvedTargetUrl && (provider === 'firecrawl_actions' || provider === 'browserbase')) {
    return {
      status: 'error',
      latency_ms: 0,
      summary: 'Not run: this test has no page to open. Add its page address on Robot tests.',
      assertion_failures: [],
      provider_session_url: null,
      error_message: 'no_target_url',
      evidence: [],
    }
  }
  if (provider === 'firecrawl_actions' && isDirectFetchMode(story)) {
    // directFetch: bypass Firecrawl entirely — plain HTTP GET via Deno fetch().
    // Ideal for SSG/SSR pages (static exports, CDN-served HTML) where a headless
    // browser is unnecessary and Firecrawl's SCRAPE_TIMEOUT is unreliable.
    return await runDirectFetch(story, resolvedTargetUrl!)
  }
  if (provider === 'firecrawl_actions') {
    const key = resolvedApiKey ?? Deno.env.get('FIRECRAWL_API_KEY') ?? ''
    if (!key) {
      if (await readerMayRun(db, story, resolvedTargetUrl)) return await readWithoutFirecrawl(story, resolvedTargetUrl!)
      return {
        status: 'skipped',
        latency_ms: 0,
        summary: 'Not run: this app has no Firecrawl key. Add one in Settings, AI keys, or run `mushi keys add --provider firecrawl`.',
        assertion_failures: [],
        provider_session_url: null,
        error_message: FIRECRAWL_KEY_MISSING,
        evidence: [],
      }
    }
    return await firecrawlOrReader(db, story, key, resolvedTargetUrl!)
  }
  if (provider === 'browserbase') {
    const key = resolvedApiKey ?? Deno.env.get('BROWSERBASE_API_KEY') ?? ''
    if (!key) {
      return {
        status: 'skipped',
        latency_ms: 0,
        summary: 'Not run: this app has no Browserbase key. Add one in Settings, AI keys.',
        assertion_failures: [],
        provider_session_url: null,
        error_message: BROWSERBASE_KEY_MISSING,
        evidence: [],
      }
    }
    return await runBrowserbase(story, key)
  }
  // 'local' provider — must be run by CLI
  return {
    status: 'skipped',
    latency_ms: 0,
    summary: 'Not run here: this test runs on your own computer, with `mushi qa run`. To run it on a schedule, press Run in the cloud on Robot tests.',
    assertion_failures: [],
    provider_session_url: null,
    error_message: null,
    evidence: [],
  }
}

/** Writes a finished result onto its run row. */
async function persistRun(db: SupabaseClient, runId: string, result: RunResult, provider: string): Promise<void> {
  const { error } = await db.from('qa_story_runs').update({
    status: result.status,
    latency_ms: result.latency_ms,
    summary: result.summary,
    assertion_failures: result.assertion_failures,
    provider_session_url: result.provider_session_url,
    error_message: result.error_message,
    finished_at: new Date().toISOString(),
    provider,
  }).eq('id', runId)
  // Logged, not thrown: the run happened, and the abandoned-run sweep finishes a row left running.
  if (error) rlog.warn('failed to write run result', { runId, err: errorForLog(error) })
  // No evidence rows: nothing uploads the screenshot or page, so a row would only name a file that
  // does not exist (27,066 such rows by 2026-12-07). result.evidence stays in memory for the upload
  // that a retention rule and a cost estimate still have to approve.
}

/**
 * A run Firecrawl or the page reader stopped (no credits, no key or a refused one, the reader's rate limit)
 * did not run and says nothing about the app: the run row records it, and the story's status,
 * failure count, Slack thread and notifications stay as they were (no "failed", and no "recovered"
 * either). DID_NOT_RUN_ERRORS (_shared/check-outcome.ts) is also what the console reads.
 */
function leavesStoryStateAlone(result: RunResult): boolean {
  const why = result.error_message
  return !!why && (DID_NOT_RUN_ERRORS.has(why) || why === READER_UNAVAILABLE)
}

/**
 * Failures in a row after this run. Only a pass ends them: a timeout, or a skipped run (a `local`
 * story, Browserbase), did not see the page work, so the count stays and nothing says "recovered".
 */
function failuresInARow(status: RunResult['status'], before: number): number {
  if (status === 'failed' || status === 'error') return before + 1
  return status === 'passed' ? 0 : before
}

// ── Manual run helper ─────────────────────────────────────────────────────
// Executes a single story run for an *existing* pending run row (created by
// the POST /qa-stories/:sid/run API route). Updates that row in-place rather
// than inserting a new one, so the CLI / UI see the result immediately.
export async function executeManualRun(
  db: SupabaseClient,
  storyId: string,
  runId: string,
): Promise<Response> {
  rlog.info('manual_run_start', { storyId, runId })

  // Mark the existing pending row as 'running'
  await db.from('qa_story_runs').update({ status: 'running' }).eq('id', runId)

  const { data: story, error: storyErr } = await db
    .from('qa_stories')
    .select('*')
    .eq('id', storyId)
    .single()

  if (storyErr || !story) {
    await db.from('qa_story_runs').update({
      status: 'error',
      error_message: 'story_not_found',
      finished_at: new Date().toISOString(),
    }).eq('id', runId)
    return new Response(JSON.stringify({ error: 'story_not_found' }), { status: 404 })
  }

  // A manual run asks Firecrawl even while scheduled runs are paused for no credits
  // (pausedForNoCredits): pressing Run is how someone checks that credits are back, and a run
  // that passes ends the pause for the schedule too.
  const result = await dispatchStory(db, story)
  await persistRun(db, runId, result, story.browser_provider)

  if (leavesStoryStateAlone(result)) {
    rlog.info('manual_run_complete', { storyId, runId, status: result.status, storyStateKept: true })
    return new Response(JSON.stringify({ ok: true, status: result.status }), { status: 200 })
  }

  // Update story-level state so the UI card reflects the latest manual run immediately,
  // not just after the next cron tick. Mirror the cron path's increment semantics
  // (consecutive_failures + 1) so the Slack failure-backoff / threading / recovery-count
  // state machine stays in sync regardless of whether the run was manual or cron-driven.
  // A run Firecrawl stopped (no credits, a refused key) returned above, as on the scheduled path,
  // so it neither fails nor clears a failure (review 2026-12-14 M3).
  const { data: storyState } = await db
    .from('qa_stories')
    .select('consecutive_failures')
    .eq('id', storyId)
    .maybeSingle()
  const prevConsecutive = (storyState?.consecutive_failures as number | null) ?? 0
  await db.from('qa_stories').update({
    last_run_status: result.status,
    consecutive_failures: failuresInARow(result.status, prevConsecutive),
    ...(result.status === 'passed' ? { slack_failure_ts: null } : {}),
  }).eq('id', storyId)

  rlog.info('manual_run_complete', { storyId, runId, status: result.status })
  return new Response(JSON.stringify({ ok: true, status: result.status }), { status: 200 })
}

/**
 * What a run on the schedule changes beside its own row: the story's status and failure count, and
 * the messages to Slack, Discord and the plugins.
 */
async function afterScheduledRun(db: SupabaseClient, story: QaStory, runId: string, result: RunResult): Promise<void> {
  // No Firecrawl credits, or the reader could not run: see leavesStoryStateAlone.
  if (leavesStoryStateAlone(result)) return
  const pid = story.project_id
  const provider = story.browser_provider

  // ── Transition-aware, threaded Slack notifications ──────────────────
  // Policy (prevents hourly spam on persistent failures):
  //   pass→fail/error  : post a new rich Block Kit message, store thread ts
  //   consecutive fail : threaded reply on 1st, 3rd, 10th, then once/day
  //   fail→pass        : threaded "recovered after N failures" + reset state
  //   timeout/skipped  : no message, the failure before it stays open
  // Non-fatal: a missing Slack config never blocks the runner.
  const prevStatus = story.last_run_status
  const newStatus = result.status
  const isNowFailing = newStatus === 'failed' || newStatus === 'error'
  // The count, not only the last status: a timeout may stand between a failure and this run.
  const wasFailingBefore = story.consecutive_failures > 0 || prevStatus === 'failed' || prevStatus === 'error'
  const isRecovery = newStatus === 'passed' && wasFailingBefore

  // Update story state columns regardless of Slack config
  const newConsecutive = failuresInARow(newStatus, story.consecutive_failures)
  const stateUpdate: Record<string, unknown> = {
    last_run_status: newStatus,
    consecutive_failures: newConsecutive,
  }

  try {
    const { data: ps } = await db
      .from('project_settings')
      .select('slack_channel_id, slack_webhook_url, discord_webhook_url, notification_prefs')
      .eq('project_id', pid)
      .maybeSingle()

    // Check notification preference for this event type
    const prefs = (ps as Record<string, unknown> | null)?.notification_prefs as Record<string, unknown> | null ?? {}
    const prefKey = isRecovery ? 'qa_story.recovered' : 'qa_story.failed'
    if (prefs[prefKey] === false) {
      rlog.info('slack notif suppressed by notification_prefs', { storyId: story.id, prefKey })
      // Still persist state but skip the message
      await db.from('qa_stories').update(stateUpdate).eq('id', story.id)
      return
    }

    const adminBase = Deno.env.get('ADMIN_BASE_URL')?.replace(/\/$/, '') ?? ''
    const runUrl = adminBase
      ? `${adminBase}/qa-coverage?${new URLSearchParams({
          project: pid,
          story: story.id,
          run: runId,
        }).toString()}`
      : null
    const channelId = ps?.slack_channel_id ?? null
    const webhookUrl = ps?.slack_webhook_url ?? null
    const discordWebhookUrl = (ps as Record<string, unknown> | null)?.discord_webhook_url as string | null ?? null
    const hasSlack = !!(channelId || webhookUrl)

    if (hasSlack) {
      const { data: proj } = await db
        .from('projects')
        .select('name')
        .eq('id', pid)
        .maybeSingle()
      const projectName = (proj as { name?: string } | null)?.name ?? 'Unknown project'

      // Determine whether to notify and what kind
      const isNewFailure = isNowFailing && !wasFailingBefore
      const now = new Date()
      const lastNotified = story.last_notified_at ? new Date(story.last_notified_at) : null
      const hoursSinceLast = lastNotified
        ? (now.getTime() - lastNotified.getTime()) / 3_600_000
        : Infinity

      // For consecutive failures: notify on 1st, 3rd, 10th, then once/day
      const shouldNotifyRepeat = isNowFailing && wasFailingBefore && (
        newConsecutive === 3 ||
        newConsecutive === 10 ||
        hoursSinceLast >= 24
      )

      if (isNewFailure || shouldNotifyRepeat || isRecovery) {
        // Both chats get this text: no labelled link or mention in the name for either.
        const storyName = slackText(discordText(story.name, 200), 300)
        if (isRecovery) {
          // Post a threaded recovery message
          const recoveryText = `\u{1F7E2} QA story *${storyName}* recovered after ${story.consecutive_failures} consecutive failure(s).${runUrl ? ` <${runUrl}|View run>` : ''}`
          if (channelId && story.slack_failure_ts) {
            await sendBotMessage({ channel: channelId, text: recoveryText, threadTs: story.slack_failure_ts, db, projectId: pid })
          } else if (channelId) {
            await sendBotMessage({ channel: channelId, text: recoveryText, db, projectId: pid })
          } else if (webhookUrl) {
            await sendSlackText(webhookUrl, recoveryText)
          }
          if (discordWebhookUrl) {
            await sendDiscordNotification(discordWebhookUrl, recoveryText, { title: 'QA Story Recovered', color: 0x57f287 })
          }
          stateUpdate.slack_failure_ts = null
          stateUpdate.last_notified_at = now.toISOString()
        } else {
          // Failure notification — rich Block Kit for new failures, threaded reply for repeats
          const blocks = buildQaStoryRunBlocks({
            storyId: story.id,
            storyName: story.name,
            projectName,
            runId,
            status: newStatus as 'failed' | 'error',
            provider: provider,
            latencyMs: result.latency_ms,
            summary: result.summary,
            errorMessage: result.error_message,
            assertionFailures: result.assertion_failures,
            consecutiveFailures: newConsecutive,
            runUrl,
          })
          const failCount = result.assertion_failures?.length ?? 0
          const fallbackText = `\u26A0\uFE0F QA story *${storyName}* ${newStatus === 'error' ? 'errored' : `failed ${failCount} assertion(s)`} (run ${newConsecutive}).${runUrl ? ` <${runUrl}|View run>` : ''}`

          if (channelId) {
            const threadTs = isNewFailure ? null : (story.slack_failure_ts ?? null)
            const r = await sendBotMessage({ channel: channelId, blocks, text: fallbackText, threadTs, db, projectId: pid })
            // Store thread ts from first failure so we can thread follow-ups
            if (isNewFailure && r.ok && r.ts) {
              stateUpdate.slack_failure_ts = r.ts
            }
          } else if (webhookUrl) {
            await sendSlackText(webhookUrl, fallbackText)
          }
          if (discordWebhookUrl) {
            await sendDiscordNotification(discordWebhookUrl, fallbackText, { title: 'QA Story Failed', color: 0xed4245 })
          }
          stateUpdate.last_notified_at = now.toISOString()
          rlog.info('slack notif sent', { storyId: story.id, runId, consecutive: newConsecutive, isNew: isNewFailure })
        }
      } else {
        rlog.info('slack notif skipped (backoff)', { storyId: story.id, consecutive: newConsecutive, hoursSinceLast })
      }
    }
  } catch (slackErr) {
    rlog.warn('slack notif failed — non-fatal', { err: errorForLog(slackErr) })
  }

  // Persist notification state to qa_stories
  await db.from('qa_stories').update(stateUpdate).eq('id', story.id)

  // Fan-out to subscribed plugins (Discord, Teams, Cursor, Zapier…).
  // Best-effort — a plugin delivery failure never blocks the runner.
  const fanoutEvent = isNowFailing
    ? 'qa_story.failed' as const
    : isRecovery
      ? 'qa_story.recovered' as const
      : null

  if (fanoutEvent) {
    dispatchPluginEventDetached(db, pid, fanoutEvent, {
      story_id: story.id,
      story_name: story.name,
      run_id: runId,
      status: result.status,
      summary: result.summary,
      consecutive_failures: (stateUpdate.consecutive_failures as number | undefined) ?? 0,
    }).catch((err: unknown) => {
      rlog.warn('plugin fanout failed — non-fatal', { err: errorForLog(err) })
    })
  }

  rlog.info('story run complete', { storyId: story.id, runId, status: result.status })
}

/** A result the daily browser job brought (browser-pages.ts): stored like a scheduled run. */
async function storeBrowserRun(db: SupabaseClient, story: QaStory, result: RunResult): Promise<boolean> {
  const { data: run, error } = await db
    .from('qa_story_runs')
    .insert({ story_id: story.id, project_id: story.project_id, status: 'running' })
    .select('id')
    .single()
  if (error || !run) return false
  await persistRun(db, run.id, result, story.browser_provider)
  await afterScheduledRun(db, story, run.id, result)
  return true
}

// ── Main handler ──────────────────────────────────────────────────────────
Deno.serve(
  withSentry('qa-story-runner', async (req: Request) => {
    const auth = await authorizeServiceRoleOrGithubOidc(req, { serviceRoleCheck: requireServiceRoleAuth, policy: ROBOT_PAGES_OIDC_POLICY })
    if (!auth.ok) return auth.response

    const db = getServiceClient()
    // The credential decides, never the body: the browser job reaches its own entry and nothing below.
    if (auth.via === 'github_oidc') return await answerBrowserPages(req, db, { resolveTargetUrl, storeRun: storeBrowserRun })

    const now = new Date()

    // Check if this is a manual trigger with a specific story_id + run_id.
    // Manual triggers come from POST /qa-stories/:sid/run in the API route.
    // They create a pending run row and call us with the run_id so we can
    // update that row in-place instead of inserting a new cron run row.
    // Parse body only when JSON content-type is present (cron pings have no body).
    // Returns 400 with structured error if JSON is present but structurally invalid.
    let body: QaStoryRunnerBody = {}
    if (req.headers.get('content-type')?.includes('application/json')) {
      const parsedBody = await parseBody(QaStoryRunnerBodySchema, req)
      if (parsedBody instanceof Response) return parsedBody
      body = parsedBody.data
    }

    if (body.trigger === 'manual' && body.story_id && body.run_id) {
      return await executeManualRun(db, body.story_id, body.run_id)
    }

    // Manual runs are inserted pending, then this function is invoked in the
    // background. A 503 BOOT_ERROR never reaches executeManualRun, so the row
    // stays pending. Cron is every minute; sweep ones still pending after
    // 10 minutes. A sweep failure must not skip the stories that are due.
    const abandoned = await sweepAbandonedManualRuns(db, now, (message, fields) => {
      rlog.warn(message, fields)
    })
    if (abandoned > 0) rlog.info('abandoned manual runs', { failed: abandoned })

    // Scheduled runs: enabled and approved. pending_review and rejected
    // stories are not executed, even when enabled is still true
    // (20260602000002). Manual runs go through executeManualRun and are
    // not filtered here. The previous select embedded
    // `projects!inner(id, base_url:mushi_runtime_config!inner(config))`
    // which referenced a non-existent `projects → mushi_runtime_config`
    // foreign key (PostgREST returned PGRST200 → 500). The embedded
    // base_url was never read either — the per-run baseUrl falls through
    // to `Deno.env.get('DEFAULT_BASE_URL')` below — so the safest fix is
    // to drop the broken embed entirely. If we ever surface a per-project
    // base URL again, plumb it through `project_settings` (which already
    // has a real FK from `projects.id`).
    const { data: stories, error: storiesErr } = await db
      .from('qa_stories')
      .select('*')
      .eq('enabled', true)
      .eq('approval_status', 'approved')

    if (storiesErr) {
      // Truncate the message before logging and persisting — a transient Supabase
      // 522/pooler failure carries a ~20KB Cloudflare HTML page in `.message`.
      // Storing or logging that raw would pollute cron_runs, Supabase Logs, and
      // (incorrectly) Sentry with unreadable noise.
      const errMsg = (storiesErr.message ?? String(storiesErr)).slice(0, 500)

      if (isTransientDbConnectionError(storiesErr)) {
        // Transient infra failure (pooler reset, Cloudflare 522) — do NOT send
        // to Sentry. Route to Supabase Logs only, queryable via:
        //   metadata.parsed.event = "qa_transient_fetch_error"
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: 'warn',
            scope: 'mushi:qa-story-runner',
            event: 'qa_transient_fetch_error',
            msg: 'transient DB/network error fetching qa_stories — not an app bug',
            db_code: storiesErr.code ?? 'unknown',
            err_message: cleanText(errMsg),
          }),
        )
      } else {
        rlog.error('Failed to fetch qa_stories', {
          err: { ...storiesErr, message: errMsg },
        })
      }

      const failedRun = await startCronRun(db, 'qa-story-runner', 'cron')
      await failedRun.fail(new Error(errMsg))
      return new Response('Internal error', { status: 500 })
    }

    // Match schedules against the minute pg_cron checked, not the arrival
    // time: the tick only calls when a story is due that minute, so a call
    // pg_net delivers a minute late must not miss it.
    const matchAt = cronTickTime(body.tick, now)
    const dueStories = (stories ?? []).filter((s: QaStory) =>
      isApprovedForSchedule(s) &&
      cronMatches(s.schedule_cron ?? '*/15 * * * *', matchAt)
    )

    // Nothing due this minute: answer before writing a cron_runs row. The
    // pg_cron job only calls when mushi.qa_story_runner_has_work() says a
    // story may be due (2026-11-11 cost audit), so this is the rare tick
    // where its looser check and cronMatches disagree.
    if (dueStories.length === 0) {
      rlog.info('no stories due', { total: stories?.length ?? 0 })
      return new Response(JSON.stringify({ ok: true, data: { due: 0, abandoned } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // 2026-05-24: previous code called `startCronRun('qa-story-runner')` —
    // missing the `db` first argument and destructuring `cronRunId` instead
    // of the actual `runId`/`finish`/`fail` shape the helper exposes. That
    // crashed the isolate at runtime ("'qa-story-runner'.from is not a
    // function") and the platform served 500s. The previously-deployed
    // version (v19) predated this bug, which is why the redeploy from the
    // Sentry-fix sweep was the first time the cron path actually executed
    // it. Pinning the call to the helper's real signature.
    const cronRun = await startCronRun(db, 'qa-story-runner', 'cron')
    rlog.info('qa-story-runner invoked', { jobName: 'qa-story-runner' })

    try {
      rlog.info('stories due', { total: stories?.length ?? 0, due: dueStories.length })

      // Rate-limit by project
      const projectCounts: Record<string, number> = {}

      for (const story of dueStories) {
        const pid = story.project_id
        projectCounts[pid] = (projectCounts[pid] ?? 0) + 1
        if (projectCounts[pid] > MAX_CONCURRENT_PER_PROJECT) {
          // Write a skipped run
          await db.from('qa_story_runs').insert({
            story_id: story.id,
            project_id: pid,
            status: 'skipped',
            latency_ms: 0,
            summary: `Not run: ${MAX_CONCURRENT_PER_PROJECT} tests of this app were already running. It tries again at its next time.`,
            error_message: 'rate_limited',
          })
          continue
        }

        // A story only the CLI can run gets one skipped run a day, not one per tick.
        if (edgeCannotRun(story.browser_provider) && (await skippedAlreadyToday(db, story.id, now))) {
          continue
        }

        // Firecrawl said the account has no credits: wait before asking again (firecrawl-credits.ts).
        // A passive story on an operator's app still runs, through the page reader (page-reader.ts).
        if (
          story.browser_provider === 'firecrawl_actions' && !isDirectFetchMode(story) && (await pausedForNoCredits(db, story.id, now)) &&
          !(await readerMayRun(db, story, await resolveTargetUrl(db, story, pid)))
        ) {
          continue
        }

        // Insert a 'running' row so the UI shows live status
        const { data: runRow, error: runInsertErr } = await db
          .from('qa_story_runs')
          .insert({ story_id: story.id, project_id: pid, status: 'running' })
          .select('id')
          .single()

        if (runInsertErr || !runRow) {
          rlog.warn('failed to insert run row', { storyId: story.id, err: runInsertErr })
          continue
        }

        const runId: string = runRow.id
        const provider = story.browser_provider
        const result = await dispatchStory(db, story)
        await persistRun(db, runId, result, provider)

        await afterScheduledRun(db, story, runId, result)
      }

      await cronRun.finish({
        rowsAffected: dueStories.length,
        metadata: { total: stories?.length ?? 0, due: dueStories.length },
      })
      return new Response(JSON.stringify({ ok: true, due: dueStories.length }), {
        headers: { 'Content-Type': 'application/json' },
      })
    } catch (err) {
      rlog.error('qa-story-runner fatal error', { err: err as Record<string, unknown> })
      await cronRun.fail(err)
      return new Response('Internal error', { status: 500 })
    }
  }),
)
