/**
 * FILE: apps/admin/src/components/SdkHealthSummary.tsx
 * PURPOSE: Per-project SDK connectivity diagnostic surface. Answers the
 *          single most expensive support question — "I installed the SDK,
 *          why am I seeing 0 reports?" — without making the user grep their
 *          own logs or compare backend hostnames by hand.
 *
 * BACKING DATA (already live in production):
 *   - `project_api_keys.last_seen_at`           — UTC of the SDK's last
 *                                                  authenticated request
 *   - `project_api_keys.last_seen_origin`       — `Origin` header value
 *   - `project_api_keys.last_seen_user_agent`   — UA the SDK sent
 *   - `project_api_keys.last_seen_endpoint_host`— host the SDK addressed
 *   - admin_host (computed once per /v1/admin/projects response from
 *     the request URL) — host THIS admin reads from
 *
 * STATUSES (severity-tinted at the card level + per-key row):
 *   - `healthy`            — heartbeat in the last hour AND endpoint matches
 *   - `endpoint-mismatch`  — heartbeat exists but `last_seen_endpoint_host`
 *                            differs from `admin_host` → the SDK is talking
 *                            to a different backend (staging endpoint stale
 *                            in CI, NEXT_PUBLIC_MUSHI_API_ENDPOINT pointed
 *                            at localhost in dev, etc.)
 *   - `stale`              — heartbeat 1h–7d old → SDK was once connected,
 *                            something probably changed
 *   - `cold`               — heartbeat 7d+ old → likely dead deploy
 *   - `never`              — at least one active key but no heartbeat ever →
 *                            most common cause: env vars missing in CI build
 *                            so the SDK is tree-shaken out of the bundle
 *                            (verified during the 2026-05-07 audit on
 *                            a live app: zero "mushi" references in
 *                            the deployed HTML)
 *   - `no-key`             — no active keys at all → user hasn't generated one
 *
 * INTENTIONALLY OUT OF SCOPE (kept lean):
 *   - Realtime websocket — the parent page's reload() is enough; the user
 *     comes here when they're stuck, not for live monitoring.
 *   - Editing the SDK config from here — that lives on the SdkInstallCard
 *     and ProjectsPage already.
 *   - Per-key revoke — already lives on ProjectsPage's key list.
 *
 * Used by:
 *   - ProjectsPage (per-project, primary surface)
 *   - ReportsPage empty-state (when total = 0)
 *   - BillingPage current-plan card (when this-period reports = 0)
 */

import { Fragment, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Card, Btn, Badge, DetailRows } from './ui'
import { SignalChip } from './report-detail/ReportSurface'
import { StatusGlyph } from './signal/StatusGlyph'
import { IconHealth, IconNetwork, IconGlobe, IconKey } from './icons'
import { Sign } from './signal/Sign'
import { usePhone } from '../lib/phone'
import { useSendTestReport } from '../lib/useSendTestReport'
import type { SetupStep } from '../lib/useSetupStatus'
import {
  formatEnvVarPair,
  isExpoEnv,
  isMushiSelfProject,
  mushiEnvVarsForProject,
  type ProjectMushiEnvVars,
} from '../lib/projectMushiEnv'
import { sdkPlatformHintFromUserAgent, sdkOriginKind } from '../lib/sdkClientPlatform'
import { CHIP_TONE } from '../lib/chipTone'
import { SDK_COLD_MS, SDK_HEALTHY_MS, freshestHeartbeatKey, isSdkKeyScopes } from '../lib/heartbeat'
import { consoleDate } from '../lib/format'
import { HelpNote } from './ui/HelpNote'

// Heartbeat columns mirror the server-side select in
// routes/billing-projects-queue-graph.ts on /v1/admin/projects.
export interface SdkHealthApiKey {
  id: string
  key_prefix: string
  label?: string | null
  /** Present on rows from GET /v1/admin/projects. */
  scopes?: string[] | null
  is_active: boolean
  created_at: string
  last_seen_at?: string | null
  last_seen_origin?: string | null
  last_seen_user_agent?: string | null
  last_seen_endpoint_host?: string | null
}

export interface SdkHealthSummaryProps {
  projectId: string
  projectName: string
  /** Project slug drives stack-accurate env-var names in diagnostics. */
  /** Unused since ADR 0072: env names come from the stack, never the app's name. */
  projectSlug?: string | null
  apiKeys: SdkHealthApiKey[]
  /** Most recent report's `created_at`, used to differentiate
   *  "auth-only heartbeat" from "actually ingesting reports". */
  lastReportAt: string | null
  /** Admin response's served-from host (e.g. dxptnwrhwsqckaftyymj.supabase.co).
   *  Used to compute the `endpoint-mismatch` status. */
  adminHost: string | null
  /** Total reports for the project — used to label the headline counts. */
  reportCount: number
  /** Compact mode strips the headline + chrome so the card slots into a
   *  page that already has a hero (e.g. ProjectsPage row). */
  compact?: boolean
  /** No frame of its own: the caller's Section is the card (Setup copilot step 3). */
  bare?: boolean
  /** Called after a successful "Send test report" so the parent can refetch
   *  and the new ingest immediately appears. */
  onTestReportSent?: () => void
  /**
   * The page already has its one "Send test report" button (the Bugs empty
   * state's first-diagnosis card): do not show a second one here.
   */
  hideTestCta?: boolean
}

