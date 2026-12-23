/**
 * A pattern with the g or y flag remembers where its last match ended. Shared between calls, its
 * `.test()` and `.exec()` start there, so the same text can give another answer the second time.
 * Such a pattern needs `lastIndex` set in the function that uses it; or use `text.search(pattern)`,
 * `matchAll`, or no g flag.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../../..')
const LIST_METHODS = new Set(['some', 'every', 'filter', 'find', 'findIndex', 'findLast', 'map', 'flatMap', 'forEach', 'reduce'])

const stem = (file: string) => file.replace(/\.(ts|tsx|js|mjs)$/, '')
const unwrap = (n: ts.Expression): ts.Expression =>
  ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) ? unwrap(n.expression) : n
const parents = function* (n: ts.Node) {
  for (let p = n.parent; p; p = p.parent) yield p
}
const some = (n: ts.Node, hit: (x: ts.Node) => boolean): boolean => hit(n) || !!ts.forEachChild(n, (c) => some(c, hit) || undefined)

/** A regular expression that keeps a position: /x/g, /x/y, new RegExp(x, 'g'). */
function keepsPosition(n: ts.Node): boolean {
  if (ts.isRegularExpressionLiteral(n)) return /[gy]/.test(n.text.slice(n.text.lastIndexOf('/') + 1))
  if (!(ts.isNewExpression(n) || ts.isCallExpression(n)) || n.expression.getText() !== 'RegExp') return false
  const flags = n.arguments?.[1]
  return !!flags && ts.isStringLiteralLike(flags) && /[gy]/.test(flags.text)
}

/** The names a file's top level gives to such patterns, or to a list or object holding one. */
function sharedNames(sf: ts.SourceFile, known: Set<string>): Set<string> {
  const names = new Set(known)
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) {
      if (!d.initializer || !ts.isIdentifier(d.name)) continue
      const holds = (n: ts.Node): boolean =>
        !ts.isFunctionLike(n) && (keepsPosition(n) || (ts.isIdentifier(n) && names.has(n.text)) || (!ts.isCallExpression(n) && !!ts.forEachChild(n, (c) => holds(c) || undefined)))
      if (holds(d.initializer)) names.add(d.name.text)
    }
  }
  return names
}

/** The name at the start of `A`, `A.b`, `A[0]`, `[...A]`. */
function rootName(n: ts.Expression): string | null {
  const e = unwrap(n)
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return rootName(e.expression)
  return null
}

const binds = (b: ts.BindingName, name: string): boolean =>
  ts.isIdentifier(b) ? b.text === name : b.elements.some((e) => !ts.isOmittedExpression(e) && binds(e.name, name))

/** The shared pattern or list a name inside a function stands for, or null. */
function origin(name: string, at: ts.Node, shared: Set<string>): string | null {
  for (const p of parents(at)) {
    if (ts.isForOfStatement(p) && ts.isVariableDeclarationList(p.initializer) && p.initializer.declarations.some((d) => binds(d.name, name))) {
      const list = rootName(p.expression)
      return list && origin(list, p, shared)
    }
    if (ts.isFunctionLike(p) && p.parameters.some((a) => binds(a.name, name))) {
      const call = p.parent
      if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || !LIST_METHODS.has(call.expression.name.text)) return null
      const list = rootName(call.expression.expression)
      return list && origin(list, call, shared)
    }
    if (ts.isBlock(p)) {
      for (const st of p.statements) {
        if (!ts.isVariableStatement(st)) continue
        const d = st.declarationList.declarations.find((x) => binds(x.name, name))
        if (!d) continue
        const from = d.initializer && rootName(d.initializer)
        return from && from !== name ? origin(from, st, shared) : null
      }
    }
  }
  return shared.has(name) ? name : null
}

