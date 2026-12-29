/**
 * FILE: packages/server/supabase/functions/_shared/code-map-status.ts
 * PURPOSE: Whether the code map may say "ready" (UW-IDX, 2026-12-06). A new app read "Code map is
 *          ready · 3 files ready" with 41 of its 372 code files indexed and no front end, and a
 *          fix then failed because the agent could not see the page it had to change. "Ready" now
 *          needs a sweep that measured the whole repository as covered; anything less reads
 *          "Partly indexed: N of M code files", and a fix that fails names the same gap.
 *          An index at the plan's cap that holds nearly every file is ready too, and its line says how
 *          many it leaves out (2026-12-30: 5,000 of 5,021 read as a warning nobody could act on).
 *          Pure, no I/O. Why the indexer skips files (the front end) is BL work.
 */

/** Below this share of eligible files, the code map is partial whatever the sweep state says. */
export const CODE_MAP_READY_SHARE = 0.9

export interface CodeMapCoverage {
  indexed_files: number
  eligible_files: number
  state: string
  /** GitHub cut the file list short, so `eligible_files` is too low to compare with. */
  truncated?: boolean
}

export interface CodeMapInput {
  /** Indexed file rows (the stats count). */
  indexedFiles: number
  withEmbeddings: number
  /** Coverage measured by the last sweep; null when no sweep has measured it. */
  coverage: CodeMapCoverage | null
  /** Indexed front-end (ui layer) files in the sample; null when unknown. */
  uiFiles: number | null
}

function codeFilesLine(coverage: CodeMapCoverage, uiFiles: number | null): string {
  const n = coverage.indexed_files.toLocaleString('en-US')
  const of = coverage.eligible_files.toLocaleString('en-US')
  return `${n} of ${of} code files${uiFiles === 0 ? ', no front end' : ''}`
}

/** True when the measured coverage is the whole repository (or near enough to it). */
function covered(coverage: CodeMapCoverage): boolean {
  if (coverage.state !== 'complete') return false
  if (coverage.eligible_files <= 0) return true
  return coverage.indexed_files / coverage.eligible_files >= CODE_MAP_READY_SHARE
}

/** The index is full at the plan's cap and leaves out few files: nothing more to index, and little missing. */
export function nearlyAllAtCap(coverage: CodeMapCoverage): boolean {
  return coverage.state === 'capped' && !coverage.truncated && coverage.eligible_files > 0 && coverage.indexed_files / coverage.eligible_files >= CODE_MAP_READY_SHARE
}

/** "ready" only for a measured, covered repository; otherwise "partial", with the coverage in the line. */
export function codeMapReadiness(input: CodeMapInput): { topPriority: 'ready' | 'partial'; label: string } {
  const { coverage } = input
  if (!coverage) {
    return {
      topPriority: 'partial',
      label: `Partly indexed: ${input.indexedFiles.toLocaleString('en-US')} files so far; how much of the repository that is has not been measured yet. Answers only see those files.`,
    }
  }
  if (nearlyAllAtCap(coverage)) {
    const left = Math.max(0, coverage.eligible_files - coverage.indexed_files).toLocaleString('en-US')
    return { topPriority: 'ready', label: `${codeFilesLine(coverage, input.uiFiles)}, the most your plan keeps. Answers do not see the other ${left}.` }
  }
  if (!covered(coverage)) {
    return { topPriority: 'partial', label: `Partly indexed: ${codeFilesLine(coverage, input.uiFiles)}. Answers only see those files.` }
  }
  return {
    topPriority: 'ready',
    label: `${input.indexedFiles.toLocaleString('en-US')} files ready · ${input.withEmbeddings.toLocaleString('en-US')} search chunks embedded.`,
  }
}

/**
 * The reason a fix that failed for missing code should give, when the index was partial:
 * "Mushi had indexed only 41 of 372 code files (no front end), so the fix agent may not have
 * seen the code it needed." Null when the repository was covered or coverage is unknown.
 */
export function codeMapGapReason(coverage: CodeMapCoverage | null, uiFiles: number | null): string | null {
  if (!coverage || covered(coverage)) return null
  const n = coverage.indexed_files.toLocaleString('en-US')
  const of = coverage.eligible_files.toLocaleString('en-US')
  return `Mushi Mushi had indexed only ${n} of ${of} code files${uiFiles === 0 ? ' (no front end)' : ''}, so the fix agent may not have seen the code it needed. Index the rest of the repository, then try again.`
}