type CardStatus =
  | 'healthy'
  | 'endpoint-mismatch'
  | 'stale'
  | 'cold'
  | 'never'
  | 'no-key'

interface KeyDiagnostic {
  status: 'healthy' | 'endpoint-mismatch' | 'stale' | 'cold' | 'never' | 'inactive'
  label: string
  description: string
}

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

// ---------------------------------------------------------------------------
// Pure helpers — colocated so they can be unit-tested without React. The
// status math drives every other piece of UX on the card, so any drift
// (e.g. extending the stale window from 1h to 4h) needs ONE edit, not nine.
// ---------------------------------------------------------------------------

function relTime(input: string | null | undefined): string {
  if (!input) return 'never'
  const ms = Date.now() - new Date(input).getTime()
  if (ms < 60_000) return 'just now'
  if (ms < HOUR_MS) return `${Math.floor(ms / 60_000)}m ago`
  if (ms < DAY_MS) return `${Math.floor(ms / HOUR_MS)}h ago`
  if (ms < 30 * DAY_MS) return `${Math.floor(ms / DAY_MS)}d ago`
  return consoleDate(input)
}

function absTime(input: string | null | undefined): string {
  if (!input) return ''
  const d = new Date(input)
  return consoleDate(d, { time: true })
}

/**
 * Where the two values are named, in words a first-time user can act on.
 * The slug table's fallback is a guess ("Next.js / web"), so for it both
 * common spellings are given instead of one that may be wrong for the app.
 */
function envNamesInWords(env: ProjectMushiEnvVars): string {
  if (env.stackLabel === 'Next.js / web') {
    return 'NEXT_PUBLIC_MUSHI_PROJECT_ID and NEXT_PUBLIC_MUSHI_API_KEY on Next.js, VITE_MUSHI_PROJECT_ID and VITE_MUSHI_API_KEY on Vite'
  }
  return `${env.projectIdVar} and ${env.apiKeyVar}`
}

/** The call that starts the SDK, by its real name, for the "never checked in" advice. */
const SDK_START_ADVICE =
  'The SDK is never started. Your app has to render <MushiProvider> (React, React Native) or call Mushi.init() (other frameworks) when it loads. The Script tag starts it by itself.'

export function diagnoseKey(
  k: SdkHealthApiKey,
  adminHost: string | null,
  env: ProjectMushiEnvVars = mushiEnvVarsForProject(),
): KeyDiagnostic {
  if (!k.is_active) {
    return {
      status: 'inactive',
      label: 'Revoked',
      description: 'Key is no longer active. Mint a new key to bring this surface back to green.',
    }
  }
  if (!k.last_seen_at) {
    return {
      status: 'never',
      label: 'Never used',
      description:
        `Your app has not used this key yet. Usual cause: the project id and key are not in the build of your live app (${envNamesInWords(env)}), so the report button stays off.`,
    }
  }
  const age = Date.now() - new Date(k.last_seen_at).getTime()
  // Endpoint comparison wins over recency: a "fresh" heartbeat from the
  // wrong backend is still wrong, and the user needs that called out
  // before they spend an hour debugging quota / CORS / RLS.
  if (
    adminHost &&
    k.last_seen_endpoint_host &&
    k.last_seen_endpoint_host !== adminHost
  ) {
    return {
      status: 'endpoint-mismatch',
      label: 'Mismatch',
      description: `Your SDK is reaching ${k.last_seen_endpoint_host}, but this admin reads from ${adminHost}. Check ${env.endpointVar ?? 'your Mushi Mushi API endpoint env var'} in your build env — a stale staging or localhost endpoint is the most common cause.`,
    }
  }
  if (age < SDK_HEALTHY_MS) {
    return {
      status: 'healthy',
      label: 'Working',
      description: 'SDK is authenticating against this backend.',
    }
  }
  if (age <= SDK_COLD_MS) {
    return {
      status: 'stale',
      // "Quiet", not "Stale" (2026-11-18): an hour without a report is normal
      // for a low-traffic app, and "stale" is the word for the revoke set
      // ("unused 7d+"), so the key your app used an hour ago read as dead.
      label: 'Quiet',
      description:
        'No SDK activity in the last hour. This is normal for a low-traffic app; investigate if you expect continuous traffic.',
    }
  }
  return {
    status: 'cold',
    label: 'Cold',
    description:
      'No SDK activity in over 7 days. The deploy may have stopped shipping the SDK, or the key may have been replaced.',
  }
}

/**
 * Active keys an SDK in the app uses. An MCP or CLI key's calls (the demo's
 * read-only key, called by curl) are not the app's SDK: counting them told a
 * never-installed app it went "Cold, removed from a deploy" (report fe489587).
 * Rows without scopes (an older API) count, as before.
 * @internal Exported for tests.
 */
export function activeSdkKeys<T extends Pick<SdkHealthApiKey, 'is_active' | 'scopes'>>(apiKeys: readonly T[]): T[] {
  return apiKeys.filter((k) => k.is_active && (k.scopes == null || isSdkKeyScopes(k.scopes)))
}

