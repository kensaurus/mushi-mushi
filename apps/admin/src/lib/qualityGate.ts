/**
 * FILE: apps/admin/src/lib/qualityGate.ts
 * PURPOSE: The quality gate and rollback in the console (ADR 0102): who made a
 *          fix (agent, model, lane), its verdict for the PR's head (ship /
 *          hold / needs you) with the checks behind it, "Check again",
 *          "Approve this commit", "Revert this fix", "Roll back this release",
 *          the app's policy (off / warn / block), the merge freeze a rollback
 *          sets, and each model's record. Plain words; a verdict is glyph + word, never
 *          colour alone.
 */

import { apiFetch } from './supabase'
import type { StatusSeverity } from './chipTone'
import { cursorModelLabel } from './cursorModelLabel'
import { fixAgentInSentence } from './fixAgentName'

export type QualityVerdict = 'ship' | 'hold' | 'needs_you'
export type QualityCheckStatus = 'pass' | 'fail' | 'needs_person' | 'not_checked' | 'not_needed'
export type QualityMode = 'off' | 'warn' | 'block'

/** Why a page with a difference could not be compared: neither worse nor fine (the server's screen-loads.ts). */
type Uncomparable = 'still_loading' | 'loads_differ' | 'second_failed' | 'time_up' | 'errors_unnamed' | 'not_found'

/** ADR 0112: what the screens check compared on the fix's own base/head capture. */
interface ScreensEvidence {
  line?: string
  compared?: number
  changed?: number
  notChecked?: Array<{
    path: string
    why: 'no_base' | 'no_head' | 'new_page' | 'unscored' | 'broken' | 'loading' | 'sign_in' | 'confirming' | 'noisy' | 'comparing' | 'side_by_side_failed' | 'side_by_side_disagrees' | 'side_by_side_timed_out' | Uncomparable
  }>
  scoreDrop?: number
  noise?: number
  /** The links that only got new words, in one sentence (ADR 0152). A note, never a hold. */
  renamed?: string
}

interface QualityCheck {
  id: 'model' | 'risk' | 'title' | 'ai_review' | 'design_rules' | 'screens' | 'journey'
  status: QualityCheckStatus
  label: string
  detail: string
  evidence?: ScreensEvidence | Record<string, unknown>
}

export interface FixQuality {
  verdict: QualityVerdict
  reasons: string[]
  checks: QualityCheck[]
  notChecked: string[]
  uiTouched: boolean
  model: string | null
  agent: string | null
  headSha: string
  approvedAt: string | null
  approvedBy: string | null
  evaluatedAt: string
}

export interface QualityPolicy {
  mode: QualityMode
  uiModels: string[]
  scoreDrop: number
  requireScreens: boolean
  bannedPatterns: string[]
}

export interface FixQualityView {
  /** `asked`: the lane's agent and model when the worker ran another (ADR 0121); null when it ran what was asked. */
  madeBy: { agent: string | null; model: string | null; lane: string | null; asked?: { agent: string | null; model: string | null } | null }
  quality: FixQuality | null
  policy: QualityPolicy
  /** False until the server has the quality gate's tables. */
  installed: boolean
  merged: boolean
  mergedVia: { number: number; url: string | null } | null
  revert: { state: string; url: string | null; signal: string } | null
  canRevert: boolean
}

export interface RollbackStep {
  label: string
  status: 'done' | 'failed' | 'skipped'
  detail: string
  url?: string | null
}

export interface RollbackResult {
  ok: boolean
  headline: string
  steps: RollbackStep[]
  revertPrUrl: string | null
  deployRunUrl: string | null
  /** Revert of a batch-merged fix: the other fixes it would also undo (they changed the same files). */
  alsoUndoes?: Array<{ id: string; title: string; prUrl: string | null; files: string[] }>
  /** Nothing ran yet: confirm `alsoUndoes` to go ahead. */
  needsConfirm?: boolean
  /** Roll back: the release was already rolled back; nothing ran again. */
  alreadyStarted?: boolean
}

