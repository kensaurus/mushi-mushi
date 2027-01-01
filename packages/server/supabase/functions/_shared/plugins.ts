import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { noAnswer } from './no-answer.ts'
import { assertResolvesPublic, assertSafeOutboundUrl, privateNamesAllowed, runtimeLookup } from './inventory-guards.ts'
import { cursorKeyForNewWork, onCursorKey } from './cursor-keys.ts'
import { noAgentStart } from './ai-scan/no-agent.ts'
import { safetyCheck, type SafetyVerdict } from './safety-stops.ts'
import { selfPickBlock } from './autofix-brakes.ts'
import { loadFixOutcomeStrata } from './fix-outcome-strata-db.ts'
import { reportHeld } from './team-card-gate.ts'
import { untrustedBlock, untrustedNote } from './untrusted-fence.ts'
import {
  CursorApiError,
  cancelCursorRun,
  createCursorAgentV1,
  deterministicCursorAgentId,
  extractCursorPrUrl,
  getCursorAgent,
  getCursorRun,
  mapCursorRunStatus,
} from './cursor-cloud.ts'

const pluginLog = log.child('plugins')

export interface PluginHooks {
  beforeClassify?(report: Record<string, unknown>): Promise<Record<string, unknown>>
  afterClassify?(report: Record<string, unknown>, classification: Record<string, unknown>): Promise<void>
  onReportCreated?(report: Record<string, unknown>): Promise<void>
  onStatusChanged?(report: Record<string, unknown>, oldStatus: string, newStatus: string): Promise<void>
}

interface PluginRecord {
  plugin_name: string
  plugin_version: string
  config: Record<string, unknown> | null
  execution_order: number
}

const PLUGIN_TIMEOUT = 5000

export async function getActivePlugins(db: SupabaseClient, projectId: string): Promise<PluginRecord[]> {
  const { data } = await db
    .from('project_plugins')
    .select('plugin_name, plugin_version, config, execution_order')
    .eq('project_id', projectId)
    .eq('is_active', true)
    .order('execution_order', { ascending: true })

  return data ?? []
}

