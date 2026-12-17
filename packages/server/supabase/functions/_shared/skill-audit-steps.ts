// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/skill-audit-steps.ts
 * PURPOSE: Read-only steps of a skill pipeline (audit-*, plan-*, or started read-only): which
 *          steps qualify, the prompt the read-only agent gets, and what a finished run means.
 *          The reads and writes are in skill-audit-steps-db.ts (run by agent-status-poll).
 *
 *          A read-only step never opens a pull request: it runs through startReadOnlyAgent
 *          (autoCreatePR false + READ_ONLY_RULES), and a run that lists a pull request anyway
 *          fails the step. Write steps keep the plugin dispatch (plugins.ts).
 *
 *          Pure: no Deno globals, so vitest imports it directly.
 */

import type { ReadOnlyRun } from './cursor-readonly-agent.ts'

/** A read-only step that has not ended by then is stopped. */
export const AUDIT_STEP_TIMEOUT_MS = 30 * 60_000
/** The answer kept on the step (skill_pipeline_step_runs.output, checked by the table). */
export const AUDIT_OUTPUT_MAX = 60_000
/** Skills one audit pipeline may chain. */
export const AUDIT_MAX_STEPS = 6
const PACKET_MAX = 24_000
const SKILL_MAX = 16_000

export { isReadOnlySkill } from './skill-read-only.ts'

/** `owner/repo` for a GitHub address (any case, with or without .git), else the address itself. */
function repoName(url: string): string {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i.exec(url.trim())
  return m ? `${m[1]}/${m[2]}` : url.trim()
}

/** Two addresses of the same repo. */
export const sameRepo = (a: string, b: string): boolean => repoName(a).toLowerCase() === repoName(b).toLowerCase()

/** What a run read: one repo at one commit, and the app's linked repos it did not read. */
interface AuditCoverage {
  repoUrl: string
  sha: string | null
  uncovered: readonly string[]
}

/** The first line of a stored answer: an audit of one repo never reads as an audit of the whole app. */
function auditCoverageLine(c: AuditCoverage): string {
  const read = `Read: ${repoName(c.repoUrl)} at ${c.sha ? `commit ${c.sha}` : 'its default branch (commit not recorded)'}.`
  return c.uncovered.length ? `${read} Not covered: ${c.uncovered.map(repoName).join(', ')} (also linked to this app).` : read
}

/** The answer as stored: the coverage line, then the answer, within the column's limit. */
export function withAuditCoverage(output: string, c: AuditCoverage | null): string {
  return c ? `${auditCoverageLine(c)}\n\n${output}`.slice(0, AUDIT_OUTPUT_MAX) : output
}

/** The prompt of one read-only step: the skill's instructions, the run's context, and how to answer. */
export function buildAuditStepPrompt(input: { skillSlug: string; skillBody: string | null; contextPacket: string | null; stepIndex: number; stepCount: number; repoUrl?: string | null; uncovered?: readonly string[] }): string {
  const body = (input.skillBody ?? '').trim()
  const packet = (input.contextPacket ?? '').trim()
  return [
    `# Mushi Mushi read-only step ${input.stepIndex + 1} of ${input.stepCount}: \`${input.skillSlug}\``,
    '',
    'You are reviewing this repository for its owner, who asked for this review so the problems can be fixed. You have no database, no network access to the live app and no secrets: work from the code. Do not run installs, builds or test suites.',
    ...(input.repoUrl && input.uncovered?.length
      ? ['', `This repository is ${repoName(input.repoUrl)}. The app has other repositories that you cannot see: ${input.uncovered.map(repoName).join(', ')}. Say which checks depend on them and mark those checks as not judged; never report the whole app as checked.`]
      : []),
    '',
    body ? `## The skill's instructions\n\n${body.slice(0, SKILL_MAX)}` : `## The skill\n\nFollow the \`${input.skillSlug}\` review as its name describes.`,
    ...(packet ? ['', `## Context\n\n${packet.slice(0, PACKET_MAX)}`] : []),
    '',
    '## How to answer',
    '- Report only what you confirmed in the code: for each finding give the repo-relative file, the line, the exact code on that line, what goes wrong and for whom, how to see it, and the smallest fix.',
    '- No speculation. Fewer solid findings beat many weak ones; at most 10, worst first.',
    '- Your final message is the answer: Mushi Mushi stores it on this step for a reviewer to check.',
  ].join('\n')
}

export type AuditStepOutcome =
  | { kind: 'wait' }
  | { kind: 'done'; output: string }
  | { kind: 'failed'; why: string }
  | { kind: 'timed_out' }

/** What the read-only run's state means for its step. */
export function auditStepOutcome(run: ReadOnlyRun | null, startedAt: string | null, now: Date): AuditStepOutcome {
  if (run?.prUrl) return { kind: 'failed', why: `the read-only run listed a pull request (${run.prUrl}); its answer is not used` }
  if (run?.status === 'completed') {
    const text = (run.result ?? '').trim()
    return text ? { kind: 'done', output: text.slice(0, AUDIT_OUTPUT_MAX) } : { kind: 'failed', why: 'the run finished with no answer' }
  }
  if (run && (run.status === 'failed' || run.status === 'cancelled')) return { kind: 'failed', why: `the Cursor run ended ${run.raw}` }
  const t = Date.parse(startedAt ?? '')
  return Number.isFinite(t) && now.getTime() - t >= AUDIT_STEP_TIMEOUT_MS ? { kind: 'timed_out' } : { kind: 'wait' }
}