export const VERDICT_META: Record<QualityVerdict, { glyph: string; word: string; tone: StatusSeverity; sentence: string }> = {
  ship: { glyph: '●', word: 'Ship', tone: 'ok', sentence: 'Nothing Mushi Mushi checked got worse.' },
  hold: { glyph: '◆', word: 'Held', tone: 'danger', sentence: 'Something got worse, so Mushi Mushi will not merge it on its own.' },
  needs_you: { glyph: '◇', word: 'Needs you', tone: 'warn', sentence: 'Nothing broke, but a person looks before it ships.' },
}

export const MODE_META: Record<QualityMode, { word: string; sentence: string }> = {
  block: { word: 'Block', sentence: 'Held or needs-you fixes wait for a person; nothing merges past the gate on its own.' },
  warn: { word: 'Warn', sentence: 'Shows each verdict but stops nothing.' },
  off: { word: 'Off', sentence: 'The gate does not run.' },
}

export interface ReleaseFreeze {
  id: string
  repo: string
  mergeSha: string
  revertPrUrl: string | null
  createdAt: string
  message: string
}

export interface ModelRecordRow {
  model: string
  fixes: number
  holds: number
  reverts: number
  demoted: boolean
  why: string | null
}

export interface ScreensScoringView {
  /** How a worker serves the app for a fix's branch screens; null = not set. */
  serveCommand: string | null
  /** The owner's standing grant for automatic captures to sign in; null = off. */
  signInGrant: { until: string; by: string | null; reason: string | null; at: string | null } | null
  grantMaxDays: number
  /** False when the app's test accounts are off: a grant then changes nothing. Absent from older APIs. */
  testAccounts?: boolean
}

export interface QualityPolicyView {
  projectId: string
  installed: boolean
  policy: QualityPolicy
  rollbackWorkflow: string | null
  screens?: ScreensScoringView
  freezes?: ReleaseFreeze[]
  models?: ModelRecordRow[]
  recordDays?: number
}

export const CHECK_META: Record<QualityCheckStatus, { glyph: string; word: string; tone: StatusSeverity }> = {
  pass: { glyph: '✓', word: 'Kept', tone: 'ok' },
  fail: { glyph: '✕', word: 'Worse', tone: 'danger' },
  needs_person: { glyph: '?', word: 'Look', tone: 'warn' },
  not_checked: { glyph: '–', word: 'Not checked', tone: 'neutral' },
  not_needed: { glyph: '·', word: 'Not needed', tone: 'neutral' },
}

/** The local worker's engines (`mushi work`); a fix agent id is named by lib/fixAgentName. */
const AGENT_LABEL: Record<string, string> = { cursor: 'Cursor', claude: 'Claude Code', codex: 'Codex' }

/**
 * "Cursor · grok-4.7 · lane solo-boss", or with "model not recorded". When the
 * worker fell back (ADR 0121): "ran on Claude Code · claude default (lane asked
 * for Cursor · grok-4.7) · lane solo-boss".
 */
export function madeByLine(madeBy: FixQualityView['madeBy']): string {
  const agent = (a: string | null | undefined) => (a ? AGENT_LABEL[a] ?? fixAgentInSentence({ agent: a }) : null)
  const ran = [agent(madeBy.agent), madeBy.model].filter(Boolean).join(' · ')
  const asked = madeBy.asked ? [agent(madeBy.asked.agent), madeBy.asked.model].filter(Boolean).join(' · ') : ''
  const parts = [asked ? `ran on ${ran || 'another agent'} (lane asked for ${asked})` : ran || null, madeBy.lane ? `lane ${madeBy.lane}` : null].filter(Boolean)
  if (!madeBy.model) parts.push('model not recorded')
  return parts.join(' · ')
}

/** "Trusted for screens: claude-opus-*, grok-4.7-*" from a comma or newline list typed by a person. */
export function parseModelList(text: string): string[] {
  return [...new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))]
}

