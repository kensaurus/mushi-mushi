/**
 * FILE: packages/server/supabase/functions/_shared/outside-fix-proof.ts
 * PURPOSE: Is a report's change really in the outside pull request that just merged?
 *
 * outside-fix-pr.ts links a person's pull request to the reports its text names, on the day it
 * opens. The text and the commits change after that: on 2026-12-22 a batch took one fix back out and
 * said so under "Taken out", and its merge still set that report to Fixed with the bug live.
 *
 * So the merge asks again, of the pull request as it merged:
 *   - its text still names the report, and no part of it says the fix is not in it;
 *   - no later commit took the change back out;
 *   - the lines of the commits that name the report are in the final diff (60% or more).
 * When no commit names any report and nothing was taken back, the pull request as a whole is the
 * fix, as before. Lines that cannot be compared (a picture) count while their files are in it. Anything unclear leaves the report open and says why. GitHub that cannot be read
 * decides nothing: the row stays unread and ci-sync asks again.
 *
 * finalizeFixMerge calls this itself, so no way to a merge (webhook, ci-sync, console, sweep) skips it.
 */

import type { getServiceClient } from './db.ts'
import { installationIdForAttempt, parseGithubRepoUrl, resolveProjectGithubToken } from './github.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { contentOverlap, LISTED_CONTENT_RATIO, listsMushiReport, mushiReportIds, namesReportId, saysTakenOut, type AddedLines, type ChangedLines } from './release-ship.ts'
import { ShipGithub } from './release-ship-github.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('outside-fix-proof')

/** The label of the timeline event a withdrawn link leaves. */
export const NOT_IN_PR_LABEL = 'Merged without this fix'
/** GitHub calls one merge may spend on the check. */
const PROOF_BUDGET = 60
/** Commits of one report read at most, newest kept. */
const MAX_NAMED_COMMITS = 25
/** GitHub lists at most this many commits of a pull request. */
const COMMIT_LIST_MAX = 250

/** `in`: close the report. `out`: leave it open and say why. `unread`: ask again later (`refused`: GitHub will not show it to this token). */
export type OutsideProof = { verdict: 'in' } | { verdict: 'out'; why: string } | { verdict: 'unread'; refused?: boolean }

interface PrCommit {
  sha: string
  message: string
  merge?: boolean
}

// Two expressions, not one with `|`: only the file ending is anchored, and CodeQL reads the mix as a slip.
const TEST_DIR = /(?:^|\/)(?:__tests__|tests?|e2e|specs?)\//i
const TEST_FILE = /\.(?:test|spec|unit)\.[a-z]+$/i

/** A commit that takes something back: "Revert …", "revert: take … out", "undo …", "back out …". */
function isUndo(message: string): boolean {
  const subject = message.split('\n')[0].replace(/^\s*(?!revert\b)[a-z]+(?:\([^)]*\))?!?:\s*/i, '')
  return /^\s*(?:revert|undo|back\s+out)\b/i.test(subject) || /^\s*take\b.{0,100}\bout\b/i.test(subject) || /\bThis reverts commit [0-9a-f]{7,40}\b/i.test(message)
}

/**
 * The commits that carry this report's change, after the undos: `live` in order, and whether an undo
 * came after the last of them. `anyUndo` = the pull request takes something back, whatever it is.
 * A merge commit is nobody's change: "Merge branch 'main' into fix/<report id>" names the report and
 * brings everything main had.
 * @internal Exported for tests.
 */
export function commitsForReport(commits: PrCommit[], reportId: string): { named: boolean; live: PrCommit[]; undoneLast: boolean; anyUndo: boolean } {
  let live: PrCommit[] = []
  let named = false
  let undoneLast = false
  let anyUndo = false
  for (const c of commits) {
    if (c.merge) continue
    if (isUndo(c.message)) {
      anyUndo = true
      const targets = [...c.message.matchAll(/\bThis reverts commit ([0-9a-f]{7,40})\b/gi)].map((m) => m[1].toLowerCase())
      const kept = namesReportId(c.message, reportId) ? [] : live.filter((l) => !targets.some((t) => l.sha.startsWith(t)))
      if (kept.length < live.length) undoneLast = true
      live = kept
    } else if (namesReportId(c.message, reportId)) {
      named = true
      undoneLast = false
      live.push(c)
    }
  }
  return { named, live, undoneLast, anyUndo }
}

