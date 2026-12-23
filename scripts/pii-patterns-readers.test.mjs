// packages/core/src/pii-patterns.json has two readers. A pattern with a group also matches words
// without a hit, so a reader that uses it with a plain replace would remove ordinary words.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage'])
const CODE = /\.(?:[cm]?[jt]sx?|dart|kt|java|swift|gradle|py|sh)$/

function* codeFiles(dir) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue
    const file = `${dir}/${entry.name}`
    if (entry.isDirectory()) yield* codeFiles(file)
    else if (entry.isFile() && CODE.test(entry.name)) yield file
  }
}

test('only the core scrubber and the Flutter generator read the pattern list', () => {
  const naming = ['apps', 'packages', 'scripts', 'tools'].flatMap((dir) => [...codeFiles(dir)]).filter((file) => /pii-patterns(?:\.json|['"`])/.test(readFileSync(path.join(ROOT, file), 'utf8')))
  assert.deepEqual(
    naming.sort(),
    [
      'packages/core/src/pii-scrubber.ts',
      'packages/flutter/lib/src/api_client.dart', // a comment; it uses the generated copy
      'packages/flutter/lib/src/pii_patterns.g.dart', // the generated copy
      'packages/flutter/test/pii_patterns_test.dart',
      'scripts/generate-flutter-pii-patterns.mjs',
      'scripts/pii-patterns-readers.test.mjs',
    ],
    'A new file names pii-patterns.json. Read a pattern with a group as scrub() in packages/core/src/pii-scrubber.ts does, never with a plain replace, then add the file here.',
  )
})
