/**
 * _shared/integration-probes.ts
 *
 * Canonical per-integration probe logic. Used by two callers:
 *   1. POST /v1/admin/health/integration/:kind  — manual trigger from the UI
 *   2. integration-health-probe edge function   — 15-min pg_cron sweep
 *
 * Each probe does the smallest authenticated request against the provider
 * (cheapest possible model call, HEAD-equivalent, or no-op event) and returns
 * a structured { status, detail, httpStatus, latencyMs }.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

import { HEALTH_PROBE_ANTHROPIC_MODEL, HEALTH_PROBE_OPENAI_MODEL } from './models.ts'
import { isOperatorProject } from './operator-gate.ts'
import { platformGithubTokenFor } from './github.ts'
import { resolveRoutingSecrets } from './routing-secrets.ts'
import { customerHostFetch, safeFetch } from './inventory-guards.ts'
import { publicFetch } from './safe-fetch.ts'
import { isCodebaseIndexFailing } from './sweep-error-classifier.ts'
import { dereferenceMaybeVault } from './settings-secrets.ts'
import { resolveLlmKey } from './byok.ts'
import { recordLlmUsage } from './llm-usage.ts'
import { cursorKeyForNewWork, describeCursorKey, type CursorKeyPick } from './cursor-keys.ts'
import { aiProviderForProject } from './ai-provider.ts'
import { isSlackChannelUnusable } from './slack.ts'
import { platformLangfuseHost } from './langfuse-host.ts'
import { checkFailed } from './no-answer.ts'
import { cleanText } from './clean-text.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'

// Deno global — declared only where consumed (edge functions).
declare const Deno: { env: { get(name: string): string | undefined } }

// ──────────────────────────────────────────────────────────────────────────
// Public types
// ──────────────────────────────────────────────────────────────────────────

export type IntegrationKind =
  | 'sentry'
  | 'langfuse'
  | 'github'
  | 'anthropic'
  | 'openai'
  | 'jira'
  | 'linear'
  | 'github_issues'
  | 'pagerduty'
  | 'reward_webhook'
  | 'claude_code_agent'
  | 'cursor_cloud'
  | 'slack'
  | 'vercel'

export const PLATFORM_KINDS: IntegrationKind[] = ['sentry', 'langfuse', 'github', 'anthropic', 'openai']
/** Fix-agent integrations stored in project_settings (Integrations → Cursor Cloud / Claude Code). */
export const FIX_AGENT_KINDS: IntegrationKind[] = ['cursor_cloud', 'claude_code_agent']
/** Ticket/project-management integrations with vault-backed credentials in project_settings. */
export const TICKET_INTEGRATION_KINDS: IntegrationKind[] = ['linear']
export const ROUTING_KINDS: IntegrationKind[] = ['jira', 'github_issues', 'pagerduty', 'reward_webhook']
/** Deploy-preview integrations stored as project_integrations rows (Vercel). */
export const DEPLOY_KINDS: IntegrationKind[] = ['vercel']
/** Notification channels with a read-only probe (Slack: auth.test, posts nothing). */
export const NOTIFICATION_PROBE_KINDS: IntegrationKind[] = ['slack']
/**
 * Every kind POST /v1/admin/health/integration/:kind can probe. Linear and
 * Vercel were missing, so their cards' Test button always got a bare
 * BAD_KIND and no health row was ever written for them.
 */
export const ALL_INTEGRATION_KINDS: IntegrationKind[] = [
  ...PLATFORM_KINDS,
  ...FIX_AGENT_KINDS,
  ...TICKET_INTEGRATION_KINDS,
  ...ROUTING_KINDS,
  ...DEPLOY_KINDS,
  ...NOTIFICATION_PROBE_KINDS,
]

export interface ProbeResult {
  status: 'ok' | 'degraded' | 'down' | 'unknown'
  detail: string
  httpStatus: number
  latencyMs: number
}

/**
 * `integration_health_history.http_status` for a probe: the vendor's status,
 * or null when no response came back (0). The radar's provider_key_invalid
 * reads it to tell a rejected key (401) from an outage.
 */
export function historyHttpStatus(probe: Pick<ProbeResult, 'httpStatus'>): number | null {
  return Number.isInteger(probe.httpStatus) && probe.httpStatus >= 100 && probe.httpStatus <= 599 ? probe.httpStatus : null
}

