/**
 * FILE: apps/admin/src/lib/homeList.ts
 * PURPOSE: What needs you in one app, put together from the reads behind it. Home and "Needs you" in the menu both ask
 *          here (ADR 0176), so they name the same things in the same order (lib/homeFirst) with the same numbers, and
 *          neither says "nothing needs you" before every read answered.
 */

import { waitingDecisionsGate } from './delegatedDecisions'
import type { GoalId } from './startingPoint'
import { homeTasks, isElsewhere, type HomeTask, type HomeTasks } from './homeFirst'
import { heldShipsGate, ownerGateRows } from './homeOwnerGates'
import { needsYouWithoutSetupStep } from './homeSetupFocus'
import type { HomeSection, NeedsYouItem, ProjectHome } from './projectHome'
import { securityNeeds, type SecurityLineData } from './securityLine'
import type { SignOffCountsState } from './signOffs'
import { plainSetupSteps } from './setupStepWords'
import type { SetupProject, SetupStep, UseSetupStatusResult } from './useSetupStatus'

/** A read: what it said, and whether it failed without an older answer to show. */
interface Read<T> {
  data: T | null
  failed: boolean
}

export interface HomeListInput {
  projectId: string | null
  home: Read<Pick<ProjectHome, 'needsYou' | 'fixFirst' | 'ownerGates' | 'partial'>>
  security: Read<SecurityLineData>
  held: SignOffCountsState
  /** `operator`: the platform operator in Mushi Mushi's own app. `known`: the role has been read. */
  role: { canAct: boolean; operator: boolean; known: boolean; failed: boolean }
  setup: SetupLead
  /** Rows on a phone about other apps (Home only). */
  elsewhere?: readonly NeedsYouItem[]
}

export interface HomeList {
  tasks: HomeTasks
  /** `tasks` in the order to do them (lib/homeFirst). */
  ordered: HomeTask[]
  needsYou: HomeSection<NeedsYouItem[]> | null
  /** Reads that failed: the list may miss something. */
  partial: string[]
  /** Every read answered, or failed for good. */
  settled: boolean
  /** Open security findings, also those nobody has to press anything for. */
  securityOpen: number
  /** Everything was read and nothing waits. */
  nothingWaits: boolean
}

export function homeList({ projectId, home, security, held, role, setup, elsewhere = [] }: HomeListInput): HomeList {
  const data = home.data
  const counts = held.kind === 'ready' ? held.counts : null
  const gates = data
    ? ownerGateRows(
        data.ownerGates,
        // Only an answer to a read this person asked for: never a kept answer after the role changed.
        counts && projectId ? heldShipsGate({ counts }, projectId) : null,
        role.canAct ? waitingDecisionsGate({ isOperator: role.operator }) : null,
        // The authenticator row only while something here needs a fresh check (homeOwnerGates.ts).
        (data.needsYou.data ?? []).map((n) => n.id),
      )
    : []
  // An answer without counts (an older server) is a failed read, never "nothing waiting".
  const partial = [...(data?.partial ?? []), ...(held.kind === 'failed' ? ['holds'] : []), ...(security.failed ? ['security'] : [])]
  // The open setup step says it already.
  const needsYou = !data ? null : setup.openStep?.id === 'sdk_installed' ? needsYouWithoutSetupStep(data.needsYou) : data.needsYou
  const tasks: HomeTasks = {
    // The security steps a person can take lead every other gate (owner's review r5, 2026-12-17; ADR 0147).
    gates: [...(projectId ? securityNeeds(security.data, projectId) : []), ...gates, ...elsewhere],
    causes: data?.fixFirst?.status === 'ok' ? (data.fixFirst.data ?? []).slice(0, 3) : [],
    items: needsYou?.status === 'ok' ? (needsYou.data ?? []) : [],
  }
  const ordered = homeTasks(tasks)
  const securityOpen = security.data?.open ?? 0
  // Not before the held count is in (review r7 S1), and a security finding that arrives late must not push another
  // task out of its place.
  const settled = !!data && held.kind !== 'pending' && role.known && setup.known && (!projectId || !!security.data || security.failed)
  return {
    tasks,
    ordered,
    needsYou,
    partial,
    settled,
    securityOpen,
    nothingWaits: settled && !role.failed && needsYou?.status === 'ok' && ordered.length === 0 && securityOpen === 0 && partial.length === 0,
  }
}

