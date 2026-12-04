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

export type QualityVerdict = 'ship' | 'hold' | 'needs_you'
export type QualityCheckStatus = 'pass' | 'fail' | 'needs_person' | 'not_checked' | 'not_needed'
export type QualityMode = 'off' | 'warn' | 'block'

export interface QualityCheck {
  id: 'model' | 'risk' | 'title' | 'ai_review' | 'design_rules' | 'screens' | 'journey'
  status: QualityCheckStatus
  label: string
  detail: string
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
  madeBy: { agent: string | null; model: string | null; lane: string | null }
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
}

export const VERDICT_META: Record<QualityVerdict, { glyph: string; word: string; tone: StatusSeverity; sentence: string }> = {
  ship: { glyph: '●', word: 'Ship', tone: 'ok', sentence: 'Nothing Mushi checked got worse.' },
  hold: { glyph: '◆', word: 'Held', tone: 'danger', sentence: 'Something got worse, so Mushi will not merge it on its own.' },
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

export interface QualityPolicyView {
  projectId: string
  installed: boolean
  policy: QualityPolicy
  rollbackWorkflow: string | null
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

const AGENT_LABEL: Record<string, string> = { cursor: 'Cursor', claude: 'Claude Code', codex: 'Codex', mcp: 'an agent through MCP', cursor_cloud: 'Cursor cloud' }

/** "Cursor · composer-2.5 · lane solo-boss", or "Model not recorded". */
export function madeByLine(madeBy: FixQualityView['madeBy']): string {
  const parts = [madeBy.agent ? AGENT_LABEL[madeBy.agent] ?? madeBy.agent : null, madeBy.model, madeBy.lane ? `lane ${madeBy.lane}` : null].filter(Boolean)
  if (!madeBy.model) parts.push('model not recorded')
  return parts.join(' · ')
}

/** True for the models this app trusts with screen changes (the server's rule, for display only). */
export function trustedForScreens(model: string | null, policy: Pick<QualityPolicy, 'uiModels'>): boolean {
  if (!model) return false
  const m = model.trim().toLowerCase()
  const norm = m.replace(/^(cursor|openrouter|anthropic|openai|xai)[-/:]/, '')
  return policy.uiModels.some((g) => {
    const re = globRegExp(g)
    return re.test(m) || re.test(norm)
  })
}

function globRegExp(glob: string): RegExp {
  const body = glob.trim().toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp('^' + body + '$')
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

export async function revertFix(fixId: string) {
  return apiFetch<RollbackResult>(`/v1/admin/fixes/${encodeURIComponent(fixId)}/revert`, { method: 'POST' })
}

export async function rollbackRelease(trainId: string) {
  return apiFetch<RollbackResult>(`/v1/admin/releases/trains/${encodeURIComponent(trainId)}/rollback`, { method: 'POST' })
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

/** "composer-2.5 · 8 fixes, 3 held, 0 reverted · lost trust" for the model record line. */
export function modelRecordLine(m: ModelRecordRow): string {
  const parts = [`${m.fixes} ${m.fixes === 1 ? 'fix' : 'fixes'}`]
  if (m.holds) parts.push(`${m.holds} held`)
  if (m.reverts) parts.push(`${m.reverts} reverted`)
  return `${m.model}: ${parts.join(', ')}${m.demoted ? ' · lost trust, a person looks at its fixes' : ''}`
}

