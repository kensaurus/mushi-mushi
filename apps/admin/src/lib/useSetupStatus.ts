/**
 * FILE: apps/admin/src/lib/useSetupStatus.ts
 * PURPOSE: Single-source-of-truth hook for the DB-backed onboarding checklist.
 *          Wraps `usePageData('/v1/admin/setup')` and exposes typed selectors
 *          consumed by:
 *            - DashboardPage (redirect logic) and the setup checklists
 *            - OnboardingPage (wizard mode)
 *            - per-page EmptyState nudges (e.g. "you need to install the SDK
 *              before reports show up here")
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ZodType } from 'zod'
import { usePageData } from './usePageData'
import { invalidateApiCache } from './supabase'
import { SetupResponseSchema } from './apiSchemas'
import { deriveHasAnyProject, readRememberedHasAnyProject, rememberHasAnyProject, rememberProjectNames } from './projectPresence'

export type SetupStepId =
  | 'project_created'
  | 'api_key_generated'
  | 'sdk_installed'
  | 'first_report_received'
  | 'github_connected'
  | 'sentry_connected'
  | 'byok_anthropic'
  | 'codebase_indexed'
  | 'autofix_enabled'
  | 'first_fix_dispatched'
  | 'slack_connected'
  | 'first_qa_story_passing'

/** Type-safe const enum for step IDs — eliminates string literals at call sites.
 *  Usage: `setup.isStepIncomplete(SETUP_STEPS.sdkInstalled)` */
export const SETUP_STEPS = {
  projectCreated: 'project_created',
  apiKeyGenerated: 'api_key_generated',
  sdkInstalled: 'sdk_installed',
  firstReportReceived: 'first_report_received',
  githubConnected: 'github_connected',
  sentryConnected: 'sentry_connected',
  byokAnthropic: 'byok_anthropic',
  codebaseIndexed: 'codebase_indexed',
  autofixEnabled: 'autofix_enabled',
  firstFixDispatched: 'first_fix_dispatched',
  slackConnected: 'slack_connected',
  firstQaStoryPassing: 'first_qa_story_passing',
} as const satisfies Record<string, SetupStepId>

/**
 * Optional diagnostic the backend emits alongside the `sdk_installed` step.
 * Sourced from `project_api_keys.last_seen_*` on every authed SDK request
 * (see packages/server/supabase/functions/_shared/auth.ts). Surfaced on
 * the checklist row so operators can confirm which backend their SDK is
 * actually reaching — the canonical fix for "checklist says SDK not
 * installed but my app is clearly running the widget" cross-env mishaps.
 */
export interface SetupStepDiagnostic {
  last_sdk_seen_at: string | null
  last_sdk_origin: string | null
  last_sdk_user_agent: string | null
  last_sdk_endpoint_host: string | null
  /** Label of the SDK key that checked in (absent before the 2026-10-27 server). */
  last_sdk_key_label?: string | null
  /** UW-KEY: when the app last sent a revoked SDK key, if that is news (absent before the 2026-12-06 server). */
  revoked_key_seen_at?: string | null
}

export interface SetupStep {
  id: SetupStepId
  label: string
  description: string
  complete: boolean
  required: boolean
  cta_to: string
  cta_label: string
  diagnostic?: SetupStepDiagnostic
}

export interface SetupProject {
  project_id: string
  project_name: string
  project_slug: string
  created_at: string
  /** The owning team, from the server (absent on older servers). */
  organization_id?: string | null
  steps: SetupStep[]
  required_total: number
  required_complete: number
  total: number
  complete: number
  done: boolean
  report_count: number
  fix_count: number
  /** Subset of `fix_count` that have a non-null `merged_at` — i.e. the
   *  PR landed in the upstream repo. Drives the Check-stage transition
   *  from 'active' (PR open, awaiting merge) to 'done' (loop closed)
   *  on the dashboard's first-run PDCA card. */
  merged_fix_count: number
  /** Number of source files currently indexed in the codebase RAG index.
   *  0 means the project hasn't run `mushi index` yet — used by ExplorePage
   *  to show the "not indexed" empty state. */
  indexed_file_count?: number
}

export interface SetupResponse {
  has_any_project: boolean
  projects: SetupProject[]
  /** Host this admin is reading from; compared to per-step diagnostics. */
  admin_endpoint_host?: string | null
  /** ADR 0128: the `starting_point` flag reached everyone (new accounts get the question). */
  starting_point_everyone?: boolean
}

interface SetupSelectors {
  /** Aggregated counts across the active project (for the banner). */
  required_total: number
  required_complete: number
  total: number
  complete: number
  done: boolean
}