export async function executePluginHook<T>(
  plugins: PluginRecord[],
  hookName: string,
  args: unknown[],
): Promise<T | undefined> {
  let result: unknown

  for (const plugin of plugins) {
    try {
      const hookFn = resolveBuiltinHook(plugin.plugin_name, hookName, plugin.config)
      if (!hookFn) continue

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Plugin ${plugin.plugin_name} timed out`)), PLUGIN_TIMEOUT),
      )

      result = await Promise.race([hookFn(...args), timeoutPromise])
    } catch (err) {
      pluginLog.error('Plugin hook failed', { plugin: plugin.plugin_name, hook: hookName, err: errorForLog(err) })
    }
  }

  return result as T | undefined
}

function resolveBuiltinHook(
  pluginName: string,
  hookName: string,
  _config: Record<string, unknown> | null,
): ((...args: unknown[]) => Promise<unknown>) | null {
  // Built-in plugin implementations
  if (pluginName === 'severity-auto-escalation' && hookName === 'afterClassify') {
    return async (report: unknown, _classification: unknown) => {
      void report
    }
  }
  if (pluginName === 'sla-tracker' && hookName === 'onStatusChanged') {
    return async (report: unknown, _oldStatus: unknown, _newStatus: unknown) => {
      void report
    }
  }
  return null
}

// ============================================================
// D1: Webhook plugin dispatcher
//
// Marketplace plugins are stand-alone HTTPS services. We POST a signed
// JSON envelope to each subscribed plugin, then log the delivery
// (status + http code + duration) into `plugin_dispatch_log`. Failures
// are *not* retried inline — the row stays `pending` and a separate
// cron worker (out of scope for D1) can reprocess at leisure. This
// keeps the request path latency-bounded.
// ============================================================

/**
 * Server-side plugin bus event names. Keep in sync with the public union in
 * `packages/plugin-sdk/src/types.ts` and `KNOWN_EVENTS` in its
 * `event-schema.ts` — a contract test (`plugin-event-union.test.ts`) pins the
 * two together.
 *
 * `reward.*` events are listed here for the SDK's benefit, but they do NOT
 * travel through `dispatchPluginEvent`: the rewards program delivers them
 * through its own host-webhook channel (`_shared/reward-webhooks.ts`
 * `dispatchRewardWebhook`, configured per project under Rewards → Webhook).
 * A marketplace plugin subscribed to `reward.*` receives nothing; that is a
 * documented decision, not a gap to "fix" by wiring them into this bus.
 *
 * `report.commented`, `report.dedup_grouped` and `sla.breached` currently have
 * no emitter either (seeded into marketplace `subscribes` lists only).
 */
export type MushiEventName =
  | 'report.created'
  | 'report.classified'
  | 'report.status_changed'
  | 'report.commented'
  | 'report.dedup_grouped'
  // Fix lifecycle. `fix.requested` fires when the fix-worker hands a report to
  // a CLOUD agent (cursor_cloud / github_cloud_agent); the payload carries the
  // vendor ids so a subscriber can track the run without re-dispatching it.
  | 'fix.requested'
  | 'fix.proposed'
  | 'fix.applied'
  | 'fix.failed'
  | 'judge.score_recorded'
  | 'sla.breached'
  // QA Coverage (story monitoring)
  | 'qa_story.failed'
  | 'qa_story.recovered'
  // Rewards program (P1+) — see the note above: delivered via reward-webhooks.ts
  | 'reward.points_awarded'
  | 'reward.tier_changed'
  | 'reward.payout_requested'
  | 'reward.payout_paid'
  // Skill pipelines (cloud mode step dispatch)
  | 'skill_pipeline.step.dispatched'
  // Linear issue sync (webhooks-linear): fired for every Issue create/update
  // so plugin-sdk subscribers can mirror tracker state.
  | 'linear.issue.updated'

/** Plugins that deliver human notifications (vs automation). Only these are
 *  gated by the console's per-event notification toggles. */
const NOTIFICATION_PLUGIN_SLUGS = new Set(['slack', 'slack-app', 'discord', 'teams', 'msteams'])

/** Bus event → notification_prefs key (NotificationPrefsMatrix). Events with
 *  no entry (report.created, judge.score_recorded, …) have no toggle and
 *  always deliver. `false` suppresses; absent = enabled. */
const NOTIFICATION_EVENT_PREF_KEYS: Record<string, string> = {
  'report.classified': 'report.classified',
  'fix.proposed': 'fix.pr_opened',
  'fix.failed': 'fix.failed',
  'fix.applied': 'fix.merged',
  'qa_story.failed': 'qa_story.failed',
  'qa_story.recovered': 'qa_story.recovered',
}

interface WebhookPlugin {
  plugin_slug: string
  webhook_url: string
  webhook_secret_vault_ref: string | null
  subscribed_events: string[]
}

const DISPATCH_TIMEOUT_MS = 8_000
const RESPONSE_EXCERPT_MAX = 512

/**
 * Fire-and-forget plugin dispatch that SURVIVES the response returning.
 * Callers used `void dispatchPluginEvent(...)`, which let the isolate tear
 * down mid-delivery — and deliveries dropped that way never reached
 * plugin_dispatch_log, so the retry sweep couldn't see them either
 * (2026-08-16 audit P2-4). EdgeRuntime.waitUntil keeps the isolate alive
 * until delivery completes; outside the edge runtime (vitest/deno test) it
 * degrades to the old detached-promise behavior.
 */
export function dispatchPluginEventDetached(
  db: SupabaseClient,
  projectId: string,
  event: MushiEventName | string,
  data: unknown,
): Promise<void> {
  const p = dispatchPluginEvent(db, projectId, event, data)
  // Guarded copy for waitUntil: attaching .catch here also marks `p` handled,
  // so a bare (un-chained) call never surfaces as an unhandled rejection.
  const guarded = p.catch((err) => {
    pluginLog.warn('Detached plugin dispatch failed', {
      projectId,
      event,
      err: errorForLog(err),
    })
  })
  const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } })
    .EdgeRuntime
  if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(guarded)
  // Return the ORIGINAL promise so call sites can keep their site-specific
  // .catch / .then logging.
  return p
}

/**
 * Fills the fields the plugin SDK documents (packages/plugin-sdk/src/types.ts)
 * from the ones the call sites send: `newStatus` on report.status_changed (sent
 * as `report.status`) and `fix.pullRequestUrl` on fix events (sent as
 * `fix.prUrl`), plus `fix.status` from the event name. Without it Jira transitions, the Linear state map and PagerDuty
 * resolve never ran, and no plugin showed a PR link (2026-10-29).
 */
export function normalizePluginEventData(event: string, data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data
  const d: Record<string, unknown> = { ...(data as Record<string, unknown>) }
  if (event === 'report.status_changed' && d.newStatus === undefined) {
    const report = d.report as Record<string, unknown> | undefined
    if (report && typeof report.status === 'string') d.newStatus = report.status
  }
  const fix = d.fix as Record<string, unknown> | undefined
  if (fix && typeof fix === 'object') {
    const next: Record<string, unknown> = { ...fix }
    if (next.pullRequestUrl === undefined && typeof next.prUrl === 'string') next.pullRequestUrl = next.prUrl
    // Only fix.requested sent a status; Discord and Teams cards showed an empty
    // "Fix status" field. The event name says it: fix.proposed → "proposed".
    const fromEvent = /^fix\.(proposed|applied|failed)$/.exec(event)?.[1]
    if (next.status === undefined && fromEvent) next.status = fromEvent
    d.fix = next
  }
  return d
}

export async function dispatchPluginEvent(
  db: SupabaseClient,
  projectId: string,
  event: MushiEventName | string,
  data: unknown,
): Promise<void> {
  data = normalizePluginEventData(event, data)
  const { data: rows, error } = await db
    .from('project_plugins')
    .select('plugin_slug, webhook_url, webhook_secret_vault_ref, subscribed_events, config')
    .eq('project_id', projectId)
    .eq('is_active', true)

  if (error) {
    pluginLog.warn('Failed to read project_plugins for dispatch', { projectId, event, error: errorForLog(error) })
    return
  }

  const allPlugins = (rows ?? []) as Array<WebhookPlugin & { config?: Record<string, unknown> | null }>
  let subscribedPlugins = allPlugins.filter(
    (p) => p.subscribed_events.length === 0 || p.subscribed_events.includes('*') || p.subscribed_events.includes(event),
  )

  // A report on hold (team-card-gate.ts): its fix events carry the pull request link and a summary or
  // error, and say nothing without them, so none goes out. A hold that cannot be read counts as one.
  if (subscribedPlugins.length > 0 && event.startsWith('fix.')) {
    const reportId = (data as { report?: { id?: unknown } } | null | undefined)?.report?.id
    if (typeof reportId !== 'string' || (await reportHeld(db, reportId).catch(() => true))) return
  }

  // Honor the console NotificationPrefsMatrix (project_settings.notification_prefs)
  // for NOTIFICATION-type plugins only. Automation plugins (cursor-cloud-agent,
  // jira, linear, github-issues, …) keep firing regardless — a "notifications"
  // toggle must not silently disable issue creation or agent dispatch.
  const prefKey = NOTIFICATION_EVENT_PREF_KEYS[event]
  if (prefKey && subscribedPlugins.some((p) => NOTIFICATION_PLUGIN_SLUGS.has(p.plugin_slug))) {
    const { data: ps } = await db
      .from('project_settings')
      .select('notification_prefs')
      .eq('project_id', projectId)
      .maybeSingle()
    const settingsRow = ps as { notification_prefs?: Record<string, unknown> | null } | null
    const prefs = (settingsRow?.notification_prefs ?? {}) as Record<string, unknown>
    let muted = prefs[prefKey] === false
    // report.classified additionally honors the severity floor, matching the
    // direct Slack/Discord/Teams cards in classify-report and fast-filter.
    // NOTE: report_severity_min is a key INSIDE the notification_prefs JSONB,
    // not a project_settings column — selecting it as a column errors (42703)
    // and would silently disable this whole gate.
    const severityMin = typeof prefs['report_severity_min'] === 'string'
      ? (prefs['report_severity_min'] as string)
      : null
    if (!muted && event === 'report.classified' && severityMin) {
      const severity = (data as { classification?: { severity?: unknown } } | null | undefined)
        ?.classification?.severity
      const rank = cursorSeverityRank(severity) ?? 0
      const minRank = cursorSeverityRank(severityMin) ?? 1
      muted = rank < minRank
    }
    if (muted) {
      subscribedPlugins = subscribedPlugins.filter((p) => !NOTIFICATION_PLUGIN_SLUGS.has(p.plugin_slug))
    }
  }

  const tasks: Promise<unknown>[] = []

  // Skill pipelines: dispatch to Cursor Cloud even without a marketplace plugin
  // row — credentials live in Integrations → Cursor Cloud
  // (project_settings.cursor_api_key_ref). This is in ADDITION to (not instead
  // of) any other subscribed plugins, so a project with a Discord/Teams webhook
  // subscribed to this event still receives the fan-out below.
  if (
    event === 'skill_pipeline.step.dispatched' &&
    !subscribedPlugins.some((p) => p.plugin_slug === CURSOR_AGENT_SLUG)
  ) {
    tasks.push(deliverCursorAgent(db, projectId, event, data, {
      plugin_slug: CURSOR_AGENT_SLUG,
      subscribed_events: [event],
      config: null,
    }))
  }

  for (const p of subscribedPlugins) {
    // Cursor Cloud Agent uses direct REST dispatch — no webhook hop needed.
    if (p.plugin_slug === CURSOR_AGENT_SLUG && CURSOR_EVENTS.has(event)) {
      tasks.push(deliverCursorAgent(db, projectId, event, data, {
        plugin_slug: p.plugin_slug,
        subscribed_events: p.subscribed_events,
        config: p.config ?? null,
      }))
    } else if (p.webhook_url) {
      // All other plugins use the HMAC-signed webhook path.
      tasks.push(deliverOne(db, projectId, event, data, p))
    }
  }

  await Promise.all(tasks)
}

// ──────────────────────────────────────────────────────────────────────────
// Cursor Cloud Agent: direct REST dispatch (no intermediate webhook hop)
// ──────────────────────────────────────────────────────────────────────────

interface CursorPluginRow {
  plugin_slug: string
  subscribed_events: string[]
  config: Record<string, unknown> | null
}

const CURSOR_AGENT_SLUG = 'cursor-cloud-agent'
const CURSOR_EVENTS = new Set([
  'report.classified',
  'qa_story.failed',
  'fix.requested',
  'skill_pipeline.step.dispatched',
])
const CURSOR_SEVERITY_RANK: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 }

/** Rank of a severity name, or undefined. Own keys only: `in` and plain
 *  indexing also accept "toString" / "constructor" and return a function. */
export function cursorSeverityRank(severity: unknown): number | undefined {
  return typeof severity === 'string' && Object.hasOwn(CURSOR_SEVERITY_RANK, severity)
    ? CURSOR_SEVERITY_RANK[severity]
    : undefined
}

async function resolveVaultRef(db: SupabaseClient, ref: string): Promise<string> {
  if (!ref) return ''
  if (!ref.startsWith('vault://')) return ref
  const vaultName = ref.slice('vault://'.length)
  const { data: vaultData } = await db.rpc('vault_lookup', { secret_name: vaultName })
  return typeof vaultData === 'string' ? vaultData : ''
}

async function resolveCursorCredentials(
  db: SupabaseClient,
  projectId: string,
  pluginConfig: Record<string, unknown> | null,
): Promise<{ apiKeyRef: string; fromPlugin: boolean; model: string; autoCreatePR: boolean }> {
  // No iteration cap: one dispatch is one Cursor v1 run, so the plugin's
  // max_iterations and project_settings.cursor_max_iterations are retired
  // (owner decision 2026-10-10) and not read.
  const cfg = pluginConfig ?? {}
  let apiKeyRef = typeof cfg.api_key_ref === 'string' ? cfg.api_key_ref : ''
  const fromPlugin = apiKeyRef !== ''
  // No built-in default: an empty model is refused before any agent starts
  // (cursorPluginRefusal), never sent to a model nobody chose.
  let model = typeof cfg.model === 'string' ? cfg.model.trim() : ''
  let autoCreatePR = cfg.auto_create_pr !== false

  if (!apiKeyRef || !model) {
    const { data: settings } = await db
      .from('project_settings')
      .select('cursor_api_key_ref, cursor_default_model, cursor_auto_create_pr')
      .eq('project_id', projectId)
      .maybeSingle()
    const row = settings as {
      cursor_api_key_ref?: string | null
      cursor_default_model?: string | null
      cursor_auto_create_pr?: boolean | null
    } | null
    if (!apiKeyRef) {
      apiKeyRef = row?.cursor_api_key_ref ?? ''
      if (row?.cursor_default_model) model = row.cursor_default_model.trim()
      if (row?.cursor_auto_create_pr === false) autoCreatePR = false
    } else if (row?.cursor_default_model) {
      // The plugin's own key with no model of its own: the app's model, not a default.
      model = row.cursor_default_model.trim()
    }
  }

  return { apiKeyRef, fromPlugin, model, autoCreatePR }
}

/**
 * Start one Cursor agent for a plugin dispatch. The key is the plugin's own
 * (its config) or the app's Integrations key. When Cursor refuses the
 * Integrations key (401/403) the agent is started once more on the key the
 * app's fixes use without it (cursor-keys.ts onCursorKey), as the cloud
 * dispatch does; the plugin's own key is the user's choice and is never
 * swapped. Answers the result and the key that started the agent.
 * @internal Exported for tests.
 */
export async function createOnPluginCursorKey<T>(
  db: SupabaseClient,
  projectId: string,
  o: { apiKey: string; fromPlugin: boolean; repoUrl: string },
  create: (apiKey: string) => Promise<T>,
): Promise<{ value: T; apiKey: string }> {
  if (o.fromPlugin) return { value: await create(o.apiKey), apiKey: o.apiKey }
  const done = await onCursorKey(
    async ({ skipLegacy }) =>
      skipLegacy ? cursorKeyForNewWork(db, projectId, { repoUrl: o.repoUrl, skipLegacy: true }) : { key: o.apiKey, keyId: null, source: 'legacy' },
    (key) => create(key.key),
  )
  // Never null here: the first pick is the key the caller already holds.
  if (!done) throw new Error('Cursor API key not configured')
  return { value: done.value, apiKey: done.key.key }
}

/** A report the Cursor plugin reads before it starts an agent on its own. */
const PLUGIN_REPORT_COLUMNS =
  'source, proactive_trigger, confidence, custom_metadata, summary, title, description, stage1_model, stage2_model, stage2_confidence:stage2_analysis->confidence, stage2_content_claim:stage2_analysis->>contentClaim, env_platform:environment->>platform'

/**
 * Why the Cursor plugin must not start this agent, or null. Every agent it
 * starts opens a pull request, so: a model someone chose (never a built-in
 * default), "Pause: Coding agents" and the app's safety stops (ADR 0092), and
 * for a report it picks on its own (report.classified) the lane rules: a kind
 * of report whose fixes usually ship (ADR 0134), about code, not content
 * (autofix-brakes.ts selfPickBlock).
 * @internal Exported for tests.
 */
export async function cursorPluginRefusal(
  db: SupabaseClient,
  projectId: string,
  event: string,
  data: unknown,
  model: string,
  deps: { safety?: (db: SupabaseClient, projectId: string) => Promise<SafetyVerdict> } = {},
): Promise<string | null> {
  if (!model.trim()) {
    return 'No Cursor model is chosen for this plugin or this app, and Mushi Mushi never lets Cursor pick one. Choose one in Integrations > Cursor Cloud.'
  }
  const safety = await (deps.safety ?? ((d, p) => safetyCheck(d, p, 'fix', { log: pluginLog, tryAgain: true })))(db, projectId)
  if (!safety.allowed) return safety.reason
  const noAgent = await noAgentStart(db, projectId)
  if (noAgent) return noAgent.reason
  if (event !== 'report.classified') return null
  const reportId = (data as { report?: { id?: unknown } } | null)?.report?.id
  if (typeof reportId !== 'string' || !reportId) return 'The classified report has no id, so it was not checked.'
  const { data: row, error } = await db.from('reports').select(PLUGIN_REPORT_COLUMNS).eq('id', reportId).eq('project_id', projectId).maybeSingle()
  if (error || !row) return 'The report could not be read, so no agent started.'
  const r = row as Record<string, unknown>
  return selfPickBlock({
    source: (r.source as string | null) ?? null,
    platform: typeof r.env_platform === 'string' ? r.env_platform : null,
    proactive_trigger: (r.proactive_trigger as string | null) ?? null,
    confidence: typeof r.confidence === 'number' ? r.confidence : null,
    custom_metadata: (r.custom_metadata as Record<string, unknown> | null) ?? null,
    stage2_analysis: { confidence: r.stage2_confidence, contentClaim: r.stage2_content_claim },
    summary: (r.summary as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    description: (r.description as string | null) ?? null,
    stage1_model: typeof r.stage1_model === 'string' ? r.stage1_model : null,
    stage2_model: typeof r.stage2_model === 'string' ? r.stage2_model : null,
  }, { strata: await loadFixOutcomeStrata(db) })
}

/** One line in the plugin's delivery log for an agent that did not start. Best effort, never retried. */
async function logCursorNotStarted(db: SupabaseClient, projectId: string, event: string, refusal: string): Promise<void> {
  try {
    await db.from('plugin_dispatch_log').insert({
      delivery_id: crypto.randomUUID(),
      project_id: projectId,
      plugin_slug: CURSOR_AGENT_SLUG,
      event,
      attempt: 1,
      status: 'error',
      http_status: null,
      response_excerpt: `Not started: ${refusal}`.slice(0, 512),
      duration_ms: 0,
      next_retry_at: null,
      payload_digest: await sha256Hex(JSON.stringify({ event, projectId, refusal: true })),
    })
  } catch { /* dispatch log is best-effort */ }
}

/**
 * What a plugin agent works on: a report, or for `qa_story.failed` the story (before 2026-12-30 that was
 * report "unknown"). Null: nothing to fix yet, because the run ended without a result (`error`: no key,
 * no page, a service was down) or names no story.
 */
function cursorPluginTask(projectId: string, event: string, data: unknown): { id: string; prompt: string } | null {
  const d = (data ?? {}) as { report?: { id?: string }; story_id?: unknown; story_name?: unknown; summary?: unknown; status?: unknown }
  if (event === 'qa_story.failed') {
    if (typeof d.story_id !== 'string' || !d.story_id || d.status === 'error') return null
    return {
      id: d.story_id,
      prompt: [
        `A robot test (QA story) failed in Mushi Mushi project ${projectId}.`,
        `Story ID: ${d.story_id}`,
        untrustedNote(['content']),
        untrustedBlock('content', [d.story_name, d.summary].filter((t) => typeof t === 'string' && t).join('\n'), { max: 1_000 }),
        `Please find out why the test fails, identify the root cause in this repository, and open the pull request as a DRAFT with a minimal fix.`,
        `Do not change the test to make it pass, do not refactor unrelated code and never merge.`,
      ].join('\n'),
    }
  }
  const reportId = d.report?.id ?? 'unknown'
  return {
    id: reportId,
    prompt: [
      `Mushi Mushi dispatched a ${event} event for project ${projectId}.`,
      `Report ID: ${reportId}`,
      `Please investigate the reported issue, identify the root cause in this repository, and open the pull request as a DRAFT with a minimal fix.`,
      `Title the PR "fix: <short summary> (MUSHI-${reportId})" and include "Mushi report: ${reportId}" in the description. Do not refactor unrelated code and never merge.`,
    ].join('\n'),
  }
}

const QA_AGENT_WAIT_MS = 24 * 60 * 60 * 1000

/**
 * Whether a failed robot test may start a paid agent. The event comes with every failed run of every story,
 * and an outage fails them all at once, while no other limit counts these agents. So an app gets no new one
 * while its last one still runs or started in the last 24 hours, and a story gets one once. Failures that
 * arrive together all read the same last start, so they get the same `seed`, and Cursor accepts one agent id
 * only once. What cannot be read starts nothing: the next failed run asks again.
 */
async function qaAgentTurn(db: SupabaseClient, projectId: string, digest: string, apiKey: string): Promise<{ seed: string } | { wait: string }> {
  const { data, error } = await db
    .from('plugin_dispatch_log')
    .select('id, http_status, response_excerpt, payload_digest, created_at')
    .eq('project_id', projectId)
    .eq('plugin_slug', CURSOR_AGENT_SLUG)
    .eq('event', 'qa_story.failed')
    .eq('status', 'ok')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) return { wait: 'the earlier agents could not be read' }
  const rows = (data ?? []) as Array<{ id: number; http_status: number | null; response_excerpt: string | null; payload_digest: string; created_at: string }>
  const last = rows[0]
  if (!last) return { seed: `plugin:${projectId}:qa_story.failed:first` }
  if (Date.now() - Date.parse(last.created_at) < QA_AGENT_WAIT_MS) return { wait: 'an agent for a robot test of this app started in the last 24 hours' }
  if (rows.some((r) => r.http_status !== 409 && r.payload_digest === digest)) return { wait: 'this test had its agent already' }
  const agentId = /agentId=(bc-[0-9a-f-]+)/.exec(last.response_excerpt ?? '')?.[1]
  if (agentId) {
    try {
      const { latestRunId } = await getCursorAgent({ apiKey }, agentId)
      if (latestRunId && mapCursorRunStatus((await getCursorRun({ apiKey }, agentId, latestRunId)).status) === 'working') {
        return { wait: 'the last agent for a robot test of this app still runs' }
      }
    } catch (err) {
      // Deleted, or started on another account's key: it does not hold up the next one.
      if (!(err instanceof CursorApiError && [401, 403, 404].includes(err.status))) return { wait: 'the last agent could not be read' }
    }
  }
  return { seed: `plugin:${projectId}:qa_story.failed:after:${last.id}` }
}

async function deliverCursorAgent(
  db: SupabaseClient,
  projectId: string,
  event: MushiEventName | string,
  data: unknown,
  plugin: CursorPluginRow,
): Promise<void> {
  const { apiKeyRef, fromPlugin, model, autoCreatePR } = await resolveCursorCredentials(
    db,
    projectId,
    plugin.config,
  )

  // Skill pipeline steps carry their own payload shape; everything else is a
  // report-shaped event. Both go through the v1 client (_shared/cursor-cloud.ts).
  if (event === 'skill_pipeline.step.dispatched') {
    const resolvedApiKey = await resolveVaultRef(db, apiKeyRef)
    await deliverSkillPipelineStep(db, projectId, data, {
      apiKey: resolvedApiKey,
      fromPlugin,
      model,
      autoCreatePR,
    })
    return
  }

  const apiKey = apiKeyRef

  if (!apiKey) {
    pluginLog.warn('Cursor plugin skipped: missing api_key_ref', { projectId })
    return
  }

  // `fix.requested` emitted by the fix-worker's first-class cursor_cloud path
  // already carries the vendor agent id — that agent exists; never start a
  // second one for the same fix. (plugin-cursor-cloud applies the same guard.)
  const maybeDispatched = data as { fix?: { externalAgentId?: unknown }; externalAgentId?: unknown } | null
  if (
    event === 'fix.requested' &&
    (typeof maybeDispatched?.fix?.externalAgentId === 'string' ||
      typeof maybeDispatched?.externalAgentId === 'string')
  ) {
    pluginLog.info('Cursor plugin: fix.requested already dispatched by fix-worker — skipping', { projectId })
    return
  }

  // Fetch the project's GitHub repo URL so the Cursor REST API knows which
  // codebase to work in (required: repos[].url).
  const { data: projSettings } = await db
    .from('project_settings')
    .select('github_repo_url')
    .eq('project_id', projectId)
    .single()
  const repoUrl = (projSettings as { github_repo_url?: string | null } | null)?.github_repo_url ?? ''
  if (!repoUrl) {
    pluginLog.warn('Cursor plugin skipped: github_repo_url not configured for project', {
      projectId,
      hint: 'Configure GitHub integration under Admin → Integrations so the agent knows which repo to fix.',
    })
    return
  }

  const cfg = plugin.config ?? {}
  // An unknown threshold falls back to critical.
  const minRank = cursorSeverityRank(cfg.severity_threshold) ?? CURSOR_SEVERITY_RANK.critical!

  // Severity gate for report.classified
  if (event === 'report.classified') {
    const d = data as { classification?: { severity?: unknown } } | null
    const rank = cursorSeverityRank(d?.classification?.severity) ?? 0
    if (rank < minRank) return
  }

  const task = cursorPluginTask(projectId, event, data)
  if (!task) {
    // No row in the delivery log: the Marketplace page would count one failed delivery an hour.
    pluginLog.info('Cursor plugin did not start an agent: the test ended without a result', { projectId, event })
    return
  }

  const refusal = await cursorPluginRefusal(db, projectId, event, data, model)
  if (refusal) {
    pluginLog.info('Cursor plugin did not start an agent', { projectId, event, refusal })
    await logCursorNotStarted(db, projectId, event, refusal)
    return
  }

  const resolvedApiKey = await resolveVaultRef(db, apiKey)
  if (!resolvedApiKey) {
    pluginLog.warn('Cursor plugin: API key not configured (Integrations → Cursor Cloud)', { projectId })
    return
  }

  const { id: subjectId, prompt } = task
  const digest = await sha256Hex(JSON.stringify({ event, projectId, reportId: subjectId }))
  // Idempotent per (project, event, report): a retried delivery of the same
  // event re-uses the agent id and gets Cursor's 409 agent_id_conflict
  // instead of a second agent burning credit.
  let agentIdSeed = `plugin:${projectId}:${event}:${subjectId}`
  const gotNone = (why: string) =>
    pluginLog.info('Cursor plugin: a failed robot test got no agent', { projectId, storyId: subjectId, story: (data as { story_name?: unknown }).story_name, why })
  if (event === 'qa_story.failed') {
    const turn = await qaAgentTurn(db, projectId, digest, resolvedApiKey)
    if ('wait' in turn) return gotNone(turn.wait)
    agentIdSeed = turn.seed
  }
  const deliveryId = crypto.randomUUID()
  const start = Date.now()
  let dispatchStatus: 'ok' | 'error' = 'error'
  let httpStatus: number | null = null
  let agentId: string | null = null
  let alreadyStarted = false
  let excerpt = ''

  try {
    const agentIdFor = await deterministicCursorAgentId(agentIdSeed)
    const { value: created } = await createOnPluginCursorKey(db, projectId, { apiKey: resolvedApiKey, fromPlugin, repoUrl }, (key) =>
      createCursorAgentV1(
        { apiKey: key },
        {
          prompt,
          repoUrl,
          agentId: agentIdFor,
          name: `Mushi Mushi ${event} ${subjectId.slice(0, 8)}`,
          model,
          autoCreatePR,
          skipReviewerRequest: true,
          envVars: {
            MUSHI_PROJECT_ID: projectId,
            [event === 'qa_story.failed' ? 'MUSHI_STORY_ID' : 'MUSHI_REPORT_ID']: subjectId,
            MUSHI_EVENT: event,
          },
        },
      ))
    httpStatus = created.httpStatus
    agentId = created.agent.id
    dispatchStatus = 'ok'
    const prUrl = extractCursorPrUrl(created.run)
    excerpt = prUrl ? `prUrl=${prUrl}` : ''
  } catch (err) {
    if (err instanceof CursorApiError) {
      httpStatus = err.status
      if (err.status === 409 && err.code === 'agent_id_conflict') {
        // Already dispatched for this report, or for a robot test that failed at the same moment:
        // a success, and the log says that nothing new started.
        agentId = await deterministicCursorAgentId(agentIdSeed)
        dispatchStatus = 'ok'
        alreadyStarted = true
        if (event === 'qa_story.failed') gotNone('another robot test of this app got the agent')
      }
    }
    excerpt = String(err).slice(0, 512)
  }

  const durationMs = Date.now() - start

  try {
    await db.from('plugin_dispatch_log').insert({
      delivery_id: deliveryId,
      project_id: projectId,
      plugin_slug: CURSOR_AGENT_SLUG,
      event,
      attempt: 1,
      status: dispatchStatus,
      http_status: httpStatus,
      response_excerpt: agentId ? `agentId=${agentId}${alreadyStarted ? ' (started earlier, no new agent)' : ''}` : (excerpt || null),
      duration_ms: durationMs,
      next_retry_at: null,
      payload_digest: digest,
    })
  } catch { /* dispatch log is best-effort */ }

  if (dispatchStatus === 'ok' && agentId) {
    pluginLog.info('Cursor Cloud Agent dispatched', { projectId, event, agentId, durationMs })
  } else {
    pluginLog.warn('Cursor Cloud Agent dispatch failed', { projectId, event, excerpt })
  }
}

interface SkillPipelineStepPayload {
  runId: string
  stepIndex: number
  skillSlug: string
  contextPacket: string
  projectId: string
}

async function deliverSkillPipelineStep(
  db: SupabaseClient,
  projectId: string,
  data: unknown,
  opts: { apiKey: string; fromPlugin: boolean; model: string; autoCreatePR: boolean },
): Promise<void> {
  const d = data as SkillPipelineStepPayload
  if (!d?.runId || d.stepIndex === undefined || !d.skillSlug) {
    pluginLog.warn('Skill pipeline dispatch skipped: invalid payload', { projectId })
    return
  }

  let resolvedApiKey = opts.apiKey
  if (opts.apiKey.startsWith('vault://')) {
    const vaultName = opts.apiKey.slice('vault://'.length)
    const { data: vaultData } = await db.rpc('vault_lookup', { secret_name: vaultName })
    resolvedApiKey = typeof vaultData === 'string' ? vaultData : ''
  }
  if (!resolvedApiKey) {
    await failSkillPipelineStep(db, d, 'Cursor API key not configured')
    return
  }

  const { data: projSettings } = await db
    .from('project_settings')
    .select('github_repo_url')
    .eq('project_id', projectId)
    .single()
  const repoUrl = (projSettings as { github_repo_url?: string | null } | null)?.github_repo_url ?? ''
  if (!repoUrl) {
    await failSkillPipelineStep(db, d, 'GitHub repo URL not configured — set it under Integrations')
    return
  }

  const prompt = [
    `# Mushi Mushi Skill Pipeline — Step ${d.stepIndex + 1}`,
    ``,
    `Skill: \`${d.skillSlug}\``,
    `Pipeline run: ${d.runId}`,
    ``,
    `You are executing step ${d.stepIndex + 1} of a Mushi Mushi skill pipeline.`,
    `When done, call the Mushi Mushi MCP tool \`checkin_pipeline_step\` with runId, stepIndex, and status.`,
    ``,
    `─── Context Packet ────────────────────────────────────────────────────`,
    ``,
    (d.contextPacket ?? '').slice(0, 32_000),
  ].join('\n')

  // A model someone chose, and no pause or safety stop (ADR 0092): else the step fails with the reason.
  const refusal = await cursorPluginRefusal(db, projectId, 'skill_pipeline.step.dispatched', data, opts.model)
  if (refusal) {
    await failSkillPipelineStep(db, d, refusal.slice(0, 500))
    await logCursorNotStarted(db, projectId, 'skill_pipeline.step.dispatched', refusal)
    return
  }

  // A run cancelled from the console must not start (or keep) an agent
  // (console QA #24): check before creating one, and again after.
  if (!(await skillRunIsOpen(db, d.runId))) {
    pluginLog.info('Skill pipeline step not dispatched: run is closed', { runId: d.runId, stepIndex: d.stepIndex })
    return
  }

  const deliveryId = crypto.randomUUID()
  const start = Date.now()
  let agentId: string | null = null
  let runId: string | null = null
  let httpStatus: number | null = null
  let excerpt = ''

  // v1 has no `target.branchName`; the prompt asks for the branch instead.
  const branchHint = `mushi/skill-${d.skillSlug.slice(0, 24)}-${d.runId.slice(0, 8)}`
  const promptWithBranch = `${prompt}\n\nPush your work to a branch named \`${branchHint}\` and open the pull request as a DRAFT.`
  const agentIdSeed = `skill-pipeline:${d.runId}:${d.stepIndex}`
  try {
    const stepAgentId = await deterministicCursorAgentId(agentIdSeed)
    const started = await createOnPluginCursorKey(db, projectId, { apiKey: resolvedApiKey, fromPlugin: opts.fromPlugin, repoUrl }, (key) =>
      createCursorAgentV1(
        { apiKey: key },
        {
          prompt: promptWithBranch,
          repoUrl,
          agentId: stepAgentId,
          name: `Mushi Mushi skill ${d.skillSlug.slice(0, 40)} #${d.stepIndex + 1}`,
          model: opts.model,
          autoCreatePR: opts.autoCreatePR,
          skipReviewerRequest: true,
        },
      ))
    // The run is stopped (below) with the key that started it.
    resolvedApiKey = started.apiKey
    const created = started.value
    agentId = created.agent.id
    runId = created.run?.id ?? null
    httpStatus = created.httpStatus
  } catch (err) {
    if (err instanceof CursorApiError && err.status === 409 && err.code === 'agent_id_conflict') {
      // Retried delivery for a step that is already running — idempotent.
      agentId = await deterministicCursorAgentId(agentIdSeed)
      httpStatus = err.status
    } else {
      excerpt = String(err).slice(0, 512)
      await failSkillPipelineStep(db, d, excerpt.slice(0, 500))
      return
    }
  }

  const now = new Date().toISOString()
  if (agentId && runId && !(await skillRunIsOpen(db, d.runId))) {
    // Cancelled while the agent was being created: stop it right away.
    try {
      await cancelCursorRun({ apiKey: resolvedApiKey }, agentId, runId)
    } catch (err) {
      pluginLog.warn('Cursor run cancel after pipeline abort failed', { runId: d.runId, err: errorForLog(err) })
    }
    return
  }
  if (agentId) {
    await db
      .from('skill_pipeline_step_runs')
      .update({
        status: 'running',
        agent_ref: agentId,
        notes: `Cursor Cloud agent dispatched (model: ${opts.model})`,
        updated_at: now,
      })
      .eq('run_id', d.runId)
      .eq('step_index', d.stepIndex)
      // A cancel closes open steps as skipped; never reopen one.
      .in('status', ['pending', 'running'])
  }

  try {
    await db.from('plugin_dispatch_log').insert({
      delivery_id: deliveryId,
      project_id: projectId,
      plugin_slug: CURSOR_AGENT_SLUG,
      event: 'skill_pipeline.step.dispatched',
      attempt: 1,
      status: agentId ? 'ok' : 'error',
      http_status: httpStatus,
      response_excerpt: agentId ? `agentId=${agentId}` : excerpt,
      duration_ms: Date.now() - start,
      next_retry_at: null,
      payload_digest: await sha256Hex(JSON.stringify({ runId: d.runId, stepIndex: d.stepIndex })),
    })
  } catch { /* best-effort */ }

  if (agentId) {
    pluginLog.info('Skill pipeline step dispatched to Cursor Cloud', {
      projectId,
      runId: d.runId,
      stepIndex: d.stepIndex,
      agentId,
    })
  }
}

async function skillRunIsOpen(db: SupabaseClient, runId: string): Promise<boolean> {
  const { data } = await db.from('skill_pipeline_runs').select('status').eq('id', runId).maybeSingle()
  const status = (data as { status?: string } | null)?.status
  return status === 'pending' || status === 'running'
}

async function failSkillPipelineStep(
  db: SupabaseClient,
  d: SkillPipelineStepPayload,
  notes: string,
): Promise<void> {
  const now = new Date().toISOString()
  pluginLog.warn('Skill pipeline step dispatch failed', { runId: d.runId, stepIndex: d.stepIndex, notes })
  await db
    .from('skill_pipeline_step_runs')
    .update({ status: 'failed', finished_at: now, updated_at: now, notes })
    .eq('run_id', d.runId)
    .eq('step_index', d.stepIndex)
  await db
    .from('skill_pipeline_runs')
    .update({ status: 'failed', finished_at: now })
    .eq('id', d.runId)
    .in('status', ['pending', 'running'])
}

// ──────────────────────────────────────────────────────────────────────────
// Signed webhook transport — SINGLE source of truth for the SSRF guard, the
// header set, and the HMAC signing used by BOTH the first dispatch
// (deliverOne, below) and the plugin-dispatch-retry cron. Before this was
// extracted the retry worker hand-rolled its own header set and emitted only
// the legacy X-Mushi-* pair, so every replayed delivery failed Standard
// Webhooks verification and bypassed the SSRF guard entirely
// (2026-08-16 audit C2/H4). Change signing here and both paths move together.
// ──────────────────────────────────────────────────────────────────────────

export interface SignedWebhookHeaderInput {
  secret: string
  event: MushiEventName | string
  projectId: string
  pluginSlug: string
  /** Reused VERBATIM on retries — Standard Webhooks receivers dedupe on it. */
  deliveryId: string
  /** The exact bytes that are signed AND sent. Never re-serialise this: the
   *  signature and payload_digest are over these bytes, not over the object. */
  rawBody: string
  /** Signing instant (ms). Defaults to now, and MUST be fresh on a retry —
   *  receivers reject webhook-timestamp outside a ±5 minute window, so
   *  replaying the original timestamp would fail every late retry. */
  nowMs?: number
  /** Retry sequence number. Emits X-Mushi-Retry-Attempt only when set, so the
   *  first-dispatch header set stays byte-identical to what it was before. */
  retryAttempt?: number
}

export async function buildSignedWebhookHeaders(
  input: SignedWebhookHeaderInput,
): Promise<Record<string, string>> {
  const t = input.nowMs ?? Date.now()
  const sig = await signHmac(input.secret, `${t}.${input.rawBody}`)
  // Standard Webhooks: webhook-id=<deliveryId>, webhook-timestamp=<unix-secs>,
  // webhook-signature=v1,<base64-hmac> where payload = "${id}.${ts}.${body}"
  const stdTimestamp = String(Math.floor(t / 1000))
  const stdSig = await signHmacBase64(
    input.secret,
    `${input.deliveryId}.${stdTimestamp}.${input.rawBody}`,
  )
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    // Legacy X-Mushi-* headers (kept for back-compat)
    'X-Mushi-Event': input.event,
    'X-Mushi-Signature': `t=${t},v1=${sig}`,
    'X-Mushi-Project': input.projectId,
    'X-Mushi-Plugin': input.pluginSlug,
    'X-Mushi-Delivery': input.deliveryId,
    // Standard Webhooks (https://www.standardwebhooks.com/) headers
    'webhook-id': input.deliveryId,
    'webhook-timestamp': stdTimestamp,
    'webhook-signature': `v1,${stdSig}`,
  }
  if (input.retryAttempt !== undefined) {
    headers['X-Mushi-Retry-Attempt'] = String(input.retryAttempt)
  }
  return headers
}

