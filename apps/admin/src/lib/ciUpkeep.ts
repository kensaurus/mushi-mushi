/**
 * FILE: apps/admin/src/lib/ciUpkeep.ts
 * PURPOSE: What upkeep finds in an app's CI by itself (ADR 0162), for the console: its reading, its changes and its
 *          words. A find itself comes in the server's words, with names from the repository as plain text.
 */

import { apiFetchMutate } from './supabase'
import { formatSeconds } from './ciView'
import { pluralizeWithCount } from './format'

type CiRule = 'tiny_job' | 'repeated_on_main' | 'often_red' | 'time_limit'
export type CiAnswer = 'useful' | 'not_useful'

interface CiRuleStanding {
  rule: CiRule
  answers: number
  notUseful: number
  off: boolean
}

/** One run in the drawing. `again`: the same files were green before. `first`: they were not. */
export interface CiRunDrawn {
  is: 'green' | 'red' | 'limit' | 'again' | 'first'
  seconds?: number
}

export interface CiFindEntry {
  findingId: string
  rule: CiRule
  repo: string
  workflow: string
  job: string
  machineHoursWeek: number
  /** By how much the runs would end earlier. */
  earlierHoursWeek: number
  waitingHoursWeek: number
  title: string
  facts: string[]
  advice: string
  /** One text for any coding agent. */
  fixPrompt: string
  /** Runs that show it, the most telling first. A run that was started again has several attempts. */
  runs: Array<{ id: number; attempt: number; url: string }>
  /** Oldest first, at most 60. Empty for a find that was made before there was a drawing. */
  drawn: CiRunDrawn[]
  limitMinutes?: number
  /** tiny_job: the average wait for a machine, and a typical run. */
  waitSeconds?: number
  runSeconds?: number
  answer: CiAnswer | null
}

export interface CiUpkeepView {
  enabled: boolean
  look: { at: string; days: number; jobs: number; jobsLeftOut?: number; runs?: { checked: number; of: number }; reposLeftOut: number; tooManyJobs?: boolean; unjudged: Array<{ rule: CiRule; job: string; why: 'no_workflow_file' | 'required_unknown' }> } | null
  /** The newest look could not read everything; the list is from the one before. */
  failedAt: string | null
  finds: CiFindEntry[]
  rules: CiRuleStanding[]
  // From here on: "Check now" (2026-12-26). A server from before it does not send them.
  failedWhy?: CiLookWhy | null
  /** False: the app has no repository. */
  connected?: boolean
  running?: { startedAt: string } | null
  /** The last look has only just ended: a new one is possible from then on. */
  restUntil?: string | null
  /** The app waits for its daily look: how many come first, one every ten minutes. */
  queue?: { ahead: number } | null
}

type CiLookWhy = 'github' | 'mushi' | 'never_ended' | 'unknown'

/** One app in the list of all apps. */
export interface CiAppLine {
  projectId: string
  name: string | null
  slug: string | null
  enabled: boolean
  connected: boolean
  mayChange: boolean
  running: { startedAt: string } | null
  restUntil: string | null
  failed: { at: string; why: CiLookWhy } | null
  look: { at: string; jobs: number; tooManyJobs?: boolean } | null
  finds: number
  machineHoursWeek: number
}

export const ciUpkeepPath = (projectId: string) => `/v1/admin/projects/${encodeURIComponent(projectId)}/ci-upkeep`

export const ciAppsPath = (orgId: string) => `/v1/admin/orgs/${encodeURIComponent(orgId)}/ci-upkeep`
/** The page with the finds of one app. */
export const ciChecksPage = (projectId: string) => `/health?view=checks&project=${encodeURIComponent(projectId)}`
export const connectGithubPage = (projectId: string) => `/integrations/config?project=${encodeURIComponent(projectId)}#platform-card-github`