export interface UseSetupStatusResult {
  /** Raw payload (null while loading). */
  data: SetupResponse | null
  loading: boolean
  error: string | null
  /**
   * True while a failed or stalled read is being retried on its own (with backoff), so the
   * header says "Retrying…" instead of a dead "Apps unavailable" (owner, 2026-12-04). False
   * once the retries are spent: then the error stands and the user can retry by hand.
   */
  retrying?: boolean
  reload: () => void
  /**
   * True when the current user owns at least one project.
   *
   * Sticky: once a response has said "yes" in this browser, a later failed
   * or still-pending fetch keeps saying "yes" instead of flipping the whole
   * shell into the "create your first project" state (console audit
   * 2026-10-20, B1: one slow `/v1/admin/setup` turned the header into
   * "Create team / Loading project" and popped the setup guide on a team
   * with eight apps). Gate any redirect or "no project" copy on
   * `resolved` as well, never on this flag alone.
   */
  hasAnyProject: boolean
  /**
   * True once a `/v1/admin/setup` response (fresh or last-good cached) is in
   * hand for this session. While false, `hasAnyProject` is a remembered or
   * default value and must not drive navigation.
   */
  resolved: boolean
  /** The active project: the one matching the active project id, else the first. */
  activeProject: SetupProject | null
  /** Convenience selectors keyed off the active project. */
  selectors: SetupSelectors
  /** Quick check: is a particular step incomplete on the active project? */
  isStepIncomplete: (id: SetupStepId) => boolean
  /** Find a single step's metadata on the active project. */
  getStep: (id: SetupStepId) => SetupStep | null
}

const EMPTY_SELECTORS: SetupSelectors = {
  required_total: 0,
  required_complete: 0,
  total: 0,
  complete: 0,
  done: false,
}

/**
 * Step CTAs the server points at a page root whose default tab is the wrong
 * one. "Add API key" sent people to Settings → General, not the BYOK keys.
 * The server string (activation-setup-builder.ts) should change too; until
 * that deploys, the console sends the step to the right tab.
 */
const STEP_CTA_TAB: Partial<Record<SetupStepId, { from: string; to: string }>> = {
  byok_anthropic: { from: '/settings', to: '/settings?tab=byok' },
}

function withTabbedCtas(project: SetupProject): SetupProject {
  if (!project.steps.some((s) => STEP_CTA_TAB[s.id]?.from === s.cta_to)) return project
  return {
    ...project,
    steps: project.steps.map((s) => {
      const fix = STEP_CTA_TAB[s.id]
      return fix && fix.from === s.cta_to ? { ...s, cta_to: fix.to } : s
    }),
  }
}

let setupGeneration = 0
const setupGenerationListeners = new Set<() => void>()

function subscribeSetupGeneration(listener: () => void): () => void {
  setupGenerationListeners.add(listener)
  return () => setupGenerationListeners.delete(listener)
}

/**
 * @internal Exported for tests only.
 * A hung `/v1/admin/setup` used to leave the header on "Loading project"
 * forever. The read's own deadline sets an error; this is the backstop when
 * the request never settles (an aborted retry loop that keeps `loading`
 * true and never sets `error`).
 */
export const SETUP_LOAD_DEADLINE_MS = 20_000

function useSetupStall(pending: boolean): boolean {
  const [stalled, setStalled] = useState(false)
  useEffect(() => {
    if (!pending) {
      setStalled(false)
      return
    }
    const id = window.setTimeout(() => setStalled(true), SETUP_LOAD_DEADLINE_MS)
    return () => window.clearTimeout(id)
  }, [pending])
  return stalled
}

/**
 * Tell every mounted `useSetupStatus` to refetch. Each instance owns its own
 * fetch state, so a reload in one (say, the dashboard) left the setup guide
 * saying "Receive your first bug report — Do this next" after the report had
 * landed. Call this when something the checklist reads has just changed.
 *
 * It drops the cached response and bumps a shared generation that every
 * instance passes as a `usePageData` dep, so the ~17 mounted instances share
 * ONE deduplicated request. Calling each instance's `reload()` would bypass
 * the dedup (`no-store`) and fire one request per instance.
 */
export function invalidateSetupStatus(): void {
  invalidateApiCache('/v1/admin/setup')
  setupGeneration += 1
  for (const listener of setupGenerationListeners) listener()
}

