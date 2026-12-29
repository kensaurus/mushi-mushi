/**
 * FILE: packages/server/supabase/functions/_shared/ci-upkeep-rules.ts
 * PURPOSE: What upkeep finds in a project's CI by itself, from the job rows Mushi keeps (ci_jobs) and the
 *          workflow files:
 *
 *   tiny_job          a job so short that starting it and waiting for a machine costs more than its work
 *   repeated_on_main  a push to the default branch runs a job again that was green on the same files
 *   often_red         a check that is red in half of its runs and holds nothing back, or a scheduled job that is
 *                     never green
 *   time_limit        a job that its time limit stopped again and again, and that has not been well since
 *
 * There is no rule for jobs that got slower: in the data the rules were tried on, as many jobs got slower as got
 * faster by the same measure (ADR 0162).
 *
 * Hours, not money: on a person's own machine a minute costs nothing on a bill and still makes everybody wait.
 * Machine hours are what a job used. The list is in their order, and how much earlier the runs would end decides between equals. Waiting hours
 * are what a job waited for a machine; the run often waits for another job anyway, so they are only shown.
 *
 * A rule that lacks something it needs (the workflow file, the required checks) says so in `unjudged` and finds
 * nothing. Runner names are no use here: a one-job runner has a new name for each job. Jobs share machines when
 * the kind of runner and its labels are the same (poolOf).
 *
 * Only runs of the repository's own branches count (isOwnRun).
 *
 * Pure: no database, no network.
 */

import { percentile } from './ci-advisor.ts'
import { jobMatches, workflowMatches, type ReadJob, type ReadWorkflow } from './ci-cost-rules.ts'

export const CI_FIND = {
  windowDays: 14,
  runsShown: 5,
  /** Runs in the drawing of a find. */
  drawn: 60,
  tiny: { maxSeconds: 45, greenPerWeek: 15, sameRuns: 0.9, waitingHoursPerWeek: 1 },
  repeated: { perWeek: 3, hoursPerWeek: 0.25 },
  red: { finished: 20, share: 0.5, scheduled: 5 },
  /** `green`: runs in each of the two weeks, to say whether they come closer to the limit; also the fewest that show
   *  a repair. `wouldHaveStopped`: at the old rate, so many of the green runs since the last stop would have stopped. */
  limit: { stopped: 3, green: 5, wouldHaveStopped: 3 },
} as const

export type CiFindRule = 'tiny_job' | 'repeated_on_main' | 'often_red' | 'time_limit'

export interface CiFindJob {
  repo?: string
  runId: number
  runAttempt: number
  workflow: string
  job: string
  event: string | null
  /** Whether the run came from a fork. Null or absent: not known. */
  fromFork?: boolean | null
  branch: string | null
  sha: string | null
  conclusion: string | null
  /** The machine failed, not the job. */
  infra: boolean
  /** GitHub said that the job ran past its time limit. Absent: not known. */
  atLimit?: boolean
  createdAt: number
  queueSeconds: number | null
  durationSeconds: number | null
  pool: string
}

export interface CiFindInput {
  now: number
  defaultBranch: string
  jobs: readonly CiFindJob[]
  workflows: readonly ReadWorkflow[]
  /** Names the default branch requires; null when they could not be read. */
  requiredChecks: readonly string[] | null
  /** Commit to the hash of its files (`head_commit.tree_id` of a run). */
  trees: ReadonlyMap<string, string>
  /** Commits on the default branch, to see what was merged with a red check. */
  mainShas?: readonly string[]
}

/** One attempt: a run that was started again shows the last one, and that may have ended well. */
interface CiAttempt {
  id: number
  attempt: number
}
interface CiRunSeen extends CiAttempt {
  /** repeated_on_main: the run of the pull request that was green on the same files. */
  greenBefore?: CiAttempt
}