/** Starts a look. It answers at once; the look goes on for about a minute. */
export const startCiLook = (projectId: string) => apiFetchMutate<{ running: { startedAt: string } }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/ci-upkeep/look`, { method: 'POST', body: '{}' })
/** The page knows how a look ended that began at `started`. The database spells a time in another way than the answer. */
export const endedSince = (started: string, ends: ReadonlyArray<string | null | undefined>) => ends.some((at) => at != null && Date.parse(at) >= Date.parse(started))
/** While a look runs. */
export const LOOK_POLL_MS = 4_000

/** Why a look does not count, and what to do. */
export const LOOK_FAILED: Readonly<Record<CiLookWhy, string>> = {
  github: 'GitHub did not answer, or allows no more requests this hour. Try again in a few minutes.',
  mushi: 'Mushi Mushi could not read or save everything. Try again.',
  never_ended: 'It stopped before it was done. Try again.',
  unknown: 'It could not read everything. Try again.',
}

/** When the daily look comes by itself: one app every ten minutes. */
export function lookComesIn(ahead: number): string {
  const minutes = (ahead + 1) * 10
  return minutes <= 90 ? `within about ${minutes} minutes` : `in about ${Math.round(minutes / 60)} hours`
}

export const saveCiUpkeep = (projectId: string, enabled: boolean) => apiFetchMutate<{ enabled: boolean }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/ci-upkeep/settings`, { method: 'PUT', body: JSON.stringify({ enabled }) })
export const answerCiFind = (projectId: string, findingId: string, answer: CiAnswer) =>
  apiFetchMutate<{ answer: CiAnswer; rule?: CiRuleStanding }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/ci-upkeep/answers`, { method: 'POST', body: JSON.stringify({ findingId, answer }) })
export const switchCiRuleOn = (projectId: string, rule: CiRule) => apiFetchMutate<{ rule?: CiRuleStanding }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/ci-upkeep/rules/${encodeURIComponent(rule)}/on`, { method: 'POST', body: '{}' })

export const RULE_LABEL: Readonly<Record<CiRule, string>> = {
  tiny_job: 'Very short jobs',
  repeated_on_main: 'Checks that run twice',
  often_red: 'Checks that are often red',
  time_limit: 'Jobs stopped at their time limit',
}

const hours = (h: number) => `${h.toFixed(1)} hours`
const shown = (h: number) => h >= 0.05
type Hours = Pick<CiFindEntry, 'machineHoursWeek' | 'earlierHoursWeek' | 'waitingHoursWeek'>

/** The one number of a row, short enough for a phone: "About 2.3 machine hours a week". A job of a few seconds costs time in another way. */
export function findNumber(f: Hours): string {
  if (shown(f.machineHoursWeek)) return `About ${hours(f.machineHoursWeek).replace(' ', ' machine ')} a week`
  if (shown(f.earlierHoursWeek)) return `Runs end about ${hours(f.earlierHoursWeek)} later a week`
  return 'Less than 0.1 machine hours a week'
}

/** The other two, for the open row. What rounds to nothing is left out. */
export function moreNumbers(f: Hours): string[] {
  return [
    ...(shown(f.machineHoursWeek) && shown(f.earlierHoursWeek) ? [`It also makes your runs end later: about ${hours(f.earlierHoursWeek)} a week, all runs together.`] : []),
    ...(!shown(f.machineHoursWeek) && shown(f.earlierHoursWeek) ? [`That your runs end ${hours(f.earlierHoursWeek)} later is added up over all runs of a week.`] : []),
    ...(shown(f.waitingHoursWeek) ? [`Its runs waited about ${hours(f.waitingHoursWeek)} a week for a machine.`] : []),
  ]
}

/** As many runs as the server sends for a drawing: there were probably more. */
const DRAWN = 60

