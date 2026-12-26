/**
 * FILE: apps/admin/src/lib/upkeep.ts
 * PURPOSE: Routine upkeep (ADR 0161) for the console: its reading, its changes, and its words. Why nothing
 *          happens now is said by the server (`next.text`), so the page and an agent read the same line.
 *
 *          Names, files and reasons come from tools and agents. They are shown as plain text only. What a
 *          machine measured is "checked on your machine"; only "the server" and a machine together are green.
 */

import { apiFetchMutate } from './supabase'
import { pluralizeWithCount } from './format'
import type { PageStatusTone } from '../components/ui/page-status'

/** The first version of the CLI with `mushi upkeep` and `mushi code-health find`. The docs name the same one (upkeep.test.ts). */
export const UPKEEP_CLI = '0.55'

export type UpkeepKind = 'unused' | 'copied'
/** pull_request: its own. release: the same, and into the merge queue. by_hand: a person merges the branch. */
export type UpkeepEnd = 'pull_request' | 'release' | 'by_hand' | 'drop'

export interface UpkeepSettings {
  enabled: boolean
  kinds: UpkeepKind[]
  runOn: 'own_agent' | 'lane'
  jobsPerDay: number
  trains: boolean
  ownerMerges: boolean
}

export interface UpkeepItem {
  kind: string
  names: string[]
  files: string[]
  size: number
  wholeFile?: boolean
  forPerson?: { name: string; word: string }
}

export interface UpkeepEntry extends UpkeepItem {
  findingId: string
  leftAlone: boolean
  /** Why it makes no job; null: it can be one. */
  why: string | null
}

export type UpkeepJobState = 'held' | 'awaiting_proof' | 'accepted' | 'machine_only' | 'refused' | 'nothing_to_do' | 'given_back'

export interface UpkeepJob {
  id: string
  number: number
  item: UpkeepItem
  state: UpkeepJobState
  reason: string | null
  detail: string | null
  heldUntil: string | null
  commit: string | null
  branch: string | null
  /** What the server read in the commit itself. */
  serverCheck: Record<string, unknown> | null
  /** What a machine says. */
  machineProof: Record<string, unknown> | null
  provenBy: { key: string | null; at: string } | null
}

export interface UpkeepRun {
  id: string
  branch: string | null
  head: string | null
  closed: boolean
  closedAs: UpkeepEnd | null
  /** Why its pull request is not open or not queued, from the function that tried. */
  note: string | null
  pullRequest: { url: string; number: number; state: string | null; isProvenCommit: boolean } | null
  jobs: UpkeepJob[]
}

export interface UpkeepView {
  settings: UpkeepSettings
  list: { commit: string | null; at: string; missing: string[]; listedOnly: boolean; total: number; items: UpkeepEntry[] } | null
  run: UpkeepRun | null
  next: { ready: true; item: UpkeepItem } | { ready: false; why: string; text: string }
}

export const upkeepPath = (projectId: string | null) => (projectId ? `/v1/admin/projects/${encodeURIComponent(projectId)}/upkeep` : null)

export const saveUpkeepSettings = (projectId: string, patch: Partial<Omit<UpkeepSettings, 'trains' | 'ownerMerges'>>) =>
  apiFetchMutate<{ settings: UpkeepSettings; givenBack: number }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/upkeep/settings`, { method: 'PUT', body: JSON.stringify(patch) })

/** An answer of a server from before upkeep, as usePageData gives it: it does not know the address. "Project not found" is another matter. */
export const isOlderServer = (error: string | null): boolean => /^404\b|^No such route\./.test(error ?? '')

export interface UpkeepClosed {
  how: UpkeepEnd
  changes: number
  branch: string | null
  commit: string | null
}
/** `commit`: the one the page showed. With `release` the server sends no other one on. */
export const closeUpkeepRun = (projectId: string, how: UpkeepEnd, commit: string | null) => apiFetchMutate<UpkeepClosed>(`/v1/admin/projects/${encodeURIComponent(projectId)}/upkeep/close`, { method: 'POST', body: JSON.stringify({ how, ...(how === 'release' && commit ? { commit } : {}) }) })

export const stopUpkeepJob = (projectId: string, jobId: string) =>
  apiFetchMutate<{ state: string }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/upkeep/jobs/${encodeURIComponent(jobId)}/give-back`, { method: 'POST', body: JSON.stringify({ reason: 'stopped_by_person' }) })

