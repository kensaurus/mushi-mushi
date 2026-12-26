/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-link.ts
 * PURPOSE: The names and the words of upkeep (ADR 0161), for every place that treats an upkeep pull request unlike a
 *          fix of a bug. This file reads nothing: "Is this upkeep?" is answered in upkeep-link-db.ts.
 */

/** Who wrote the fix, in fix_attempts.agent. Not one of the agents Mushi Mushi can send work to. */
export const UPKEEP_AGENT = 'upkeep'

/**
 * Merged upkeep is no fixed bug. Every number a person reads about bugs and fixes leaves it out with these:
 * a fix by its `agent`, a report by its `custom_metadata.source` (also in first-report.ts NON_REAL_REPORT_SOURCES),
 * and SQL by `agent is distinct from 'upkeep'`. A plain "not equal" would drop the rows without a name.
 */
export const UPKEEP_REPORT_SOURCE = 'upkeep'
export const NO_UPKEEP_FIXES = `agent.is.null,agent.neq.${UPKEEP_AGENT}`
export const NO_UPKEEP_REPORTS = `custom_metadata->>source.is.null,custom_metadata->>source.neq.${UPKEEP_REPORT_SOURCE}`
export const isBugFix = (fix: { agent?: string | null }): boolean => fix.agent !== UPKEEP_AGENT

/** On the queue row of an upkeep pull request that conflicts: no agent is sent there. */
export const UPKEEP_CONFLICT = 'Merge conflict: no agent works on an upkeep pull request by itself. Resolve it on GitHub, or close it.'

/** What to do with an upkeep pull request that has red checks or review findings: no agent is sent there. */
const FIX_IT_YOURSELF = 'No agent works on an upkeep pull request by itself. Fix it on GitHub, or close it.'
export const upkeepRedText = (names: string): string => `CI fails on its own commit (${names}). ${FIX_IT_YOURSELF}`
/** What an AI agent's own console account reads when it queues, restores or merges upkeep, or closes a run for the next release. */
export const UPKEEP_PERSON_ONLY = "Only a person sends upkeep on. An AI agent's account can close this run, drop it or open its pull request."
/** To a person who asks an agent for changes to it, or to do it again. */
export const UPKEEP_NO_CHANGES = 'This is an upkeep pull request, and no agent changes it or does it again. Change its branch on GitHub, or close it: upkeep then goes on with other code.'
/** On its row while the link to its run cannot be read. */
export const UPKEEP_UNREAD = 'Mushi Mushi could not check this upkeep pull request just now. It looks again on its next run.'
export const UPKEEP_FINDINGS = `The AI review asked for changes. ${FIX_IT_YOURSELF}`

/**
 * A person sends upkeep on for the commit they saw: `queued_by` is that person and `head_sha` that commit; before the
 * first look it is the one the run proved. With any other commit, and after a red train, `queued_by` is empty and the
 * row waits until a person sends it on again. `detail` only says why: many places write it, so nobody may read the
 * answer there.
 */
const [NEW_HEAD, BASE_IN, RED_TRAIN, NOT_SENT] = ['This upkeep has a new commit', 'The base branch was merged in, so this upkeep has a new commit', 'CI failed in a release train with this upkeep in it', 'Nobody has sent this upkeep on with its commit']
const newHeadText = (sha: string, baseMerged: boolean): string =>
  baseMerged ? `${BASE_IN}. Please send it on again.` : `${NEW_HEAD} (${sha.slice(0, 7)}) that nobody has sent on. Please look at it, then send it on again.`
export const upkeepWaitsText = (names: string, alone: boolean): string => `${RED_TRAIN}: ${names}.${alone ? '' : ' The fixes go on without it.'} Please send it on again when that is solved.`

/** To a person whose page showed another commit, or none. */
export const UPKEEP_MOVED_ON = 'This has a new commit since you opened the page. Please look again.'
export const UPKEEP_NAME_COMMIT = 'Send upkeep on with "Take along" in the merge queue: there you see its commit.'
export const UPKEEP_UNREAD_NOW = 'Mushi Mushi could not check this upkeep pull request just now. Please try again.'

interface UpkeepQueueRow {
  state: string
  detail?: string | null
  head_sha?: string | null
  queued_by: string | null
}

/** Null: a person sent it on with this commit. Otherwise it waits, and this is what the row still has to say (empty: it says it). */
export function upkeepNeedsPress(row: UpkeepQueueRow, proven: string | null, headSha: string): { state?: 'blocked'; queued_by?: null; head_sha?: string; detail?: string } | null {
  // The words of the queue's own "update the branch" step (merge-queue/worker.ts) only choose the words here.
  if (headSha !== (row.head_sha ?? proven)) {
    return { state: 'blocked', queued_by: null, head_sha: headSha, detail: newHeadText(headSha, /^(Updated with the base branch|CI failed on an older base; updated)/.test(row.detail ?? '')) }
  }
  if (row.queued_by) return null
  const says = row.state === 'blocked' && [NEW_HEAD, BASE_IN, RED_TRAIN, NOT_SENT].some((words) => (row.detail ?? '').startsWith(words))
  return says ? {} : { state: 'blocked', detail: `${NOT_SENT} ${headSha.slice(0, 7)}. Please look at it, then send it on again.` }
}
