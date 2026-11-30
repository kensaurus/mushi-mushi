/**
 * FILE: packages/server/supabase/functions/_shared/fix-size-guard.ts
 * PURPOSE: The size guard on a drafted fix (ADR 0075 §6). A draft that
 *          changes more files or lines than one review should hold does not
 *          become a pull request. The attempt fails with a plan to split it
 *          into smaller fixes instead, stored in fix_attempts.error behind the
 *          `too_large:` prefix (the console reads it as "too large, here is
 *          a plan").
 *
 *          The per-file breaker (project_settings.autofix_max_lines) still
 *          runs first; this one bounds the whole draft.
 *
 *          Pure: no imports, so vitest loads it directly.
 */

/** A draft that changes more files than this is split. @internal */
export const MAX_FIX_FILES = 8
/** A draft that changes more lines than this (added + removed, all files) is split. @internal */
export const MAX_FIX_LINES = 400

/** The `fix_attempts.error` prefix for a draft stopped by this guard. @internal */
export const TOO_LARGE_PREFIX = 'too_large: '

interface FixFileSize {
  path: string
  /** Changed lines in this file (added + removed). */
  lines: number
}

interface FixSizeLimits {
  maxFiles: number
  maxLines: number
}

interface SplitPart {
  /** The folder the part's files share ('' for the repo root). */
  area: string
  files: FixFileSize[]
  lines: number
}

type FixSizeVerdict =
  | { ok: true }
  | { ok: false; files: number; lines: number; parts: SplitPart[]; plan: string; error: string }

const DEFAULT_LIMITS: FixSizeLimits = { maxFiles: MAX_FIX_FILES, maxLines: MAX_FIX_LINES }

function folderOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

/**
 * Split the files into parts a review can hold: files stay with their folder
 * where they fit, folders are packed together in path order, and a folder
 * that is too big on its own is cut by file. One file over the line bar is a
 * part by itself.
 * @internal Exported for unit tests only.
 */
export function splitFixFiles(files: readonly FixFileSize[], limits: FixSizeLimits = DEFAULT_LIMITS): SplitPart[] {
  const byFolder = new Map<string, FixFileSize[]>()
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const k = folderOf(f.path)
    byFolder.set(k, [...(byFolder.get(k) ?? []), f])
  }
  const parts: SplitPart[] = []
  let current: SplitPart | null = null
  const fits = (p: SplitPart, f: FixFileSize) => p.files.length + 1 <= limits.maxFiles && p.lines + f.lines <= limits.maxLines
  const close = () => {
    if (current && current.files.length > 0) parts.push(current)
    current = null
  }
  for (const [folder, group] of byFolder) {
    const groupLines = group.reduce((n, f) => n + f.lines, 0)
    const groupFits = group.length <= limits.maxFiles && groupLines <= limits.maxLines
    // A folder that fits stays whole: start a new part when it would not fit beside the last one.
    if (groupFits && current && !(current.files.length + group.length <= limits.maxFiles && current.lines + groupLines <= limits.maxLines)) {
      close()
    }
    for (const f of group) {
      if (!current || !fits(current, f)) {
        close()
        current = { area: folder, files: [], lines: 0 }
      }
      const part: SplitPart = current
      part.files.push(f)
      part.lines += f.lines
      if (part.area !== folder) part.area = commonFolder(part.area, folder)
    }
  }
  close()
  return parts
}

function commonFolder(a: string, b: string): string {
  const x = a.split('/')
  const y = b.split('/')
  const out: string[] = []
  for (let i = 0; i < Math.min(x.length, y.length) && x[i] === y[i]; i++) out.push(x[i]!)
  return out.join('/')
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : /(s|x|ch|sh)$/.test(word) ? 'es' : 's'}`
}

/** The plan a person reads on the fix: what is too big, and the parts to start one by one. */
function splitPlanText(
  parts: readonly SplitPart[],
  total: { files: number; lines: number },
  limits: FixSizeLimits = DEFAULT_LIMITS,
): string {
  const head =
    `This draft changes ${plural(total.files, 'file')} and ${plural(total.lines, 'line')}, ` +
    `more than one review should hold (${plural(limits.maxFiles, 'file')} or ${plural(limits.maxLines, 'line')}). ` +
    `No pull request was opened. Split it into ${plural(parts.length, 'smaller fix')}:`
  const rows = parts.map((p, i) => {
    const where = p.area || 'the repository root'
    const big = p.files.length === 1 && p.lines > limits.maxLines ? ' (this file alone is over the bar: ask for a smaller change to it)' : ''
    return `${i + 1}. ${where}: ${plural(p.files.length, 'file')}, ${plural(p.lines, 'line')}${big}. ${p.files.map((f) => f.path).join(', ')}`
  })
  return [head, ...rows, 'Start with part 1. Each part gets its own review.'].join('\n')
}

/** Is the draft small enough for one pull request? If not, the plan to split it. */
export function decideFixSize(files: readonly FixFileSize[], limits: FixSizeLimits = DEFAULT_LIMITS): FixSizeVerdict {
  const total = { files: files.length, lines: files.reduce((n, f) => n + Math.max(0, f.lines), 0) }
  if (total.files <= limits.maxFiles && total.lines <= limits.maxLines) return { ok: true }
  const parts = splitFixFiles(files, limits)
  const plan = splitPlanText(parts, total, limits)
  return { ok: false, files: total.files, lines: total.lines, parts, plan, error: `${TOO_LARGE_PREFIX}${plan}` }
}

/** True for an attempt the size guard stopped (its error carries the plan). @internal */
export function isTooLargeFixError(error: string | null | undefined): boolean {
  return (error ?? '').startsWith(TOO_LARGE_PREFIX)
}
