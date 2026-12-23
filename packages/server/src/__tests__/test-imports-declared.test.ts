/**
 * Every package a file under src/ loads must stand in this package's
 * package.json. A leftover copy in a developer's node_modules (a Deno install
 * puts one there) makes such a test pass on that machine and fail on a clean
 * install (2026-12-23: 23 tests of the streamed answers).
 *
 * Read by the TypeScript parser, so a package named in a string or a comment
 * does not count, and neither does a type-only import. `npm:` specifiers go to
 * the aliases and the stub in vitest.config.ts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '..')

/** The packages this source loads when it runs. */
function loadedPackages(file: string, text: string): string[] {
  const found = new Set<string>()
  const add = (node: ts.Node | undefined) => {
    if (!node || !ts.isStringLiteralLike(node)) return
    if (/^(\.|\/|[a-z]+:)/.test(node.text) || isBuiltin(node.text)) return
    found.add(node.text.split('/').slice(0, node.text.startsWith('@') ? 2 : 1).join('/'))
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) add(node.moduleSpecifier)
    if (ts.isExportDeclaration(node) && !node.isTypeOnly) add(node.moduleSpecifier)
    if (ts.isCallExpression(node)) {
      const called = node.expression
      const loads = called.kind === ts.SyntaxKind.ImportKeyword || /^(require|(vi|vitest)\.importActual)$/.test(called.getText())
      if (loads) add(node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true))
  return [...found]
}

it('finds a loaded package, and only that', () => {
  const text = [
    "import a from 'one/sub'", "import type { B } from 'two'", "export { c } from '@three/four/five'", "const d = await import('six')",
    "const e = require('seven')", "vi.mock('eight', async () => vi.importActual<typeof X>('nine'))", "// import f from 'ten'", "const g = \"import h from 'eleven'\"",
    "import fs from 'node:fs'", "import path from 'path'", "import { z } from 'npm:zod@3'", "import i from './local.ts'",
  ].join('\n')
  expect(loadedPackages('x.ts', text)).toEqual(['one', '@three/four', 'six', 'seven', 'nine'])
})

it('loads only packages that package.json declares', () => {
  const pkg = JSON.parse(readFileSync(path.join(SRC, '..', 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>
  const declared = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }))
  const undeclared = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) => loadedPackages(f, readFileSync(path.join(SRC, f), 'utf8')).filter((p) => !declared.has(p)).map((p) => `${f.replaceAll('\\', '/')}: ${p}`))
  expect(undeclared).toEqual([])
})
