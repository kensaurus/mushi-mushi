/**
 * FILE: packages/server/supabase/functions/_shared/fix-upload-guard.ts
 * PURPOSE: The last question before code a model wrote is pushed to a customer's repository: does it
 *          change what runs by itself (CI, hooks, install scripts) or how the checks run? The rules are
 *          the merge gate's own (fix-verify.ts setupProblems); this file only builds the diff they read.
 *
 * WHY here and not only at the merge: a pull request's checks run before a person has read it.
 * What only weakens a test, or touches a file the app protects, still opens as a draft and waits for
 * a person, as Settings says (ADR 0083). Pure.
 */

import { unifiedDiff } from './design-change.ts'
import { norm, type PrFile } from './diff-analysis.ts'
import { dependencyFilePins, scanFlaggedPath } from './fix-context.ts'
import { analyzeDiff, lockfileAllowance, setupProblems, type DependencyReportLike } from './fix-verify.ts'

export interface UploadFile {
  path: string
  /** The file as it is in the repository; null when it is new or was not read. */
  before: string | null
  after: string
}

/** In every refusal; the console finds its title by it (humanizeFixError.ts). */
export const NEVER_UPLOADS = 'Mushi Mushi never uploads that by itself'

/** package.json with one setting or script a line, so that no layout hides a changed one. */
function settingLines(text: string): string {
  try {
    const pkg = JSON.parse(text) as Record<string, unknown>
    const line = ([key, value]: [string, unknown]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`
    return Object.entries(pkg)
      .flatMap(([key, value]) => (key === 'scripts' && value && typeof value === 'object' ? Object.entries(value).map(line) : [line([key, value])]))
      .join('\n')
  } catch {
    return text
  }
}

function asPrFile(f: UploadFile): PrFile {
  const read = /(^|\/)package\.json$/.test(norm(f.path)) ? settingLines : (text: string) => text
  const d = unifiedDiff(f.path, f.before === null ? '' : read(f.before), read(f.after))
  // GitHub's patch starts at the first hunk, without the two file lines.
  return { filename: f.path, status: f.before === null ? 'added' : 'modified', additions: d.additions, deletions: d.deletions, patch: d.diff.split('\n').slice(2).join('\n') }
}

/**
 * Why these files may not be pushed, as a sentence for the person who reads the fix; null when they may.
 *
 * Two exceptions, both from the report's source, which only the server sets, never from its text or
 * environment alone: a scan finding's fix may write the file the finding names, and an advisory's fix
 * the lockfile or CI file that pins the package. An install script stays refused for an advisory.
 */
export function uploadRefusal(files: readonly UploadFile[], report: DependencyReportLike | null): string | null {
  const changed = files.map(asPrFile)
  const a = analyzeDiff(changed)
  const scanned = report ? scanFlaggedPath(report) : null
  const pinned = new Set(report?.source === 'security_advisory' ? dependencyFilePins(report).map((p) => norm(p.path)) : [])
  const notScanned = (path: string) => path !== scanned
  const notOwn = (path: string) => notScanned(path) && !pinned.has(path)
  const lockfilesToPair = new Set(a.lockfilesTouched.filter(notOwn))
  const isOwnLockfile = (path: string) => a.lockfilesTouched.includes(path) && !lockfilesToPair.has(path)
  const lockfiles = lockfileAllowance(changed.filter((f) => !isOwnLockfile(norm(f.filename))), report)
  const problems = setupProblems(
    {
      ...a,
      ciConfigTouched: a.ciConfigTouched.filter(notOwn),
      harnessTouched: a.harnessTouched.filter(notScanned),
      hooksTouched: a.hooksTouched.filter(notScanned),
      checkConfigTouched: (a.checkConfigTouched ?? []).filter(notScanned),
      lockfilesTouched: [...lockfilesToPair],
    },
    { allowLockfiles: lockfiles.allowed, lockfileReason: lockfiles.reason },
  )
  if (problems.length === 0) return null
  return `This fix wanted to change ${problems.map((p) => p.replace(/^changes /, '')).join('; ')}. ${NEVER_UPLOADS}, so nothing was pushed. If you want this change, make it yourself.`
}
