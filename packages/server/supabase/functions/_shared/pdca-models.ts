/**
 * FILE: packages/server/supabase/functions/_shared/pdca-models.ts
 * PURPOSE: Which Claude model a PDCA run uses. One rule for the route that
 *          queues a run (`api/routes/pdca.ts`) and the runner that executes
 *          it (`pdca-runner`), so the console dropdown, the stored row and
 *          the actual call cannot disagree.
 *
 * Every pdca-runner Claude call goes through `claude-messages.ts`, so the
 * default is the current Sonnet (see the header of `models.ts`). The runner
 * only talks to Claude (OpenAI is the automatic fallback, not a choice), so a
 * non-Claude id is refused on queue and mapped to the default on run.
 *
 * Pure: no Deno globals and no npm: specifiers, so vitest imports it directly.
 */

import { ANTHROPIC_SONNET_LATEST } from './models.ts'
import { resolveClaudeModel } from './claude-request.ts'
import { KNOWN_MODEL_IDS } from './llm-cost.ts'

/** Producer and critic default for a new PDCA run. */
export const PDCA_DEFAULT_MODEL = ANTHROPIC_SONNET_LATEST

const CLAUDE_MODEL_ID_RE = /^claude-[a-z0-9][a-z0-9.-]{1,60}$/

/**
 * Validation for `primary_model` / `judge_model` on POST /v1/admin/pdca.
 * Absent is fine (the default applies). Anything else must be a Claude id
 * that the runner can call: it resolves (retired ids map to the default,
 * dated Haiku to its alias) to a Claude model Mushi knows: `known`, which the
 * route reads from the registry (known-models.ts), else KNOWN_MODEL_IDS.
 * So the console's choices pass, and a typo such as `claude-foo` is refused
 * here instead of failing the run later.
 */
export function pdcaModelError(field: string, raw: unknown, known: ReadonlySet<string> = KNOWN_MODEL_IDS): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  const message = `${field} must be a Claude model id such as ${PDCA_DEFAULT_MODEL}.`
  if (typeof raw !== 'string' || !CLAUDE_MODEL_ID_RE.test(raw.trim())) return message
  const resolved = resolvePdcaModel(raw)
  if (!resolved.startsWith('claude-') || !known.has(resolved)) {
    return `${field} "${raw.trim().slice(0, 64)}" is not a Claude model Mushi Mushi knows. Use ${PDCA_DEFAULT_MODEL}, or pick another from the list on the Draft and review rounds page.`
  }
  return null
}

/**
 * The model a stored run actually calls. Empty, retired (Sonnet/Opus 4.0–4.5,
 * Claude 3) and non-Claude ids (an older console offered `gpt-5.4`, which the
 * runner then sent to Anthropic) fall back to the default.
 */
export function resolvePdcaModel(stored: string | null | undefined): string {
  const raw = (stored ?? '').trim()
  if (!raw || !raw.startsWith('claude-')) return PDCA_DEFAULT_MODEL
  return resolveClaudeModel(raw, PDCA_DEFAULT_MODEL)
}