export async function loadFixQuality(fixId: string) {
  return apiFetch<FixQualityView>(`/v1/admin/fixes/${encodeURIComponent(fixId)}/quality`, { cache: 'no-store' })
}

export async function recheckFixQuality(fixId: string) {
  return apiFetch<{ quality: FixQuality; policy: QualityPolicy }>(`/v1/admin/fixes/${encodeURIComponent(fixId)}/quality/recheck`, { method: 'POST' })
}

export async function approveFixQuality(fixId: string, headSha: string) {
  return apiFetch<{ quality: FixQuality | null }>(`/v1/admin/fixes/${encodeURIComponent(fixId)}/quality/approve`, {
    method: 'POST',
    body: JSON.stringify({ headSha }),
  })
}

/** Owner/admin, with a reason. `alsoUndo`: the other batch fixes the person agreed to undo too. */
export async function revertFix(fixId: string, reason: string, alsoUndo: string[] = [], opts: { personProof?: boolean } = {}) {
  return apiFetch<RollbackResult>(`/v1/admin/fixes/${encodeURIComponent(fixId)}/revert`, {
    method: 'POST',
    // `personProof`: Sign-offs' "Revert it" goes through "Verify it's you" first (review r4 §6.3).
    body: JSON.stringify({ reason, ...(alsoUndo.length ? { alsoUndo } : {}), ...(opts.personProof ? { personProof: true } : {}) }),
  })
}

/** Owner/admin, with a reason and the merge commit the person looked at; asked twice, returns the first. */
export async function rollbackRelease(trainId: string, reason: string, mergeSha: string) {
  return apiFetch<RollbackResult>(`/v1/admin/releases/trains/${encodeURIComponent(trainId)}/rollback`, {
    method: 'POST',
    body: JSON.stringify({ reason, mergeSha }),
  })
}

const WHY_COUNT: Record<NonNullable<ScreensEvidence['notChecked']>[number]['why'], [string, string]> = {
  loading: ['had not finished loading on the main version', 'had not finished loading on the main version'],
  sign_in: ['needs a sign-in', 'need a sign-in'],
  broken: ['did not load without secrets', 'did not load without secrets'],
  no_base: ['has no base capture', 'have no base capture'],
  no_head: ['has no capture of the fix', 'have no capture of the fix'],
  new_page: ['is new with this change', 'are new with this change'],
  unscored: ['is not scored yet', 'are not scored yet'],
  confirming: ['waits for a second look', 'wait for a second look'],
  noisy: ['is not conclusive (its score varies too much)', 'are not conclusive (their scores vary too much)'],
  // ADR 0122 (early access): a drop past the hold line is also compared side by side.
  comparing: ['waits for a side-by-side look', 'wait for a side-by-side look'],
  side_by_side_failed: ['could not be compared side by side', 'could not be compared side by side'],
  side_by_side_timed_out: ['was not compared side by side in time', 'were not compared side by side in time'],
  side_by_side_disagrees: ['is not conclusive (side by side, the old screen did not win)', 'are not conclusive (side by side, the old screen did not win)'],
  still_loading: ['was still loading after 15 s', 'were still loading after 15 s'],
  loads_differ: ['looked different from one load to the next', 'looked different from one load to the next'],
  second_failed: ['failed on the second load', 'failed on the second load'],
  time_up: ['had no time left for its second load', 'had no time left for their second load'],
  errors_unnamed: ['had more console errors, but the capture kept no words for them', 'had more console errors, but the capture kept no words for them'],
  not_found: ["doesn't exist in the web app", "don't exist in the web app"],
}

const UNCOMPARABLE: ReadonlySet<string> = new Set<Uncomparable>(['still_loading', 'loads_differ', 'second_failed', 'time_up', 'errors_unnamed', 'not_found'])

/** The page looks different, and Mushi Mushi cannot say that the change did it. */
export const couldNotCompare = (why: string): boolean => UNCOMPARABLE.has(why)

