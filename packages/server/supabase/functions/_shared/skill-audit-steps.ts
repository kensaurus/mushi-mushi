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

const READ_ONLY_PREFIXES = ['audit-', 'plan-'] as const
const READ_ONLY_CATEGORIES = new Set(['audit', 'plan'])

/** Does this skill only read? Its slug (audit-*, plan-*), its catalog category, or an explicit flag. */
export function isReadOnlySkill(slug: string, opts: { category?: string | null; readOnly?: boolean | null } = {}): boolean {
  if (opts.readOnly === true) return true
  const s = slug.trim().toLowerCase()
  if (READ_ONLY_PREFIXES.some((p) => s.startsWith(p))) return true
  return !!opts.category && READ_ONLY_CATEGORIES.has(opts.category.trim().toLowerCase())
}

/** The prompt of one read-only step: the skill's instructions, the run's context, and how to answer. */
export function buildAuditStepPrompt(input: { skillSlug: string; skillBody: string | null; contextPacket: string | null; stepIndex: number; stepCount: number }): string {
  const body = (input.skillBody ?? '').trim()
  const packet = (input.contextPacket ?? '').trim()
  return [
    `# Mushi Mushi read-only step ${input.stepIndex + 1} of ${input.stepCount}: \`${input.skillSlug}\``,
    '',
    'You are reviewing this repository for its owner, who asked for this review so the problems can be fixed. You have no database, no network access to the live app and no secrets: work from the code. Do not run installs, builds or test suites.',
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
