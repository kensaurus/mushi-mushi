import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Where `dir` sits in its git repo: `packages/web/src/`, or `''` for the top
 * folder. Null outside a repo, or when git cannot say. Git works it out itself
 * (rather than from the top folder's path), so links, short Windows names and
 * upper or lower case in `dir` do not matter.
 */
export function repoPrefix(dir: string): string | null {
  // A git hook sets these for its own repo; `dir` decides here.
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, ...env } = process.env
  try {
    return execFileSync('git', ['rev-parse', '--show-prefix'], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .replace(/\r?\n$/, '')
  } catch {
    return null
  }
}

/** The path the index stores for a file, from its path inside the uploaded folder. */
export function indexedPath(prefix: string | null, relative: string): string {
  return (prefix ?? '') + relative.replaceAll('\\', '/')
}

/**
 * The path an older version stored this file under: from the named folder, without the folder
 * itself. Null when that is the path of today, or when the repo has a file of its own there.
 */
export function formerIndexedPath(dir: string, prefix: string | null, relative: string): string | null {
  if (!prefix) return null
  // Up from the real folder: `..` from a link leads somewhere else.
  const top = join(realpathSync(dir), ...prefix.split('/').filter(Boolean).map(() => '..'))
  return existsSync(join(top, relative)) ? null : indexedPath('', relative)
}
