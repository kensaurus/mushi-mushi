/**
 * FILE: packages/server/supabase/functions/_shared/lock-files.ts
 * PURPOSE: Which files are lock files, apart from the review that skips them (fix-review.ts), so the
 *          diff reader (diff-analysis.ts) and its copy in the CLI need nothing else. Pure, no imports.
 */

/** Lock files, by exact file name, wherever they sit. */
const LOCK_FILE_NAMES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'Cargo.lock',
  'Gemfile.lock',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'composer.lock',
  'go.sum',
  'Podfile.lock',
])

/** A lock file, by exact name: the only change the review may skip entirely. */
export function isLockFile(path: string): boolean {
  return LOCK_FILE_NAMES.has(path.split('/').pop() ?? path)
}