export interface SignedWebhookRequest extends SignedWebhookHeaderInput {
  url: string
  timeoutMs?: number
}

export interface SignedWebhookResult {
  /** 'blocked' = the SSRF guard rejected the URL. Callers MUST treat this as
   *  terminal: a URL resolving to a private/loopback target does not become
   *  safe on the next retry. */
  status: 'ok' | 'error' | 'timeout' | 'blocked'
  httpStatus: number | null
  durationMs: number
  excerpt: string
}

/** Guard → sign → POST → excerpt the response. Never throws. */
export async function postSignedWebhook(req: SignedWebhookRequest): Promise<SignedWebhookResult> {
  const safeUrl = assertSafeOutboundUrl(req.url, {})
  if (!safeUrl.ok) {
    return {
      status: 'blocked',
      httpStatus: null,
      durationMs: 0,
      excerpt: (safeUrl.reason ?? 'unsafe_url').slice(0, RESPONSE_EXCERPT_MAX),
    }
  }

  const headers = await buildSignedWebhookHeaders(req)

  const start = Date.now()
  let status: SignedWebhookResult['status'] = 'error'
  let httpStatus: number | null = null
  let excerpt = ''

  // One time limit for the name lookup and the request.
  const controller = new AbortController()
  const tm = setTimeout(() => controller.abort(), req.timeoutMs ?? DISPATCH_TIMEOUT_MS)
  try {
    if (!privateNamesAllowed()) await assertResolvesPublic(safeUrl.url.hostname, runtimeLookup(), controller.signal)
    const res = await fetch(req.url, {
      method: 'POST',
      headers,
      body: req.rawBody,
      signal: controller.signal,
      // The host check above covers this URL only; a 3xx to an internal
      // address must not be followed (it would also carry the signature).
      redirect: 'manual',
    })
    httpStatus = res.status
    const text = await res.text().catch(() => '')
    excerpt = text.slice(0, RESPONSE_EXCERPT_MAX)
    status = res.ok ? 'ok' : 'error'
  } catch (err) {
    const privateHost = String(err).includes('outbound-blocked: PRIVATE_HOST')
    if (privateHost) status = 'blocked'
    else if (controller.signal.aborted) status = 'timeout'
    if (!privateHost) pluginLog.warn('plugin address got no answer', { err: errorForLog(err) })
    excerpt = privateHost ? 'PRIVATE_HOST' : noAnswer('The plugin’s server', err, { address: true })
  } finally {
    clearTimeout(tm)
  }

  return { status, httpStatus, durationMs: Date.now() - start, excerpt }
}

