#!/usr/bin/env node
/**
 * FILE: scripts/check-migration-edits.mjs
 * PURPOSE: An applied migration is never edited. `supabase db push` runs a
 *          version once; editing its file afterwards changes the repo but not
 *          the hosted database, so the repo stops saying what runs (MB-119:
 *          20260922000019 was edited two months after it was applied, and
 *          hosted kept the old function body).
 *
 * For every migration in packages/server/supabase/migrations and the Helm
 * copies in deploy/helm/migrations, this compares the file's CODE (comments
 * and whitespace stripped) with the version of the file first committed. A
 * file whose code changed fails, unless scripts/migration-edits.json lists it
 * with a reason and the hash of the code it now has. A later edit to a listed
 * file changes that hash and fails again.
 *
 * A fix to an applied migration is a NEW migration. List an edit only when
 * hosted is not affected or already matches (say which in the reason).
 *
 * Needs the full git history (CI checks out with fetch-depth: 0).
 *
 * Usage:
 *   node scripts/check-migration-edits.mjs          # exit 1 on an unlisted edit
 *   node scripts/check-migration-edits.mjs --list   # every edited file, listed or not, with its hash
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const MIGRATION_DIRS = ['packages/server/supabase/migrations', 'deploy/helm/migrations']
export const EXCEPTIONS_FILE = 'scripts/migration-edits.json'

/** SQL code without comments or whitespace, so a reworded comment or a reflow is not an edit. */
export function normalizeSql(sql) {
  return sql
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, '')
}

export function codeHash(sql) {
  return createHash('sha256').update(normalizeSql(sql)).digest('hex').slice(0, 16)
}

/**
 * Edited migrations and whether each is listed.
 * @param {{ files: string[], firstVersion: (path: string) => string | null, current: (path: string) => string, exceptions: Record<string, { reason: string, hash: string }> }} input
 */
export function findEdits({ files, firstVersion, current, exceptions }) {
  const edits = []
  for (const file of files) {
    const first = firstVersion(file)
    if (first == null) continue // not committed yet: a new migration
    const now = current(file)
    if (normalizeSql(first) === normalizeSql(now)) continue
    const hash = codeHash(now)
    const listed = exceptions[file]
    edits.push({ file, hash, listed: !!listed, stale: !!listed && listed.hash !== hash, reason: listed?.reason ?? null })
  }
  return edits
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

/** path -> the commit that first added it (oldest add wins). */
function firstCommits() {
  const out = git(['log', '--reverse', '--diff-filter=A', '--format=%x00%H', '--name-only', '--', ...MIGRATION_DIRS])
  const first = new Map()
  for (const block of out.split('\0').slice(1)) {
    const [hash, ...paths] = block.trim().split('\n')
    for (const p of paths) if (p.endsWith('.sql') && !first.has(p)) first.set(p, hash)
  }
  return first
}

/** Read many blobs in one `git cat-file --batch`. */
function readBlobs(specs) {
  if (specs.length === 0) return new Map()
  const res = spawnSync('git', ['cat-file', '--batch'], { cwd: ROOT, input: specs.join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024 })
  if (res.status !== 0) throw new Error(`git cat-file failed: ${res.stderr}`)
  const buf = res.stdout
  const blobs = new Map()
  let at = 0
  for (const spec of specs) {
    const nl = buf.indexOf(10, at)
    const header = buf.subarray(at, nl).toString('utf8')
    at = nl + 1
    if (header.endsWith(' missing')) {
      blobs.set(spec, null)
      continue
    }
    const size = Number(header.split(' ')[2])
    blobs.set(spec, buf.subarray(at, at + size).toString('utf8'))
    at += size + 1
  }
  return blobs
}

function main() {
  const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true'
  if (shallow) {
    console.error('✗ check-migration-edits: this clone is shallow; it needs the full history (fetch-depth: 0).')
    process.exit(2)
  }
  const files = git(['ls-files', '--', ...MIGRATION_DIRS]).split('\n').filter((f) => f.endsWith('.sql'))
  const first = firstCommits()
  const specs = files.filter((f) => first.has(f)).map((f) => `${first.get(f)}:${f}`)
  const blobs = readBlobs(specs)
  const exceptions = JSON.parse(readFileSync(join(ROOT, EXCEPTIONS_FILE), 'utf8')).edits ?? {}
  const edits = findEdits({
    files,
    firstVersion: (f) => (first.has(f) ? blobs.get(`${first.get(f)}:${f}`) ?? null : null),
    current: (f) => readFileSync(join(ROOT, f), 'utf8'),
    exceptions,
  })
  const missingFiles = Object.keys(exceptions).filter((f) => !files.includes(f))

  if (process.argv.includes('--list')) {
    for (const e of edits) console.log(`${e.listed ? (e.stale ? 'STALE ' : 'listed') : 'EDITED'}  ${e.file}  ${e.hash}  first ${first.get(e.file).slice(0, 9)}`)
  }
  const bad = edits.filter((e) => !e.listed || e.stale)
  for (const e of bad) {
    console.error(
      e.stale
        ? `✗ ${e.file}: listed in ${EXCEPTIONS_FILE}, but its code changed again (now ${e.hash}).`
        : `✗ ${e.file}: its code differs from the version first committed (${first.get(e.file).slice(0, 9)}). An applied migration is never edited: write a new migration, or list this edit with a reason and hash ${e.hash}.`,
    )
  }
  for (const f of missingFiles) console.error(`✗ ${EXCEPTIONS_FILE} lists ${f}, which is not a migration file any more.`)
  if (bad.length || missingFiles.length) process.exit(1)
  console.log(`✅ check-migration-edits: ${files.length} migration files; ${edits.length} edited after their first commit, each listed with a reason.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