/** What leads Home while an app is being set up. */
export interface SetupLead {
  /** The setup read answered or failed for good. */
  known: boolean
  /** The required step that is open. */
  openStep: SetupStep | null
  /** Which of the required steps that is: 3 of 4. Null: none is open. */
  openStepAt: { at: number; of: number } | null
  /** The report button is in, and nobody has reported anything yet. */
  firstReport: boolean
}

/**
 * A goal that does not start with the report button (ADR 0128 decision 5): the open SDK and first-report steps stop
 * claiming Home. `agent` starts with the editor, so it is free only until the editor is connected: the report button
 * is that goal's second step.
 */
export function startsWithoutButton(goal: GoalId | null, firstStepDone: boolean): boolean {
  return goal === 'pr_check' || goal === 'self_host' || (goal === 'agent' && !firstStepDone)
}

export function setupLead(setup: Pick<UseSetupStatusResult, 'data' | 'error' | 'activeProject' | 'selectors' | 'isStepIncomplete'>, { canEdit, sdkFree }: { canEdit: boolean; sdkFree: boolean }): SetupLead {
  const project: SetupProject | null = setup.activeProject
  const incomplete = !!project && !setup.selectors.done && setup.selectors.required_complete < setup.selectors.required_total
  const required = incomplete ? project.steps.filter((s) => s.required) : []
  const at = required.findIndex((s) => !s.complete && !(sdkFree && (s.id === 'sdk_installed' || s.id === 'first_report_received')))
  return {
    known: !!setup.data || !!setup.error,
    openStep: required[at] ?? null,
    openStepAt: at < 0 ? null : { at: at + 1, of: required.length },
    firstReport: canEdit && !sdkFree && !!project && !setup.isStepIncomplete('sdk_installed') && project.report_count === 0,
  }
}

/** One thing that needs you, in the menu: a number, a few words, and where Home's button goes. */
export interface MenuNeed {
  id: string
  count: number | null
  words: string
  to: string
  external?: boolean
}

/** The short names of Home's rows, each with what you do there: the menu has room for a few words. A row without one keeps Home's sentence. */
const SHORT: Readonly<Record<string, readonly [one: string, many: string]>> = {
  ci_red: ['code check fails', 'code checks fail'],
  security_critical_not_started: ['critical security problem', 'critical security problems'],
  security_high_not_started: ['serious security problem', 'serious security problems'],
  security_not_started: ['possible security problem', 'possible security problems'],
  security_fixes_waiting: ['security fix to merge', 'security fixes to merge'],
  gate_held_ships: ['live change to read', 'live changes to read'],
  fixes_need_you: ['bug to decide in Fixes', 'bugs to decide in Fixes'],
  approvals_waiting: ['request needs your OK', 'requests need your OK'],
  lessons_waiting: ['new rule needs your OK', 'new rules need your OK'],
  judge_agreement: ['', 'Check the diagnoses'],
  sdk_upgrade: ['', 'Update the Mushi Mushi SDK'],
  sdk_silent: ['', 'Your app sends nothing'],
}

/** Home itself, where a task has no page of its own. */
const HOME = '/dashboard'

const bare = (s: string) => s.replace(/\.$/, '')

function needOf(task: HomeTask): MenuNeed {
  if (task.from === 'fix_first') {
    const { fix, title } = task.cause
    return { id: task.id, count: null, words: bare(title), to: (fix && 'to' in fix && fix.to) || HOME }
  }
  const { count = null, text, action } = task.item
  const short = SHORT[task.id]
  const at = { id: task.id, to: action.to, ...(action.external ? { external: true } : {}) }
  if (short) return short[0] === '' ? { ...at, count: null, words: short[1] } : { ...at, count, words: short[count === 1 ? 0 : 1] }
  const n = count === null ? '' : `${count.toLocaleString('en-US')} `
  return n && text.startsWith(n) ? { ...at, count, words: bare(text.slice(n.length)) } : { ...at, count: null, words: bare(text) }
}

/** What the menu says needs you: Home's order, without what waits in another app. An open setup step leads, as on Home. */
export function menuNeeds(list: Pick<HomeList, 'ordered'>, setup: SetupLead): MenuNeed[] {
  const { openStep, openStepAt: place } = setup
  const first: MenuNeed[] = openStep
    ? [{ id: 'setup_step', count: null, words: `${plainSetupSteps([openStep])[0]!.label}${place ? ` (${place.at}\u00a0of\u00a0${place.of})` : ''}`, to: HOME }]
    : setup.firstReport
      ? [{ id: 'first_report', count: null, words: 'Send your first bug report', to: HOME }]
      : []
  return [...first, ...list.ordered.filter((t) => !isElsewhere(t)).map(needOf)]
}
