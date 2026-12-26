/**
 * FILE: scripts/check-named-imports.mjs
 * PURPOSE: Every name a file imports from another file of this repo exists there. Vitest strips types
 *          and the server package has no type check, so a test read a constant nobody exports and ran
 *          on `undefined` (found 2026-12-25). Runs inside `pnpm check:residue`.
 *
 * Reads text, not types: `import { a, type B as C } from './x'` and `export { a } from './x'` against
 * the names `./x` declares, lists or passes on with `export *`. Only relative paths to a file git knows;
 * a file whose names can't all be read (`export *` from a package, `export const { a } = …`) is let through.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = /\.(ts|tsx|mts|mjs|js|jsx)$/
const ENDINGS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js']

/** Hits that are no import. Each with its reason; one that no longer occurs is reported, so it goes. */
const NOT_AN_IMPORT = {
  'packages/ux/src/routes-explore.test.ts Route ./types': 'the source of a made-up app inside a string, which the test hands to the route reader',
}

const IMPORT = /(?:^|\n)[ \t]*(?:import|export)\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g
const DECLARED = /export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|function\*?|class|interface|type|enum|namespace)\s+([\w$]+)/g
const LISTED = /export\s+(?:type\s+)?\{([^}]*)\}/g
const PASSED_ON = /export\s+(?:type\s+)?\*\s*(?:as\s+([\w$]+)\s*)?from\s*['"]([^'"]+)/g

/** `a, type B as C` as [name there, name here]. */
const names = (list) =>
  list
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    .split(',')
    .map((part) => part.trim().replace(/^type\s+(?!as\b)/, ''))
    .filter(Boolean)
    .map((part) => { const [there, here = there] = part.split(/\s+as\s+/); return [there, here] })

/**
 * @param {string[]} files paths from the root, with forward slashes
 * @param {(file: string) => string} read
 * @returns {{ checked: number, missing: { file: string, name: string, from: string, target: string }[] }}
 */
export function missingImports(files, read) {
  const known = new Set(files)
  const texts = new Map()
  const text = (file) => texts.get(file) ?? texts.set(file, read(file)).get(file)
  const target = (file, spec) => {
    const base = posix.join(posix.dirname(file), spec)
    const tries = ENDINGS.map((end) => base + end)
    if (base.endsWith('.js')) tries.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`)
    return tries.find((f) => known.has(f)) ?? null
  }
  const done = new Map()
  const exported = (file, seen = []) => {
    if (done.has(file)) return done.get(file)
    const src = text(file)
    const has = new Set([...src.matchAll(DECLARED)].map((m) => m[1]))
    let open = /export\s+(?:const|let|var)\s*[{[]/.test(src)
    for (const m of src.matchAll(LISTED)) for (const [, here] of names(m[1])) has.add(here)
    if (/export\s+default/.test(src)) has.add('default')
    for (const [, as, spec] of src.matchAll(PASSED_ON)) {
      if (as) { has.add(as); continue }
      const next = spec.startsWith('.') ? target(file, spec) : null
      if (!next) { open = true; continue }
      if (next === file || seen.includes(next)) continue
      const more = exported(next, [...seen, file])
      for (const name of more.has) has.add(name)
      open ||= more.open
    }
    const found = { has, open }
    // Inside a circle the list can be short: keep only what was read from its start.
    if (!seen.length) done.set(file, found)
    return found
  }
  const missing = []
  let checked = 0
  for (const file of files) {
    for (const [, list, spec] of text(file).matchAll(IMPORT)) {
      const from = target(file, spec)
      if (!from || !SOURCE.test(from)) continue
      const there = exported(from)
      for (const [name] of names(list)) {
        checked += 1
        if (!there.open && !there.has.has(name)) missing.push({ file, name, from: spec, target: from })
      }
    }
  }
  return { checked, missing }
}

/** The repo's own files. `unused` are exceptions that no longer occur. */
export function checkNamedImports(root = ROOT) {
  const files = execFileSync('git', ['ls-files', '-z', 'apps', 'packages', 'scripts'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((f) => SOURCE.test(f))
  const read = (file) => {
    try {
      return readFileSync(join(root, file), 'utf8')
    } catch (err) {
      // Deleted in the working tree, not yet in git.
      if (err.code === 'ENOENT') return ''
      throw err
    }
  }
  const { checked, missing } = missingImports(files, read)
  const key = (m) => `${m.file} ${m.name} ${m.from}`
  const found = new Set(missing.map(key))
  return { checked, missing: missing.filter((m) => !(key(m) in NOT_AN_IMPORT)), unused: Object.keys(NOT_AN_IMPORT).filter((k) => !found.has(k)) }
}