/** One run in the drawing. `again`: the same files were green before. `first`: they were not. */
export interface CiRunDrawn {
  is: 'green' | 'red' | 'limit' | 'again' | 'first'
  /** time_limit: how long it ran. */
  seconds?: number
}

export interface CiFind {
  rule: CiFindRule
  workflow: string
  job: string
  machineHoursWeek: number
  /** By how much its runs would end earlier, at least. */
  earlierHoursWeek: number
  waitingHoursWeek: number
  /** The newest runs that show it, at most five. */
  runs: CiRunSeen[]
  /** Its runs for the drawing, oldest first: the newest 60. time_limit keeps the stopped ones and leaves out green ones evenly. */
  drawn?: CiRunDrawn[]
  /** tiny_job: how long a run of it waited for a machine, on average. */
  waitSeconds?: number
  runsPerWeek?: number
  medianSeconds?: number
  /** tiny_job: the job of the same runs that could do its steps. */
  partner?: string
  repeats?: number
  mainRuns?: number
  /** repeated_on_main: red although the same files were green. */
  redOnMain?: number
  /** repeated_on_main: actions that keep something for later runs. */
  stores?: string[]
  red?: number
  finished?: number
  /** often_red: commits that went to the default branch with this check red. */
  mergedRed?: number
  /** often_red: these are the runs of its schedule. */
  scheduled?: boolean
  /** time_limit: how often, the limit, and where it was read. `same_length` is a guess: they all ran for that time. */
  atLimit?: number
  limitMinutes?: number
  limitSeen?: 'github' | 'file' | 'same_length'
  /** time_limit: nine of ten green runs were faster than this. */
  p90Seconds?: number
  /** time_limit: green median of the week before and of the last week. */
  before?: number
  after?: number
  /** time_limit: machine hours a week of the same job that something else stopped. */
  stoppedBy?: Record<'newer_commit' | 'red_job' | 'other', number>
}

type CiUnjudgedWhy = 'no_workflow_file' | 'required_unknown'
export interface CiUnjudged {
  rule: CiFindRule
  workflow: string
  job: string
  why: CiUnjudgedWhy
}

const DAY_MS = 24 * 60 * 60_000
const PR_EVENTS = new Set(['pull_request', 'pull_request_target'])
/** Events that only happen in the repository itself. */
const OWN_EVENTS = new Set(['push', 'schedule', 'workflow_dispatch', 'repository_dispatch', 'merge_group', 'release'])
const RUNS_AFTER_RED = /\b(?:always|failure|cancelled)\(\)/
const STORES = /^actions\/(?:cache|upload-artifact)(?:\/save)?$/
/** GitHub stops the old run first and makes the jobs of the new one a moment later. */
const NEWER_RUN_MS = 2 * 60_000
/** Jobs of one name, started at different times and stopped after the same time: probably a time limit. */
const SAME_LENGTH = { jobs: 3, fromSeconds: 600, apartSeconds: 15 }

/** A run of this repository. Where it came from is not known: only for an event that a fork cannot start. The name of
 *  a branch says nothing, because a fork can have one of the same name. */
export const isOwnRun = (j: Pick<CiFindJob, 'event' | 'fromFork'>): boolean => (j.fromFork == null ? OWN_EVENTS.has(j.event ?? '') : !j.fromFork)

const sum = (v: readonly number[]) => v.reduce((a, b) => a + b, 0)
const isGreen = (j: CiFindJob) => j.conclusion === 'success'
const isRed = (j: CiFindJob) => j.conclusion === 'failure' && !j.infra
const ran = (j: CiFindJob) => j.durationSeconds != null
const seconds = (j: CiFindJob) => j.durationSeconds ?? 0
const median = (jobs: readonly CiFindJob[]) => percentile(jobs.map(seconds), 50) ?? 0
const endOf = (j: CiFindJob) => j.createdAt + ((j.queueSeconds ?? 0) + seconds(j)) * 1000
const greenAt = (j: CiFindJob | undefined) => (j ? endOf(j) : Infinity)

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const i of items) {
    const k = key(i)
    const g = out.get(k)
    if (g) g.push(i)
    else out.set(k, [i])
  }
  return out
}