/** @internal Exported for tests. */
export function summarizeCardStatus(
  apiKeys: SdkHealthApiKey[],
  adminHost: string | null,
  env: ProjectMushiEnvVars = mushiEnvVarsForProject(),
): CardStatus {
  const active = activeSdkKeys(apiKeys)
  if (active.length === 0) return 'no-key'

  // Aggregate the per-key diagnostic into one card-level severity. Order
  // matters: an endpoint mismatch on ANY active key is louder than a cold
  // sibling, because the mismatch is silently routing real reports to the
  // wrong place.
  let worst: CardStatus = 'never'
  const seen = new Set<KeyDiagnostic['status']>()
  for (const k of active) {
    const d = diagnoseKey(k, adminHost, env)
    seen.add(d.status)
  }
  if (seen.has('endpoint-mismatch')) worst = 'endpoint-mismatch'
  else if (seen.has('healthy')) worst = 'healthy'
  else if (seen.has('stale')) worst = 'stale'
  else if (seen.has('cold')) worst = 'cold'
  else worst = 'never'
  return worst
}

// ---------------------------------------------------------------------------
// Token map — semantic colour reserved for status only. tier-D admin
// product (per enhance-page-ui), so chrome stays neutral.
// ---------------------------------------------------------------------------

/** Short pill text — one or two words; long copy lives in `description` / tooltips. */
const SDK_CARD_CHIP_LABEL: Record<CardStatus, string> = {
  healthy: 'Connected',
  'endpoint-mismatch': 'Mismatch',
  stale: 'Quiet',
  cold: 'Cold',
  never: 'Never used',
  'no-key': 'No key',
}

const STATUS_TONE: Record<CardStatus, { dot: string; chip: string; headline: string; subtitle: string }> = {
  healthy: {
    dot: 'bg-ok',
    chip: CHIP_TONE.ok,
    headline: 'Feedback widget is connected',
    subtitle: 'Your app is checking in. New bug reports should appear within seconds.',
  },
  'endpoint-mismatch': {
    dot: 'bg-danger',
    chip: CHIP_TONE.danger,
    headline: 'SDK is pointed at the wrong backend',
    subtitle: 'Reports may be landing somewhere else. Fix your API endpoint env var and rebuild.',
  },
  // Quiet (1 h – 7 d) is normal for a low-traffic app: neutral, not a warning (2026-11-18).
  stale: {
    dot: 'bg-fg-faint',
    chip: 'bg-surface-overlay text-fg-muted border border-edge-subtle',
    headline: 'App is quiet',
    subtitle: 'No check-in in the last hour. Normal for low-traffic apps. If you just shipped an update, confirm SDK env vars are still in the build.',
  },
  cold: {
    dot: 'bg-warn',
    chip: CHIP_TONE.warn,
    headline: 'No app activity in 7+ days',
    subtitle: 'The SDK may have been removed from a recent deploy, or the API key was rotated.',
  },
  // Not installed yet is the next setup step, not a failure: no red for a new app.
  never: {
    dot: 'bg-info',
    chip: CHIP_TONE.info,
    headline: 'SDK not connected yet',
    subtitle: 'Your API key exists but your app has never used it — usually missing env vars in the build.',
  },
  'no-key': {
    dot: 'bg-fg-faint',
    chip: 'bg-surface-overlay text-fg-muted border border-edge-subtle',
    headline: 'No API key yet',
    subtitle: 'Generate a key above, then add it to your app config.',
  },
}

const KEY_STATUS_CHIP: Record<
  KeyDiagnostic['status'],
  'ok' | 'warn' | 'danger' | 'neutral'
> = {
  healthy: 'ok',
  'endpoint-mismatch': 'danger',
  stale: 'neutral',
  cold: 'warn',
  // A key the app hasn't used yet is a setup step, not a failure.
  never: 'neutral',
  inactive: 'neutral',
}

function humanOriginLabel(origin: string | null | undefined): string | null {
  if (!origin?.trim()) return null
  const kind = sdkOriginKind(origin)
  if (kind === 'web') {
    if (origin.includes('localhost') || origin.includes('127.0.0.1')) return 'Local dev (browser)'
    try {
      return `Web app (${new URL(origin).host})`
    } catch {
      return 'Web app'
    }
  }
  if (origin.startsWith('capacitor://')) return 'Native app (Capacitor)'
  if (origin.startsWith('android-app://')) return 'Native app (Android)'
  return origin.length > 48 ? `${origin.slice(0, 45)}…` : origin
}

function humanKeySummary(
  k: SdkHealthApiKey,
  d: KeyDiagnostic,
  adminHost: string | null,
): string {
  if (d.status === 'never') {
    return 'This key has never been used by your app — add SDK env vars and rebuild.'
  }
  if (d.status === 'endpoint-mismatch' && k.last_seen_endpoint_host && adminHost) {
    return `Your app is sending data to ${k.last_seen_endpoint_host}, but this project reads from ${adminHost}.`
  }
  const when = k.last_seen_at ? relTime(k.last_seen_at) : 'never'
  const platform = sdkPlatformHintFromUserAgent(k.last_seen_user_agent)
  const where = humanOriginLabel(k.last_seen_origin)
  const parts = [`Last heard from your app ${when}`]
  if (platform) parts.push(platform)
  else if (where) parts.push(where)
  return parts.join(' · ')
}

