/**
 * FILE: packages/server/supabase/functions/_shared/prose-guard.ts
 * PURPOSE: Run the soft AI-tells counter (prose-tells.ts) on one piece of
 *          model output before it is stored or shown: strip a chat wrapper,
 *          count the tells, log the count per surface, model and prompt
 *          version (ADR 0039: outcomes stored per model), and, only when the
 *          tells cluster and the caller passed a cheap rewrite, ask for ONE
 *          rewrite and keep it only if code accepts it.
 *
 * It never fails the caller: any error returns the text it was given. A fix,
 * a review or a lesson is never blocked or delayed past one rewrite call
 * because of how it is written.
 *
 * Callers: agent-pr-review (review summary), intelligence-report (digest),
 * mistake-summarizer (lessons; the only one with a rewrite), fix-worker (the
 * fix rationale, wired by its owner).
 */

import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { PLAIN_WRITING_RULES } from './plain-writing.ts'
import { acceptRewrite, countProseTells, plainRewritePrompt, PROSE_LEXICON_VERSION, stripChatResidue, type ProseTellReport } from './prose-tells.ts'

export type ProseSurface = 'fix_rationale' | 'review_summary' | 'digest' | 'lesson_rule' | 'lesson_paragraph' | 'lesson_essay'

export interface GuardProseOptions {
  surface: ProseSurface
  model?: string | null
  promptVersion?: string | null
  /** A Langfuse trace, when the caller has one: the count becomes the `prose_tells` score. */
  trace?: { score(name: string, value: number, comment?: string): Promise<void> } | null
  /**
   * One cheap model call that returns the rewritten text, or null. The caller
   * owns key choice and cost recording. Omit it to measure only.
   */
  rewrite?: (prompt: string) => Promise<string | null>
}

export interface GuardedProse {
  text: string
  report: ProseTellReport | null
  /** Chat-wrapper pieces removed from the start or end. */
  stripped: string[]
  rewritten: boolean
}

export async function guardProse(text: string, opts: GuardProseOptions): Promise<GuardedProse> {
  if (!text || !text.trim()) return { text, report: null, stripped: [], rewritten: false }
  try {
    const clean = stripChatResidue(text)
    let out = clean.text
    const report = countProseTells(out)
    let rewritten = false
    let rewriteError: string | null = null
    if (report.clustered && opts.rewrite) {
      try {
        const candidate = await opts.rewrite(plainRewritePrompt(out, report, PLAIN_WRITING_RULES))
        const next = candidate == null ? null : stripChatResidue(candidate).text
        if (acceptRewrite(out, next, report)) {
          out = next!
          rewritten = true
        }
      } catch (err) {
        rewriteError = (err instanceof Error ? err.message : String(err)).slice(0, 200)
      }
    }
    const after = rewritten ? countProseTells(out) : report
    log.info('prose_tells', {
      surface: opts.surface,
      model: opts.model ?? null,
      promptVersion: opts.promptVersion ?? null,
      lexicon: PROSE_LEXICON_VERSION,
      words: report.words,
      distinct: report.distinct,
      total: report.total,
      per100: report.per100,
      clustered: report.clustered,
      tells: report.tells.map((t) => t.id),
      stripped: clean.stripped.length,
      rewritten,
      totalAfter: after.total,
      ...(rewriteError ? { rewriteError: errorForLog(rewriteError) } : {}),
    })
    if (opts.trace) {
      await opts.trace
        .score('prose_tells', report.total, `${opts.surface}: ${report.distinct} distinct, ${report.per100}/100 words${rewritten ? `, rewritten to ${after.total}` : ''}`)
        .catch(() => {})
    }
    return { text: out, report, stripped: clean.stripped, rewritten }
  } catch (err) {
    log.warn('prose_tells failed', { surface: opts.surface, error: errorForLog(err) })
    return { text, report: null, stripped: [], rewritten: false }
  }
}