/** Why one page was not compared, after "this page ". A reason this console does not know says only that. */
export function notComparedWords(why: string): string {
  if (why === 'no_base') return 'was not captured before the change'
  if (why === 'no_head') return 'was not captured with the change'
  return WHY_COUNT[why as keyof typeof WHY_COUNT]?.[0] ?? 'could not be compared'
}

/**
 * The screens check's coverage and the judge's noise in one line (ADR 0112):
 * "4 of 6 pages compared · 2 need a sign-in · noise ±0.5, held at a drop of 2".
 * Null when the check carries no pair evidence.
 */
export function screensCoverageLine(evidence: QualityCheck['evidence']): string | null {
  const e = (evidence ?? null) as ScreensEvidence | null
  if (!e || typeof e.compared !== 'number') return null
  const nc = Array.isArray(e.notChecked) ? e.notChecked : []
  const total = e.compared + nc.length
  const parts = [`${e.compared} of ${total} ${total === 1 ? 'page' : 'pages'} compared`]
  const counts = new Map<string, number>()
  for (const n of nc) counts.set(n.why, (counts.get(n.why) ?? 0) + 1)
  for (const [why, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    const words = WHY_COUNT[why as keyof typeof WHY_COUNT]
    if (words) parts.push(`${n} ${n === 1 ? words[0] : words[1]}`)
  }
  if (typeof e.noise === 'number' && typeof e.scoreDrop === 'number') parts.push(`noise ±${e.noise}, held at a drop of ${e.scoreDrop}`)
  return parts.join(' · ')
}

/** The renamed links a passing screens check names; null when there are none. A check that did not pass says it in its detail. */
export function screensRenamedNote(c: Pick<QualityCheck, 'id' | 'status' | 'evidence'>): string | null {
  const note = c.id === 'screens' && c.status === 'pass' ? (c.evidence as ScreensEvidence | undefined)?.renamed : null
  return note || null
}

/** "Score this fix's screens": queue a capture of its base and head for the app's worker (ADR 0112). */
export async function scoreFixScreens(fixId: string, again: boolean) {
  return apiFetch<{ runId: string; queued: boolean; headSha: string }>(`/v1/admin/fixes/${encodeURIComponent(fixId)}/quality/score-screens`, {
    method: 'POST',
    body: JSON.stringify({ again }),
  })
}

/** How the app is served for branch screens, and the owner's standing sign-in grant (null revokes it). */
export async function saveScreensScoring(projectId: string, patch: { serveCommand?: string | null; signInGrant?: { days: number; reason: string } | null }) {
  return apiFetch<Record<string, unknown>>(`/v1/admin/projects/${encodeURIComponent(projectId)}/screens-scoring`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export async function loadQualityPolicy(projectId: string) {
  return apiFetch<QualityPolicyView>(
    `/v1/admin/projects/${encodeURIComponent(projectId)}/quality-policy`,
    { cache: 'no-store' },
  )
}

/** A mode change carries `reason`: it goes to the audit log with who changed it. */
export async function saveQualityPolicy(projectId: string, patch: Partial<QualityPolicy> & { rollbackWorkflow?: string | null; reason?: string }) {
  return apiFetch<{ projectId: string; policy: QualityPolicy | null }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/quality-policy`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export async function liftReleaseFreeze(projectId: string, freezeId: string, reason: string) {
  return apiFetch<{ lifted: boolean }>(`/v1/admin/projects/${encodeURIComponent(projectId)}/release-freezes/${encodeURIComponent(freezeId)}/lift`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  })
}

/** "Composer 2.5: 8 fixes, 3 held, 0 reverted · lost trust" for the model record line. */
export function modelRecordLine(m: ModelRecordRow): string {
  const parts = [`${m.fixes} ${m.fixes === 1 ? 'fix' : 'fixes'}`]
  if (m.holds) parts.push(`${m.holds} held`)
  if (m.reverts) parts.push(`${m.reverts} reverted`)
  return `${cursorModelLabel(m.model) ?? m.model}: ${parts.join(', ')}${m.demoted ? ' · lost trust, a person looks at its fixes' : ''}`
}