async function deliverOne(
  db: SupabaseClient,
  projectId: string,
  event: MushiEventName | string,
  data: unknown,
  plugin: WebhookPlugin,
): Promise<void> {
  const deliveryId = crypto.randomUUID()
  const occurredAt = new Date().toISOString()
  const envelope = { event, deliveryId, occurredAt, projectId, pluginSlug: plugin.plugin_slug, data }
  const rawBody = JSON.stringify(envelope)
  const digest = await sha256Hex(rawBody)

  const secret = plugin.webhook_secret_vault_ref
    ? await loadSecret(db, plugin.webhook_secret_vault_ref)
    : null

  if (!secret) {
    try {
      await db.from('plugin_dispatch_log').insert({
        delivery_id: deliveryId,
        project_id: projectId,
        plugin_slug: plugin.plugin_slug,
        event,
        status: 'skipped',
        response_excerpt: 'missing_secret',
        payload_digest: digest,
      })
    } catch { /* dispatch log is best-effort */ }
    return
  }

  const result = await postSignedWebhook({
    url: plugin.webhook_url,
    secret,
    event,
    projectId,
    pluginSlug: plugin.plugin_slug,
    deliveryId,
    rawBody,
  })

  // SSRF guard rejection is terminal — no payload is stored, so the retry
  // cron never picks it up.
  if (result.status === 'blocked') {
    try {
      await db.from('plugin_dispatch_log').insert({
        delivery_id: deliveryId,
        project_id: projectId,
        plugin_slug: plugin.plugin_slug,
        event,
        status: 'error',
        response_excerpt: result.excerpt,
        payload_digest: digest,
      })
    } catch { /* dispatch log is best-effort */ }
    return
  }

  const status: 'ok' | 'error' | 'timeout' = result.status
  const httpStatus = result.httpStatus
  const excerpt = result.excerpt
  const durationMs = result.durationMs

  // Non-ok deliveries are stored as 'pending' with a retry timestamp so the
  // plugin-dispatch-retry cron can replay them with exponential backoff.
  const isFinal = status === 'ok'
  const persistedStatus = isFinal ? 'ok' : 'pending'
  const next_retry_at = isFinal ? null : new Date(Date.now() + 30_000).toISOString()

  try {
    await db.from('plugin_dispatch_log').insert({
      delivery_id: deliveryId,
      project_id: projectId,
      plugin_slug: plugin.plugin_slug,
      event,
      attempt: 1,
      status: persistedStatus,
      http_status: httpStatus,
      response_excerpt: excerpt || null,
      duration_ms: durationMs,
      next_retry_at,
      // Store the EXACT signed bytes so the retry cron can replay the original
      // envelope instead of fabricating one (2026-08-16 audit C2). Only kept
      // for retryable rows — terminal rows above are never replayed.
      // REQUIRES migration 20260816120000; deploy that first or this insert
      // throws on the unknown column and the swallowing catch below loses the
      // failure row entirely.
      payload: isFinal ? null : rawBody,
      payload_digest: digest,
    })
  } catch { /* dispatch log is best-effort */ }

  try {
    await db.from('project_plugins')
      .update({ last_delivery_at: new Date().toISOString(), last_delivery_status: status })
      .eq('project_id', projectId)
      .eq('plugin_slug', plugin.plugin_slug)
  } catch { /* last-delivery stamp is best-effort */ }
}

