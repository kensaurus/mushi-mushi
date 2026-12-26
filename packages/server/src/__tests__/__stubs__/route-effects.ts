/**
 * What the code behind each GET route can do besides reading: a call graph over the source, from the
 * route's handler through every function it can reach. It follows imports (dynamic ones too),
 * re-exports and injected `deps`, and names each table written, storage change, AI call, writing
 * database function and call to one of our own functions. It sees what can be reached, not who may.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import ts from 'typescript'

type Fn = ts.Node
interface Module { file: string; sf: ts.SourceFile; fns: Map<string, Fn>; imports: Map<string, [file: string | null, name: string]>; reexports: Array<[file: string | null, names: Map<string, string> | null]> }
export interface GetRoute { path: string; at: string; effects: Map<string, string> }

const AI = new Set(['generateText', 'generateObject', 'streamText', 'streamObject', 'createEmbedding'])
const WRITES = new Set(['insert', 'update', 'upsert', 'delete'])
const STORAGE_WRITES = new Set(['upload', 'update', 'remove', 'move', 'copy', 'createSignedUploadUrl'])
const isFn = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(n) || ts.isFunctionExpression(n)
const names = (b: ts.BindingName): string[] => (ts.isIdentifier(b) ? [b.text] : b.elements.flatMap((e) => (ts.isBindingElement(e) ? names(e.name) : [])))
/** Names each function or block gives to its own parameters and values. */
const ownNames = new WeakMap<ts.Node, Set<string>>()
function namesOf(scope: ts.Node): Set<string> {
  let own = ownNames.get(scope)
  if (!own) {
    own = new Set(ts.isFunctionLike(scope) ? scope.parameters.flatMap((p) => names(p.name)) : [])
    if (ts.isBlock(scope)) for (const st of scope.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (!d.initializer || (!isFn(d.initializer) && !d.initializer.getText().includes('import('))) for (const x of names(d.name)) own.add(x)
    ownNames.set(scope, own)
  }
  return own
}
/** True when the name is a parameter or a value around this place, so it is not the module's function. */
function shadowed(n: ts.Identifier): boolean {
  for (let scope: ts.Node | undefined = n.parent; scope; scope = scope.parent) if (namesOf(scope).has(n.text)) return true
  return false
}
const slash = (p: string) => p.replace(/\\/g, '/')

/** Database functions whose newest definition changes rows or calls out. */
export function writingRpcs(migrations: string): Set<string> {
  const out = new Set<string>()
  for (const f of readdirSync(migrations).filter((x) => x.endsWith('.sql')).sort()) {
    const sql = readFileSync(resolve(migrations, f), 'utf8')
    for (const m of sql.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?(\w+)"?\s*\(([\s\S]*?)(\$\w*\$)([\s\S]*?)\3([^;]*);/gi)) {
      const reads = /\b(stable|immutable)\b/i.test(`${m[2]} ${m[5]}`) || !/\b(insert\s+into|update\s+\S+\s+(?:\w+\s+)?set|delete\s+from|net\.http)/i.test(m[4]!)
      if (reads) out.delete(m[1]!)
      else out.add(m[1]!)
    }
  }
  return out
}

/** `notFollowed`: names of module objects or functions the graph stops at. */
export function getRouteEffects(functionsDir: string, rpcWrites: ReadonlySet<string>, notFollowed: readonly string[] = []): GetRoute[] {
  const modules = new Map<string, Module | null>()

  const load = (file: string): Module | null => {
    const known = modules.get(file)
    if (known !== undefined) return known
    if (!existsSync(file)) { modules.set(file, null); return null }
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const m: Module = { file, sf, fns: new Map(), imports: new Map(), reexports: [] }
    modules.set(file, m)
    const local = (spec: string) => (spec.startsWith('.') ? slash(resolve(dirname(file), spec)) : null)
    const dynamic = (n: ts.Node | undefined) =>
      n && ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0]) ? local(n.arguments[0].text) : null
    const bind = (name: ts.Node, from: string | null) => {
      if (!from) return
      if (ts.isObjectBindingPattern(name)) for (const e of name.elements) m.imports.set(e.name.getText(), [from, (e.propertyName ?? e.name).getText()])
      else if (ts.isIdentifier(name)) m.imports.set(name.text, [from, '*'])
    }
    const visit = (n: ts.Node): void => {
      if (ts.isImportDeclaration(n) && n.importClause && !n.importClause.isTypeOnly) {
        const from = local((n.moduleSpecifier as ts.StringLiteral).text)
        const named = n.importClause.namedBindings
        if (named && ts.isNamedImports(named)) for (const e of named.elements) m.imports.set(e.name.text, [from, (e.propertyName ?? e.name).text])
        if (named && ts.isNamespaceImport(named)) m.imports.set(named.name.text, [from, '*'])
      }
      if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
        const names = n.exportClause && ts.isNamedExports(n.exportClause) ? new Map(n.exportClause.elements.map((e) => [e.name.text, (e.propertyName ?? e.name).text])) : null
        m.reexports.push([local((n.moduleSpecifier as ts.StringLiteral).text), names])
      }
      if (ts.isFunctionDeclaration(n) && n.name && n.body) m.fns.set(n.name.text, n)
      if (ts.isVariableDeclaration(n) && n.initializer) {
        if (ts.isIdentifier(n.name)) {
          // `const f = wrap(async () => …)` counts as the function inside.
          let init: ts.Node = n.initializer
          while (ts.isCallExpression(init) && init.arguments.some(isFn)) init = init.arguments.find(isFn)!
          if (isFn(init) || (ts.isObjectLiteralExpression(init) && n.parent.parent.parent === sf)) m.fns.set(n.name.text, init)
        }
        const init = ts.isAwaitExpression(n.initializer) ? n.initializer.expression : n.initializer
        bind(n.name, dynamic(init))
        // `const [{ a }, { b }] = await Promise.all([import('./a.ts'), import('./b.ts')])`
        const list = ts.isCallExpression(init) ? init.arguments[0] : undefined
        if (ts.isArrayBindingPattern(n.name) && list && ts.isArrayLiteralExpression(list)) n.name.elements.forEach((e, i) => { if (ts.isBindingElement(e)) bind(e.name, dynamic(list.elements[i])) })
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
    return m
  }

  const find = (file: string | null, name: string, depth = 0): [Module, string] | null => {
    const m = file ? load(file) : null
    if (!m || depth > 6) return null
    if (m.fns.has(name)) return [m, name]
    const imported = m.imports.get(name)
    if (imported?.[0]) return find(imported[0], imported[1], depth + 1)
    for (const [from, names] of m.reexports) {
      if (names && !names.has(name)) continue
      const hit = find(from, names ? names.get(name)! : name, depth + 1)
      if (hit) return hit
    }
    return null
  }
  const id = ([m, name]: [Module, string]) => `${m.file}#${name}`

  /** The table (or the expression naming it) of a query chain. */
  const tableOf = (start: ts.Node): string | null => {
    let n = start
    for (;;) {
      if (ts.isCallExpression(n)) {
        if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'from') return n.arguments[0] ? (ts.isStringLiteral(n.arguments[0]) ? n.arguments[0].text : n.arguments[0].getText()) : null
        n = n.expression
      } else if (ts.isPropertyAccessExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isAwaitExpression(n)) n = n.expression
      else return null
    }
  }

  const direct = (m: Module, node: Fn): { effects: Set<string>; edges: Set<string> } => {
    const effects = new Set<string>()
    const edges = new Set<string>()
    const reach = (hit: [Module, string] | null) => { if (hit) edges.add(id(hit)) }
    /** One entry of a deps object: only that function, not everything the object holds. */
    const reachProperty = (om: Module, o: Fn | undefined, name: string): void => {
      if (!o || !ts.isObjectLiteralExpression(o)) return
      for (const p of o.properties) {
        if (ts.isSpreadAssignment(p) && ts.isIdentifier(p.expression)) { const s = find(om.file, p.expression.text); if (s) reachProperty(s[0], s[0].fns.get(s[1]), name) }
        if (!p.name || p.name.getText() !== name) continue
        if (ts.isShorthandPropertyAssignment(p)) reach(find(om.file, name))
        else { const key = `~${o.pos}.${name}`; om.fns.set(key, p); edges.add(id([om, key])) }
      }
    }
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const e = n.expression
        const arg = n.arguments[0]
        const callee = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : ''
        if (AI.has(callee)) effects.add(`AI ${callee}`)
        if (ts.isPropertyAccessExpression(e)) {
          const target = tableOf(e.expression)
          const storage = /\.storage\b/.test(e.expression.getText())
          if (storage && STORAGE_WRITES.has(callee)) effects.add(`storage ${callee}`)
          else if (target && !storage && WRITES.has(callee)) effects.add(`${callee} ${target}`)
          if (callee === 'create' && /messages$/.test(e.expression.getText())) effects.add('AI messages.create')
          if (callee === 'rpc' && arg && ts.isStringLiteral(arg) && rpcWrites.has(arg.text)) effects.add(`rpc ${arg.text}`)
          if (callee === 'invoke' && /functions$/.test(e.expression.getText())) effects.add(`calls ${arg?.getText() ?? '?'}`)
        }
        const own = callee === 'fetch' && arg ? /functions\/v1\/([\w-]+)/.exec(arg.getText()) : null
        if (own) effects.add(`calls ${own[1]}`)
      }
      if (ts.isPropertyAccessExpression(n)) {
        const o = n.expression.getText()
        // An injected `deps.x()`: the default deps of this file, or of the file it imports them from.
        if (/(^|\.)(\w*[dD]eps|d)$/.test(o)) {
          for (const name of [...m.fns.keys(), ...m.imports.keys()].filter((k) => /deps$/i.test(k))) { const hit = find(m.file, name); if (hit) reachProperty(hit[0], hit[0].fns.get(hit[1]), n.name.text) }
        } else if (ts.isIdentifier(n.expression)) {
          const from = m.imports.get(o)
          if (from?.[0] && from[1] === '*') reach(find(from[0], n.name.text))
          const hit = find(m.file, o)
          const object = hit?.[0].fns.get(hit[1])
          if (hit && object && ts.isObjectLiteralExpression(object)) reachProperty(hit[0], object, n.name.text)
        }
      }
      if (ts.isIdentifier(n)) {
        const p = n.parent
        const isName = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n)
        const hit = isName || shadowed(n) ? null : find(m.file, n.text)
        const target = hit?.[0].fns.get(hit[1])
        // Followed by the one entry used, not whole: `object.x`, a `deps = defaultDeps` parameter, and
        // `f(db, defaultDeps)` (f's own `deps.x` leads to the entry).
        const entryOnly = target && ts.isObjectLiteralExpression(target) &&
          ((ts.isPropertyAccessExpression(p) && p.expression === n) || (ts.isParameter(p) && p.initializer === n) || (ts.isCallExpression(p) && p.expression !== n && /deps$/i.test(n.text)))
        if (hit && target !== node && !entryOnly && !notFollowed.includes(n.text)) reach(hit)
      }
      ts.forEachChild(n, visit)
    }
    visit(node)
    return { effects, edges }
  }

  const known = new Map<string, ReturnType<typeof direct>>()
  const info = (key: string) => {
    let hit = known.get(key)
    if (!hit) {
      const at = key.lastIndexOf('#')
      const m = load(key.slice(0, at))!
      known.set(key, (hit = direct(m, m.fns.get(key.slice(at + 1))!)))
    }
    return hit
  }
  /** effect → the way to it, for the message of a failing test. */
  const follow = (m: Module, handler: ts.Node): Map<string, string> => {
    const out = new Map<string, string>()
    const first = direct(m, handler)
    for (const e of first.effects) out.set(e, 'the handler')
    const queue: Array<[string, string[]]> = [...first.edges].map((e) => [e, [e]])
    const seen = new Set(first.edges)
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { effects, edges } = info(next[0])
      for (const e of effects) if (!out.has(e)) out.set(e, next[1].map((x) => x.split('#')[1]).join(' > '))
      for (const e of edges) if (!seen.has(e)) { seen.add(e); queue.push([e, [...next[1], e]]) }
    }
    return out
  }

  const routes: GetRoute[] = []
  const files = readdirSync(resolve(functionsDir, 'api'), { recursive: true }).map((f) => slash(resolve(functionsDir, 'api', String(f)))).filter((f) => f.endsWith('.ts') && !f.includes('.test.'))
  for (const file of files.sort()) {
    const m = load(file)!
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['get', 'on', 'all'].includes(n.expression.name.text) && n.arguments.length >= 2) {
        const where = n.arguments[n.expression.name.text === 'on' ? 1 : 0]!
        const handler = n.arguments[n.arguments.length - 1]!
        const paths = ts.isArrayLiteralExpression(where) ? where.elements : [where]
        for (const p of paths) {
          const text = ts.isStringLiteral(p) ? p.text : ts.isTemplateExpression(p) || (ts.isIdentifier(p) && ts.isArrowFunction(handler)) ? p.getText() : ''
          if (/^[/`$]|^\w+$/.test(text) && !ts.isStringLiteral(handler)) routes.push({ path: text, at: `${basename(file)}:${m.sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`, effects: follow(m, n) })
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(m.sf)
  }
  return routes
}
