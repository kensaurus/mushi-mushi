/**
 * Honest test counts: behaviour tests and structural checks, counted apart.
 *
 *   behaviour   runs code and checks what it does.
 *   structural  reads repository files as text (source, SQL, docs, workflows, generated
 *               files) and checks what they say. Useful as ratchets and drift guards, but a
 *               change-detector: it can pass while the behaviour is wrong (Google, "Practical
 *               Mutation Testing at Scale", 2021). A test that does both counts as structural.
 *
 * A test is one `it(...)` / `test(...)` / `Deno.test(...)` call (`.each`, `.skip`, `.only`,
 * `.todo` included). It is structural when its own body, or a top-level helper or value it
 * uses, reads a repository file: `readFileSync`, `readFile`, `readdirSync`, `Deno.readTextFile`,
 * or a Vite `?raw` import. Nothing here deletes or changes a test; it only counts them.
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const require = createRequire(import.meta.url)

export const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mts|js|mjs|cjs)$|_test\.ts$/
const READ_RE = /\breadFileSync\b|\breadFile\s*\(|\breaddirSync\b|\bDeno\.readTextFile(?:Sync)?\b|\bDeno\.readDir(?:Sync)?\b|\bglobSync\b/

/** `it`, `test`, `it.each(...)`, `test.skip`, `Deno.test` … as the call a test is. */
function isTestCall(ts, node) {
  if (!ts.isCallExpression(node)) return false
  let e = node.expression
  // it.each([...])('name', fn): the outer call's expression is itself a call.
  if (ts.isCallExpression(e)) e = e.expression
  while (ts.isPropertyAccessExpression(e)) {
    if (ts.isIdentifier(e.expression) && e.expression.text === 'Deno' && e.name.text === 'test') return true
    if (['skip', 'only', 'todo', 'each', 'concurrent', 'fails', 'sequential', 'skipIf', 'runIf'].includes(e.name.text)) e = e.expression
    else return false
    if (ts.isCallExpression(e)) e = e.expression
  }
  return ts.isIdentifier(e) && (e.text === 'it' || e.text === 'test')
}

/**
 * The tests of one file: `{ behaviour, structural }`. `source` is the file's text.
 */
export function classifyTestFile(source, file = 'x.test.ts') {
  const ts = require('typescript')
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  // Names that hold or produce file text: any declaration or assignment whose text reads a file,
  // to a fixed point (a helper that calls such a helper reads files too).
  const decls = []
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) decls.push({ name: n.name.text, text: n.initializer.getText(sf) })
    else if (ts.isFunctionDeclaration(n) && n.name && n.body) decls.push({ name: n.name.text, text: n.body.getText(sf) })
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) {
      decls.push({ name: n.left.text, text: n.right.getText(sf) })
    } else if (ts.isImportDeclaration(n) && /\?raw['"]$/.test(n.moduleSpecifier.getText(sf)) && n.importClause?.name) {
      decls.push({ name: n.importClause.name.text, text: 'readFileSync' })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  const readers = new Set()
  for (let changed = true; changed; ) {
    changed = false
    for (const d of decls) {
      if (readers.has(d.name)) continue
      if (READ_RE.test(d.text) || [...readers].some((r) => new RegExp(`\\b${r.replace(/\$/g, '\\$')}\\b`).test(d.text))) {
        readers.add(d.name)
        changed = true
      }
    }
  }
  const readerRe = readers.size ? new RegExp(`\\b(?:${[...readers].map((r) => r.replace(/\$/g, '\\$')).join('|')})\\b`) : null
  let behaviour = 0
  let structural = 0
  const walk = (n) => {
    if (isTestCall(ts, n)) {
      const text = n.getText(sf)
      if (READ_RE.test(text) || readerRe?.test(text)) structural++
      else behaviour++
      return // a test inside a test is not another test
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return { behaviour, structural }
}

/** Every tracked test file, with its counts and its area (`packages/server`, `apps/admin`, …). */
export function countTests(root) {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .filter((f) => TEST_FILE_RE.test(f))
  const byArea = new Map()
  let behaviour = 0
  let structural = 0
  let structuralFiles = 0
  for (const f of files) {
    const counts = classifyTestFile(readFileSync(path.join(root, f), 'utf8'), f)
    behaviour += counts.behaviour
    structural += counts.structural
    if (counts.structural > 0) structuralFiles++
    const parts = f.split('/')
    const area = parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0]
    const a = byArea.get(area) ?? { behaviour: 0, structural: 0, files: 0 }
    a.behaviour += counts.behaviour
    a.structural += counts.structural
    a.files++
    byArea.set(area, a)
  }
  return { files: files.length, structuralFiles, behaviour, structural, byArea }
}
