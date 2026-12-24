/**
 * FILE: apps/admin/src/lib/startingPoint.ts
 * PURPOSE: The person's starting point (ADR 0128): what they want Mushi to do first. One of six
 *          goals, kept in auth user metadata as `mushi_goal` and cached in this browser, the way
 *          Labs are (lib/labs.ts). A preference only: never read for access, roles or plan.
 *
 *          The goal changes the steps around the pages (First steps, Connect's order, the mobile
 *          install tab, docs links, three empty states), never a page. It applies to an app only
 *          while the operators' feature `starting_point` is on for it; Home's read says so
 *          (`startingPoint` on /home), and this module remembers that per app for the pages that
 *          do not read Home.
 */

import { useCallback, useSyncExternalStore } from 'react'
import * as Sentry from '@sentry/react'
import { trackSelf } from './track'

/** @internal Exported for tests too. */
export const GOAL_IDS = ['web', 'pr_check', 'mobile', 'agent', 'self_host', 'explore'] as const
export type GoalId = (typeof GOAL_IDS)[number]
export type GoalSource = 'first_run' | 'home' | 'settings'

/** The question's answers, in its order (ADR 0128 decision 1). */
export const GOAL_OPTIONS: ReadonlyArray<{ id: GoalId; label: string; hint?: string }> = [
  { id: 'web', label: "Turn my users' bug reports into fixes", hint: 'web app' },
  { id: 'pr_check', label: 'Check my pull requests before merge' },
  { id: 'mobile', label: 'Catch bugs in my mobile app', hint: 'Expo, React Native, Capacitor' },
  { id: 'agent', label: 'Let my coding agent read my bugs', hint: 'Claude Code, Cursor (MCP)' },
  { id: 'self_host', label: 'Run it on my own server or my own models' },
  { id: 'explore', label: 'Just looking: show me everything' },
]

/** @internal Exported for tests too. */
export function parseGoal(value: unknown): GoalId | null {
  return typeof value === 'string' && (GOAL_IDS as readonly string[]).includes(value) ? (value as GoalId) : null
}

/** @internal Exported for tests too. The goal inside a `mushi_goal` metadata value (`{ id, at, from, v }`), or null. */
export function goalOfMeta(value: unknown): GoalId | null {
  if (!value || typeof value !== 'object') return null
  return parseGoal((value as { id?: unknown }).id)
}

const ACCOUNT_KEY = 'mushi_goal'
const STORAGE_KEY = 'mushi:starting-point'
const FLAG_KEY = 'mushi:starting-point-apps'
const EVENT = 'mushi:starting-point-change'

let cachedGoal: GoalId | null | undefined
let cachedFlags: Readonly<Record<string, boolean>> | null = null

function readGoal(): GoalId | null {
  if (cachedGoal !== undefined) return cachedGoal
  try {
    cachedGoal = typeof window === 'undefined' ? null : parseGoal(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    cachedGoal = null
  }
  return cachedGoal
}

function readFlags(): Readonly<Record<string, boolean>> {
  if (cachedFlags) return cachedFlags
  let flags: Record<string, boolean> = {}
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(FLAG_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === 'boolean') flags[k] = v
    }
  } catch {
    flags = {}
  }
  cachedFlags = flags
  return flags
}

function emit(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVENT))
}

function storeGoal(goal: GoalId | null): void {
  cachedGoal = goal
  try {
    if (typeof window !== 'undefined') {
      if (goal) window.localStorage.setItem(STORAGE_KEY, goal)
      else window.localStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    /* private mode: memory only */
  }
  emit()
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) cachedGoal = undefined
    if (e.key === FLAG_KEY) cachedFlags = null
    if (e.key === STORAGE_KEY || e.key === FLAG_KEY) listener()
  }
  window.addEventListener(EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

/**
 * Save the goal: this browser at once, then the account. A failed account write is reported
 * (ADR 0128's promotion needs "no failed metadata writes") and the browser keeps the choice.
 */
export async function setStartingPoint(goal: GoalId, from: GoalSource, suggested = false): Promise<boolean> {
  storeGoal(goal)
  trackSelf('starting_point_chosen', { goal, from, suggested })
  try {
    const { supabase } = await import('./supabase')
    const { error } = await supabase.auth.updateUser({ data: { [ACCOUNT_KEY]: { id: goal, at: new Date().toISOString(), from, v: 1 } } })
    if (error) throw error
    return true
  } catch (err) {
    Sentry.captureMessage('starting point: metadata write failed', {
      level: 'warning',
      extra: { goal, from, error: err instanceof Error ? err.message : String(err) },
    })
    return false
  }
}

/** On sign-in: the account's goal wins over this browser's. */
export function syncStartingPointFromAccount(value: unknown): void {
  const account = goalOfMeta(value)
  if (account !== readGoal() && account !== null) storeGoal(account)
}

function rememberBool(key: string, on: boolean): void {
  const flags = readFlags()
  if (flags[key] === on) return
  cachedFlags = { ...flags, [key]: on }
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(FLAG_KEY, JSON.stringify(cachedFlags))
  } catch {
    /* memory only */
  }
  emit()
}

