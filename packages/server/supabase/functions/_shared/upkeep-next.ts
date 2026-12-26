/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-next.ts
 * PURPOSE: Gives out the next upkeep job (ADR 0161), the same way to a person's own agent (the route `next`, with
 *          its key) and to a worker lane (a claim in api/routes/work.ts). Every job starts from a commit the server
 *          could read, and one app has one job at a time.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import type { UpkeepItem } from './upkeep.ts'
import { upkeepRepo, upkeepStart } from './upkeep-github.ts'
import { nextUpkeepStep, upkeepHead, upkeepJobBranch, upkeepJobName, type UpkeepList, type UpkeepSettings } from './upkeep-queue.ts'
import { filesInOpenFixes, giveUpkeepJob, newestUpkeepList, noteUpkeepHead, openUpkeepRun, startUpkeepRun, takeOverUpkeepJob, upkeepJob, upkeepJobRow, upkeepJobs, type HeldJob } from './upkeep-store.ts'

const ulog = log.child('upkeep-next')

export interface UpkeepCaller {
  runOn: UpkeepSettings['runOn']
  /** The key that will hold the job; null for a worker, which holds it through its claim. */
  key: string | null
  userId: string
}

type NextUpkeepJob = { job: HeldJob; again?: true } | { job: null; why: string; text: string; kept?: unknown; /** The job that waits for its proof. */ owed?: string }

export async function nextUpkeepJob(db: SupabaseClient, projectId: string, settings: UpkeepSettings, by: UpkeepCaller): Promise<NextUpkeepJob> {
  const waiting = (why: string, text: string, kept?: unknown): Extract<NextUpkeepJob, { job: null }> => ({ job: null, why, text, ...(kept ? { kept } : {}) })
  let list: UpkeepList | null = null
  let openFiles = new Set<string>()
  let listRead = false
  // More than once, because a job whose time ran out for the second time goes back first and frees the place.
  for (let round = 0; round < 3; round++) {
    const now = new Date()
    let run = await openUpkeepRun(db, projectId)
    const jobs = await upkeepJobs(db, projectId, run, now)
    let step = nextUpkeepStep({ settings, by: by.runOn, run, jobs, list, openFiles, now })
    // Every idle lane asks this, so the long list is read only when nothing else says "wait".
    if (step.do === 'wait' && step.why === 'no_list' && !listRead) {
      ;[list, openFiles] = await Promise.all([newestUpkeepList(db, projectId, true), filesInOpenFixes(db, projectId)])
      listRead = true
      step = nextUpkeepStep({ settings, by: by.runOn, run, jobs, list, openFiles, now })
    }
    if (step.do === 'wait') {
      // The key that has the job asks again, because the answer got lost: the same job, not a second one.
      const open = step.job !== undefined ? jobs.find((j) => j.skill_run_id === run!.id && j.job === step.job) : undefined
      if (open && step.why === 'proof_owed') return { ...waiting(step.why, step.text), owed: open.id }
      const mine = by.key && open ? await upkeepJob(db, projectId, open.id) : null
      if (mine?.state === 'held' && mine.hold_id && mine.held_by_key === by.key) return { job: { ...mine, hold_id: mine.hold_id }, again: true }
      return waiting(step.why, step.text, step.kept)
    }
    if (step.do === 'take_over') {
      const job = await takeOverUpkeepJob(db, projectId, run!.id, by.key)
      if (job) return { job }
      continue
    }
    const repo = await upkeepRepo(db, projectId)
    const cannotRead = (why: string) => {
      ulog.warn('upkeep: repository not readable', { projectId, why })
      return waiting('repository_unreadable', `GitHub is connected, but the server could not read this repository just now (${why}). Try again. If it stays like this, connect GitHub again in the settings of the app.`)
    }
    // Read before a job is given out, so nobody works on one that cannot be checked afterwards.
    if (repo.kind === 'unreadable') return cannotRead(repo.why)
    if (!run) {
      let base = list!.commit
      if (repo.kind === 'ok') {
        const start = await upkeepStart(repo)
        if ('why' in start) return cannotRead(start.why)
        base = start.sha
      }
      run = await startUpkeepRun(db, projectId, base!, by.userId, by.runOn)
      if (!run) continue
    }
    const ofRun = jobs.filter((j) => j.skill_run_id === run!.id)
    await noteUpkeepHead(db, run, ofRun)
    const number = Math.max(0, ...ofRun.map((j) => j.job)) + 1
    const job = await giveUpkeepJob(db, upkeepJobRow(projectId, run.id, number, step.listed, upkeepHead(run, ofRun).sha!, by.key, now))
    if (job) return { job }
  }
  return waiting('job_open', 'Somebody else got a job at the same moment. Ask again.')
}

/** What the holder gets; `job` is what `mushi upkeep open` reads. */
export function givenJob(j: HeldJob) {
  const name = upkeepJobName(j)
  return { id: j.id, number: j.job, holdId: j.hold_id, heldUntil: j.held_until, branch: upkeepJobBranch(name), job: { id: name, start: j.start_sha, item: j.item as UpkeepItem } }
}