async function loadSecret(db: SupabaseClient, ref: string): Promise<string | null> {
  const name = ref.startsWith('vault://') ? ref.slice('vault://'.length) : ref
  const { data, error } = await db.rpc('vault_lookup', { secret_name: name })
  if (error) {
    pluginLog.warn('vault_lookup failed for plugin secret', { error: errorForLog(error) })
    return null
  }
  return typeof data === 'string' ? data : null
}

// ──────────────────────────────────────────────────────────────────────────
// Public test-delivery helper (used by the admin POST /:slug/test-event route)
// ──────────────────────────────────────────────────────────────────────────

export interface TestDeliveryResult {
  ok: boolean
  httpStatus: number | null
  durationMs: number
  excerpt: string
}

/**
 * Fire a `test.delivery` event at the plugin's webhook URL.
 * Identical signing logic to `deliverOne` — the envelope is signed and the
 * result is written to `plugin_dispatch_log` so it appears in the dispatch
 * table in the UI.
 */
export async function sendTestDelivery(
  db: SupabaseClient,
  projectId: string,
  slug: string,
): Promise<TestDeliveryResult> {
  const { data: row, error } = await db
    .from('project_plugins')
    .select('webhook_url, webhook_secret_vault_ref, plugin_slug, plugin_name')
    .eq('project_id', projectId)
    .or(`plugin_slug.eq.${slug},plugin_name.eq.${slug}`)
    .maybeSingle()

  if (error || !row) {
    return { ok: false, httpStatus: null, durationMs: 0, excerpt: error?.message ?? 'Plugin not found' }
  }
  if (!row.webhook_url) {
    return { ok: false, httpStatus: null, durationMs: 0, excerpt: 'Plugin has no webhook URL' }
  }

  const deliveryId = crypto.randomUUID()
  const occurredAt = new Date().toISOString()
  const pluginSlug = row.plugin_slug ?? row.plugin_name
  const event = 'test.delivery'
  const envelope = { event, deliveryId, occurredAt, projectId, pluginSlug, data: { test: true } }
  const rawBody = JSON.stringify(envelope)
  const digest = await sha256Hex(rawBody)

  const secret = row.webhook_secret_vault_ref
    ? await loadSecret(db, row.webhook_secret_vault_ref)
    : null

  if (!secret) {
    try {
      await db.from('plugin_dispatch_log').insert({
        delivery_id: deliveryId,
        project_id: projectId,
        plugin_slug: pluginSlug,
        event,
        attempt: 1,
        status: 'skipped',
        response_excerpt: 'missing_secret',
        payload_digest: digest,
      })
    } catch { /* dispatch log is best-effort */ }
    return { ok: false, httpStatus: null, durationMs: 0, excerpt: 'missing_secret' }
  }

  // The real dispatch's sender, so a successful test delivery proves the
  // production path: same checks, same headers, same signature.
  const { status, httpStatus, durationMs, excerpt } = await postSignedWebhook({
    url: row.webhook_url,
    secret,
    event,
    projectId,
    pluginSlug,
    deliveryId,
    rawBody,
  })
  if (status === 'blocked') return { ok: false, httpStatus: null, durationMs: 0, excerpt: `blocked: ${excerpt}` }

  try {
    await db.from('plugin_dispatch_log').insert({
      delivery_id: deliveryId,
      project_id: projectId,
      plugin_slug: pluginSlug,
      event,
      attempt: 1,
      status,
      http_status: httpStatus,
      response_excerpt: excerpt || null,
      duration_ms: durationMs,
      next_retry_at: null,
      payload_digest: digest,
    })
  } catch { /* dispatch log is best-effort */ }

  try {
    await db.from('project_plugins')
      .update({ last_delivery_at: new Date().toISOString(), last_delivery_status: status })
      .eq('project_id', projectId)
      .or(`plugin_slug.eq.${pluginSlug},plugin_name.eq.${pluginSlug}`)
  } catch { /* last-delivery stamp is best-effort */ }

  return { ok: status === 'ok', httpStatus, durationMs, excerpt }
}

async function signHmac(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload))
  return toHex(new Uint8Array(sig))
}

/** Standard Webhooks signature format: base64(HMAC_SHA256(secret, payload)) */
async function signHmacBase64(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload))
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
}

async function sha256Hex(payload: string): Promise<string> {
  const enc = new TextEncoder()
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(payload))
  return toHex(new Uint8Array(buf))
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