/** `line: call` for each use that starts where the last one ended. */
function uses(sf: ts.SourceFile, shared: Set<string>): string[] {
  const out: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['test', 'exec'].includes(n.expression.name.text)) {
      const root = rootName(n.expression.expression)
      const fn = [...parents(n)].filter(ts.isFunctionLike).at(-1)
      const sets = (x: ts.Node) => ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken && x.left.getText().endsWith('.lastIndex')
      if (root && origin(root, n, shared) && !(fn && some(fn, sets))) out.push(`${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${n.getText()}`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

const parse = (file: string, source: string) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
const check = (source: string) => {
  const sf = parse('x.ts', source)
  return uses(sf, sharedNames(sf, new Set()))
}

describe('the check itself', () => {
  it('finds a shared pattern used directly, from a list, and through a name', () => {
    expect(check('const A = /a/g\nfunction f(t: string) { return A.test(t) }')).toEqual(['2: A.test(t)'])
    expect(check('const L = [{ p: /a/gi }]\nfunction f(t: string) { for (const { p } of L) if (p.test(t)) return 1 }')).toHaveLength(1)
    expect(check('const L = [/a/g]\nconst f = (t: string) => L.some((p) => p.test(t))')).toHaveLength(1)
    expect(check("const L = [{ p: new RegExp('a', 'y') }] as const\nconst f = (t: string) => L.filter((x) => x.p.exec(t))")).toHaveLength(1)
    expect(check('const A = /a/g\nconst L = [A]\nfunction f(t: string) { const p = L[0]!; return p.test(t) }')).toHaveLength(1)
  })

  it('accepts the safe ways', () => {
    expect(check('const A = /a/i\nconst f = (t: string) => A.test(t)')).toEqual([])
    expect(check('const A = /a/g\nfunction f(t: string) { A.lastIndex = 0; return A.test(t) }')).toEqual([])
    expect(check('const A = /a/g\nfunction f(t: string) { return t.search(A) !== -1 || t.replace(A, "") }')).toEqual([])
    expect(check('const A = /a/g\nfunction f(t: string) { const B = new RegExp(A.source); return B.test(t) }')).toEqual([])
    expect(check('const re = /a/g\nconst L = [/b/]\nconst f = (t: string) => L.some((re) => re.test(t))')).toEqual([])
    expect(check('function f(t: string) { const re = /a/g; while (re.exec(t)) t += "" }')).toEqual([])
  })
})

it('no shared pattern in the server, the MCP server, the CLI or the SDKs starts where its last match ended', () => {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', 'packages/server/supabase/functions/*.ts', 'packages/*/src/*.ts', 'packages/*/src/*.tsx'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .filter((f) => f && !/\.test\.tsx?$|\.d\.ts$|\/__tests__\//.test(f))
  expect(files.length).toBeGreaterThan(500)
  const parsed = new Map<string, ts.SourceFile>()
  for (const f of files) {
    const source = readFileSync(path.join(ROOT, f), 'utf8')
    // Only a file that names a g or y flag, or calls test or exec, can matter.
    if (/\.(?:test|exec)\(|\/[a-z]*[gy][a-z]*\b|RegExp\(/.test(source)) parsed.set(stem(f), parse(f, source))
  }
  const own = new Map([...parsed].map(([f, sf]) => [f, sharedNames(sf, new Set())]))
  const found: string[] = []
  for (const [f, sf] of parsed) {
    const known = new Set<string>()
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.moduleSpecifier.text.startsWith('.')) continue
      const from = own.get(stem(path.posix.join(path.posix.dirname(f), st.moduleSpecifier.text)))
      const names = st.importClause?.namedBindings
      if (!from || !names || !ts.isNamedImports(names)) continue
      for (const e of names.elements) if (from.has((e.propertyName ?? e.name).text)) known.add(e.name.text)
    }
    for (const use of uses(sf, sharedNames(sf, known))) found.push(`${sf.fileName}:${use}`)
  }
  expect(found).toEqual([])
}, 120_000)
