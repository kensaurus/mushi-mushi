/**
 * How host code reads a file a sandbox could have written: opened once,
 * checked on that handle (CodeQL 518), and never through a link, a pipe or a
 * folder. Marker files in a temp folder.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { copyPlainFile, readBytesInside, readTextInside, readWorktreeFile } from './worktree-files.js'

const posix = process.platform !== 'win32'
let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

it('reads a plain file, and nothing too big', () => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-files-'))
  writeFileSync(join(dir, 'a.txt'), 'plain')
  expect(readWorktreeFile(join(dir, 'a.txt'))).toBe('plain')
  expect(readTextInside(dir, join(dir, 'a.txt'))).toBe('plain')
  expect(readBytesInside(dir, join(dir, 'a.txt'), 4)).toBeNull()
  mkdirSync(join(dir, 'folder'))
  expect(readWorktreeFile(join(dir, 'folder'))).toBeNull()
  expect(readWorktreeFile(join(dir, 'missing'))).toBeNull()
})

it.skipIf(!posix)('reads nothing through a link, and waits on no pipe', () => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-files-'))
  writeFileSync(join(dir, 'secret'), 'secret')
  const inside = join(dir, 'wt')
  mkdirSync(inside)
  symlinkSync(join(dir, 'secret'), join(inside, 'link.txt'))
  symlinkSync(dir, join(inside, 'up'))
  execFileSync('mkfifo', [join(inside, 'pipe')])
  const started = Date.now()
  for (const p of ['link.txt', 'up/secret', 'pipe']) {
    // readWorktreeFile checks only the file itself: it reads base-branch checkouts no agent wrote.
    if (p !== 'up/secret') expect(readWorktreeFile(join(inside, p)), p).toBeNull()
    expect(readTextInside(inside, join(inside, p)), p).toBeNull()
    expect(copyPlainFile(inside, join(inside, p), join(dir, `copy-${p.replace('/', '-')}`), 1024), p).toBe(false)
  }
  expect(Date.now() - started).toBeLessThan(2000)
})