function SdkKeyHumanRow({
  apiKey: k,
  adminHost,
  envVars,
  technical = false,
}: {
  /** On a phone the four-column table does not fit: the same facts, one under the other. */
  technical?: boolean
  apiKey: SdkHealthApiKey
  adminHost: string | null
  envVars: ProjectMushiEnvVars
}) {
  const d = diagnoseKey(k, adminHost, envVars)
  const summary = humanKeySummary(k, d, adminHost)
  const showMismatch =
    d.status === 'endpoint-mismatch' && k.last_seen_endpoint_host && adminHost

  return (
    <div className="border-t border-rule-subtle py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <IconKey className="h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
            {/* A key's name is words ("self-funnel-web (docs + admin builds)"), not code: sans.
                Only the bare prefix, when it has no name, is an id. */}
            {k.label?.trim() ? (
              <span className="min-w-0 text-xs font-medium text-fg wrap-break-word" title={k.key_prefix}>
                {k.label.trim()}
              </span>
            ) : (
              <code className="truncate text-xs font-medium text-fg">{k.key_prefix}…</code>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-fg-secondary">{summary}</p>
          {technical ? (
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
              {([['Key', k.label?.trim() ? `${k.key_prefix}…` : null], ['Backend called', k.last_seen_endpoint_host], ['App source', k.last_seen_origin]] as const).map(([name, value]) => value ? (
                <Fragment key={name}>
                  <dt className="text-fg-secondary">{name}</dt>
                  <dd className="break-all text-fg"><code>{value}</code></dd>
                </Fragment>
              ) : null)}
            </dl>
          ) : showMismatch ? (
            <p className="mt-1 text-xs text-danger">
              Expected backend: <code>{adminHost}</code>
            </p>
          ) : null}
        </div>
        <SignalChip tone={KEY_STATUS_CHIP[d.status]} className="shrink-0 whitespace-nowrap">
          {d.label}
        </SignalChip>
      </div>
    </div>
  )
}
function keyHeartbeatTitle(k: SdkHealthApiKey, d: KeyDiagnostic): string {
  const parts: string[] = [d.description]
  if (k.last_seen_at) parts.push(`Last seen ${absTime(k.last_seen_at)}`)
  const platform = sdkPlatformHintFromUserAgent(k.last_seen_user_agent)
  if (platform) parts.push(platform)
  if (k.last_seen_user_agent) parts.push(k.last_seen_user_agent)
  return parts.join(' · ')
}

function SdkKeyCompactTableRow({
  apiKey: k,
  adminHost,
  envVars,
}: {
  apiKey: SdkHealthApiKey
  adminHost: string | null
  envVars: ProjectMushiEnvVars
}) {
  const d = diagnoseKey(k, adminHost, envVars)
  const endpointMatches =
    k.last_seen_endpoint_host && adminHost && k.last_seen_endpoint_host === adminHost

  return (
    <tr className="border-t border-edge-subtle/40">
      <td className="py-2.5 pr-3 align-middle">
        <div className="flex min-w-0 items-center gap-2">
          <IconKey className="h-4 w-4 shrink-0 text-warn" aria-hidden />
          <div className="min-w-0">
            <code
              className="block truncate font-mono text-xs font-medium text-fg"
              title={k.label ?? k.key_prefix}
            >
              {k.key_prefix}…
            </code>
            {k.label ? (
              <div className="truncate text-2xs text-fg-muted">{k.label}</div>
            ) : null}
          </div>
        </div>
      </td>
      <td className="border-l border-edge-subtle/45 px-3 py-2.5 align-middle">
        <div className="flex min-w-0 items-center gap-1.5">
          <IconNetwork className="h-4 w-4 shrink-0 text-info" aria-hidden />
          {k.last_seen_endpoint_host ? (
            <code
              className={`min-w-0 truncate font-mono text-xs ${
                endpointMatches ? 'text-fg-secondary' : 'text-danger'
              }`}
              title={
                endpointMatches
                  ? 'Backend your SDK is calling — matches this project'
                  : `Wrong backend — this project reads from ${adminHost ?? 'unknown'}`
              }
            >
              {k.last_seen_endpoint_host}
            </code>
          ) : (
            <span className="text-xs text-fg-faint">—</span>
          )}
        </div>
      </td>
      <td className="border-l border-edge-subtle/45 px-3 py-2.5 align-middle">
        <div className="flex min-w-0 items-center gap-1.5">
          <IconGlobe className="h-4 w-4 shrink-0 text-brand" aria-hidden />
          {k.last_seen_origin ? (
            <code
              className="min-w-0 truncate font-mono text-xs text-fg-secondary"
              title={k.last_seen_origin}
            >
              {humanOriginLabel(k.last_seen_origin) ?? k.last_seen_origin}
            </code>
          ) : (
            <span className="text-xs text-fg-faint">—</span>
          )}
        </div>
      </td>
      <td className="border-l border-edge-subtle/45 py-2.5 pl-3 align-middle text-right">
        <span
          title={k.last_seen_at ? keyHeartbeatTitle(k, d) : d.description}
        >
          <SignalChip
            tone={KEY_STATUS_CHIP[d.status]}
            className="whitespace-nowrap"
          >
            {d.label}
          </SignalChip>
        </span>
      </td>
    </tr>
  )
}

function SdkKeyTableRow({
  apiKey: k,
  adminHost,
  envVars,
}: {
  apiKey: SdkHealthApiKey
  adminHost: string | null
  envVars: ProjectMushiEnvVars
}) {
  const d = diagnoseKey(k, adminHost, envVars)
  const endpointMatches =
    k.last_seen_endpoint_host && adminHost && k.last_seen_endpoint_host === adminHost

  return (
    <tr className="border-t border-edge-subtle/40">
      <td className="px-2 py-2 align-middle">
        <code className="font-mono text-2xs text-fg break-all" title={k.label ?? k.key_prefix}>
          {k.key_prefix}…
        </code>
        {k.label && <div className="mt-0.5 text-3xs text-fg-faint break-words">{k.label}</div>}
      </td>
      <td className="px-2 py-2 align-middle whitespace-nowrap">
        <span
          title={k.last_seen_at ? keyHeartbeatTitle(k, d) : d.description}
        >
          <SignalChip tone={KEY_STATUS_CHIP[d.status]}>{d.label}</SignalChip>
        </span>
      </td>
      <td className="px-2 py-2 align-middle whitespace-nowrap text-fg-muted">
        {k.last_seen_at ? (
          <span title={absTime(k.last_seen_at)} className="cursor-help text-fg">
            {relTime(k.last_seen_at)}
          </span>
        ) : (
          <span className="text-fg-faint">—</span>
        )}
      </td>
      <td className="px-2 py-2 align-top">
        {k.last_seen_endpoint_host ? (
          <code
            className={`font-mono text-2xs break-all ${endpointMatches ? 'text-fg-secondary' : 'text-danger'}`}
            title={
              endpointMatches
                ? 'Matches this admin backend'
                : `MISMATCH — this admin reads from ${adminHost ?? 'unknown'}`
            }
          >
            <Sign char={endpointMatches ? '✓' : '⚠'} className="mr-1" />
            {k.last_seen_endpoint_host}
          </code>
        ) : (
          <span className="text-fg-faint">—</span>
        )}
      </td>
      <td className="px-2 py-2 align-top">
        {k.last_seen_origin ? (
          <code className="font-mono text-2xs text-fg-secondary break-all" title={k.last_seen_origin}>
            {k.last_seen_origin}
          </code>
        ) : (
          <span className="text-fg-faint">—</span>
        )}
      </td>
    </tr>
  )
}

// ---------------------------------------------------------------------------
// Diagnostic playbooks — fired by the most-severe card status. Each item is
// a one-line, copy-pastable check the user can do RIGHT NOW. Order matters
// (most likely cause first); the user shouldn't have to read all of them.
// ---------------------------------------------------------------------------

function buildPlaybook(
  env: ProjectMushiEnvVars,
): Record<CardStatus, { title: string; checks: string[]; cta: string | null }> {
  const envPair = formatEnvVarPair(env)
  const envWhere = env.envFileHint ?? 'your CI/build env'
  const endpointVar = env.endpointVar ?? 'your Mushi Mushi API endpoint env var'
  const isExpo = env.projectIdVar.startsWith('EXPO_PUBLIC_')
  const ghRepo = 'your-repo'
  const neverChecks =
    isExpo
      ? [
          `Local dev: add ${envPair} to ${envWhere}. Without both, mushiConfig is null and the feedback band never renders.`,
          env.ciVars
            ? `CI / store builds: set GitHub repo ${env.ciVars.projectId.ghKind} ${env.ciVars.projectId.name}, ${env.ciVars.apiKey.ghKind} ${env.ciVars.apiKey.name}${env.ciVars.endpoint ? `, and ${env.ciVars.endpoint.name}` : ''} on ${ghRepo}. See Connect → Setup Copilot.`
            : `CI / store builds: mirror ${envPair} into your release workflow env — Expo cannot read secrets at runtime.`,
          'Rebuild required: EXPO_PUBLIC_* is compile-time. OTA updates cannot fix a store build that shipped without keys — trigger release-mobile for Android + iOS.',
          'Reporter vs ingest: EXPO_PUBLIC_MUSHI_API_KEY powers the in-app band. MUSHI_INGEST_KEY is Code Health metrics only — it does not enable the band.',
          'Send test report below proves ingest only — it does not mark SDK installed; you still need a heartbeat from a real TestFlight / Play build.',
        ]
      : [
          `The project id and key are not in the build of your live app. They are named ${envNamesInWords(env)}. Set both where the app is built (${envWhere}, or your host's environment variables), then deploy again. Without both, the report button stays off.`,
          SDK_START_ADVICE,
          'A test report only shows that Mushi Mushi can receive reports. It does not show that the SDK is in your app: for that, open your live app once after deploying.',
        ]
  return {
    healthy: {
      title: 'Everything green',
      checks: [
        'SDK is authenticating from a recent build.',
        'Endpoint host matches this admin.',
        'New reports should appear in /reports within seconds of submission.',
      ],
      cta: null,
    },
    'endpoint-mismatch': {
      title: 'Most likely causes',
      checks: [
        `A stale ${endpointVar} is pinned in ${envWhere} — clear it to fall back to the cloud default.`,
        'A local Supabase stack URL (http://localhost:54321/…) baked into a production build by mistake.',
        'A local-only target flag was set in CI without a matching cloud override.',
      ],
      cta: 'Send test report',
    },
    never: {
      title: isExpo ? 'Expo build-time env missing — fix checklist' : 'Most likely causes',
      checks: neverChecks,
      cta: 'Send test report',
    },
    stale: {
      title: 'Diagnostic',
      checks: [
        'SDK has been quiet for more than an hour. Normal for low-traffic apps.',
        `If you deployed recently, confirm ${envPair} are still present in ${envWhere}.`,
      ],
      cta: 'Send test report',
    },
    cold: {
      title: 'Most likely causes',
      checks: [
        `A recent deploy stopped shipping the SDK — confirm ${envPair} are still in ${envWhere}.`,
        'The active key was rotated and the SDK is still using the old one.',
        'The widget was hidden by a route filter and your traffic is now concentrated on those routes.',
      ],
      cta: 'Send test report',
    },
    'no-key': {
      title: 'Get started',
      checks: ['Generate an API key above, then drop it into your SDK config.'],
      cta: null,
    },
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function SdkHealthSummary({
  projectId,
  projectName,
  apiKeys,
  lastReportAt,
  adminHost,
  reportCount,
  compact = false,
  bare = false,
  onTestReportSent,
  hideTestCta = false,
}: SdkHealthSummaryProps) {
  const postTestReport = useSendTestReport()
  const [sending, setSending] = useState(false)
  // Diagnostic accordion auto-opens when the status is anything OTHER than
  // healthy — i.e. we expand it precisely when the user has come here to
  // troubleshoot. They can still collapse it if they just want the summary.
  const envVars = mushiEnvVarsForProject({ isSelf: isMushiSelfProject(projectId) })
  const status = summarizeCardStatus(apiKeys, adminHost, envVars)
  const [open, setOpen] = useState(status !== 'healthy' && status !== 'no-key')
  // "How to fix" opens by itself and names both addresses; the details wait for a click.
  const [showTechnical, setShowTechnical] = useState(false)

  // Re-open the diagnostics when a refetch degrades the status while the card
  // stays mounted (e.g. endpoint-mismatch detected after a test report).
  const prevStatusRef = useRef(status)
  useEffect(() => {
    const prev = prevStatusRef.current
    prevStatusRef.current = status
    if (prev !== status && status !== 'healthy' && status !== 'no-key') {
      setOpen(true)
    }
  }, [status])

  const phone = usePhone()
  // Inside a card already: no frame and no inset of its own.
  const inset = compact ? '' : 'px-3'
  const tone = STATUS_TONE[status]
  const playbook = buildPlaybook(envVars)[status]
  const activeKeys = activeSdkKeys(apiKeys)
  const freshest = freshestHeartbeatKey(activeKeys)
  // Once one key works, a key never used is a spare, not a fault: one line, not a row of repair advice each.
  const spareKeys = compact && !showTechnical && freshest ? activeKeys.filter((k) => !k.last_seen_at) : []
  // Editor, CI and ops keys are left out on purpose (not the app's SDK); say
  // so, or the list reads one short of Connect's "Active API keys".
  const otherKeyCount = apiKeys.filter((k) => k.is_active).length - activeKeys.length

  async function sendTestReport() {
    setSending(true)
    try {
      // Verifies the ingest path only; "SDK installed" still needs a
      // heartbeat from the app build itself.
      const res = await postTestReport(projectId)
      if (res.ok) onTestReportSent?.()
    } finally {
      setSending(false)
    }
  }

  const statusChipLabel = SDK_CARD_CHIP_LABEL[status]

  const inner = (
    <>
      <div
        className={`flex min-w-0 items-start gap-2 py-2.5 ${inset}`}
      >
        <IconHealth className="mt-0.5 h-4 w-4 shrink-0 text-fg-muted" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold leading-snug text-fg">{tone.headline}</p>
            {/* "Feedback widget is connected" says it already: a chip "Connected" beside it said it twice. */}
            {status === 'healthy' ? <StatusGlyph tone="ok" /> : (
              <SignalChip tone={status === 'endpoint-mismatch' ? 'danger' : status === 'stale' || status === 'cold' ? 'warn' : 'neutral'}>
                {statusChipLabel}
              </SignalChip>
            )}
          </div>
          <p className="text-xs leading-relaxed text-fg-secondary">{tone.subtitle}</p>
          {!compact && (
            <p className="mt-1 text-xs text-fg-muted">
              {projectName} ·{' '}
              {reportCount === 0
                ? 'no reports yet'
                : `${reportCount.toLocaleString()} ${reportCount === 1 ? 'report' : 'reports'}`}
              {lastReportAt && ` · last report ${relTime(lastReportAt)}`}
              {freshest?.last_seen_at && ` · last heard from app ${relTime(freshest.last_seen_at)}`}
            </p>
          )}
          {/* With the fix steps open, both addresses stand there with a copy button each. */}
          {adminHost && (showTechnical || status === 'endpoint-mismatch') && !(open && status === 'endpoint-mismatch') && (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-fg-secondary">
              <IconGlobe className="h-4 w-4 shrink-0 text-info" />
              <span className="shrink-0 font-medium text-fg-muted">This project reads from</span>
              <code
                className="min-w-0 truncate font-mono text-fg"
                title="Backend host for this Mushi Mushi project"
              >
                {adminHost}
              </code>
            </div>
          )}
        </div>
      </div>

      {activeKeys.length > 0 && (
        compact ? (
          showTechnical && !phone ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] table-fixed border-collapse text-xs">
                <colgroup>
                  <col className="w-[28%]" />
                  <col className="w-[30%]" />
                  <col className="w-[26%]" />
                  <col className="w-[16%]" />
                </colgroup>
                <thead className="hidden border-b border-edge-subtle/40 lg:table-header-group">
                  <tr>
                    <th className="py-2 pr-3 text-left text-2xs font-semibold text-fg-muted">API key</th>
                    <th className="border-l border-edge-subtle/45 px-3 py-2 text-left text-2xs font-semibold text-fg-muted">
                      Backend called
                    </th>
                    <th className="border-l border-edge-subtle/45 px-3 py-2 text-left text-2xs font-semibold text-fg-muted">
                      App source
                    </th>
                    <th className="border-l border-edge-subtle/45 py-2 pl-3 text-right text-2xs font-semibold text-fg-muted">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {activeKeys.map((k) => (
                    <SdkKeyCompactTableRow
                      key={k.id}
                      apiKey={k}
                      adminHost={adminHost}
                      envVars={envVars}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div>
              {activeKeys.filter((k) => !spareKeys.includes(k)).map((k) => (
                <SdkKeyHumanRow
                  key={k.id}
                  apiKey={k}
                  adminHost={adminHost}
                  envVars={envVars}
                  technical={showTechnical}
                />
              ))}
            </div>
          )
        ) : (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full min-w-[40rem] text-2xs">
              <thead>
                <tr className="text-fg-faint text-left">
                  <th className="px-2 py-1.5 font-medium">Key</th>
                  <th className="px-2 py-1.5 font-medium">Status</th>
                  <th className="px-2 py-1.5 font-medium">Last seen</th>
                  <th className="px-2 py-1.5 font-medium">Endpoint</th>
                  <th className="px-2 py-1.5 font-medium">Origin</th>
                </tr>
              </thead>
              <tbody>
                {activeKeys.map((k) => (
                  <SdkKeyTableRow
                    key={k.id}
                    apiKey={k}
                    adminHost={adminHost}
                    envVars={envVars}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
      {spareKeys.length > 0 && (
        <p className={`border-t border-rule-subtle py-2 text-xs text-fg-secondary ${inset}`} data-testid="sdk-health-spare-keys">
          {spareKeys.length} {spareKeys.length === 1 ? 'key' : 'keys'} never used: {spareKeys.map((k) => k.label?.trim() || `${k.key_prefix}…`).join(', ')}.
        </p>
      )}
      {otherKeyCount > 0 && (
        <p className={`py-1.5 text-xs text-fg-muted ${inset}`} data-testid="sdk-health-other-keys">
          {otherKeyCount} other {otherKeyCount === 1 ? 'key is' : 'keys are'} not listed: editor, CI or ops keys, not the app&apos;s SDK.
        </p>
      )}

      <div className={`flex flex-wrap items-center gap-2 border-t border-rule-subtle py-2.5 ${inset}`}>
        {playbook.cta && !hideTestCta && (
          <Btn kind="run" glyph="plane"
            size="sm"
            variant="primary"
            loading={sending}
            onClick={sendTestReport}
            title="Sends a synthetic ingest from this admin (proves first report / pipeline). Does not count as SDK installed — that needs a heartbeat from your app build."
          >
            {playbook.cta}
          </Btn>
        )}
        {compact && (
          <Btn kind="open" glyph="down"
            size="sm"
            variant="ghost"
            onClick={() => setShowTechnical((v) => !v)}
            aria-expanded={showTechnical}
            className="aria-expanded:[&_svg]:rotate-180"
          >
            Technical details
          </Btn>
        )}
        <Btn kind="open" glyph="down"
          size="sm"
          variant="ghost"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
            className="aria-expanded:[&_svg]:rotate-180"
          aria-controls={`sdk-health-playbook-${projectId}`}
        >
          How to fix
        </Btn>
        <Link
          to={isExpoEnv(envVars) ? '/onboarding?tab=diagnose' : '/onboarding'}
          className="text-2xs text-fg-muted hover:text-fg underline-offset-2 hover:underline ml-auto"
        >
          {isExpoEnv(envVars) ? 'Setup Copilot →' : 'Setup guide →'}
        </Link>
      </div>

      {open && (
        <div
          id={`sdk-health-playbook-${projectId}`}
          className={`space-y-2 border-t border-rule-subtle py-3 ${inset}`}
        >
          <p className="text-sm font-semibold text-fg">{playbook.title}</p>
          <ol className="space-y-1.5 text-sm text-fg-secondary">
            {playbook.checks.map((check, i) => (
              <li key={check} className="flex items-start gap-2">
                <span aria-hidden="true" className="tabular-nums text-fg-faint shrink-0 mt-0.5">
                  {i + 1}.
                </span>
                <span className="leading-relaxed">{check}</span>
              </li>
            ))}
          </ol>
          {/* When endpoint-mismatch, surface the two values inline so the
              fix is one read-and-paste away — no need to drill into a
              tooltip on the table row. */}
          {status === 'endpoint-mismatch' && freshest?.last_seen_endpoint_host && adminHost && (
            <div className="mt-3">
              <DetailRows
                items={[
                  {
                    label: 'SDK is reaching',
                    value: freshest.last_seen_endpoint_host,
                    mono: true,
                    tone: 'danger',
                    wrap: true,
                    copyable: true,
                    hint: 'Endpoint host the embedded SDK is currently posting reports to.',
                  },
                  {
                    label: 'This admin reads from',
                    value: adminHost,
                    mono: true,
                    tone: 'ok',
                    wrap: true,
                    copyable: true,
                    hint: 'Endpoint host this admin console is configured to query.',
                  },
                ]}
              />
            </div>
          )}
        </div>
      )}
    </>
  )

  if (compact) {
    return <div className="overflow-hidden">{inner}</div>
  }

  if (bare) return <div className="overflow-hidden">{inner}</div>

  return <Card className="overflow-hidden p-0">{inner}</Card>
}

// ---------------------------------------------------------------------------
// Lightweight variant — drives off `useSetupStatus` so /reports and /billing
// don't need to fetch /v1/admin/projects (large response, has heavy
// per-project enrichment). Uses the SAME status math as SdkHealthSummary
// so the diagnoses agree across the app.
// ---------------------------------------------------------------------------

export interface SdkConnectivityEmptyStateProps {
  /** The active project's id — used to wire the test-report POST. */
  projectId: string
  /** Project name, for the headline. */
  projectName: string
  /** Most recent report; if non-null we shouldn't be showing an empty
   *  state at all but the prop is here so callers can pass it through
   *  defensively. */
  lastReportAt: string | null
  /** SDK heartbeat diagnostic from `useSetupStatus().getStep('sdk_installed').diagnostic`.
   *  Accepts null because callers commonly pass `getStep(...)?.diagnostic ?? null`
   *  to handle the not-yet-loaded case. */
  diagnostic?: SetupStep['diagnostic'] | null
  /** Admin host from `useSetupStatus().data.admin_endpoint_host`. */
  adminHost: string | null
  /** Optional headline override — defaults to "Why this is empty". */
  headline?: string
  /** Called after a test report is sent so the parent can refetch. */
  onTestReportSent?: () => void
  /** The page already shows a "Send test report" button: leave this card's out. */
  hideTestCta?: boolean
}

/**
 * Render-anywhere connectivity diagnostic for /reports + /billing empty
 * states. Builds a single-row synthetic `apiKeys` array from the setup
 * diagnostic and delegates to SdkHealthSummary so the rendering, status
 * math, and copy stay consistent.
 *
 * Why a wrapper instead of inline fetching: /v1/admin/setup is the only
 * payload Reports/Billing already pay for; /v1/admin/projects is heavier
 * and would add a second round-trip on the cold-start render where we
 * already have the answer.
 */
export function SdkConnectivityEmptyState({
  projectId,
  projectName,
  lastReportAt,
  diagnostic,
  adminHost,
  headline = 'Why this is empty',
  onTestReportSent,
  hideTestCta = false,
}: SdkConnectivityEmptyStateProps) {
  const syntheticKey: SdkHealthApiKey = {
    id: `setup-${projectId}`,
    // Not a key: "mushi_xxxx…" on the Bugs empty state read like a real one
    // (first-time user test, 2026-10-28).
    key_prefix: 'any SDK key',
    label: "Your app's latest check-in",
    is_active: true,
    created_at: new Date().toISOString(),
    last_seen_at: diagnostic?.last_sdk_seen_at ?? null,
    last_seen_origin: diagnostic?.last_sdk_origin ?? null,
    last_seen_user_agent: diagnostic?.last_sdk_user_agent ?? null,
    last_seen_endpoint_host: diagnostic?.last_sdk_endpoint_host ?? null,
  }

  return (
    <Card className="p-5 space-y-4 border-dashed">
      <div className="flex items-center gap-2 text-2xs text-fg-secondary font-semibold">
        <Badge tone="info">Connectivity check</Badge>
        <span>{headline}</span>
      </div>
      <SdkHealthSummary
        projectId={projectId}
        projectName={projectName}
        apiKeys={[syntheticKey]}
        lastReportAt={lastReportAt}
        adminHost={adminHost}
        reportCount={0}
        compact
        onTestReportSent={onTestReportSent}
        hideTestCta={hideTestCta}
      />
      <HelpNote label="About the keys">
        Which key is active, and when and where each was last seen, is on{' '}
        <Link to="/projects" className="underline underline-offset-2 hover:text-fg">
          Manage apps
        </Link>
        .
      </HelpNote>
    </Card>
  )
}