/**
 * The lines a report's commits leave behind, in order: a later one replaces what an earlier one
 * added. Only the removed lines count when nothing was added. Files GitHub sent no patch for are
 * left out, and tests too when the change also touches other files.
 */
function linesLeft(changes: ChangedLines[], unread: ReadonlySet<string>): { lines: AddedLines; side: 'added' | 'removed' } {
  const added: AddedLines = {}
  const removed: AddedLines = {}
  for (const c of changes) {
    for (const [path, gone] of Object.entries(c.removed)) {
      const left = [...(added[path] ?? [])]
      for (const l of gone) {
        const at = left.indexOf(l)
        if (at >= 0) left.splice(at, 1)
        else (removed[path] ??= []).push(l)
      }
      added[path] = left
    }
    for (const [path, lines] of Object.entries(c.added)) added[path] = [...(added[path] ?? []), ...lines]
  }
  const usable = (all: AddedLines): AddedLines => {
    const rows = Object.entries(all).filter(([path, lines]) => lines.length > 0 && !unread.has(path))
    const code = rows.filter(([path]) => !TEST_DIR.test(path) && !TEST_FILE.test(path))
    return Object.fromEntries(code.length > 0 ? code : rows)
  }
  const plus = usable(added)
  return Object.keys(plus).length > 0 ? { lines: plus, side: 'added' } : { lines: usable(removed), side: 'removed' }
}

/** Asks GitHub about the pull request as it merged. Never throws. */
export async function readOutsideProof(gh: ShipGithub, repo: string, n: number, reportId: string): Promise<OutsideProof> {
  const pull = await gh.pull(repo, n)
  if (!pull) return { verdict: 'unread', refused: gh.pullRefused(repo, n) }
  if (saysTakenOut(pull.body, reportId)) return { verdict: 'out', why: 'its text says this fix is not in it' }
  if (!listsMushiReport(pull.body, reportId)) return { verdict: 'out', why: 'its text no longer names this report' }

  const commits = await gh.commits(repo, n)
  if (!commits) return { verdict: 'unread' }
  const mine = commitsForReport(commits, reportId)
  if (mine.undoneLast) return { verdict: 'out', why: 'a later commit in it took this fix back out' }
  if (!mine.named) {
    if (mine.anyUndo) return { verdict: 'out', why: 'it takes a change back out, and no commit says for which report' }
    // Commits that name their reports, none this one: its commit may have gone in a rebase.
    const others = mushiReportIds(pull.body).filter((id) => id !== reportId.toLowerCase())
    if (commits.some((c) => !c.merge && others.some((id) => namesReportId(c.message, id)))) {
      return { verdict: 'out', why: 'its commits name other reports and none names this one' }
    }
    if (commits.length >= COMMIT_LIST_MAX) return { verdict: 'out', why: 'it has too many commits to check, and none of those read names this report' }
    return { verdict: 'in' }
  }

  const final = await gh.pullChanges(repo, n)
  if (!final) return { verdict: 'unread' }
  const changes: ChangedLines[] = []
  for (const c of mine.live.slice(-MAX_NAMED_COMMITS)) {
    const change = await gh.commitChanges(repo, c.sha)
    if (!change) return { verdict: 'unread' }
    changes.push(change)
  }
  const left = linesLeft(changes, new Set([...final.unread, ...changes.flatMap((c) => c.unread)]))
  const ov = contentOverlap(left.lines, final[left.side])
  if (ov.total === 0) {
    if (mine.anyUndo) return { verdict: 'out', why: 'it takes a change back out, and the lines of this fix cannot be compared' }
    const merged = new Set(final.files)
    const files = changes.flatMap((c) => c.files)
    return files.length > 0 && files.every((f) => merged.has(f)) ? { verdict: 'in' } : { verdict: 'out', why: 'the files of this fix are not in what was merged' }
  }
  if (ov.ratio >= LISTED_CONTENT_RATIO) return { verdict: 'in' }
  return { verdict: 'out', why: `only ${ov.matched} of ${ov.total} lines of this fix are in what was merged` }
}

interface OutsideAttempt {
  id: string
  project_id: string
  report_id: string
  pr_url: string | null
  merged_at?: string | null
}

const SETTLED = new Set(['fixed', 'verified', 'resolved', 'dismissed'])