/** Subset of project_settings used for platform probes. */
export interface PlatformSettings {
  sentry_org_slug?: string | null
  sentry_auth_token_ref?: string | null
  langfuse_host?: string | null
  langfuse_public_key_ref?: string | null
  langfuse_secret_key_ref?: string | null
  github_repo_url?: string | null
  github_installation_token_ref?: string | null
  cursor_api_key_ref?: string | null
  cursor_default_model?: string | null
  claude_api_key_ref?: string | null
  /** UUID of vault secret containing the per-project Slack bot token (xoxb-*). */
  slack_bot_token_ref?: string | null
  /** Channel Mushi posts report cards to; the probe checks it still takes posts. */
  slack_channel_id?: string | null
  // ── Linear (vault-backed, replaces project_integrations.config for 'linear') ──
  /** Vault ref for a static Linear Personal API key (lin_api_*). */
  linear_api_key_ref?: string | null
  /** Vault ref for a Linear OAuth 2.0 access token. Takes precedence over api key. */
  linear_access_token_ref?: string | null
  /** Vault ref for the Linear OAuth 2.0 refresh token. */
  linear_refresh_token_ref?: string | null
  /** Display name of the connected Linear workspace (non-secret). */
  linear_workspace_name?: string | null
  /** Linear team UUID for default issue creation. */
  linear_team_id?: string | null
  /** Vault ref for the HMAC secret returned by Linear's webhookCreate (for inbound webhooks). */
  linear_webhook_secret_ref?: string | null
  /** Vault ref for the app actor token minted via actor=app OAuth install (agent mode). */
  linear_actor_token_ref?: string | null
}

// ──────────────────────────────────────────────────────────────────────────
// Vault helper
// ──────────────────────────────────────────────────────────────────────────

// Resolves `vault://<name>` refs (and legacy raw values); one implementation
// shared with the webhook and settings routes.
export { dereferenceMaybeVault }

// ──────────────────────────────────────────────────────────────────────────
// Main probe dispatcher
// ──────────────────────────────────────────────────────────────────────────

/**
 * Probe one integration. Returns the probe result including timing.
 *
 * @param kind            - One of the IntegrationKind values.
 * @param db              - Supabase service-role client (for vault deref).
 * @param settings        - Row from project_settings (platform integrations).
 * @param routingConfig   - Row from project_integrations.config (routing providers).
 */
/** The pooled key a fix would use for `provider`; null when none or unreadable. Never spends the budget. */
async function pooledKey(db: SupabaseClient, projectId: string | undefined, provider: 'cursor' | 'anthropic'): Promise<string | null> {
  if (!projectId) return null
  try {
    return (await resolveLlmKey(db, projectId, provider, { purpose: 'probe' }))?.key ?? null
  } catch {
    return null
  }
}

/**
 * What a Langfuse key check's HTTP status means. 401/403: this host refused
 * these keys. Keys belong to one Langfuse region (EU, US, Japan, HIPAA), so
 * the usual cause is keys from another region, or keys deleted there.
 */
export function langfuseProbeVerdict(httpStatus: number, host: string): { status: ProbeResult['status']; detail: string } {
  if (httpStatus >= 200 && httpStatus < 300) return { status: 'ok', detail: '' }
  if (httpStatus === 401 || httpStatus === 403) {
    return {
      status: 'down',
      detail: `Keys rejected for this host (${host}, HTTP ${httpStatus}). Langfuse keys work only in the region that made them: check the host (cloud, us.cloud or jp.cloud.langfuse.com) and that the keys still exist.`,
    }
  }
  return { status: 'degraded', detail: `HTTP ${httpStatus}` }
}

/** Plain words for a request the address check refused, or null for any other error. */
function blockedAddressText(err: unknown): string | null {
  const reason = /outbound-blocked: (\w+)/.exec(String(err))?.[1]
  if (!reason) return null
  if (reason === 'PRIVATE_HOST') return 'Not called: the name leads to a private address. Use a public https address.'
  if (reason === 'DNS_FAILED') return 'Not called: looking up the host name took too long.'
  if (reason.includes('REDIRECT')) return 'The address redirects. Enter the address it redirects to.'
  return `Not called: the address is not allowed (${reason}). Use a public https address.`
}

const SERVICE: Partial<Record<IntegrationKind, string>> = {
  sentry: 'Sentry', langfuse: 'Langfuse', anthropic: 'Anthropic', openai: 'OpenAI', github: 'GitHub', linear: 'Linear', jira: 'Jira',
  github_issues: 'GitHub', pagerduty: 'PagerDuty', vercel: 'Vercel', reward_webhook: 'Your webhook', cursor_cloud: 'Cursor', slack: 'Slack',
}
/** Kinds whose address a person typed, so they can check it. */
const OWN_ADDRESS: readonly string[] = ['langfuse', 'jira', 'reward_webhook']

/** What the card and its history say when a check threw. The error holds the whole address, so only the log gets it, cleaned. */
function whyNoResult(kind: IntegrationKind, err: unknown, httpStatus: number, service = SERVICE[kind] ?? 'The service'): string {
  log.warn('connection check failed', { kind, httpStatus, err: errorForLog(err) })
  return blockedAddressText(err) ?? checkFailed(service, err, httpStatus, { address: OWN_ADDRESS.includes(kind) })
}

