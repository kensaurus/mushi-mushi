/**
 * FILE: packages/cli/src/worker/worktree-files.ts
 * PURPOSE: The one way host code reads a file from a folder that code in the
 *          sandbox could write (ADR 0087): a worktree after an agent ran in
 *          it, or the pictures a fix branch's capture left there.
 *
 *          A path there is only a claim. Its file, or any folder above it,
 *          may be a link, a pipe or a device. So a read checks every folder
 *          from the root down, opens the file without following a link and
 *          without waiting on a pipe, checks the open handle (a regular file,
 *          at most `maxBytes`), and reads from that same handle.
 *
 *          The folder check comes before the open, which is safe because no
 *          code from the sandbox runs while the host reads: every read follows
 *          the end of its sandboxed command, and bubblewrap's process
 *          namespace ends every process the command started with it.
 *
 *          There is no writer here on purpose: host code never writes into
 *          such a folder. What has to change in it changes through git in the
 *          sandbox.
 */

import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync, writeSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const MAX_FILE_BYTES = 1_000_000

/**
 * `use` on a regular file; null when it is not one or is too big. Opened once,
 * without following a link at its last part and without waiting on a pipe,
 * and checked on that same handle: nothing can be swapped in between. Windows
 * has neither flag, but it has no sandbox either: code that ran there already
 * had the person's own access.
 */
function withPlainFile<T>(path: string, maxBytes: number, use: (fd: number, size: number) => T): T | null {
  let fd: number
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0))
  } catch {
    return null
  }
  try {
    const st = fstatSync(fd)
    return st.isFile() && st.size <= maxBytes ? use(fd, st.size) : null
  } finally {
    closeSync(fd)
  }
}

function readPlain(path: string, maxBytes: number): Buffer | null {
  return withPlainFile(path, maxBytes, (fd, size) => {
    const buf = Buffer.alloc(size)
    let off = 0
    while (off < size) {
      const n = readSync(fd, buf, off, size - off, off)
      if (n === 0) break
      off += n
    }
    return buf.subarray(0, off)
  })
}

/** Whether `dir` is `root` or a folder below it reached through real folders only (no link on the way). */
export function isPlainDirInside(root: string, dir: string): boolean {
  const rel = relative(root, dir)
  if (rel === '..' || rel.startsWith(`..${sep}`) || rel === dir) return false
  let at = root
  try {
    for (const part of rel.split(sep).filter(Boolean)) {
      at = join(at, part)
      if (!lstatSync(at).isDirectory()) return false
    }
  } catch {
    return false
  }
  return true
}

/** A file below `root` as bytes, or null when it is missing, not a plain file, reached through a link, or bigger than `maxBytes`. */
export function readBytesInside(root: string, path: string, maxBytes = MAX_FILE_BYTES): Buffer | null {
  return isPlainDirInside(root, join(path, '..')) ? readPlain(path, maxBytes) : null
}

/** Copy a file below `root` to `to` (a new file outside it); false when readBytesInside would refuse it. */
export function copyPlainFile(root: string, path: string, to: string, maxBytes: number): boolean {
  if (!isPlainDirInside(root, join(path, '..'))) return false
  return (
    withPlainFile(path, maxBytes, (fd, size) => {
      const out = openSync(to, 'wx', 0o600)
      try {
        const buf = Buffer.alloc(1024 * 1024)
        for (let off = 0; off < size; ) {
          const n = readSync(fd, buf, 0, Math.min(buf.length, size - off), off)
          if (n === 0) return false
          writeSync(out, buf, 0, n)
          off += n
        }
        return true
      } finally {
        closeSync(out)
      }
    }) ?? false
  )
}

/** readBytesInside, as text. */
export function readTextInside(root: string, path: string, maxBytes = MAX_FILE_BYTES): string | null {
  return readBytesInside(root, path, maxBytes)?.toString('utf8') ?? null
}

/**
 * A file in a worktree no agent wrote to (the code-read audit and the recheck
 * read the base branch, and the audit's model sees it read-only): the last
 * part of the path must not be a link. Folders above it are the repo's own.
 */
export function readWorktreeFile(path: string, maxBytes = MAX_FILE_BYTES): string | null {
  return readPlain(path, maxBytes)?.toString('utf8') ?? null
}
