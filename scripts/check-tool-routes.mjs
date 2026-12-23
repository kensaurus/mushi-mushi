#!/usr/bin/env node
/**
 * FILE: scripts/check-tool-routes.mjs
 * PURPOSE: Every api route our tools call exists and accepts the key they send.
 *
 * The CLI, the MCP servers (stdio and hosted), the plugins and the other
 * packages that hold an API key write their paths by hand, and their tests mock
 * fetch, which answers any path. So a command could ship that called a route
 * nobody ever wrote, or one that only takes a console session. This check reads
 * the calls from the source and asks the api's own route table
 * (scripts/lib/caller-routes.mjs) about each.
 *
 * What counts as a call: a string or template that is an api path ('/v1/...',
 * `${base}/v1/...`) in one of SURFACES. `${...}` in a path is a value filled in
 * at run time (see routesFor). The method is, in this order: the ending of a
 * helper's name (mushiPut), an upper-case method passed as an argument
 * (call('PATCH', path)), the `method` of the options object next to the path,
 * else GET. A path kept in a variable is followed to the calls that use it in
 * the same block, and on through `${base}/more`. When the method cannot be
 * read, every method the path has must accept the key.
 *
 * The key: an MCP tool holds its catalog scope, a hosted manifest entry its own
 * `scope`. Everywhere else a person chooses the key, so there a call fails only
 * when no key at all can make it.
 *
 * Fails when a call reaches no route or one that refuses the key, unless
 * scripts/tool-routes.json gives the reason, and when a reason there is stale.
 *
 * Run:  pnpm check:tool-routes        (--list prints every call it read)
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { apiRoutes, refusalOf } from './lib/caller-routes.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EXCEPTIONS = 'scripts/tool-routes.json'
const HOSTED_MANIFEST = 'packages/server/supabase/functions/_shared/mcp-hosted-tool-manifest.json'
const MCP_CATALOG = 'packages/mcp/src/catalog.ts'

/** Sources that call the api with a key, next to every packages/plugin-*. The console has check-surface-parity.mjs. */
const SURFACES = [
  'packages/cli/src',
  'packages/mcp/src',
  'packages/mcp-ci/src',
  'packages/server/supabase/functions/mcp',
  'packages/agents/src',
  'packages/inventory-auth-runner/src',
  'packages/node/src',
  'packages/ux/src',
  'packages/verify/src',
  'packages/vscode-extension/src',
]

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const EVERY_SCOPE = [
  'report:write', 'mcp:read', 'mcp:write', 'voice:write', 'runner:write', 'worker:run',
  'ops:write', 'videos:write', 'fixes:merge', 'fixes:dispatch',
]
/** An owner turns these on for a key with mcp:write (ADR 0088); the tools that need one say so. */
const WITH_WRITE = ['fixes:merge', 'fixes:dispatch']

const require = createRequire(new URL('../packages/server/package.json', import.meta.url))

function sourceFiles(root) {
  const plugins = readdirSync(path.join(root, 'packages')).filter((d) => d.startsWith('plugin-')).map((d) => `packages/${d}/src`)
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === '__tests__') continue
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.(ts|mts|mjs)$/.test(name) && !/\.(test|spec|d)\.m?ts$/.test(name)) out.push(full)
    }
  }
  for (const dir of [...SURFACES, ...plugins]) walk(path.join(root, dir))
  return out.map((f) => path.relative(root, f).replace(/\\/g, '/'))
}

/** `/v1/...` when a literal's text is an api path, with or without a base in front; else null. */
export function apiPathIn(text) {
  const m = /^(?:\{\}|https?:\/\/\S*\/functions\/v1\/api)?(\/v1\/\S*)$/.exec(text)
  // `/path${query}`: a value glued to the last segment is the query string.
  return m ? m[1].replace(/([^/{}])\{\}$/, '$1') : null
}