/** Index of the first of these sorted numbers that is over `n`. */
function firstOver(sorted: readonly number[], n: number): number {
  let [lo, hi] = [0, sorted.length]
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid]! > n) hi = mid
    else lo = mid + 1
  }
  return lo
}

/** The machines a job can land on: kind of runner and its labels. */
export function poolOf(kind: string | null, labels: readonly string[]): string {
  const own = labels.map((l) => l.toLowerCase()).filter((l) => l !== 'self-hosted' && l !== 'ephemeral')
  return `${kind ?? 'unknown'}:${[...new Set(own)].sort().join('+')}`
}

const attemptOf = (j: CiFindJob): CiAttempt => ({ id: j.runId, attempt: j.runAttempt })
/** The newest attempts with these jobs. */
function newestRuns(jobs: readonly CiFindJob[]): CiRunSeen[] {
  return [...jobs].sort((a, b) => b.createdAt - a.createdAt).slice(0, CI_FIND.runsShown).map(attemptOf)
}

type Drawable = CiRunDrawn & { at: number }
function draw(rows: readonly Drawable[]): CiRunDrawn[] {
  return [...rows].sort((a, b) => a.at - b.at).slice(-CI_FIND.drawn).map(({ at: _, ...r }) => r)
}
const byResult = (jobs: readonly CiFindJob[]) => draw(jobs.map((j) => ({ at: j.createdAt, is: isRed(j) ? 'red' as const : 'green' as const })))
/** At most `n` of them, the same distance apart. */
const evenly = <T,>(items: readonly T[], n: number): T[] => (items.length <= n ? [...items] : Array.from({ length: n }, (_, i) => items[Math.floor((i * items.length) / n)]!))

/** Last attempt of each job in each run: that is the result people saw. */
function lastAttempts(jobs: readonly CiFindJob[]): CiFindJob[] {
  const out = new Map<string, CiFindJob>()
  for (const j of jobs) {
    const k = `${j.runId}\n${j.job}`
    const seen = out.get(k)
    if (!seen || seen.runAttempt < j.runAttempt) out.set(k, j)
  }
  return [...out.values()]
}

/** A job that only says whether the jobs before it were green. */
function sumsUp(j: ReadJob): boolean {
  return j.needs.length > 0 && RUNS_AFTER_RED.test(j.cond ?? '') && !j.steps.some((s) => s.uses?.startsWith('actions/checkout'))
}

/** The jobs that `id` needs, and the jobs those need. */
function neededBy(wf: ReadWorkflow, start: readonly ReadJob[]): Set<string> {
  const out = new Set<string>()
  const todo = start.flatMap((j) => j.needs)
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (out.has(id)) continue
    out.add(id)
    todo.push(...(wf.jobs.find((j) => j.id === id)?.needs ?? []))
  }
  return out
}

