/**
 * FILE: packages/server/supabase/functions/_shared/diff-read-gate.ts
 * PURPOSE: A high-risk AI fix merges only after a person read its diff
 *          (ADR 0132, amending ADR 0124 §9 for the high tier). Pure: no I/O,
 *          no Deno globals, no npm: imports, so vitest imports it directly.
 *
 *   needs a read   the diff's risk is high (`changeRisk`, ADR 0102: an unread
 *                  file list counts as high), or it deletes data. The high
 *                  tier already covers sign-in, permissions, payments,
 *                  secrets and migrations (the ADR 0124 §7 list), and since
 *                  2026-12-17 tax and accounting. An area the bug's report
 *                  names counts too (risk-words.ts).
 *   evidence       on the head being merged, either
 *                    - a person's console view of the fix that lasted at
 *                      least a minute (dwell bucket lt5m, lt15m or ge15m), or
 *                    - a person's GitHub review or review comment on it.
 *                  Bots, automation and Mushi's own AI review never count.
 *   no evidence    refused, never overridable. A missing or unreadable
 *                  attention table is no evidence (fail closed), unlike
 *                  ADR 0124's "missing table = not recorded" for records.
 */

import { changeRisk } from './quality-gate-risk.ts'
import { IN_CODE_KEY } from './diff-secrets.ts'
import { fixRisk } from './expectation-contract.ts'

interface DiffFile {
  filename: string
  patch: string | null
  additions?: number
}

export interface DiffReadNeed {
  required: boolean
  /** What the change touches, in plain words ("sign-in", "deleting data"); empty when not required. */
  areas: string[]
}

/** The order the reason names areas in: the ones a person most needs to see first. */
const AREA_ORDER = [IN_CODE_KEY, 'sign-in', 'payments', 'tax and accounting', 'permissions', 'secrets', 'the database', 'deleting data']

/**
 * Added lines that delete data: SQL DELETE / TRUNCATE / DROP, an ORM delete
 * (`.delete()`, `.delete({ where })`, `deleteMany`, `deleteOne`, `destroy`)
 * and `rm -rf`. `Map.delete(key)` and words like "dropdown" do not match.
 */
