/**
 * FILE: apps/admin/src/lib/setupRail.ts
 * PURPOSE: The four steps a solo builder walks to get Mushi wired into an app,
 *          with live state (console journeys 2026-10-27, Set up page intent):
 *
 *            app created → report key → SDK heartbeat → first report from the app
 *
 *          Set up opened on "READY · 74 test bugs received" over four tiles
 *          and a duplicate checklist, and its Verify card kept "waiting on your
 *          first classified report" after the test report it asked for was
 *          diagnosed (report 9b7624e6). The rail counts what the user cares
 *          about: a heartbeat from an SDK key (the server ignores MCP and CLI
 *          keys), and a first bug report.
 *
 *          One count everywhere (console sweep 2026-10-28): Set up said "2 of
 *          4 done" while the sidebar said "Set up · 3/4" and Home "3 of 4",
 *          because this rail did not count a test report and the server's
 *          required steps do. The rail now counts exactly the server's four
 *          required steps; a test-only report still says so in its line.
 */

import type { SetupProject } from './useSetupStatus'
import type { OnboardingTabId } from '../components/onboarding/types'
import { relativeTime } from './setupGuideSteps'
import { SETUP_STEP_NAMES, type RequiredSetupStepId } from './setupStepWords'
import { inOrder } from './stepOrder'

/** GET /v1/admin/onboarding/time-to-first-diagnosis. The last two fields are newer than the route's first deploy. */
export interface TimeToFirstDiagnosis {
  keyMintedAt: string | null
  firstDiagnosisAt: string | null
  ms: number | null
  firstReportId?: string | null
  testDiagnosisAt?: string | null
}

type SetupRailStepId = 'project' | 'key' | 'sdk' | 'report'
type SetupRailState = 'done' | 'current' | 'todo'

export interface SetupRailStep {
  id: SetupRailStepId
  label: string
  state: SetupRailState
  /** One short line under the label: when it happened, or what is missing. */
  detail: string
  /** The Set up tab that finishes or shows this step. */
  tab: OnboardingTabId
  /** What to do, for "Next: …": "make a key". */
  action: string
}

interface SdkHeartbeatView {
  seenAt: string
  ago: string | null
  origin: string | null
  keyLabel: string | null
}

export interface SetupRail {
  steps: readonly SetupRailStep[]
  doneCount: number
  /** The first step not done, or null when all four are. */
  next: SetupRailStep | null
  heartbeat: SdkHeartbeatView | null
  firstReportId: string | null
  /** When a test report was diagnosed, if the app has sent none of its own. */
  testDiagnosedAt: string | null
}

const ACTIONS: Record<SetupRailStepId, string> = {
  project: 'name your app',
  key: 'make an app key',
  sdk: 'add the report button',
  report: 'send a test report',
}

/** The server's required step behind each rail step: one count with the sidebar and Home. */
const SERVER_STEP: Record<SetupRailStepId, RequiredSetupStepId> = {
  project: 'project_created',
  key: 'api_key_generated',
  sdk: 'sdk_installed',
  report: 'first_report_received',
}

const TABS: Record<SetupRailStepId, OnboardingTabId> = {
  project: 'steps',
  key: 'sdk',
  sdk: 'sdk',
  report: 'verify',
}

function stepComplete(project: SetupProject | null, id: string): boolean {
  return project?.steps.find((s) => s.id === id)?.complete ?? false
}

function when(prefix: string, iso: string | null | undefined, now: number): string | null {
  const ago = relativeTime(iso ?? null, now)
  return ago ? `${prefix} ${ago}` : null
}

