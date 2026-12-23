/**
 * FILE: packages/server/src/__tests__/model-calls-recorded.test.ts
 * PURPOSE: Every model call in edge code is recorded through the shared
 *          recorder (llm-usage.ts / telemetry.ts). The recorder writes the
 *          `llm_invocations` row that Costs, the budget and the trace of the
 *          call hang on, so a call that skips it is seen nowhere.
 *
 *          The scan reads the source: it starts at the calls that reach a
 *          model (the AI SDK, the Anthropic client, a model endpoint's URL). A
 *          helper that hands its result back unrecorded counts as a model call
 *          itself, so whoever uses it must record it. A new function that
 *          forgets the recorder fails here, named with file and line.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const FUNCTIONS = fileURLToPath(new URL('../../supabase/functions/', import.meta.url))

const SDK_CALLS = new Set(['generateObject', 'generateText', 'streamObject', 'streamText'])
const MODEL_URL = /(\/chat\/completions|\/v1\/messages|\/v1\/responses|\/embeddings|\/audio\/(speech|transcriptions)|\/alpha\/decisions|\/invoke)$/
/** A file without any of these cannot start a model call. */
const STARTS = /generateObject|generateText|streamObject|streamText|\.messages\.|\/completions|\/messages|\/responses|\/embeddings|\/audio\/|\/decisions|\/invoke/
const RECORDERS = new Set(['withLlmUsage', 'recordLlmUsage', 'logLlmInvocation'])

function edgeSources(dir = FUNCTIONS, out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) edgeSources(p, out)
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.set(relative(FUNCTIONS, p).split(sep).join('/'), readFileSync(p, 'utf8'))
  }
  return out
}

function calledName(e: ts.Expression): string {
  return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ''
}

/** The named function (or module constant) a node belongs to; null for a route handler or module code. */
function owner(node: ts.Node): { body: ts.Node; name: string | null } {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) return { body: p, name: p.name?.getText() ?? null }
    if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) {
      if (ts.isVariableDeclaration(p.parent)) return { body: p, name: p.parent.name.getText() }
      // `app.post('/path', async (c) => …)` and `Deno.serve(…)`: nobody else can call it.
      const call = p.parent
      if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && /^(app|Deno)$/.test(call.expression.expression.getText())) return { body: p, name: null }
    }
    if (ts.isVariableDeclaration(p) && ts.isSourceFile(p.parent.parent.parent)) return { body: p, name: p.name.getText() }
  }
  return { body: node.getSourceFile(), name: null }
}

