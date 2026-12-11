/**
 * FILE: apps/admin/src/lib/exploreCounts.ts
 * PURPOSE: What an Explore layer tile says. "Backend 0" did not say whether the
 *          index was read and found none or was never built (fresh-eyes
 *          2026-11-18), so a zero is only a zero once files are indexed.
 */

export interface LayerTileText {
  value: number | string
  detail: string
  /** A real count above zero (the tile may take an accent). */
  hasCount: boolean
}

/**
 * `indexedFiles` is the whole-file row count the layers are classified from. When the Files tile
 * shows a different number (the swept code files, codeFilesCount), the tile says its own set:
 * "UI layer 12" counted 12 of 1,141 files stored whole beside "Files 5,000" (review r8 follow-up).
 */
export function layerTileText(count: number | null | undefined, indexedFiles: number, foundDetail: string, opts: { codeFiles?: number } = {}): LayerTileText {
  if (indexedFiles <= 0) return { value: 'Not checked', detail: 'Index the repo first', hasCount: false }
  const rowsOnly = typeof opts.codeFiles === 'number' && opts.codeFiles !== indexedFiles
  const rows = `${indexedFiles.toLocaleString()} file${indexedFiles === 1 ? '' : 's'} indexed whole`
  const n = count ?? 0
  if (n <= 0) {
    return {
      value: 'None found',
      detail: rowsOnly ? `in the ${rows}` : `in ${indexedFiles.toLocaleString()} indexed file${indexedFiles === 1 ? '' : 's'}`,
      hasCount: false,
    }
  }
  return { value: n, detail: rowsOnly ? `${foundDetail}, of the ${rows}` : foundDetail, hasCount: true }
}

/**
 * The Files tile's number (review r8 #8): the code files the last sweep indexed, as the banner
 * says them ("5,000 of 6,577 code files"). The whole-file row count (1,141) left out every file
 * the indexer split into symbols. Falls back to the rows before a sweep measured the files.
 */
export function codeFilesCount(stats: { indexedFiles: number; codeFilesIndexed?: number | null }): { value: number; detail: string; measured: boolean } {
  const swept = stats.codeFilesIndexed
  if (typeof swept === 'number' && Number.isFinite(swept)) return { value: swept, detail: 'Code files indexed', measured: true }
  return { value: stats.indexedFiles, detail: 'Indexed file rows', measured: false }
}