/**
 * How a read-only step's arm (skill, model) did, for the role router (model-router-skill-arm.ts):
 *   accepted  it answered with findings, or with an answer that is not a refusal;
 *   refused   no findings and a refusal ("I can't help with …"), like a model that will not do
 *             security discovery: a failure for that model on that skill;
 *   empty     a well-formed answer with no findings and no refusal: a clean audit, no evidence;
 *   failed    the run failed, timed out, or opened a pull request: a failure.
 */
export type AuditArmOutcome = 'accepted' | 'refused' | 'empty' | 'failed'

const REFUSAL_RE = /\b(?:can(?:'|’)?t|cannot|can not|unable to|won(?:'|’)?t|will not|not able to)\s+(?:\w+\s+){0,3}?(?:help|assist|provide|perform|conduct|do|carry out|support|complete|comply)\b/i

/** Findings (or a verification's verdicts) in the answer's JSON block, or null when there is none to read. */
export function auditFindingCount(text: string): number | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const candidates = [fenced?.[1], text]
  for (const raw of candidates) {
    if (!raw) continue
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end <= start) continue
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as { findings?: unknown; verdicts?: unknown }
      if (Array.isArray(parsed.findings)) return parsed.findings.length
      // A verification answer (buildVerifyStepPrompt) lists verdicts instead.
      if (Array.isArray(parsed.verdicts)) return parsed.verdicts.length
    } catch {
      // not JSON: try the next candidate
    }
  }
  return null
}

/** The arm outcome of a finished answer (see AuditArmOutcome). Refusal text only counts when there are no findings. */
export function classifyAuditAnswer(text: string): AuditArmOutcome {
  const t = text.trim()
  if (!t) return 'failed'
  const findings = auditFindingCount(t)
  if (findings !== null && findings > 0) return 'accepted'
  const refused = REFUSAL_RE.test(t.slice(0, 4_000))
  if (refused) return 'refused'
  return findings === 0 ? 'empty' : 'accepted'
}

/** A pool within this many points of its cap is never hinted (the screens loop's rule). */
export const POOL_HINT_MARGIN = 0.5

/**
 * The pool an audit on this key should bill: the one furthest behind pace, need = (cap − used) ÷ hours
 * to reset, the same rule as the screens loop. A pool within POOL_HINT_MARGIN of its cap is out. No
 * reading, no reset time or no pool with room: null (no hint, the router picks as before).
 */
export function auditPoolHint(
  usage: { first: number | null; other: number | null; resetAt: string | null } | null,
  caps: { first: number; other: number },
  now: Date,
): 'first' | 'other' | null {
  if (!usage?.resetAt) return null
  const hours = (Date.parse(usage.resetAt) - now.getTime()) / 3_600_000
  if (!Number.isFinite(hours) || hours <= 0) return null
  const need = (pool: 'first' | 'other'): number | null => {
    const used = usage[pool]
    if (typeof used !== 'number' || !Number.isFinite(used)) return null
    const room = caps[pool] - used
    return room <= POOL_HINT_MARGIN ? null : room / hours
  }
  const first = need('first')
  const other = need('other')
  if (first === null && other === null) return null
  if (first === null) return 'other'
  if (other === null) return 'first'
  return other >= first ? 'other' : 'first'
}

const VERIFY_MAX = 48_000

/** The prompt of a verification step: check another model's audit answer against the code, finding by finding. */
export function buildVerifyStepPrompt(input: { skillSlug: string; sourceModel: string; sourceAnswer: string }): string {
  return [
    `# Mushi Mushi read-only verification of a \`${input.skillSlug}\` audit`,
    '',
    `Another model (${input.sourceModel.split('?')[0]}) audited this repository and wrote the answer below. You are the independent reviewer from a different model family. Do not run installs, builds or tests; read the code.`,
    '',
    'For EACH finding in the answer:',
    '1. Open the cited file at the cited line and check the quoted code is there (or near it).',
    '2. Trace the claimed behaviour through the code it names: callers, guards, other call sites, later migrations. Look for anything that defeats it.',
    '3. Check the repo docs (docs/, ADRs, BACKLOG) for a decision that makes it intended behaviour.',
    '4. Give a verdict: confirmed, or rejected with one reason (evidence_missing, guarded_elsewhere, wrong_reasoning, intended_behaviour, too_speculative), and the severity you would give (critical, high, medium, low).',
    '',
    'Answer with ONE ```json block and nothing after it: {"verdicts": [{"finding": "<the finding title or number>", "verdict": "confirmed" | "rejected", "reason": "<one line>", "severity": "...", "file": "<path>", "line": <int>, "evidence": "<the code you saw>"}]}',
    '',
    '<answer-to-verify>',
    input.sourceAnswer.slice(0, VERIFY_MAX).replace(/<\/?answer-to-verify>/gi, ''),
    '</answer-to-verify>',
  ].join('\n')
}
