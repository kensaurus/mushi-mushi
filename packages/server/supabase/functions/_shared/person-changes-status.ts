/**
 * FILE: packages/server/supabase/functions/_shared/person-changes-status.ts
 * PURPOSE: "Ask for changes" (MB-007): when an ask holds its pull request, and
 *          what the console says about it. No imports, so the api bundles that
 *          only read asks do not load the prompt builder (person-changes.ts).
 */

/**
 * An ask holds its pull request (no close, no merge) for at most this long
 * from when it was made: two runs of up to 6 hours and the waits between
 * them. A crashed or silent worker cannot hold it longer.
 */
export const ASK_MAX_AGE_MS = 14 * 60 * 60_000

/** Whether this ask still holds its pull request. An unreadable date does not. */
export function askIsActive(ask: { status: string; created_at: string }, now: Date): boolean {
  if (ask.status !== 'queued' && ask.status !== 'dispatched' && ask.status !== 'running') return false
  const age = now.getTime() - Date.parse(ask.created_at)
  return Number.isFinite(age) && age < ASK_MAX_AGE_MS
}

/** An ask as the console shows it. Never the person's words. */
export interface AskStatus {
  /** `changed`: the ask failed, and a commit came after it. */
  state: 'making' | 'needs_person' | 'made' | 'changed'
  line: string
}

export interface AskStatusRow {
  status: string
  created_at: string
  runner: string
  model: string | null
  reason: string | null
  head_sha_before?: string | null
  head_sha_after?: string | null
  finished_at?: string | null
}

/**
 * Whether a commit came after an ask that was not done. The proof is a review
 * queued for another commit after the ask ended: a stored head that lags
 * behind GitHub would look like a push.
 */
export function pushedAfterAsk(a: AskStatusRow, reviews: ReadonlyArray<{ head_sha: string | null; created_at: string }>): boolean {
  const ended = Date.parse(a.finished_at ?? '')
  if (a.status !== 'needs_person' || !Number.isFinite(ended)) return false
  const head = a.head_sha_after ?? a.head_sha_before
  return reviews.some((r) => !!r.head_sha && r.head_sha !== head && Date.parse(r.created_at) > ended)
}

const ASK_RUNNER: Readonly<Record<string, string>> = { cursor_cloud: 'Cursor', worker: 'Your worker', builtin: "Mushi Mushi's fixer" }

/** What the newest ask on a pull request says: who is making the changes, or why a person is needed. */
export function askStatus(a: AskStatusRow, now: Date, pushedAfter = false): AskStatus {
  if (pushedAfter) return { state: 'changed', line: 'Someone pushed a change after this. Ready to review?' }
  const name = ASK_RUNNER[a.runner] ?? 'An agent'
  const who = a.runner === 'cursor_cloud' && a.model ? `${name} (${modelName(a.model)})` : name
  const why = a.reason?.trim()
  if (a.status === 'completed') return { state: 'made', line: why ? `The changes a person asked for are on the pull request. ${why}` : `${who} made the changes a person asked for.` }
  if (a.status === 'needs_person') return { state: 'needs_person', line: `The changes a person asked for were not made. ${why ?? ''}`.trim() }
  if (!askIsActive(a, now)) return { state: 'needs_person', line: 'The changes a person asked for were not finished in time. The pull request is still open.' }
  if (a.status === 'queued') return { state: 'making', line: `${name} makes the changes a person asked for next.${why ? ` ${why}` : ''}` }
  return { state: 'making', line: `${who} is making the changes a person asked for.` }
}

/** `grok-4.7?context=500k` and `grok-4.7` are one model. */
export const modelName = (spec: string | null): string => (spec ?? '').split('?')[0]!.trim().toLowerCase()