/** Every api call one source file makes: `{ line, path, method, tool }`; method null = not readable. */
export function callsIn(source, file = 'x.ts') {
  const ts = require('typescript')
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const calls = []
  const seen = new Set()

  /** A literal's text with `{}` for each value filled in; null when the node is not a literal. */
  const textOf = (n) => {
    if (ts.isStringLiteralLike(n)) return n.text
    if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => `{}${s.literal.text}`).join('')
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = textOf(n.left)
      return left === null ? null : left + (textOf(n.right) ?? '{}')
    }
    return null
  }

  /** The outermost expression that still is this value: `(x as T)`, `a ? x : y`, `x ?? y`, `new URL(x)`. */
  const outermost = (n) => {
    let p = n.parent
    while (
      p &&
      (ts.isParenthesizedExpression(p) ||
        ts.isAsExpression(p) ||
        ts.isConditionalExpression(p) ||
        (ts.isBinaryExpression(p) && p.operatorToken.kind !== ts.SyntaxKind.EqualsToken) ||
        (ts.isNewExpression(p) && p.expression.getText() === 'URL'))
    ) {
      n = p
      p = p.parent
    }
    return n
  }

  const methodOf = (call) => {
    const verb = /[a-z](Get|Post|Put|Patch|Delete)$/.exec(call.expression.getText())?.[1]
    if (verb) return verb.toUpperCase()
    let sawOptions = false
    for (const arg of call.arguments) {
      if (ts.isStringLiteralLike(arg) && METHODS.has(arg.text)) return arg.text
      if (!ts.isObjectLiteralExpression(arg)) continue
      sawOptions = true
      const prop = arg.properties.find((p) => p.name?.getText() === 'method')
      if (prop) return ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer) ? prop.initializer.text.toUpperCase() : null
    }
    // Options handed over in a variable may carry a method.
    const handedOver = call.arguments.slice(1).some((a) => ts.isIdentifier(a) && /^(init|options|opts)$/.test(a.text))
    return !sawOptions && handedOver ? null : 'GET'
  }

  const toolOf = (n) => {
    for (let p = n.parent; p; p = p.parent) {
      if (ts.isCallExpression(p) && /\bregisterTool$/.test(p.expression.getText()) && p.arguments[0] && ts.isStringLiteralLike(p.arguments[0])) {
        return p.arguments[0].text
      }
    }
    return null
  }

  const add = (at, apiPath, method) => {
    const line = sf.getLineAndCharacterOfPosition(at.getStart()).line + 1
    const key = `${line} ${method} ${apiPath}`
    if (seen.has(key)) return
    seen.add(key)
    calls.push({ line, path: apiPath, method, tool: toolOf(at) })
  }

  /** Records the calls a path reaches: the one it is an argument of, or those of the variable it is kept in. */
  const follow = (n, apiPath, literal, depth = 0) => {
    const node = outermost(n)
    const parent = node.parent
    if (parent && ts.isCallExpression(parent) && parent.arguments.includes(node)) return add(literal, apiPath, methodOf(parent))
    if (depth < 3 && parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      let block = parent.parent
      while (block && !ts.isBlock(block) && !ts.isSourceFile(block)) block = block.parent
      let used = false
      const visitUse = (u) => {
        if (ts.isIdentifier(u) && u.text === parent.name.text && u !== parent.name && !(ts.isPropertyAccessExpression(u.parent) && u.parent.name === u)) {
          // `${base}/uploads`: the template goes on from the path in the variable.
          const template = ts.isTemplateSpan(u.parent) ? u.parent.parent : null
          const opens = template && template.templateSpans[0] === u.parent && template.head.text === ''
          const at = opens ? template : u
          const user = outermost(at).parent
          const asArgument = user && ts.isCallExpression(user) && /fetch|api|call|request|post|get/i.test(user.expression.getText())
          if (asArgument || (user && ts.isVariableDeclaration(user))) {
            used = true
            follow(at, opens ? apiPath + textOf(template).slice(2) : apiPath, opens ? template : literal, depth + 1)
          }
        }
        ts.forEachChild(u, visitUse)
      }
      if (block) visitUse(block)
      if (used) return
    }
    add(literal, apiPath, null)
  }

  const visit = (n) => {
    const text = textOf(n)
    const apiPath = text === null ? null : apiPathIn(text)
    if (apiPath) follow(n, apiPath, n)
    else ts.forEachChild(n, visit)
  }
  visit(sf)
  return calls
}