/** What the drawing of a find shows, for who cannot see it, and how to read it. Null: there is nothing to draw. */
export function pictureWords(f: Pick<CiFindEntry, 'rule' | 'drawn' | 'limitMinutes' | 'waitSeconds' | 'runSeconds'>): { says: string; key: string } | null {
  if (f.rule === 'tiny_job') {
    if (f.waitSeconds === undefined || f.runSeconds === undefined) return null
    return { says: `Waits ${formatSeconds(f.waitSeconds)} for a machine on average, then works ${formatSeconds(f.runSeconds)}.`, key: 'In the drawing, the dotted line is the wait for a machine and the block is the work.' }
  }
  const n = (is: CiRunDrawn['is']) => f.drawn.filter((r) => r.is === is).length
  const all = f.drawn.length
  if (all === 0) return null
  const runs = all < DRAWN ? pluralizeWithCount(all, 'run') : `The last ${DRAWN} runs`
  switch (f.rule) {
    case 'time_limit':
      if (!f.limitMinutes) return null
      return { says: `${pluralizeWithCount(n('green'), 'green run')}, and ${n('limit')} stopped after about ${f.limitMinutes} min.${all < DRAWN ? '' : ' Not every green run is drawn.'}`, key: `In the drawing, each dot is a green run, each triangle is one that was stopped, and the line is ${f.limitMinutes} min. Higher is longer, and the newest is on the right.` }
    case 'repeated_on_main':
      return { says: `${runs} after the merge: ${n('again') + n('red')} on files that were green before${n('red') ? `, ${n('red')} of them red` : ''}.`, key: `In the drawing, each line is a run after the merge. The hollow ones were green again on files that were green before${n('red') ? ', and the tall ones were red this time' : ''}. The newest is on the right.` }
    case 'often_red':
      return { says: `${runs}: ${n('red')} red, ${n('green')} green.`, key: 'In the drawing, each line is a run, and the high ones were red. The newest is on the right.' }
  }
}

const some = (names: readonly string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`

/** What the rules could not judge, and what a person can do about it. */
export function unjudgedLines(look: NonNullable<CiUpkeepView['look']>): string[] {
  const jobs = (why: string) => [...new Set(look.unjudged.filter((u) => u.why === why).map((u) => u.job))]
  const [noFile, unknown] = [jobs('no_workflow_file'), jobs('required_unknown')]
  return [
    ...(look.jobsLeftOut ? [`${pluralizeWithCount(look.jobsLeftOut, 'job')} did not count. Only runs of branches in the repository itself do, and for some pull requests it is not known where they came from.${look.jobs > 0 ? ' So the real hours can be higher.' : ''}`] : []),
    ...(noFile.length ? [`Not judged, because no workflow file was found for ${noFile.length === 1 ? 'it' : 'them'}: ${some(noFile)}. If the file is in the repository, check that your GitHub connection may read its contents.`] : []),
    ...(unknown.length ? [`Not judged, because GitHub did not say which checks are required: ${some(unknown)}. Your GitHub connection has to be able to read the rules of the default branch.`] : []),
    ...(look.reposLeftOut ? [`${pluralizeWithCount(look.reposLeftOut, 'repository was', 'repositories were')} left out: one look reads ten.`] : []),
  ]
}

/** The title with the job's name cut in its middle to `most` characters, at a space where one is near: its start, and its end with the shard. */
export function findTitle(f: Pick<CiFindEntry, 'job' | 'title'>, most: number): string {
  const name = [...f.job]
  if (name.length <= most) return f.title
  const start = Math.floor((most - 1) / 2)
  const head = name.slice(0, start + 1).join('').replace(/(?:\s\S{0,12}|\S)$/u, '')
  const tail = name.slice(start - most).join('').replace(/^(?:\S{0,12}\s|\S)/u, '')
  return f.title.replace(f.job, () => `${head}…${tail}`)
}

/** The same find in two lists: its id is new with every look. */
export const findKey = (f: Pick<CiFindEntry, 'rule' | 'repo' | 'workflow' | 'job'>): string => JSON.stringify([f.rule, f.repo, f.workflow, f.job])

/** What a look that has just ended found, against the list from before it. Null: there was none. */
export function lookResult(before: readonly string[] | null, finds: ReadonlyArray<Pick<CiFindEntry, 'rule' | 'repo' | 'workflow' | 'job'>>): string {
  const now = new Set(finds.map(findKey))
  if (now.size === 0) return before?.length ? 'Checked just now. Nothing wastes time any more.' : 'Checked just now. Nothing wastes time here.'
  if (!before) return `Checked just now. ${pluralizeWithCount(now.size, 'check')} below ${now.size === 1 ? 'wastes' : 'waste'} time.`
  const old = new Set(before)
  const fresh = [...now].filter((k) => !old.has(k)).length
  const gone = [...old].filter((k) => !now.has(k)).length
  if (!fresh && !gone) return 'Checked just now. Nothing changed since the last look.'
  return `Checked just now. ${[fresh ? `${fresh} new` : '', gone ? `${gone} solved or no longer seen` : ''].filter(Boolean).join(', ')}.`
}