const DELETES_DATA = /\bdelete\s+from\b|\btruncate\s+(?:table\s+)?["`\w]|\bdrop\s+(?:table|schema|database|column)\b|\.delete\(\s*(?:\)|\{)|\.(?:deleteMany|deleteOne|destroy)\(|\brm\s+-(?:rf|fr)\b/i

/** Whether any added line of the diff deletes data. */
export function deletesData(files: readonly DiffFile[]): boolean {
  for (const f of files) {
    if (!f.patch) continue
    for (const line of f.patch.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++') && DELETES_DATA.test(line.slice(1))) return true
    }
  }
  return false
}

function orderAreas(areas: Iterable<string>): string[] {
  const set = [...new Set(areas)]
  const rank = (a: string) => {
    const i = AREA_ORDER.indexOf(a)
    return i < 0 ? AREA_ORDER.length : i
  }
  return set.sort((a, b) => rank(a) - rank(b))
}

/** Whether this diff needs a person to read it before it merges, from the live file list and the areas its report names. */
export function diffReadNeed(files: readonly DiffFile[], complete: boolean, about: readonly string[] = []): DiffReadNeed {
  const risk = changeRisk(files.map((f) => ({ filename: f.filename, patch: f.patch, additions: f.additions })), complete, about)
  const areas = risk.high.map((h) => h.what)
  const deletes = deletesData(files)
  if (deletes) areas.push('deleting data')
  if (!complete) areas.push('files Mushi Mushi could not read')
  const required = risk.tier === 'high' || deletes
  return { required, areas: required ? orderAreas(areas) : [] }
}

/**
/**
 * The same question from a file list without patches (fix_attempts.files_changed): the path
 * classifier only, so a deleting line is not seen. Null when there is no list to read.
 */
export function needFromPaths(paths: readonly string[] | null | undefined): DiffReadNeed | null {
  const list = (paths ?? []).filter((p): p is string => typeof p === 'string' && p.length > 0)
  if (list.length === 0) return null
  return diffReadNeed(list.map((filename) => ({ filename, patch: null })), true)
}

/**
 * The same question from a stored expectation contract (ADR 0124): null when there is none to read.
 * A contract made from the fix's recorded file list (`from: 'file_list'`, expectation-fill.ts) counts
 * only when it says high (lead, 2026-12-10, review r3 P0-2): it can make a gate stricter, never looser.
 * A file-list contract of low or medium risk reads as none, so the gate falls back to what it read
 * before such contracts existed (the diff Mushi's check read, or the fold's own diff).
 */
export function needFromExpectation(e: { risk?: unknown; riskAreas?: unknown; from?: unknown } | null | undefined): DiffReadNeed | null {
  if (!e || (e.risk !== 'low' && e.risk !== 'medium' && e.risk !== 'high')) return null
  if (e.from === 'file_list' && e.risk !== 'high') return null
  if (e.risk !== 'high') return { required: false, areas: [] }
  const areas = Array.isArray(e.riskAreas) ? e.riskAreas.filter((a): a is string => typeof a === 'string') : []
  return { required: true, areas: orderAreas(areas) }
}

/**
 * ADR 0132 for one member of a batch (the Mushi check's Folded fixes and a fold merged through
 * Mushi; review r3 P0-2, lead 2026-12-10). fix_attempts.expectation was empty on 4,646 of 4,648
 * attempts, so the member's own risk comes from `fixRisk` (expectation-contract.ts): the check's
 * contract, else its recorded file list. Deny by default:
 *   - a contract the check wrote decides, as before;
 *   - otherwise a high-risk file list needs a read, and so does a fix with no file list at all
 *     (nothing to read the risk from, like an unread diff in changeRisk);
 *   - otherwise the batch's own diff decides, as it did before (`batchNeed`): never looser.
 */
export function batchMemberNeed(
  expectation: { risk?: unknown; riskAreas?: unknown; from?: unknown } | null | undefined,
  files: readonly (string | null)[] | null | undefined,
  batchNeed: DiffReadNeed | null,
): DiffReadNeed {
  const checked = expectation && expectation.from !== 'file_list' ? needFromExpectation(expectation) : null
  if (checked) return checked
  // The file-list contract and the list as it is now can disagree (the list grew after the fill): the higher wins.
  const fromContract = expectation?.from === 'file_list' ? fixRisk(expectation.risk, null) : null
  const fromFiles = fixRisk(null, files)
  const rank = { low: 0, medium: 1, high: 2 } as const
  const tier = fromContract && fromFiles ? (rank[fromContract] >= rank[fromFiles] ? fromContract : fromFiles) : fromContract ?? fromFiles
  if (tier === null) return { required: true, areas: ['files Mushi Mushi could not read'] }
  if (tier === 'high') {
    const own = needFromPaths((files ?? []).filter((f): f is string => typeof f === 'string'))
    const stored = Array.isArray(expectation?.riskAreas) ? (expectation!.riskAreas as unknown[]).filter((a): a is string => typeof a === 'string') : []
    return { required: true, areas: own?.areas.length ? own.areas : orderAreas(stored) }
  }
  return batchNeed?.required ? batchNeed : { required: false, areas: [] }
}

export interface AttentionEvidenceRow {
  source: string
  actor_kind: string
  dwell_bucket: string | null
  state: string | null
  head_sha: string | null
}

export type DiffReadVia = 'console' | 'github_review'

/** A console view of at least a minute: 'lt1m' is 10 to 60 seconds and does not count. */
export const READ_DWELL_BUCKETS: ReadonlySet<string> = new Set(['lt5m', 'lt15m', 'ge15m'])

/**
 * The evidence a person read this head's diff, or null. A row about another
 * commit, or with no commit, is not a read of this diff: the merge is pinned
 * to `headSha`, so the read has to be too.
 */
export function evidenceFromRows(rows: readonly AttentionEvidenceRow[], headSha: string | null): DiffReadVia | null {
  if (!headSha) return null
  let via: DiffReadVia | null = null
  for (const r of rows) {
    if (r.actor_kind !== 'person' || r.head_sha !== headSha) continue
    if (r.source === 'console_view' && r.dwell_bucket && READ_DWELL_BUCKETS.has(r.dwell_bucket)) return 'console'
    if ((r.source === 'github_review' && r.state !== 'dismissed') || r.source === 'github_review_comment') via = 'github_review'
  }
  return via
}

export type DiffReadStatus = 'read' | 'not_read' | 'unavailable'

export interface DiffReadRefusal {
  code: 'DIFF_NOT_READ' | 'DIFF_READ_UNAVAILABLE'
  message: string
  /** Never: an override with a reason is the rubber stamp this rule stops (ADR 0132). */
  overridable: false
}

/** "sign-in", "sign-in and payments", "sign-in, payments and the database". */
export function areaWords(areas: readonly string[]): string {
  const list = areas.slice(0, 3)
  if (list.length === 0) return 'a high-risk area'
  return list.length === 1 ? list[0]! : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

/** The one next step a person sees: what to do, and why. */
export function diffReadReason(need: DiffReadNeed): string {
  return `Open the diff and read it before merging this change: it touches ${areaWords(need.areas)}.`
}

/**
 * R4-2: what a service merge (merge queue, release train, verified merge) of a change that needs a
 * read says while no person verified a read of its head (_shared/verified-read.ts). A console view
 * does not count for these merges: an agent in the owner's browser can make one.
 */
export const VERIFIED_READ_REFUSAL_START = 'Mushi Mushi merges this change on its own only after a person verified'

export function verifiedReadRefusal(need: DiffReadNeed, status: DiffReadStatus): DiffReadRefusal | null {
  if (!need.required || status === 'read') return null
  const message = `${VERIFIED_READ_REFUSAL_START} with a passkey that they read it: it touches ${areaWords(need.areas)}. Merge it yourself from the fix, or queue it with "Verify it's you".`
  return { code: status === 'unavailable' ? 'DIFF_READ_UNAVAILABLE' : 'DIFF_NOT_READ', message, overridable: false }
}

/**
 * Every refusal message starts with one of these (a queue row's detail is the message). The
 * lone-"Mushi" start is how queue rows stored before 2026-12-14 begin.
 */
const REFUSAL_STARTS = ['Open the diff and read it before merging', 'Mushi Mushi could not tell whether a person read this diff', 'Mushi could not tell whether a person read this diff', VERIFIED_READ_REFUSAL_START]

/** A merge queue row this gate blocked: its detail is one of this gate's refusals. */
export function isDiffReadDetail(detail: string | null | undefined): boolean {
  return !!detail && REFUSAL_STARTS.some((s) => detail.startsWith(s))
}

/** A console view that counts as a read (ADR 0132 §2), from the row the console just recorded. */
export function isReadRow(r: Pick<AttentionEvidenceRow, 'source' | 'actor_kind' | 'dwell_bucket' | 'state'>): boolean {
  if (r.actor_kind !== 'person') return false
  if (r.source === 'console_view') return !!r.dwell_bucket && READ_DWELL_BUCKETS.has(r.dwell_bucket)
  if (r.source === 'github_review') return r.state !== 'dismissed'
  return r.source === 'github_review_comment'
}

/** The refusal for a change that needs a read and has none; null when it may merge. */
export function diffReadRefusal(need: DiffReadNeed, status: DiffReadStatus): DiffReadRefusal | null {
  if (!need.required || status === 'read') return null
  if (status === 'unavailable') {
    return {
      code: 'DIFF_READ_UNAVAILABLE',
      message: `Mushi Mushi could not tell whether a person read this diff, so it does not merge it. ${diffReadReason(need)} A review on GitHub counts too.`,
      overridable: false,
    }
  }
  return { code: 'DIFF_NOT_READ', message: `${diffReadReason(need)} A review on GitHub counts too.`, overridable: false }
}

/** A fold member's line for the Mushi check: report id prefix and what it touches. */
export function foldMemberWords(reportId: string, need: DiffReadNeed): string {
  return `report ${reportId.slice(0, 8)} (it touches ${areaWords(need.areas)})`
}