/** "Leave this one alone": later lists keep it, wherever its line goes (upkeep-store.ts leftAloneKeys). */
export const leaveUpkeepAlone = (projectId: string, findingId: string, reason: string) =>
  apiFetchMutate<{ id: string }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/gate-findings/${encodeURIComponent(findingId)}/dismiss`, { method: 'POST', body: JSON.stringify({ reason }) })

/** Undoes it, for this list and the later ones. */
export const putUpkeepBack = (projectId: string, findingId: string) =>
  apiFetchMutate<{ leftAlone: false }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/upkeep/put-back`, { method: 'POST', body: JSON.stringify({ findingId }) })

/** Upkeep that can go out with the app's fixes (GET /v1/admin/merge-queue, server upkeep-offer.ts). */
export interface UpkeepOffer {
  projectId: string
  runId: string
  changes: number
  lines: number
  /** close: end the run with the release. queue: its pull request is open, so queue it. */
  press: 'close' | 'queue'
  pullRequest: number | null
  /** The commit that goes. */
  commit: string | null
  /** Somebody works on a job; the run can be closed after it. */
  jobOpen: boolean
}

// ── Words ───────────────────────────────────────────────────────────────────

export const KIND_LABEL: Readonly<Record<UpkeepKind, string>> = { unused: 'Unused code', copied: 'Copied code' }

const fileName = (path: string) => path.split('/').at(-1) ?? path

/** "oldName in format.ts" / "12 equal lines in a.ts and b.ts" */
export function itemTitle(item: UpkeepItem): string {
  const files = item.files.map(fileName)
  if (item.kind === 'copied') return `${pluralizeWithCount(item.size, 'equal line')} in ${files.slice(0, 2).join(' and ')}`
  if (item.wholeFile) return `${files[0]}, the whole file`
  const names = item.names.slice(0, 3).join(', ')
  return `${names || 'Code'}${item.names.length > 3 ? ` and ${item.names.length - 3} more` : ''} in ${files[0]}`
}

const NO_JOB: Readonly<Record<string, string>> = {
  left_alone: 'You left it alone',
  kind_off: 'This kind is off',
  tried_lately: 'A job had it in the last 30 days',
  open_elsewhere: 'An open fix changes this file',
  for_a_person: 'For a person: it is in a place that is easy to break',
  in_tests: 'In a test',
  too_large: 'Too large for one job',
  used_in_file: 'Its own file still uses it',
}
export function noJobWords(entry: Pick<UpkeepEntry, 'why' | 'forPerson'>): string | null {
  if (!entry.why) return null
  if (entry.why === 'for_a_person' && entry.forPerson) return `For a person: "${entry.forPerson.word}" is in ${entry.forPerson.name}`
  return NO_JOB[entry.why] ?? 'Not a job for upkeep'
}

const JOB: Readonly<Record<UpkeepJobState, { tone: PageStatusTone; label: string }>> = {
  held: { tone: 'info', label: 'Being worked on' },
  awaiting_proof: { tone: 'info', label: 'Waits for its proof' },
  accepted: { tone: 'ok', label: 'Checked twice' },
  machine_only: { tone: 'neutral', label: 'Checked on your machine' },
  refused: { tone: 'warn', label: 'Not taken' },
  nothing_to_do: { tone: 'neutral', label: 'Nothing to do' },
  given_back: { tone: 'neutral', label: 'Not done' },
}
/** A state this console does not know yet is said as it is, never as a good one. */
export const jobWords = (state: string): { tone: PageStatusTone; label: string } => JOB[state as UpkeepJobState] ?? { tone: 'neutral', label: state.replaceAll('_', ' ') }