export async function probeIntegration(
  kind: IntegrationKind,
  db: SupabaseClient,
  settings: PlatformSettings,
  routingConfig: Record<string, unknown> = {},
  projectId?: string,
): Promise<ProbeResult> {
  const start = Date.now()
  let status: ProbeResult['status'] = 'unknown'
  let detail = ''
  let httpStatus = 0
  // Routing tokens live in Vault as `vault://` refs; probe with the value.
  routingConfig = await resolveRoutingSecrets(db, routingConfig)

  try {
    if (kind === 'sentry') {
      const token = await dereferenceMaybeVault(db, settings.sentry_auth_token_ref ?? null)
      const org = settings.sentry_org_slug
      if (!token || !org) {
        detail = 'Set sentry_org_slug and sentry_auth_token in Integrations to enable health checks.'
      } else {
        const res = await fetch(
          `https://sentry.io/api/0/organizations/${encodeURIComponent(org)}/`,
          { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) },
        )
        httpStatus = res.status
        status = res.ok
          ? 'ok'
          : res.status === 401 || res.status === 403
            ? 'down'
            : 'degraded'
        if (!res.ok) detail = `HTTP ${res.status}`
      }

    } else if (kind === 'langfuse') {
      // The platform's env keys only ever go to the platform's own host. A
      // tenant-set langfuse_host gets the tenant's own keys or nothing, and is
      // called through safeFetch (public https, redirects re-checked).
      const platformHost = platformLangfuseHost()
      const tenantHost = settings.langfuse_host?.trim() || null
      const tenantPub = await dereferenceMaybeVault(db, settings.langfuse_public_key_ref ?? null)
      const tenantSec = await dereferenceMaybeVault(db, settings.langfuse_secret_key_ref ?? null)
      let host = platformHost
      let pub = ''
      let sec = ''
      if (tenantPub && tenantSec) {
        host = tenantHost ?? platformHost
        pub = tenantPub
        sec = tenantSec
      } else if (!tenantHost) {
        pub = Deno.env.get('LANGFUSE_PUBLIC_KEY') ?? ''
        sec = Deno.env.get('LANGFUSE_SECRET_KEY') ?? ''
      }
      if (!pub || !sec) {
        detail = tenantHost
          ? 'Add Langfuse public + secret keys for your Langfuse host.'
          : 'Add Langfuse public + secret keys (or set env vars on the host).'
      } else {
        // /api/public/projects answers only to a valid key pair for this host
        // (the project the keys belong to). /api/public/health needs no auth,
        // so keys deleted in the 2026-11-28 US→JP move still read "ok" there
        // for glot.it and mushi-mushi while every trace was refused with 401.
        const auth = btoa(`${pub}:${sec}`)
        const url = `${host.replace(/\/$/, '')}/api/public/projects`
        const init = { headers: { Authorization: `Basic ${auth}` } }
        const res = host === platformHost
          ? await fetch(url, { ...init, signal: AbortSignal.timeout(8_000) })
          : await safeFetch(url, init, { timeoutMs: 8_000, maxRedirects: 2, url: {} })
        httpStatus = res.status
        await res.body?.cancel().catch(() => {})
        const verdict = langfuseProbeVerdict(res.status, host)
        status = verdict.status
        detail = verdict.detail
      }

    } else if (kind === 'anthropic') {
      // 1-token probe, costs < $0.0001. The platform key follows the
      // organization's AI provider (ADR 0039 amendment): none on OpenAI.
      const onOpenAi = !!projectId && (await aiProviderForProject(db, projectId)) === 'openai'
      const key = onOpenAi ? '' : Deno.env.get('ANTHROPIC_API_KEY') ?? ''
      if (onOpenAi) {
        detail = 'This organization runs AI on OpenAI, so the platform Claude key is not used.'
      } else if (!key) {
        detail = 'ANTHROPIC_API_KEY is not set on the server.'
      } else {
        // The platform checks its own key: the row names no project, so an app
        // nobody used does not look busy.
        const usage = {
          functionName: 'integration-health-probe',
          stage: 'health-check',
          projectId: null,
          model: HEALTH_PROBE_ANTHROPIC_MODEL,
          keySource: 'env',
          startedAt: Date.now(),
          skipHostedBilling: true,
        } as const
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: HEALTH_PROBE_ANTHROPIC_MODEL,
            max_tokens: 1,
            messages: [{ role: 'user', content: 'ping' }],
          }),
          signal: AbortSignal.timeout(5_000),
        }).catch((err) => {
          void recordLlmUsage(db, usage, { error: err })
          throw err
        })
        void recordLlmUsage(db, usage, res.ok ? { result: await res.json().catch(() => null) } : { error: new Error(`HTTP ${res.status}`) })
        httpStatus = res.status
        status = res.ok
          ? 'ok'
          : res.status === 401 || res.status === 403
            ? 'down'
            : 'degraded'
        if (!res.ok) {
          const body = await res.text().catch(() => '')
          detail = `HTTP ${res.status}${body ? ` — ${body.slice(0, 160)}` : ''}`
        }
      }

    } else if (kind === 'openai') {
      // Reads the probe model: checks the key and its access to the model, costs
      // nothing. A 1-token chat call sent max_tokens, which current models refuse
      // with HTTP 400, so every probe read "degraded" (2026-10-08).
      const key = Deno.env.get('OPENAI_API_KEY') ?? ''
      if (!key) {
        detail = 'OPENAI_API_KEY is not set on the server.'
      } else {
        const res = await fetch(`https://api.openai.com/v1/models/${encodeURIComponent(HEALTH_PROBE_OPENAI_MODEL)}`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(5_000),
        })
        httpStatus = res.status
        status = res.ok
          ? 'ok'
          : res.status === 401 || res.status === 403
            ? 'down'
            : 'degraded'
        if (!res.ok) {
          const body = await res.text().catch(() => '')
          detail = `HTTP ${res.status}${body ? ` — ${body.slice(0, 160)}` : ''}`
        }
      }

    } else if (kind === 'github') {
      const token =
        (await dereferenceMaybeVault(db, settings.github_installation_token_ref ?? null)) ||
        (await platformGithubTokenFor(db, projectId)) ||
        ''
      const url = settings.github_repo_url ?? ''
      // Repo names can contain dots (e.g. glot.it). Strip optional trailing `.git`.
      const match = url.match(/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
      if (!token || !match) {
        detail = 'Add github_repo_url and a GitHub App / PAT installation token.'
      } else {
        const [, owner, repo] = match
        const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'mushi-mushi-health-probe/1.0',
          },
          signal: AbortSignal.timeout(8_000),
        })
        httpStatus = res.status
        status = res.ok
          ? 'ok'
          : res.status === 401 || res.status === 403 || res.status === 404
            ? 'down'
            : 'degraded'
        if (!res.ok) detail = `HTTP ${res.status}`
        // Repo access alone said "ok" for 3 months while every index sweep
        // failed "tree fetch 404" (wrong default branch). A dead index starves
        // the fix-worker of code context, so it degrades this card.
        if (res.ok && projectId) {
          const { data: repos } = await db
            .from('project_repos')
            .select('repo_url, default_branch, last_index_error, last_indexed_at, last_index_attempt_at, index_swept_at')
            .eq('project_id', projectId)
            .eq('indexing_enabled', true)
          const failing = ((repos ?? []) as Array<{
            repo_url: string
            default_branch: string | null
            last_index_error: string | null
            last_indexed_at: string | null
            last_index_attempt_at: string | null
            index_swept_at: string | null
          }>).filter((r) => isCodebaseIndexFailing(r))
          if (failing.length > 0) {
            status = 'degraded'
            detail = failing
              .map((r) => `Codebase index failing for ${r.repo_url}@${r.default_branch ?? 'main'}: ${r.last_index_error}`)
              .join(' · ')
              .slice(0, 480)
          }
        }
      }

    } else if (kind === 'jira') {
      const baseUrl = String(routingConfig.baseUrl ?? '')
      const email = String(routingConfig.email ?? '')
      const apiToken = String(routingConfig.apiToken ?? '')
      if (!baseUrl || !email || !apiToken) {
        detail = 'Add Jira base URL, user email, and API token to enable health checks.'
      } else {
        const auth = btoa(`${email}:${apiToken}`)
        const res = await customerHostFetch(`${baseUrl.replace(/\/$/, '')}/rest/api/3/myself`, {
          headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
        }, 8_000)
        httpStatus = res.status
        status = res.ok
          ? 'ok'
          : res.status === 401 || res.status === 403
            ? 'down'
            : 'degraded'
        if (!res.ok) detail = `HTTP ${res.status}`
      }

    } else if (kind === 'linear') {
      // Resolve credential in priority order:
      //   1. Platform settings: OAuth access token (vault-backed)
      //   2. Platform settings: static API key (vault-backed)
      //   3. Legacy routing config: apiKey (project_integrations.config)
      //   4. Server env var: LINEAR_API_KEY
      // OAuth access tokens need `Bearer`; personal API keys go raw (as in
      // getLinearAuthHeader, _shared/linear.ts).
      let linearToken: string | null = null
      let linearOAuth = false
      if (settings.linear_access_token_ref) {
        linearToken = await dereferenceMaybeVault(db, settings.linear_access_token_ref)
        linearOAuth = Boolean(linearToken)
      }
      if (!linearToken && settings.linear_api_key_ref) {
        linearToken = await dereferenceMaybeVault(db, settings.linear_api_key_ref)
      }
      if (!linearToken && routingConfig.apiKey) {
        linearToken = String(routingConfig.apiKey)
      }
      if (!linearToken) {
        linearToken = Deno.env.get('LINEAR_API_KEY') ?? null
      }

      if (!linearToken) {
        detail = 'Connect a Linear workspace or add an API key to enable health checks.'
      } else {
        const res = await fetch('https://api.linear.app/graphql', {
          method: 'POST',
          headers: { Authorization: linearOAuth ? `Bearer ${linearToken}` : linearToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: '{ viewer { id name organization { name } } }' }),
          signal: AbortSignal.timeout(8_000),
        })
        httpStatus = res.status
        if (res.ok) {
          const json = await res.json().catch(() => ({})) as {
            data?: { viewer?: { id?: string; name?: string; organization?: { name: string } } }
            errors?: Array<{ message: string }>
          }
          const workspaceName = json.data?.viewer?.organization?.name ?? json.data?.viewer?.name
          status = json.data?.viewer?.id ? 'ok' : 'degraded'
          if (status === 'ok' && workspaceName) detail = `Connected to workspace "${workspaceName}"`
          else if (status !== 'ok') detail = cleanText(json.errors?.[0]?.message ?? 'Unexpected response').slice(0, 300)
        } else {
          status = res.status === 401 || res.status === 403 ? 'down' : 'degraded'
          detail = `HTTP ${res.status}`
        }
      }

    } else if (kind === 'github_issues') {
      const token = String(routingConfig.token ?? '')
      const owner = String(routingConfig.owner ?? '')
      const repo = String(routingConfig.repo ?? '')
      if (!token || !owner || !repo) {
        detail = 'Add GitHub token, owner, and repo name to enable health checks.'
      } else {
        const res = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
              'User-Agent': 'mushi-mushi-health-probe/1.0',
            },
            signal: AbortSignal.timeout(8_000),
          },
        )
        httpStatus = res.status
        status = res.ok
          ? 'ok'
          : res.status === 401 || res.status === 403 || res.status === 404
            ? 'down'
            : 'degraded'
        if (!res.ok) detail = `HTTP ${res.status}`
      }

    } else if (kind === 'pagerduty') {
      const routingKey = String(routingConfig.routingKey ?? '')
      if (!routingKey) {
        detail = 'Add PagerDuty routing key to enable health checks.'
      } else {
        // Resolve a non-existent alert — PD returns 202 even for unknown
        // dedup_keys on resolve, so this is a safe no-op probe.
        const fakeDedup = `mushi-health-probe-${Date.now()}`
        const res = await fetch('https://events.pagerduty.com/v2/enqueue', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            routing_key: routingKey,
            event_action: 'resolve',
            dedup_key: fakeDedup,
            payload: {
              summary: 'Mushi Mushi health probe',
              severity: 'info',
              source: 'mushi-mushi-health-probe',
            },
          }),
          signal: AbortSignal.timeout(8_000),
        })
        httpStatus = res.status
        // PD resolve returns 202 for any accepted routing key; 400 = bad key.
        status = res.status === 202 ? 'ok' : res.status === 400 ? 'down' : 'degraded'
        if (status !== 'ok') detail = `HTTP ${res.status}`
      }

    } else if (kind === 'vercel') {
      // The token is optional on the card (it only powers this check), so a
      // card without one is "not checked", not failing.
      const token = String(routingConfig.access_token ?? '')
      const projectSlug = String(routingConfig.project_slug ?? '')
      const teamSlug = String(routingConfig.team_slug ?? '')
      if (!projectSlug) {
        detail = 'Add the Vercel project slug to enable health checks.'
      } else if (!token) {
        detail = 'Add a Vercel access token to test this connection.'
      } else {
        const qs = teamSlug ? `?slug=${encodeURIComponent(teamSlug)}` : ''
        const res = await fetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(projectSlug)}${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8_000),
        })
        httpStatus = res.status
        status = res.ok ? 'ok' : res.status === 401 || res.status === 403 ? 'down' : 'degraded'
        if (res.status === 404) detail = `Vercel has no project "${projectSlug}" for this token. Check the project and team slugs.`
        else if (!res.ok) detail = `HTTP ${res.status}`
      }
    }
  } catch (err) {
    status = 'down'
    detail = whyNoResult(kind, err, httpStatus)
  }

  // ── reward_webhook ────────────────────────────────────────────────────────
  if (kind === 'reward_webhook') {
    const url = routingConfig['webhook_url'] as string | undefined
    const secretHash = routingConfig['secret_hash'] as string | undefined

    if (!url) {
      detail = 'No webhook URL configured — add one in Rewards → Settings.'
    } else {
      // Send a signed ping event. The host should return 2xx; any other status
      // surfaces as degraded. We don't require the host to process pings —
      // just that the endpoint is reachable.
      const body = JSON.stringify({ event: 'reward.health_ping', timestamp: new Date().toISOString() })
      let sig = 'none'
      if (secretHash) {
        // secretHash is stored as hex-encoded HMAC key (first 16 chars = probe ID)
        sig = `sha256=probe-${secretHash.slice(0, 16)}`
      }
      try {
        // The same call as a real delivery (reward-webhooks.ts), so "reachable" means a delivery gets there.
        const res = await publicFetch(url, {
          timeoutMs: 8_000,
          jsonPost: { body, headers: { 'X-Mushi-Signature-256': sig, 'X-Mushi-Event': 'reward.health_ping' } },
        })
        httpStatus = res.status
        if (res.status >= 200 && res.status < 300) {
          status = 'ok'
          detail = `Endpoint reachable — ${res.status}`
        } else if (res.status === 401 || res.status === 403) {
          // The probe is unsigned, so a receiver that checks signatures must refuse
          // it: that is the healthy answer, not a degraded one.
          status = 'ok'
          detail = `Endpoint reachable but rejected probe (${res.status}). Signature verification working.`
        } else if (res.status >= 500) {
          status = 'down'
          detail = `Host webhook endpoint returned ${res.status}`
        } else {
          status = 'degraded'
          detail = `Unexpected response: ${res.status}`
        }
      } catch (err) {
        status = 'down'
        detail = whyNoResult(kind, err, httpStatus)
      }
    }
  }

  // ── cursor_cloud ──────────────────────────────────────────────────────────
  if (kind === 'cursor_cloud') {
    // Test exactly the key a fix would be billed to: the dispatch's own pick
    // (cursor-keys.ts cursorKeyForNewWork: the app's pool key, its
    // Integrations key, the shared pool, used-up and can't-reach keys
    // skipped). Probing `pool || Integrations` said "Connected" while the key
    // that paid was dead (2026-12-02). When Cursor refuses the Integrations
    // key, dispatch goes on the pool without it, so the probe does too.
    const probeCursorKey = async (key: string) => {
      // v1 key probe — same endpoint byok-validation.ts uses, so the
      // Integrations page and the BYOK validator can never disagree.
      // Response is ApiKeyInfo { apiKeyName, createdAt, userEmail?, … }.
      const res = await fetch('https://api.cursor.com/v1/me', {
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'mushi-mushi-health-probe/1.0' },
        signal: AbortSignal.timeout(8_000),
      })
      const data = res.ok ? await res.json() as { apiKeyName?: string; userEmail?: string; email?: string } : null
      return { status: res.status, ok: res.ok, who: data ? (data.userEmail ?? data.email ?? data.apiKeyName ?? 'Cursor account') : null }
    }
    const pickOpts = { repoUrl: settings.github_repo_url ?? null, purpose: 'probe' as const }
    let pick: CursorKeyPick | null = null
    if (projectId) {
      pick = await cursorKeyForNewWork(db, projectId, pickOpts).catch(() => null)
    } else {
      const legacy = await dereferenceMaybeVault(db, settings.cursor_api_key_ref ?? null)
      const env = Deno.env.get('CURSOR_API_KEY')
      pick = legacy ? { key: legacy, keyId: null, source: 'legacy' } : env ? { key: env, keyId: null, source: 'env' } : null
    }
    if (!pick?.key) {
      status = 'unknown'
      detail = 'No Cursor API key configured. Paste your crsr_… key under Integrations → Cursor Cloud.'
    } else {
      try {
        let answer = await probeCursorKey(pick.key)
        let refusedLegacy: number | null = null
        if (pick.source === 'legacy' && (answer.status === 401 || answer.status === 403) && projectId) {
          const next = await cursorKeyForNewWork(db, projectId, { ...pickOpts, skipLegacy: true }).catch(() => null)
          if (next?.key) {
            refusedLegacy = answer.status
            pick = next
            answer = await probeCursorKey(next.key)
          }
        }
        httpStatus = answer.status
        const tested = `Tested the key fixes use: ${describeCursorKey(pick)}.`
        const legacyNote = refusedLegacy
          ? ` Cursor refused the app's key from Integrations (HTTP ${refusedLegacy}), so fixes skip it; remove or replace it under Integrations → Cursor Cloud.`
          : ''
        if (answer.ok) {
          status = 'ok'
          detail = `Connected as ${answer.who}. ${tested}${legacyNote}`
        } else if (answer.status === 401 || answer.status === 403) {
          status = 'down'
          detail = `API key invalid or revoked. Regenerate at cursor.com/dashboard/integrations. ${tested}${legacyNote}`
        } else {
          status = 'degraded'
          detail = `HTTP ${answer.status}. ${tested}${legacyNote}`
        }
      } catch (err) {
        status = 'down'
        detail = whyNoResult(kind, err, httpStatus)
      }
    }
  }

  // ── claude_code_agent ─────────────────────────────────────────────────────
  if (kind === 'claude_code_agent' && projectId && (await aiProviderForProject(db, projectId)) === 'openai') {
    // The organization runs AI on OpenAI (ADR 0039 amendment): the fix-worker
    // gets no Claude key and writes fixes with OpenAI models. Probe that key.
    // Falling through to the Claude branch below tested the app's leftover
    // legacy Claude field, so the card said "API key invalid or revoked" all
    // day on 2026-11-07 while fixes ran fine on OpenAI.
    const resolved = await resolveLlmKey(db, projectId, 'openai', { purpose: 'probe' }).catch(() => null)
    if (!resolved?.key) {
      status = 'unknown'
      detail = 'Your organization runs AI on OpenAI, and no OpenAI key is set. Add one under Settings → AI keys.'
    } else {
      try {
        const base = (resolved.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
        const res = await fetch(`${base}/models`, {
          headers: { Authorization: `Bearer ${resolved.key}`, 'User-Agent': 'mushi-mushi-health-probe/1.0' },
          signal: AbortSignal.timeout(8_000),
        })
        httpStatus = res.status
        if (res.ok) {
          status = 'ok'
          detail = 'Your organization runs AI on OpenAI: fixes are written with OpenAI models, and the OpenAI key works.'
        } else if (res.status === 401 || res.status === 403) {
          status = 'down'
          detail = 'Your organization runs AI on OpenAI, and the OpenAI key was rejected. Replace it under Settings → AI keys.'
        } else {
          status = 'degraded'
          detail = `HTTP ${res.status}`
        }
      } catch (err) {
        status = 'down'
        detail = whyNoResult(kind, err, httpStatus, 'OpenAI')
      }
    }
  } else if (kind === 'claude_code_agent') {
    // claude_code fixes run on the Anthropic key pool (withAnthropicOrOpenAi); probe that key first.
    const apiKey =
      (await pooledKey(db, projectId, 'anthropic')) ||
      (await dereferenceMaybeVault(db, settings.claude_api_key_ref ?? null)) ||
      Deno.env.get('ANTHROPIC_API_KEY') ||
      ''
    if (!apiKey) {
      status = 'unknown'
      detail = 'No Anthropic API key configured. Add ANTHROPIC_API_KEY to your environment or under Settings → AI keys.'
    } else {
      try {
        // Minimal models list call — cheapest probe with no tokens consumed
        const res = await fetch('https://api.anthropic.com/v1/models', {
          headers: {
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'User-Agent': 'mushi-mushi-health-probe/1.0',
          },
          signal: AbortSignal.timeout(8_000),
        })
        httpStatus = res.status
        if (res.ok) {
          status = 'ok'
          detail = 'Anthropic API key valid — Claude Code agent can connect.'
        } else if (res.status === 401 || res.status === 403) {
          status = 'down'
          detail = 'API key invalid or revoked. Generate a new key at console.anthropic.com.'
        } else {
          status = 'degraded'
          detail = `HTTP ${res.status}`
        }
      } catch (err) {
        status = 'down'
        detail = whyNoResult(kind, err, httpStatus, 'Anthropic')
      }
    }
  }

  // ── slack ─────────────────────────────────────────────────────────────────
  if (kind === 'slack') {
    // Per-project vaulted token first. The env token is the operator
    // workspace's bot: only operator-owned projects may fall back to it, or
    // every tenant's health card would report the operator's workspace name.
    const ref = settings.slack_bot_token_ref
      ? `vault://${settings.slack_bot_token_ref}`
      : null
    let botToken: string | null = await dereferenceMaybeVault(db, ref)
    if (!botToken && (await isOperatorProject(db, projectId))) {
      botToken = Deno.env.get('SLACK_BOT_TOKEN') ?? null
    }

    if (!botToken) {
      status = 'unknown'
      detail = 'No Slack bot token configured. Click "Add to Slack" to connect.'
    } else {
      try {
        const t0 = Date.now()
        const res = await fetch('https://slack.com/api/auth.test', {
          headers: { Authorization: `Bearer ${botToken}` },
        })
        httpStatus = res.status
        const data = await res.json() as { ok: boolean; team?: string; bot_id?: string; error?: string }
        if (data.ok) {
          status = 'ok'
          detail = `Connected to workspace "${data.team ?? '?'}" as bot ${data.bot_id ?? '?'} (${Date.now() - t0}ms)`
          // auth.test only proves the token. A stored channel that is gone
          // failed every send while this card said "ok"
          // (MUSHI-MUSHI-SERVER-3A, 2026-10-31).
          const channelProblem = settings.slack_channel_id
            ? await slackChannelProblem(botToken, settings.slack_channel_id)
            : null
          if (channelProblem) {
            status = 'down'
            detail = channelProblem
          }
        } else {
          status = 'down'
          detail = `Slack auth.test error: ${data.error ?? 'unknown'}`
        }
      } catch (err) {
        status = 'down'
        detail = whyNoResult(kind, err, httpStatus)
      }
    }
  }

  return { status, detail, httpStatus, latencyMs: Date.now() - start }
}