/** Tool name to the scope its catalog entry names. */
function catalogScopes(root) {
  const scopes = new Map()
  let name = null
  for (const m of readFileSync(path.join(root, MCP_CATALOG), 'utf8').matchAll(/^\s{4}(name|scope):\s*'([^']+)'/gm)) {
    if (m[1] === 'name') name = m[2]
    else if (name) scopes.set(name, m[2])
  }
  return scopes
}

const held = (scope) => (scope === 'mcp:write' ? [scope, ...WITH_WRITE] : [scope])

/** Every call of every surface, each with the scopes its key holds. */
export function allCalls(root = ROOT) {
  const scopeOf = catalogScopes(root)
  const calls = []
  for (const file of sourceFiles(root)) {
    const source = readFileSync(path.join(root, file), 'utf8')
    if (!source.includes('/v1/')) continue
    for (const c of callsIn(source, file)) {
      calls.push({ ...c, file, scopes: scopeOf.has(c.tool) ? held(scopeOf.get(c.tool)) : EVERY_SCOPE })
    }
  }
  const manifest = JSON.parse(readFileSync(path.join(root, HOSTED_MANIFEST), 'utf8'))
  for (const [tool, spec] of Object.entries(manifest)) {
    calls.push({
      file: HOSTED_MANIFEST,
      line: null,
      tool,
      method: spec.method,
      path: spec.path.replace(/\{[^}]*\}/g, '{}'),
      scopes: held(spec.scope),
    })
  }
  return calls
}

/** What an exception calls a call: `METHOD path`, or `* path` when its method cannot be read. */
export const callName = (c) => `${c.method ?? '*'} ${c.path.split('?')[0]}`

/** Problem lines: refused calls without a reason, and reasons nothing needs any more. */
export function problemsOf(calls, exceptions, routes = apiRoutes()) {
  const problems = []
  const used = new Set()
  for (const c of calls) {
    const why = refusalOf(c, routes)
    if (!why) continue
    if (exceptions[c.file]?.[callName(c)]) used.add(`${c.file} ${callName(c)}`)
    else problems.push(`${c.file}${c.line ? `:${c.line}` : ''}${c.tool ? ` (${c.tool})` : ''}\n    ${why}`)
  }
  for (const [file, entries] of Object.entries(exceptions)) {
    for (const [name, reason] of Object.entries(entries)) {
      if (typeof reason !== 'string' || !reason.trim()) problems.push(`${EXCEPTIONS}: "${name}" in ${file} has no reason`)
      else if (!used.has(`${file} ${name}`)) problems.push(`${EXCEPTIONS}: "${name}" in ${file} is stale, no such call is refused any more: remove it`)
    }
  }
  return problems
}

function main() {
  const calls = allCalls()
  if (process.argv.includes('--list')) for (const c of calls) console.log(`${c.file}:${c.line ?? c.tool} ${callName(c)}`)
  const problems = problemsOf(calls, JSON.parse(readFileSync(path.join(ROOT, EXCEPTIONS), 'utf8')).calls)
  if (problems.length) {
    console.error(`check-tool-routes: ${problems.length} problem(s).\n`)
    for (const p of problems) console.error(`  ${p}`)
    console.error(`\nPoint the call at a route that exists and takes the key, or give the reason in ${EXCEPTIONS}.`)
    process.exit(1)
  }
  console.log(`check-tool-routes: ${calls.length} calls, each reaches a route that takes its key (or has its reason).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
