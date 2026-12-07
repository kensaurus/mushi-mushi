/**
 * removeStoredFiles is the one way to delete a person's or an app's files from
 * storage; the guard keeps other code from deleting them itself.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { removeStoredFiles } from '../../supabase/functions/_shared/storage-remove.ts'

function storage(error: { message: string } | null = null) {
  const removed: string[][] = []
  const db = { storage: { from: () => ({ remove: async (keys: string[]) => (removed.push(keys), error ? { data: null, error } : { data: keys.map((name) => ({ name })), error: null }) }) } }
  return { db: db as never, removed }
}

describe('removeStoredFiles', () => {
  it('deletes the files and answers what remove() answered', async () => {
    const { db, removed } = storage()
    expect(await removeStoredFiles(db, 'screenshots', ['p/a.png', 'p/b.png'])).toEqual({ data: [{ name: 'p/a.png' }, { name: 'p/b.png' }], error: null })
    expect(removed).toEqual([['p/a.png', 'p/b.png']])
  })

  it('passes a failure on, and asks nothing for no files', async () => {
    expect(await removeStoredFiles(storage({ message: 'denied' }).db, 'screenshots', ['p/a.png'])).toEqual({ data: null, error: { message: 'denied' } })
    const { db, removed } = storage()
    expect(await removeStoredFiles(db, 'screenshots', [])).toEqual({ data: [], error: null })
    expect(removed).toEqual([])
  })
})

describe('every delete of a person\'s or an app\'s files goes through removeStoredFiles', () => {
  const ROOT = resolve(__dirname, '../../supabase/functions')
  const files: Array<{ rel: string; text: string }> = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p) }
      else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) files.push({ rel: relative(ROOT, p).split('\\').join('/'), text: readFileSync(p, 'utf8') })
    }
  }
  walk(ROOT)
  const DIRECT = /storage\??\.from\([^)]*\)\.remove\(/g
  // Files that still call remove() themselves, how often, and why.
  const OWN_REMOVE: Record<string, [number, string]> = {
    '_shared/storage-remove.ts': [2, 'the helper itself, and its doc comment'],
    'api/routes/radar.ts': [1, "advice text for the customer's own app, not a delete"],
    '_shared/radar/repo-scan-core.ts': [1, "advice text for the customer's own app, not a delete"],
    '_shared/radar/supabase-detectors.ts': [1, "advice text for the customer's own app, not a delete"],
    'retention-sweep/index.ts': [4, 'QA evidence and UX captures past their window: app screens, read through links of at most an hour'],
    '_shared/home-thumbnail.ts': [1, "an app's own home-page thumbnail, replaced by a newer one"],
    '_shared/release-kit-db.ts': [2, 'release kit assets the owner replaced or removed: app screens and clips'],
    '_shared/ux-baseline-pin.ts': [2, 'a pinned UX baseline copy, moved within the same bucket'],
  }
  it('no other file deletes storage files itself', () => {
    const found = Object.fromEntries(files.map((f) => [f.rel, (f.text.match(DIRECT) ?? []).length]).filter(([, n]) => (n as number) > 0))
    expect(found).toEqual(Object.fromEntries(Object.entries(OWN_REMOVE).map(([k, [n]]) => [k, n])))
  })

  it('the project-files sweep, report files, erasure, report delete and voice audio use the helper', () => {
    for (const rel of ['_shared/project-files.ts', '_shared/report-objects.ts', '_shared/run-subject-erasure.ts', 'api/routes/report-delete.ts', '_shared/voice-intake.ts', '_shared/storage.ts']) {
      expect(files.find((f) => f.rel === rel)!.text, rel).toMatch(/removeStoredFiles\(/)
    }
  })
})