/**
 * What to do about a channel the bot cannot post to, in Slack's own words.
 * A private channel the bot was never added to answers channel_not_found, the
 * same as a deleted one; "invite the bot" alone left the owner guessing how
 * (2026-10-31: three apps pointed at a private #mushi-mushi). The error code
 * stays in the text: setup-gaps.ts matches on it.
 *
 * @internal Exported for tests only.
 */
export function slackChannelAdvice(channel: string, error: string): string {
  if (error === 'is_archived') {
    return `Slack channel ${channel} is archived (${error}). Pick another channel under Change notification channel.`
  }
  return (
    `Mushi Mushi cannot post to Slack channel ${channel} (${error}). If it is a private channel, add the app: ` +
    `in Slack open the channel, then channel details, Agents & apps (or Integrations), Add an app, mushi-mushi. ` +
    `Then press Send test. Or pick another channel under Change notification channel.`
  )
}

/**
 * Why the configured channel cannot take posts, or null when it can or the
 * bot may not ask (`missing_scope` without channels:read, a network error):
 * then the token check alone decides. Uses conversations.info, which needs
 * channels:read (groups:read for private channels), both in the install
 * scopes (settings-research.ts).
 */
async function slackChannelProblem(token: string, channel: string): Promise<string | null> {
  try {
    const res = await fetch(`https://slack.com/api/conversations.info?channel=${encodeURIComponent(channel)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8_000),
    })
    const data = (await res.json()) as { ok: boolean; error?: string; channel?: { is_archived?: boolean } }
    const error = data.ok ? (data.channel?.is_archived ? 'is_archived' : null) : (data.error ?? null)
    if (!isSlackChannelUnusable(error)) return null
    return slackChannelAdvice(channel, error!)
  } catch {
    return null
  }
}

// ── Linear probe ──────────────────────────────────────────────────────────────

/**
 * Probe the Linear API using either the OAuth access token or the static API key
 * stored in project_settings (vault-backed). Returns the connected workspace name
 * on success so the console card can display it without a separate fetch.
 */
export async function probeLinear(
  settings: PlatformSettings,
  db: SupabaseClient,
): Promise<ProbeResult & { workspaceName?: string }> {
  const start = Date.now()
  let status: ProbeResult['status'] = 'unknown'
  let detail = ''
  let httpStatus = 0
  let workspaceName: string | undefined

  // Resolve credential: OAuth access token wins over static API key. OAuth
  // tokens need `Bearer`; personal API keys go raw (getLinearAuthHeader).
  let token: string | null = null
  let oauth = false
  const accessRef = settings.linear_access_token_ref
  if (accessRef) {
    token = await dereferenceMaybeVault(db, accessRef)
    oauth = Boolean(token)
  }
  if (!token) {
    const keyRef = settings.linear_api_key_ref
    if (keyRef) {
      token = await dereferenceMaybeVault(db, keyRef)
    }
  }
  if (!token) {
    token = Deno.env.get('LINEAR_API_KEY') ?? null
  }

  if (!token) {
    status = 'unknown'
    detail = 'No Linear API key or OAuth token configured. Connect via the Integrations page.'
    return { status, detail, httpStatus, latencyMs: Date.now() - start }
  }

  try {
    const t0 = Date.now()
    const res = await fetch('https://api.linear.app/graphql', {
      method: 'POST',
      headers: {
        Authorization: oauth ? `Bearer ${token}` : token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: `query { viewer { id name organization { name urlKey } } }`,
      }),
    })
    httpStatus = res.status
    if (!res.ok) {
      status = 'down'
      detail = `Linear API HTTP ${res.status}: ${cleanText(await res.text()).slice(0, 200)}`
      return { status, detail, httpStatus, latencyMs: Date.now() - start }
    }
    const data = await res.json() as {
      data?: { viewer?: { id: string; name: string; organization?: { name: string; urlKey: string } } }
      errors?: Array<{ message: string }>
    }
    if (data.errors?.length) {
      status = 'down'
      detail = `Linear GraphQL error: ${cleanText(data.errors.map((e) => e.message).join('; ')).slice(0, 300)}`
    } else if (data.data?.viewer) {
      const org = data.data.viewer.organization
      workspaceName = org?.name ?? data.data.viewer.name
      status = 'ok'
      detail = `Connected to workspace "${workspaceName}" (${Date.now() - t0}ms)`
    } else {
      status = 'down'
      detail = 'Linear returned no viewer data'
    }
  } catch (err) {
    status = 'down'
    detail = whyNoResult('linear', err, httpStatus)
  }

  return { status, detail, httpStatus, latencyMs: Date.now() - start, workspaceName }
}