/** Model calls no recorder sees, as `file:line call`. */
function unrecordedModelCalls(sources: Map<string, string>): string[] {
  type File = { path: string; text: string; sf: ts.SourceFile; recorders: Set<string> }
  const each = (root: ts.Node, visit: (n: ts.Node) => void) => {
    visit(root)
    ts.forEachChild(root, (n) => each(n, visit))
  }
  const parsed = new Map<string, File>()
  const file = (path: string): File => {
    const known = parsed.get(path)
    if (known) return known
    const text = sources.get(path)!
    const f: File = { path, text, sf: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true), recorders: new Set(RECORDERS) }
    // `recordEmbeddingCall` and friends: a local record… function that ends at the recorder.
    each(f.sf, (n) => {
      if (!ts.isFunctionDeclaration(n) || !n.name || !n.name.text.startsWith('record')) return
      each(n, (x) => { if (ts.isCallExpression(x) && RECORDERS.has(calledName(x.expression))) f.recorders.add(n.name!.text) })
    })
    parsed.set(path, f)
    return f
  }

  const recordedIn = (f: File, node: ts.Node, body: ts.Node): boolean => {
    for (let p = node.parent; p && p !== body.parent; p = p.parent) {
      if (ts.isCallExpression(p) && calledName(p.expression) === 'withLlmUsage') return true
    }
    // withLlmUsage records only what it wraps; the others record what their function did.
    let found = false
    each(body, (x) => {
      if (!ts.isCallExpression(x)) return
      const name = calledName(x.expression)
      if (name !== 'withLlmUsage' && f.recorders.has(name)) found = true
    })
    return found
  }

  /** Where a helper is used: in its own file, and in the files that import that file. */
  const usesOf = (home: File, name: string, own: ts.Node): Array<{ f: File; node: ts.Node }> => {
    const uses: Array<{ f: File; node: ts.Node }> = []
    const module = basename(home.path)
    for (const [path, text] of sources) {
      // An index.ts is a function's entry file: nothing imports it.
      if (path !== home.path && (module === 'index.ts' || !text.includes(`/${module}'`))) continue
      if (!text.includes(name)) continue
      const f = file(path)
      const visit = (n: ts.Node) => {
        // The helper calling itself is not a use.
        if (n === own) return
        const p = n.parent
        if (ts.isIdentifier(n) && n.text === name && !((ts.isVariableDeclaration(p) || ts.isMethodSignature(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p)) && p.name === n) && !ts.isImportSpecifier(p) && !ts.isBindingElement(p)) uses.push({ f, node: n })
        ts.forEachChild(n, visit)
      }
      visit(f.sf)
    }
    return uses
  }

  const known = new Map<ts.Node, boolean>()
  const isRecorded = (f: File, node: ts.Node): boolean => {
    const { body, name } = owner(node)
    if (recordedIn(f, node, body)) return true
    if (!name) return false
    if (!known.has(body)) {
      known.set(body, true)
      const uses = usesOf(f, name, body)
      known.set(body, uses.length > 0 && uses.every((u) => isRecorded(u.f, u.node)))
    }
    return known.get(body)!
  }

  const problems = new Set<string>()
  for (const [path, text] of sources) {
    if (!STARTS.test(text)) continue
    const f = file(path)
    const report = (n: ts.Node, what: string) => {
      if (!isRecorded(f, n)) problems.add(`${path}:${f.sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${what}`)
    }
    each(f.sf, (n) => {
      if (ts.isCallExpression(n)) {
        const name = calledName(n.expression)
        if (SDK_CALLS.has(name) || (/^(create|stream|parse)$/.test(name) && n.expression.getText().endsWith(`.messages.${name}`))) report(n, name)
      }
      const url = ts.isStringLiteralLike(n) ? n.text : ts.isTemplateExpression(n) ? n.templateSpans[n.templateSpans.length - 1].literal.text : ''
      // `url.endsWith('/chat/completions')` only looks at a call somebody else makes.
      if (MODEL_URL.test(url) && !(ts.isCallExpression(n.parent) && /^(endsWith|includes)$/.test(calledName(n.parent.expression)))) report(n, url)
    })
  }
  return [...problems].sort()
}

const edge = edgeSources()

describe('model calls are recorded', () => {
  it('every model call in edge code goes through the shared recorder', () => {
    expect(unrecordedModelCalls(edge)).toEqual([])
  }, 60_000)

  it('names a new call that forgets the recorder, in a handler, a helper and a raw fetch', () => {
    const found = unrecordedModelCalls(new Map([
      ['a/index.ts', "Deno.serve(async () => { await generateText({ prompt: 'x' }) })"],
      ['b/index.ts', "import { ask } from '../_shared/ask.ts'\nDeno.serve(async () => {\n  await ask()\n})"],
      ['_shared/ask.ts', "export async function ask() { return (await import('./ai-sdk.ts')).generateObject({}) }"],
      ['c/index.ts', "async function call(base: string) { return fetch(`${base}/v1/messages`) }\nDeno.serve(() => call('x'))"],
      ['d/index.ts', "Deno.serve(async () => {\n  await withLlmUsage(db, ctx, () => generateText({}))\n  await generateText({})\n})"],
    ]))
    expect(found.map((p) => p.split(' ')[0])).toEqual(['_shared/ask.ts:1', 'a/index.ts:1', 'c/index.ts:1', 'd/index.ts:3'])
  })

  it('accepts a call wrapped by the recorder, recorded after it, or recorded by the caller', () => {
    expect(unrecordedModelCalls(new Map([
      ['a/index.ts', 'Deno.serve(() => withLlmUsage(db, ctx, () => generateText({})))'],
      ['b/index.ts', 'async function call() { return generateText({}) }\nDeno.serve(async () => { const r = await call(); void recordLlmUsage(db, ctx, { result: r }) })'],
    ]))).toEqual([])
  })

  it('only the recorder writes cost rows', () => {
    const writers = [...edge].filter(([, text]) => /from\('llm_invocations'\)\s*\.(insert|upsert)\(/.test(text)).map(([path]) => path).sort()
    expect(writers).toEqual([
      // An answer from a model on the app's own worker: the server calls no model, and it costs 0.
      '_shared/local-infer.ts',
      '_shared/telemetry.ts',
    ])
  })
})