/** Home's read says whether `starting_point` is on for this app; other pages read it from here. */
export function rememberStartingPointFlag(projectId: string, on: boolean): void {
  rememberBool(projectId, on)
}

/** Home's read says whether the goal's first step is done (the sidebar's "Set up" hides then). */
export function rememberGoalFirstStepDone(projectId: string, done: boolean): void {
  rememberBool(`${projectId}:first`, done)
}

export function useGoalFirstStepDone(projectId: string | null | undefined): boolean {
  const read = useCallback(() => (projectId ? readFlags()[`${projectId}:first`] === true : false), [projectId])
  return useSyncExternalStore(subscribe, read, read)
}

export function useStartingPoint(): GoalId | null {
  return useSyncExternalStore(subscribe, readGoal, readGoal)
}

/** Is the starting-point flag on for this app (as Home last read it)? */
export function useStartingPointOn(projectId: string | null | undefined): boolean {
  const read = useCallback(() => (projectId ? readFlags()[projectId] === true : false), [projectId])
  return useSyncExternalStore(subscribe, read, read)
}

/** The goal that applies to this app: the person's goal while the flag is on for the app, else null. */
export function useActiveGoal(projectId: string | null | undefined): GoalId | null {
  const goal = useStartingPoint()
  const on = useStartingPointOn(projectId)
  return on ? goal : null
}

/**
 * Pure: the answer to suggest (never to pick) from what the sign-up already said
 * (ADR 0128 decision 1): the "How did you hear about us?" answer, the `?src=` it came with, and
 * a claimed free site check.
 */
export function suggestStartingPoint(meta: Record<string, unknown> | null | undefined): GoalId | null {
  if (!meta) return null
  const source = typeof meta.signup_source === 'string' ? meta.signup_source : null
  const src = typeof meta.signup_src === 'string' ? meta.signup_src.toLowerCase() : ''
  if (/\bmcp\b|claude|cursor|agent/.test(src)) return 'agent'
  if (/mobile|expo|react-native|capacitor/.test(src)) return 'mobile'
  if (/self-?host|docker/.test(src)) return 'self_host'
  if (/pr-?check|pull/.test(src)) return 'pr_check'
  if (source === 'claude_code' || source === 'cursor_directory') return 'agent'
  if (source === 'lovable_bolt') return 'web'
  if (typeof meta.signup_check_id === 'string' && meta.signup_check_id) return 'web'
  return null
}

/**
 * The promotion walk (ADR 0128 rollout, criterion 1) runs on a local build with a fresh test
 * account, which is neither an operator nor in ring 0 yet. In a dev build only,
 * `?starting-point=preview` on any page lets that first run ask the question and follow the
 * answer for this browser session. Production builds ignore it.
 */
export function startingPointPreview(search: string = typeof window === 'undefined' ? '' : window.location.search): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false
  try {
    if (new URLSearchParams(search).get('starting-point') === 'preview') window.sessionStorage.setItem('mushi:starting-point-preview', '1')
    return window.sessionStorage.getItem('mushi:starting-point-preview') === '1'
  } catch {
    return false
  }
}

/** @internal Exported for tests too. Test hook: forget the cached values (the tests swap localStorage). */
export function resetStartingPointCache(): void {
  cachedGoal = undefined
  cachedFlags = null
}