export function buildSetupRail(input: {
  project: SetupProject | null
  ttfd: TimeToFirstDiagnosis | null
  now?: number
}): SetupRail {
  const { project, ttfd } = input
  const now = input.now ?? Date.now()
  const sdkStep = project?.steps.find((s) => s.id === 'sdk_installed')
  const diagnostic = sdkStep?.diagnostic
  const seenAt = diagnostic?.last_sdk_seen_at ?? null
  const heartbeat: SdkHeartbeatView | null = seenAt
    ? {
        seenAt,
        ago: relativeTime(seenAt, now),
        origin: diagnostic?.last_sdk_origin ?? null,
        keyLabel: diagnostic?.last_sdk_key_label ?? null,
      }
    : null

  const realReportAt = ttfd?.firstDiagnosisAt ?? null
  const testDiagnosedAt = realReportAt ? null : (ttfd?.testDiagnosisAt ?? null)

  // The server sets sdk_installed only from an SDK key's check-in, and
  // first_report_received from any report, a test one included.
  //
  // Steps tick in order (owner's re-check 2026-12-01, R17: step 4 was ticked
  // before step 3). A test report sent from Set up arrived, but it proves
  // nothing about the app, so "Send a test report" waits for "Add the report
  // button" and its line says the report is in. The server counts the same
  // way (_shared/setup-steps.ts requiredStepsDone), so the count matches the
  // sidebar and Home.
  const arrived: Record<SetupRailStepId, boolean> = {
    project: project != null && (stepComplete(project, SERVER_STEP.project) || !project.steps.some((s) => s.id === SERVER_STEP.project)),
    key: stepComplete(project, SERVER_STEP.key),
    sdk: stepComplete(project, SERVER_STEP.sdk),
    report: realReportAt != null || stepComplete(project, SERVER_STEP.report) || testDiagnosedAt != null,
  }
  const ids: SetupRailStepId[] = ['project', 'key', 'sdk', 'report']
  const ordered = inOrder(ids.map((id) => ({ id, done: arrived[id] })))
  const done = Object.fromEntries(ordered.map((s) => [s.id, s.done])) as Record<SetupRailStepId, boolean>

  const detail: Record<SetupRailStepId, string> = {
    // The label is the step; the line under it is only when it was done
    // ("Created 19d ago" under "App created" said it twice).
    project: done.project ? (relativeTime(project?.created_at ?? null, now) ?? 'Done') : 'Not named yet',
    key: done.key ? (relativeTime(ttfd?.keyMintedAt ?? null, now) ?? 'Ready') : 'Not made yet',
    sdk: heartbeat ? `Last heard ${heartbeat.ago ?? 'recently'}` : done.sdk ? 'Done' : 'Not heard from your app yet',
    report: arrived.report && !done.report
      ? 'A report arrived. This ticks once your app checks in.'
      : realReportAt
        ? (when('Diagnosed', realReportAt, now) ?? 'Diagnosed')
        : testDiagnosedAt
          ? 'A test report so far; none from your app yet'
          : done.report
            ? 'Received; the diagnosis is on its way'
            : 'None yet',
  }

  const firstOpen = ids.find((id) => !done[id]) ?? null
  const steps = ids.map<SetupRailStep>((id) => ({
    id,
    label: SETUP_STEP_NAMES[SERVER_STEP[id]],
    state: done[id] ? 'done' : id === firstOpen ? 'current' : 'todo',
    detail: detail[id],
    tab: TABS[id],
    action: ACTIONS[id],
  }))

  return {
    steps,
    doneCount: ids.filter((id) => done[id]).length,
    next: steps.find((s) => s.state === 'current') ?? null,
    heartbeat,
    firstReportId: ttfd?.firstReportId ?? null,
    testDiagnosedAt,
  }
}

/**
 * One plain line about how the app checks in: which key, from where. "Heartbeat" was jargon
 * (2026-10-28). The when is the "Add the report button · Last heard 37m ago" step right above it,
 * so the sentence no longer says it again (round-3 review, 2026-11-19). With no check-in yet it says
 * what makes one happen; Set up shows it only while the button is the next step, so the flow no
 * longer ends on "has not heard from your app yet" (owner's walk, 2026-12-01). Null when there is
 * nothing to add.
 */
/**
 * The count under the Set up page's own title: "2 of 4 done". The page is already called
 * "Set up" (and the sidebar badge counts the steps left); "Set up · 0 of 4 done" under the
 * "Set up" title said it twice (new-developer walk 2026-12-05).
 */
export function setupProgressLabel(p: { done: number; total: number }): string {
  return `${p.done} of ${p.total} done`
}

export function heartbeatSentence(heartbeat: SdkHeartbeatView | null): string | null {
  if (!heartbeat) return 'Load any page of your app with the code in it. Mushi Mushi sees it here within a minute.'
  const parts: string[] = []
  if (heartbeat.keyLabel) parts.push(`with key “${heartbeat.keyLabel}”`)
  if (heartbeat.origin) parts.push(`from ${heartbeat.origin}`)
  return parts.length > 0 ? `Checks in ${parts.join(' ')}.` : null
}

/** Format a millisecond interval as a short human string ("1m 48s", "42s", "14 d"). */
export function formatDiagnosisDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000))
  if (totalSec < 60) return `${totalSec}s`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  if (m < 60) return s ? `${m}m ${s}s` : `${m}m`
  const h = Math.floor(m / 60)
  const rem = m % 60
  // "346h 8m" made the reader do the sum: past a day it is days.
  if (h >= 24) return `${Math.round(h / 24)} d`
  return rem ? `${h}h ${rem}m` : `${h}h`
}