const REASON: Readonly<Record<string, string>> = {
  already_gone: 'It was gone already.',
  for_a_person: 'It is for a person.',
  stopped_by_person: 'A person stopped it.',
  turned_off: 'Upkeep was turned off.',
  worker_failed: 'The worker could not start it.',
  worker_stopped: 'The worker stopped before it was done.',
  no_config: 'The project does not say how to test it.',
  install_failed: 'Its packages could not be installed.',
  tests_red_before: 'The tests were red before the change.',
  typecheck_red_before: 'The type check was red before the change.',
  tests_red_after: 'The tests were red after the change.',
  typecheck_red_after: 'The type check was red after the change.',
  find_red_after: 'The list could not be made after the change.',
  still_on_list: 'The tool still finds it.',
  unseen: 'Its changes could not be read.',
  no_change: 'It changes nothing.',
  not_shown: 'Nothing shows that the row is done.',
}
/** The codes of a limit or a rule that a change broke. The detail names the file and the number. */
const BROKE_A_RULE = new Set([
  'too_many_lines', 'too_many_test_lines', 'too_many_files', 'file_deleted', 'tests_weakened', 'check_silenced', 'check_settings', 'never_touch', 'out_of_scope', 'wrong_parent', 'still_there',
  'list_grew', 'new_on_list',
])
/** Null for a code without words of ours: the detail says it then. @internal Exported for tests. */
export const reasonWords = (reason: string | null): string | null => (reason && (REASON[reason] ?? (BROKE_A_RULE.has(reason) ? 'It broke a rule of upkeep.' : null))) || null