/**
 * @internal Exported for tests only.
 * Waits before each automatic retry of a failed `/v1/admin/setup` read. A slow API (p90 3.8 s,
 * max 10.5 s under load on 2026-12-04) hit the 15 s read deadline and left "Apps unavailable"
 * until someone clicked. One shared schedule for every mounted instance: a retry is one
 * deduplicated request (invalidateSetupStatus), never one per instance.
 */
export const SETUP_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000, 65_000, 65_000, 65_000, 65_000] as const

let retryAttempt = 0
/** The setup generation the last retry was armed for: one retry per settled failure. */
let retryArmedFor = -1
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryState = false
const retryListeners = new Set<() => void>()

function setRetrying(next: boolean): void {
  if (retryState === next) return
  retryState = next
  for (const l of retryListeners) l()
}

function subscribeRetry(listener: () => void): () => void {
  retryListeners.add(listener)
  return () => retryListeners.delete(listener)
}

/** Schedule the next automatic retry; false when the retries are spent. */
function scheduleSetupRetry(generation: number): boolean {
  if (retryTimer || retryArmedFor === generation) return retryState
  const delay = SETUP_RETRY_DELAYS_MS[retryAttempt]
  if (delay === undefined) {
    setRetrying(false)
    return false
  }
  retryAttempt += 1
  retryArmedFor = generation
  setRetrying(true)
  retryTimer = setTimeout(() => {
    retryTimer = null
    invalidateSetupStatus()
  }, delay)
  return true
}

function resetSetupRetry(): void {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
  retryAttempt = 0
  retryArmedFor = -1
  setRetrying(false)
}

/** @internal Exported for tests only. */
export function resetSetupRetryForTests(): void {
  resetSetupRetry()
}

export function useSetupStatus(activeProjectId?: string | null): UseSetupStatusResult {
  // FE-API-1: Zod-validate the response. Setup drives the onboarding gate,
  // the banner, and every per-page "finish setup first" nudge — silent
  // drift here sends users into a broken empty state with no diagnostic.
  // SetupStepIdSchema is z.string() (not z.enum) so new backend steps never
  // break Zod validation. The cast below bridges the Zod-inferred type (where
  // step.id is `string`) back to the SetupResponse interface (where step.id is
  // the narrower `SetupStepId` union). Runtime shape is unchanged.
  const generation = useSyncExternalStore(subscribeSetupGeneration, () => setupGeneration, () => 0)
  const { data, loading, error, reload } = usePageData<SetupResponse>('/v1/admin/setup', {
    schema: SetupResponseSchema as unknown as ZodType<SetupResponse>,
    scope: 'enumeration',
    deps: [generation],
    retryServerFailure: false,
  })
  const stalled = useSetupStall(loading && data == null && error == null)
  const settledError =
    error ?? (stalled ? 'The server took too long to answer. Try again in a moment.' : null)
  const retrying = useSyncExternalStore(subscribeRetry, () => retryState, () => false)
  // A failed read with nothing to show retries on its own once it has settled (not while the
  // retry is in flight); a good answer resets the schedule.
  const failedEmpty = error != null && data == null
  useEffect(() => {
    if (failedEmpty && !loading) scheduleSetupRetry(generation)
    else if (data != null && error == null) resetSetupRetry()
  }, [failedEmpty, loading, generation, data, error])

  return useMemo(() => {
    const projects = (data?.projects ?? []).map(withTabbedCtas)
    const explicit = activeProjectId
      ? projects.find(p => p.project_id === activeProjectId) ?? null
      : null
    const activeProject = explicit ?? projects[0] ?? null

    const selectors: SetupSelectors = activeProject
      ? {
          required_total: activeProject.required_total,
          required_complete: activeProject.required_complete,
          total: activeProject.total,
          complete: activeProject.complete,
          done: activeProject.done,
        }
      : EMPTY_SELECTORS

    const stepMap = new Map(activeProject?.steps.map(s => [s.id, s] as const) ?? [])
    const presence = deriveHasAnyProject(data, readRememberedHasAnyProject())
    if (data) {
      rememberHasAnyProject(data.has_any_project)
      rememberProjectNames(projects.map((p) => ({ id: p.project_id, name: p.project_name })))
    }

    return {
      data,
      loading,
      error: settledError,
      retrying: retrying || (stalled && error == null),
      reload,
      hasAnyProject: presence.hasAnyProject,
      resolved: presence.resolved,
      activeProject,
      selectors,
      isStepIncomplete: (id: SetupStepId) => {
        if (!activeProject) return true
        const step = stepMap.get(id)
        return !step?.complete
      },
      getStep: (id: SetupStepId) => stepMap.get(id) ?? null,
    }
  }, [data, loading, settledError, retrying, stalled, error, reload, activeProjectId])
}
