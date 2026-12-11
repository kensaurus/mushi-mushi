/**
 * FILE: apps/admin/src/components/connect/ConnectStatusPills.tsx
 * PURPOSE: The status Connect shows for each thing it connects (console
 *          journeys 2026-10-27): "Is my SDK talking to Mushi, is it current,
 *          and is my editor connected?"
 *
 *            SDK heartbeat   when the app last checked in (SDK keys only)
 *            SDK version     the version seen, with an upgrade badge when behind
 *            Editor          how many editor connections have called Mushi
 *
 *          These were three pills over the page. Since ADR 0069 Connect is one
 *          step at a time and each step row carries its own line from here,
 *          so the pills no longer render on their own.
 */

import { SDK_HEALTH_ANCHOR } from '../../lib/sdkHealth'
import { relativeTime } from '../../lib/setupGuideSteps'
import { sdkFreshness } from '../../lib/heartbeat'
import type { McpStats } from '../mcp/types'
import type { SdkStatus } from '../SdkVersionBadge'
import { aheadOfStable, compareSemver } from '../../lib/sdkVersionCompare'

type PillTone = 'ok' | 'warn' | 'neutral'

interface ConnectPill {
  id: 'heartbeat' | 'version' | 'editor'
  label: string
  value: string
  tone: PillTone
  /** Where to fix or see it. */
  href: string
  /** Shown beside the version when a newer one exists. */
  badge?: string
}

interface ConnectPillsInput {
  sdkLastSeenAt: string | null
  sdkVersion: string | null
  sdkLatestVersion: string | null
  sdkStatus: SdkStatus | null
  mcpStats: Pick<McpStats, 'connectedKeyCount' | 'lastSeenAt'>
  now?: number
}

export function sdkIsBehind(input: Pick<ConnectPillsInput, 'sdkVersion' | 'sdkLatestVersion' | 'sdkStatus'>): boolean {
  if (input.sdkStatus === 'deprecated') return true
  // A prerelease ahead of the latest stable is not behind: "1.45.0 available" beside 1.46.0 read as
  // a downgrade (lead's walk, 2026-12-10).
  if (aheadOfStable(input.sdkVersion, input.sdkLatestVersion)) return false
  if (input.sdkStatus === 'outdated') return true
  return Boolean(input.sdkVersion && input.sdkLatestVersion && compareSemver(input.sdkVersion.replace(/^v/i, ''), input.sdkLatestVersion.replace(/^v/i, '')) < 0)
}

export function connectPills(input: ConnectPillsInput): ConnectPill[] {
  const now = input.now ?? Date.now()
  const freshness = sdkFreshness(input.sdkLastSeenAt, now)
  const heard = relativeTime(input.sdkLastSeenAt, now)
  const behind = sdkIsBehind(input)
  const editors = input.mcpStats.connectedKeyCount
  const editorSeen = relativeTime(input.mcpStats.lastSeenAt, now)
  return [
    {
      id: 'heartbeat',
      label: 'App checked in',
      value: heard ?? 'Not yet',
      // Quiet (1 h – 7 d) is grey; only a week of silence warns (2026-11-18).
      tone: freshness === 'healthy' ? 'ok' : freshness === 'cold' ? 'warn' : 'neutral',
      href: `#${SDK_HEALTH_ANCHOR}`,
    },
    {
      id: 'version',
      label: 'SDK version',
      value: input.sdkVersion ?? 'Not seen yet',
      tone: !input.sdkVersion ? 'neutral' : behind ? 'warn' : 'ok',
      href: '#connect-update',
      badge: behind ? (input.sdkLatestVersion ? `${input.sdkLatestVersion} available` : 'Update available') : undefined,
    },
    {
      id: 'editor',
      label: 'Editor',
      value:
        editors > 0
          ? `${editors} connected${editorSeen ? `, last call ${editorSeen}` : ''}`
          : 'Not connected',
      tone: editors > 0 ? 'ok' : 'neutral',
      href: '#connect-studio',
    },
  ]
}

/** A done step's state as the row shows it: done, or done once but silent for over a week. */
type ConnectStepState = 'done' | 'silent' | 'open'

/**
 * Whether a connected step is still in use, from its own last call: a step that has not called
 * Mushi for over a week (the SDK scale's "cold") is "silent", not a green tick. Connect showed
 * every step ticked beside an editor whose last call was days old (scorecard 2026-12-02).
 */
export function connectStepState(connected: boolean, lastSeenAt: string | null | undefined, now: number = Date.now()): ConnectStepState {
  if (!connected) return 'open'
  return sdkFreshness(lastSeenAt, now) === 'cold' ? 'silent' : 'done'
}

/**
 * The step a person should do next: the first one not done. While that step is still being checked
 * there is none yet: the Screens check (2026-12-11, r8) saw "1. Report button · Lets users report bugs
 * in one tap · Start" on load for an app that had checked in 5 minutes before.
 */
export function nextConnectStep<K extends string>(steps: ReadonlyArray<{ key: K }>, done: Readonly<Record<K, boolean>>, checking: Readonly<Record<K, boolean>>): K | null {
  const first = steps.find((s) => !done[s.key])
  return first && !checking[first.key] ? first.key : null
}

/** A step row's verb: never "Start" on a step whose state is still being read. */
export function connectStepVerb(s: { open: boolean; done: boolean; next: boolean; checking: boolean; verbObject: string }): string | null {
  if (s.open) return 'Hide'
  if (s.checking) return null
  return s.done ? `Change ${s.verbObject}` : s.next ? 'Start' : 'Open'
}
