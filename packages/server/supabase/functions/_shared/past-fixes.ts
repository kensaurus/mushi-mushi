/**
 * FILE: packages/server/supabase/functions/_shared/past-fixes.ts
 * PURPOSE: The texts of the merged fixes a later fix learns from: what is kept
 *          when a pull request merges (webhooks-github-indexer) and what a fix
 *          prompt says about them (fix-worker). The bug's summary can repeat
 *          what the reporter typed, so both sides are cleaned
 *          (report-for-model.ts): rows kept earlier hold the text as it was.
 */
import { textForModel } from './report-for-model.ts'

const said = (v: unknown): string => (typeof v === 'string' ? textForModel(v).trim() : '')

export interface MergedFixTexts {
  bugSummary: string
  fixSummary: string
  rationale: string | null
  /** What the search for similar bugs compares. */
  embeddingInput: string
}

/** The texts of one merged fix. */
export function mergedFixTexts(
  report: { summary?: unknown; description?: unknown } | null,
  attempt: { summary: string | null; rationale: string | null; files_changed: string[] | null },
): MergedFixTexts {
  const bugSummary = said(report?.summary) || said(report?.description).slice(0, 240).trim() || '(no report summary)'
  const fixSummary = said(attempt.summary) || '(no fix summary)'
  const rationale = said(attempt.rationale) || null
  const files = Array.isArray(attempt.files_changed) ? attempt.files_changed : []
  // text-embedding-3-small reads 8191 tokens; ~7000 characters stay well under
  // it even with multibyte text, and the bug, the fix and the reason all count.
  const embeddingInput = [
    `Bug: ${bugSummary}`,
    `Fix: ${fixSummary}`,
    rationale ? `Rationale: ${rationale}` : null,
    files.length > 0 ? `Files: ${files.slice(0, 20).join(', ')}` : null,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 7000)
  return { bugSummary, fixSummary, rationale, embeddingInput }
}

export interface PastFix {
  bug_summary: string
  fix_summary: string
  rationale: string | null
  files_changed: string[] | null
  similarity: number
}

/** The past fixes as a fix prompt lists them. */
export function pastFixesText(fixes: readonly PastFix[]): string {
  return fixes
    .map(
      (m, i) =>
        `### Past fix ${i + 1} (similarity ${m.similarity.toFixed(2)})
- Bug: ${textForModel(m.bug_summary)}
- Fix: ${textForModel(m.fix_summary)}
${m.rationale ? `- Rationale: ${textForModel(m.rationale).slice(0, 600)}` : ''}
${
  Array.isArray(m.files_changed) && m.files_changed.length > 0
    ? `- Files touched: ${m.files_changed.slice(0, 10).join(', ')}`
    : ''
}`,
    )
    .join('\n\n')
}