/** One line on the fix's timeline; the same one is never written twice. */
async function note(db: Db, attempt: OutsideAttempt, prUrl: string, n: number, status: 'fail' | 'pending', label: string, detail: string): Promise<void> {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: attempt.id,
    project_id: attempt.project_id,
    kind: 'pr_state_changed',
    status,
    label,
    detail,
    at: new Date().toISOString(),
    dedupe_key: `outside_merge_${status}:${attempt.id}`,
    payload: { pr_url: prUrl, pr_number: n },
  })
  if (error && error.code !== '23505') log.warn('fix_events insert failed for an outside merge', { fixAttemptId: attempt.id, err: errorForLog(error) })
}

/**
 * The gate finalizeFixMerge passes for an outside pull request. Null = go on and record the merge.
 * Else the merge records nothing for this report, and this is its status.
 */
export async function holdUnprovenOutsideMerge(
  db: Db,
  attempt: OutsideAttempt,
  meta: { prUrl: string; prNumber?: number | null },
): Promise<{ justMerged: false; reportStatus: string | null } | null> {
  const { data } = await db.from('reports').select('status').eq('id', attempt.report_id).eq('project_id', attempt.project_id).maybeSingle()
  const status = (data as { status: string | null } | null)?.status ?? null
  // Recorded before and closed since: a second look at an old merge rewrites nothing.
  if (attempt.merged_at && SETTLED.has(status ?? '')) return null

  const ref = parseGithubRepoUrl(meta.prUrl.split('/pull/')[0])
  const n = meta.prNumber ?? Number(/\/pull\/(\d+)/.exec(meta.prUrl)?.[1])
  let proof: OutsideProof = { verdict: 'unread' }
  let noAccess = false
  try {
    const token = await resolveProjectGithubToken(db, attempt.project_id, await installationIdForAttempt(db, attempt))
    noAccess = !token
    if (token && ref && n) proof = await readOutsideProof(new ShipGithub((u, i) => fetch(u, i), token, PROOF_BUDGET), `${ref.owner}/${ref.repo}`, n, attempt.report_id)
  } catch (err) {
    log.warn('outside pull request could not be checked', { fixAttemptId: attempt.id, err: errorForLog(err) })
  }
  if (proof.verdict === 'in') return null

  if (proof.verdict === 'unread') {
    log.warn('outside pull request not read at its merge: asked again later', { fixAttemptId: attempt.id, prUrl: meta.prUrl })
    // The webhook may have written "merged" already, and ci-sync only reads rows that are not.
    if (!attempt.merged_at) await db.from('fix_attempts').update({ pr_state: null }).eq('id', attempt.id).is('merged_at', null)
    // Without access the next check may never come: say so on the timeline, once. A timeout or a
    // spent quota passes, so it stays silent.
    if (noAccess || proof.refused) {
      await note(db, attempt, meta.prUrl, n, 'pending', 'Merge not checked', `#${n} merged, but Mushi Mushi has no access to read it on GitHub. Connect GitHub again, or close the report yourself.`)
    }
    return { justMerged: false, reportStatus: status }
  }

  // The pull request is not this report's fix. The row keeps the reason and lets go of the pull
  // request, so no sweep reads its merge as this fix, and a later pull request can be the fix.
  const detail = `#${n} merged, but ${proof.why}.${SETTLED.has(status ?? '') ? '' : ' The report stays open.'}`
  const now = new Date().toISOString()
  const { data: dropped, error } = await db
    .from('fix_attempts')
    .update({ status: 'cancelled', error: detail, pr_url: null, pr_number: null, pr_state: null, merged_at: null, shipped_at: null, completed_at: now })
    .eq('id', attempt.id)
    .not('pr_url', 'is', null)
    .select('id')
    .maybeSingle()
  if (error) {
    log.error('withdrawing an outside fix failed', { fixAttemptId: attempt.id, err: errorForLog(error) })
    return { justMerged: false, reportStatus: status }
  }
  if (!dropped) return { justMerged: false, reportStatus: status }
  log.info('outside pull request merged without this fix', { fixAttemptId: attempt.id, prUrl: meta.prUrl, why: proof.why })
  await note(db, attempt, meta.prUrl, n, 'fail', NOT_IN_PR_LABEL, detail)
  // A report in Fixing moves back with the fixing sweep, which knows whether another fix is live.
  return { justMerged: false, reportStatus: status }
}