export function findCiWork(input: CiFindInput): { finds: CiFind[]; unjudged: CiUnjudged[] } {
  const { now, requiredChecks } = input
  const weeks = CI_FIND.windowDays / 7
  const perWeek = (secs: number) => secs / 3600 / weeks
  const recent = input.jobs.filter((j) => isOwnRun(j) && j.createdAt <= now && j.createdAt > now - CI_FIND.windowDays * DAY_MS)
  const inWindow = recent.filter((j) => j.conclusion !== 'skipped')
  const finds: CiFind[] = []
  const unjudged: CiUnjudged[] = []
  const mainTrees = new Set((input.mainShas ?? []).map((s) => input.trees.get(s)).filter((t) => t !== undefined))

  const byWorkflow = groupBy(recent, (j) => j.workflow)
  for (const [workflow, all] of groupBy(inWindow, (j) => j.workflow)) {
    const wf = input.workflows.find((w) => workflowMatches(w, workflow)) ?? null
    const byJob = groupBy(all, (j) => j.job)
    const last = groupBy(lastAttempts(all), (j) => j.job)
    const read = (name: string) => wf?.jobs.find((j) => (j.name ?? j.id) === name) ?? wf?.jobs.find((j) => jobMatches(j, name)) ?? null
    const isRequired = (name: string) => requiredChecks?.includes(name) ?? false
    /** Jobs that put something out, and what those wait for. */
    const putsOut = (j: ReadJob) => j.environment || j.writes.length > 0
    const deployNeeds = wf ? neededBy(wf, wf.jobs.filter(putsOut)) : new Set<string>()
    const allNeeds = new Set(wf?.jobs.filter((j) => !sumsUp(j)).flatMap((j) => j.needs))
    const waitFor = (id: string) => (wf?.jobs ?? []).filter((j) => j.needs.includes(id)).map((j) => j.id).sort().join('\n')
    const repeated = new Map<string, CiFind>()
    const onMainOf = new Map<string, Drawable[]>()
    const inRun = groupBy([...last.values()].flat().filter(ran), (j) => String(j.runId))

    /** Hours a week by which these runs would end earlier without the job, or with a job that ends as it starts. */
    const endsEarlier = (rows: readonly CiFindJob[], job: ReadJob, how: 'gone' | 'short'): number => {
      // What waits for it would start earlier, and by how much nobody measured.
      if (allNeeds.has(job.id)) return 0
      return perWeek(sum(rows.map((j) => {
        const others = (inRun.get(String(j.runId)) ?? []).filter((o) => o.job !== j.job && !(read(o.job) && sumsUp(read(o.job)!)))
        const until = Math.max(...others.map(endOf), how === 'short' ? endOf(j) - seconds(j) * 1000 : others.length ? 0 : endOf(j))
        return Math.max(0, endOf(j) - until) / 1000
      })))
    }

    /** The required check waits for this job, and was never green while this job was red. */
    const holdsBack = (name: string, job: ReadJob | null): boolean => {
      if (isRequired(name)) return true
      if (!wf || !job) return false
      const redRuns = new Set((last.get(name) ?? []).filter(isRed).map((j) => j.runId))
      return [...last.keys()].concat(wf.jobs.map((j) => j.name ?? j.id)).some((req) => {
        const r = isRequired(req) ? read(req) : null
        if (!r || !neededBy(wf, [r]).has(job.id)) return false
        return !(last.get(req) ?? []).some((j) => isGreen(j) && redRuns.has(j.runId))
      })
    }

    const started = new Map<number, { line: string; at: number }>()
    for (const j of byWorkflow.get(workflow)!) started.set(j.runId, { line: `${j.event}\n${j.branch}`, at: Math.min(started.get(j.runId)?.at ?? Infinity, j.createdAt) })
    const startsOn = new Map([...groupBy([...started.values()], (r) => r.line)].map(([line, of]) => [line, of.map((r) => r.at).sort((a, b) => a - b)]))
    // A job that sums up the others turns red because of the stop, so it is not what stopped them.
    const redEnd = new Map<number, number>()
    for (const j of all) {
      const job = read(j.job)
      if (isRed(j) && ran(j) && !isRequired(j.job) && !(job && sumsUp(job))) redEnd.set(j.runId, Math.min(redEnd.get(j.runId) ?? Infinity, endOf(j)))
    }
    const stoppedBy = (j: CiFindJob): 'newer_commit' | 'red_job' | 'other' => {
      const own = started.get(j.runId)!
      const starts = startsOn.get(own.line)!
      const next = starts[firstOver(starts, own.at)] ?? Infinity
      return next <= endOf(j) + NEWER_RUN_MS ? 'newer_commit' : (redEnd.get(j.runId) ?? Infinity) <= endOf(j) ? 'red_job' : 'other'
    }

    const tiny: Array<{ find: CiFind; job: ReadJob; runs: Set<number>; pool: string }> = []
    for (const [name, rows] of byJob) {
      const job = read(name)
      if (job && sumsUp(job)) continue
      const results = last.get(name)!
      const worked = rows.filter(ran)
      const hours = { machineHoursWeek: perWeek(sum(worked.map(seconds))), earlierHoursWeek: 0, waitingHoursWeek: perWeek(sum(worked.map((j) => j.queueSeconds ?? 0))) }
      const cannot = (rule: CiFindRule, why: CiUnjudgedWhy) => void unjudged.push({ rule, workflow, job: name, why })

      // tiny_job
      const green = results.filter((j) => isGreen(j) && ran(j))
      // Short in every kind of run: a job that skips its work after a merge is short there only.
      const typical = Math.max(0, ...[...groupBy(green, (j) => j.event ?? '')].map(([, of]) => median(of)))
      const single = !job?.name?.includes('${{')
      if (single && hours.waitingHoursWeek >= CI_FIND.tiny.waitingHoursPerWeek && green.length / weeks >= CI_FIND.tiny.greenPerWeek && typical <= CI_FIND.tiny.maxSeconds) {
        if (isRequired(name)) {
          // Its name has to go on reporting.
        } else if (!job) cannot('tiny_job', 'no_workflow_file')
        else if (!requiredChecks) cannot('tiny_job', 'required_unknown')
        else if (!job.environment && !allNeeds.has(job.id)) {
          tiny.push({ find: { rule: 'tiny_job', workflow, job: name, ...hours, earlierHoursWeek: endsEarlier(results.filter(ran), job, 'gone'), runs: newestRuns(green), runsPerWeek: green.length / weeks, medianSeconds: median(green), waitSeconds: Math.round(sum(worked.map((j) => j.queueSeconds ?? 0)) / worked.length) }, job, runs: new Set(worked.map((j) => j.runId)), pool: green[0].pool })
        }
      }

      // repeated_on_main
      const onMain = results.filter((j) => j.event === 'push' && j.branch === input.defaultBranch && (isGreen(j) || isRed(j)))
      const proven = new Map<string, CiFindJob>()
      for (const j of results) {
        const tree = j.event === 'pull_request' && isGreen(j) && j.sha ? input.trees.get(j.sha) : undefined
        if (tree && endOf(j) < greenAt(proven.get(tree))) proven.set(tree, j)
      }
      const provenBy = (j: CiFindJob) => proven.get(input.trees.get(j.sha ?? '') ?? '')
      const again = onMain.filter((j) => greenAt(provenBy(j)) <= j.createdAt)
      const againHours = { machineHoursWeek: perWeek(sum(again.map(seconds))), waitingHoursWeek: perWeek(sum(again.map((j) => j.queueSeconds ?? 0))) }
      if (again.length / weeks >= CI_FIND.repeated.perWeek) {
        if (!job) cannot('repeated_on_main', 'no_workflow_file')
        // A secret opens something outside the files: the same files do not promise the same answer.
        else if (!putsOut(job) && job.secrets.length === 0 && !deployNeeds.has(job.id)) {
          const stores = [...new Set(job.steps.filter((s) => s.cache || STORES.test(s.uses?.split('@')[0] ?? '')).map((s) => s.uses?.split('@')[0] ?? ''))]
          const f = repeated.get(job.id) ?? { rule: 'repeated_on_main', workflow, job: (job.name ?? job.id).replace(/\$\{\{.*?\}\}/g, '*'), machineHoursWeek: 0, earlierHoursWeek: 0, waitingHoursWeek: 0, runs: [], repeats: 0, mainRuns: 0, redOnMain: 0, stores }
          f.machineHoursWeek += againHours.machineHoursWeek
          f.earlierHoursWeek += endsEarlier(again, job, 'short')
          f.waitingHoursWeek += againHours.waitingHoursWeek
          f.repeats! += again.length
          f.mainRuns! += onMain.length
          f.redOnMain! += again.filter(isRed).length
          for (const j of [...again].sort((a, b) => Number(isRed(b)) - Number(isRed(a)) || b.createdAt - a.createdAt)) {
            if (f.runs.length < CI_FIND.runsShown && !f.runs.some((r) => r.id === j.runId)) f.runs.push({ ...attemptOf(j), greenBefore: attemptOf(provenBy(j)!) })
          }
          const drawn = onMainOf.get(job.id) ?? []
          drawn.push(...onMain.map((j) => ({ at: j.createdAt, is: !again.includes(j) ? 'first' as const : isRed(j) ? 'red' as const : 'again' as const })))
          onMainOf.set(job.id, drawn)
          f.drawn = draw(drawn)
          repeated.set(job.id, f)
        }
      }

      // often_red
      const judged = results.filter((j) => isGreen(j) || isRed(j))
      const finished = judged.filter((j) => j.event !== 'schedule')
      const red = finished.filter(isRed)
      if (finished.length >= CI_FIND.red.finished && red.length / finished.length >= CI_FIND.red.share) {
        if (!requiredChecks) cannot('often_red', 'required_unknown')
        else if (!job && !isRequired(name) && requiredChecks.length > 0) cannot('often_red', 'no_workflow_file')
        else if (!holdsBack(name, job)) {
          const merged = new Set(red.filter((j) => j.event && PR_EVENTS.has(j.event)).map((j) => input.trees.get(j.sha ?? '')).filter((t) => t !== undefined && mainTrees.has(t)))
          finds.push({ rule: 'often_red', workflow, job: name, ...hours, runs: newestRuns(red), drawn: byResult(finished), red: red.length, finished: finished.length, mergedRed: merged.size })
        }
      }

      const nights = judged.filter((j) => j.event === 'schedule')
      if (nights.length >= CI_FIND.red.scheduled && nights.every(isRed)) {
        // Nobody waits for a schedule, so the required checks do not matter here.
        finds.push({ rule: 'often_red', workflow, job: name, scheduled: true, runs: newestRuns(nights), drawn: byResult(nights), machineHoursWeek: perWeek(sum(nights.map(seconds))), earlierHoursWeek: 0, waitingHoursWeek: perWeek(sum(nights.map((j) => j.queueSeconds ?? 0))), red: nights.length, finished: nights.length })
      }

      // time_limit
      const cut = worked.filter((j) => j.conclusion === 'cancelled' || j.conclusion === 'timed_out')
      const byLength = [...cut].sort((a, b) => seconds(a) - seconds(b))
      const lengths = byLength.map(seconds)
      /** Whether enough jobs that started at different times ran for about as long as this one. */
      const oneOfSameLength = (j: CiFindJob): boolean => {
        const starts = new Set<number>()
        for (let i = firstOver(lengths, seconds(j) - SAME_LENGTH.apartSeconds - 1e-6); i < byLength.length && lengths[i]! <= seconds(j) + SAME_LENGTH.apartSeconds; i++) {
          if (starts.add(Math.floor(byLength[i]!.createdAt / 60_000)).size >= SAME_LENGTH.jobs) return true
        }
        return false
      }
      const seenAs = (j: CiFindJob): CiFind['limitSeen'] | null =>
        j.atLimit || j.conclusion === 'timed_out' ? 'github'
        : seconds(j) >= (job?.timeoutMinutes ?? 360) * 60 * 0.98 ? 'file'
        // The file has the limit of today; an earlier one shows as jobs that all ran for the same time.
        : seconds(j) >= SAME_LENGTH.fromSeconds && oneOfSameLength(j) ? 'same_length'
        : null
      const late = cut.filter(seenAs)
      // Repaired: green for so long since the last stop that the old rate would have stopped it again, several times.
      // A job that hangs now and then has a low rate, so it needs a long green stretch to leave the list.
      const lastStop = Math.max(0, ...late.map((j) => j.createdAt))
      const since = green.filter((j) => j.createdAt > lastStop).length
      const rate = late.length / (late.length + green.length - since)
      const repaired = since >= CI_FIND.limit.green && since * rate >= CI_FIND.limit.wouldHaveStopped
      if (late.length >= CI_FIND.limit.stopped && !repaired) {
        const by = { newer_commit: 0, red_job: 0, other: 0 }
        for (const j of cut) if (!seenAs(j)) by[stoppedBy(j)] += perWeek(seconds(j))
        const [was, is] = [green.filter((j) => j.createdAt <= now - 7 * DAY_MS), green.filter((j) => j.createdAt > now - 7 * DAY_MS)]
        const seen = (['github', 'file', 'same_length'] as const).find((s) => late.some((j) => seenAs(j) === s))!
        const timed = (is: 'green' | 'limit') => (j: CiFindJob) => ({ at: j.createdAt, is, seconds: Math.round(seconds(j)) })
        const stopped = [...late].sort((a, b) => b.createdAt - a.createdAt).slice(0, CI_FIND.drawn).map(timed('limit'))
        const passed = evenly([...green].sort((a, b) => a.createdAt - b.createdAt), CI_FIND.drawn - stopped.length).map(timed('green'))
        finds.push({
          rule: 'time_limit', workflow, job: name, runs: newestRuns(late), drawn: draw([...stopped, ...passed]), atLimit: late.length, limitSeen: seen, stoppedBy: by,
          limitMinutes: (seen === 'file' && job?.timeoutMinutes) || Math.round(median(late) / 60),
          machineHoursWeek: perWeek(sum(late.map(seconds))), earlierHoursWeek: 0, waitingHoursWeek: perWeek(sum(late.map((j) => j.queueSeconds ?? 0))),
          ...(green.length ? { medianSeconds: median(green), p90Seconds: percentile(green.map(seconds), 90)! } : {}),
          ...(Math.min(was.length, is.length) >= CI_FIND.limit.green ? { before: median(was), after: median(is) } : {}),
        })
      }
    }

    finds.push(...[...repeated.values()].filter((f) => f.machineHoursWeek + f.earlierHoursWeek >= CI_FIND.repeated.hoursPerWeek))

    // tiny_job, second part: which job of the same runs can take the steps.
    const tinyNames = new Set(tiny.map((t) => t.find.job))
    const others = [...byJob].flatMap(([name, rows]) => {
      const job = read(name)
      const worked = rows.filter(ran)
      return job && !sumsUp(job) && !job.environment && worked.length > 0 ? [{ name, job, runs: new Set(worked.map((j) => j.runId)), pool: worked[0].pool, seconds: median(worked) }] : []
    })
    const taken = new Set<string>()
    for (const t of tiny.sort((a, b) => a.find.medianSeconds! - b.find.medianSeconds!)) {
      const partner = others
        .filter((o) => o.name !== t.find.job && !taken.has(o.name) && o.pool === t.pool && t.job.writes.every((w) => o.job.writes.includes(w)))
        // What a red step holds back stays the same: the same jobs wait for both, and neither is required.
        .filter((o) => !isRequired(o.name) && waitFor(t.job.id) === waitFor(o.job.id))
        .filter((o) => [...t.runs].filter((r) => o.runs.has(r)).length / t.runs.size >= CI_FIND.tiny.sameRuns)
        .sort((a, b) => Number(tinyNames.has(a.name)) - Number(tinyNames.has(b.name)) || b.seconds - a.seconds)[0]
      if (!partner) continue
      taken.add(t.find.job)
      finds.push({ ...t.find, partner: partner.name })
    }
  }
  return { finds: finds.sort((a, b) => b.machineHoursWeek - a.machineHoursWeek || b.earlierHoursWeek - a.earlierHoursWeek), unjudged }
}