/** A job in one line: its state, until when, and why it did not work out. */
export function jobLine(job: Pick<UpkeepJob, 'state' | 'reason' | 'detail'>, until: string | null = null): string {
  const why = isOpenJob(job) || isKeptJob(job) ? null : (reasonWords(job.reason) ?? (job.reason && job.detail ? 'Open the job to see why.' : null))
  return [jobWords(job.state).label, until, why].filter(Boolean).join(' · ')
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** What a job changed and measured. `lines`: outside tests, from the server's reading if there is one. */
function jobNumbers(job: Pick<UpkeepJob, 'item' | 'serverCheck' | 'machineProof'>): { lines: number | null; before: number | null; after: number | null; tests: boolean } {
  const proof = obj(job.machineProof)
  const found = (when: 'before' | 'after') => num(obj(obj(proof[when])['found'])[job.item.kind])
  return {
    lines: num(obj(job.serverCheck)['lines']) ?? num(obj(proof['numbers'])['lines']),
    before: found('before'),
    after: found('after'),
    tests: obj(proof['before'])['tests'] === true && obj(proof['after'])['tests'] === true,
  }
}

const FOUND: Readonly<Record<string, string>> = { unused: 'unused', copied: 'copied' }
/** "24 lines · unused 40 → 39 · tests pass", for a change that was taken in. A refused one may have a proof too. */
export function numbersLine(job: Pick<UpkeepJob, 'state' | 'item' | 'serverCheck' | 'machineProof'>): string {
  if (!isKeptJob(job)) return ''
  const n = jobNumbers(job)
  return [
    n.lines !== null && pluralizeWithCount(n.lines, 'line'),
    n.before !== null && n.after !== null && `${FOUND[job.item.kind] ?? 'found'} ${n.before} → ${n.after}`,
    n.tests && 'tests pass',
  ].filter(Boolean).join(' · ')
}

const isKeptJob = (j: Pick<UpkeepJob, 'state'>) => j.state === 'accepted' || j.state === 'machine_only'
export const isOpenJob = (j: Pick<UpkeepJob, 'state'>) => j.state === 'held' || j.state === 'awaiting_proof'

/** "4 changes, 120 lines" */
export function runLine(jobs: readonly UpkeepJob[]): string {
  const kept = jobs.filter(isKeptJob)
  if (kept.length === 0) return 'No change taken in yet'
  return `${pluralizeWithCount(kept.length, 'change')}, ${pluralizeWithCount(kept.reduce((sum, j) => sum + (jobNumbers(j).lines ?? 0), 0), 'line')}`
}

/** both: checked by the server and a machine. machine: only by a machine. Those two and `open` stand on the line of the run. */
export type RunMark = 'both' | 'machine' | 'open' | 'refused' | 'none'
const MARK_WORD: Readonly<Record<RunMark, string>> = {
  both: 'checked by the server and your machine',
  machine: 'checked on your machine',
  open: 'not finished',
  refused: 'not taken',
  none: 'without a change',
}
const markOf = (j: Pick<UpkeepJob, 'state'>): RunMark => (j.state === 'accepted' ? 'both' : j.state === 'machine_only' ? 'machine' : isOpenJob(j) ? 'open' : j.state === 'refused' ? 'refused' : 'none')
/** The newest jobs of a run that are drawn. */
const MARKS = 40

/** The jobs of a run for its drawing, oldest first, with how many there are of each, and the same in words. */
export function runMarks(jobs: readonly UpkeepJob[]): { marks: { id: string; is: RunMark; title: string }[]; counts: { is: RunMark; count: number; word: string }[]; says: string; leftOut: number } {
  const counts = (Object.keys(MARK_WORD) as RunMark[]).map((is) => ({ is, count: jobs.filter((j) => markOf(j) === is).length, word: MARK_WORD[is] })).filter((c) => c.count > 0)
  return {
    marks: jobs.slice(-MARKS).map((j) => ({ id: j.id, is: markOf(j), title: `Job ${j.number}: ${jobWords(j.state).label}` })),
    counts,
    says: `${pluralizeWithCount(jobs.length, 'job')}: ${counts.map((c) => `${c.count} ${c.word}`).join(', ')}.`,
    leftOut: Math.max(0, jobs.length - MARKS),
  }
}

const ENDED: Readonly<Record<UpkeepEnd, string>> = {
  pull_request: 'Closed. Its pull request opens within 10 minutes; if not, you read here why.',
  release: 'Closed. Its pull request opens within 10 minutes and goes into the merge queue; if not, you read here why.',
  by_hand: 'Closed. You merge its branch yourself.',
  drop: 'Dropped.',
}

/** The run is closed, and the note says why its pull request is not there. */
export const notOpened = (run: UpkeepRun): boolean => run.closed && !run.pullRequest && run.note !== null

/** Where the run is. Null while it takes jobs, or when its note says it. */
export function runState(run: UpkeepRun): string | null {
  if (run.pullRequest) return run.pullRequest.isProvenCommit ? 'Its pull request is open. The run ends when that is merged or closed.' : 'Its pull request has changed since the last proof, so the proof does not cover it.'
  return run.closed && run.closedAs && !notOpened(run) ? ENDED[run.closedAs] : null
}

/** The ways the server takes to end this run now, the usual one first. */
export function endChoices(view: Pick<UpkeepView, 'settings' | 'run'>): UpkeepEnd[] {
  const { run, settings } = view
  if (!run || run.pullRequest) return []
  if (!run.jobs.some(isKeptJob)) return ['drop']
  const ways: UpkeepEnd[] = settings.enabled ? (settings.trains ? ['release', 'pull_request', 'by_hand', 'drop'] : ['pull_request', 'release', 'by_hand', 'drop']) : ['by_hand', 'drop']
  return ways.filter((w) => (w !== 'release' || !settings.ownerMerges) && (!run.closed || w !== run.closedAs))
}

/** The command at the end of a text of the server, for the copy button. */
export const commandIn = (text: string): string | null => /: (mushi [\w -]+)$/.exec(text)?.[1] ?? null
