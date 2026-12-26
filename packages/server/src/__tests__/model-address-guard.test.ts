/**
 * FILE: packages/server/src/__tests__/model-address-guard.test.ts
 * PURPOSE: Every call of a model or embedding provider goes through a place
 *          that reads the app's AI privacy setting (ADR 0096):
 *          withLlmFailover / withAnthropicOrOpenAi / withPlatformRoute
 *          (llm-failover.ts), createEmbedding and its siblings
 *          (embeddings.ts), or a key resolved under runWithKeyPrivacy.
 *
 * Three scans over all Edge Function sources (comments and imports ignored):
 *   1. provider addresses and model paths written in code, counted per file;
 *   2. SDK clients and Claude calls, in files that use none of those places;
 *   3. calls of those places that name no app.
 * Each has a list with a reason per file. A new direct call fails here until
 * it goes through one of the places, or is listed with the reason it may not.
 * Who may look up a key at all is openrouter-privacy.test.ts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import ts from 'typescript'

const ROOT = resolve(__dirname, '../../supabase/functions')

/** A model provider's address (Bedrock's is a template: `https://bedrock.${region}…`). */
const PROVIDER =
  /https?:\/\/(?!(?:platform|console|docs|help|www)\.)(?:[\w-]+\.)*(?:openai\.com|openrouter\.ai|anthropic\.com|together\.(?:xyz|ai)|fireworks\.ai|groq\.com|deepseek\.com|mistral\.ai|cohere\.(?:com|ai)|x\.ai|perplexity\.ai|voyageai\.com|deepgram\.com|assemblyai\.com|elevenlabs\.io|replicate\.com|huggingface\.co|fal\.(?:ai|run)|generativelanguage\.googleapis\.com|openai\.azure\.com)(?:[/:?]|$)|https:\/\/bedrock[\w-]*\.|aiplatform\.googleapis\.com/
/** A path that runs a model or hands a provider data, whatever the host. */
const MODEL_PATH =
  /\/(?:embeddings|chat\/completions|v1\/(?:messages|responses|completions|files)|audio\/(?:transcriptions|translations|speech)|images\/(?:generations|edits)|moderations|rerank|fine_tuning|model-customization-jobs)(?:[/?]|$)|^\/(?:messages|responses|completions)$|\/invoke(?:-with-response-stream)?$|:(?:generateContent|streamGenerateContent|predict)$/

const CLIENTS = new Set(['openAiProvider', 'createOpenAI', 'createAnthropic', 'createAnthropicProvider', 'claudeGenerateObject', 'claudeGenerateText', 'claudeStreamObject', 'claudeStreamText'])
const SDK_CLASSES = new Set(['Anthropic', 'OpenAI', 'Together', 'GoogleGenerativeAI', 'GoogleGenAI', 'BedrockRuntimeClient', 'CohereClient', 'Mistral', 'Groq'])
const GUARDS = new Set(['withLlmFailover', 'withAnthropicOrOpenAi', 'withPlatformRoute', 'runWithKeyPrivacy'])
const EMBEDDERS = new Set(['createEmbedding', 'createEmbeddingBatch', 'generateAndStoreEmbedding'])

interface Found { addresses: number; clients: number; guarded: boolean; noApp: number }

function scan(src: string): Found {
  const out: Found = { addresses: 0, clients: 0, guarded: false, noApp: 0 }
  const sf = ts.createSourceFile('x.ts', src, ts.ScriptTarget.Latest, true)
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) {
      // '/files' alone is an upload; `${pr}/files` is a page of a pull request.
      if (PROVIDER.test(n.text) || MODEL_PATH.test(n.text) || (n.text === '/files' && ts.isStringLiteralLike(n))) out.addresses++
    } else if (ts.isNewExpression(n) && SDK_CLASSES.has(n.expression.getText(sf))) {
      out.clients++
    } else if (ts.isCallExpression(n)) {
      const name = n.expression.getText(sf).split('.').pop()!
      if (CLIENTS.has(name)) out.clients++
      if (GUARDS.has(name)) out.guarded = true
      if (name === 'withPlatformRoute' && /^null$|\?\? *null$/.test(n.arguments[1]?.getText(sf) ?? '')) out.noApp++
      if (EMBEDDERS.has(name) && !n.arguments.some(namesApp)) out.noApp++
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** An options object with `projectId`, or options handed through from a caller. */
function namesApp(arg: ts.Expression, i: number): boolean {
  if (i === 0) return false
  if (!ts.isObjectLiteralExpression(arg)) return ts.isIdentifier(arg) || ts.isPropertyAccessExpression(arg)
  return arg.properties.some((p) => ts.isSpreadAssignment(p) || (p.name && ts.isIdentifier(p.name) && p.name.text === 'projectId'))
}

/** Provider addresses in code: how many the file has, and why each call is fine. */
const ADDRESSES: Record<string, [count: number, reason: string]> = {
  '_shared/byok.ts': [2, 'base addresses of keys; the key lookup reads the setting'],
  '_shared/byok-validation.ts': [3, 'tests a key somebody saves: lists models or reads the key; no app data'],
  '_shared/connectors/llm-usage.ts': [2, 'reads cost reports; no app data'],
  '_shared/embeddings-gateway.ts': [1, 'the default base address for embeddings.ts'],
  '_shared/embeddings.ts': [2, 'reads the setting before every request (resolveOpenAiUncached)'],
  '_shared/fine-tune-files.ts': [2, 'cancels a job and deletes its file; sends no app data'],
  '_shared/fine-tune-vendor.ts': [11, 'reads the setting before it sends data (resolveOpenAIKey, assertBedrockAllowed)'],
  '_shared/integration-probes.ts': [4, 'health checks of a key; no app data'],
  '_shared/openai-compat.ts': [1, 'compares a path to add request fields; the key comes from the caller'],
  '_shared/provider-credits.ts': [1, "reads a key's credit; no app data"],
  '_shared/route-request-params.ts': [1, 'compares a path to add the privacy fields'],
  '_shared/stt.ts': [2, 'runs inside withLlmFailover'],
  '_shared/vendor-cost.ts': [1, 'compares a path to read the cost of an answer'],
  'api/routes/anthropic-models.ts': [1, 'lists models; no app data'],
}

/** Files with a client and none of the places above. */
const CLIENTS_ELSEWHERE: Record<string, string> = {
  '_shared/ai-sdk.ts': 'defines createAnthropic; the caller passes the key',
  '_shared/claude-messages.ts': 'defines the Claude calls; the caller passes the key',
  '_shared/openai-compat.ts': 'defines openAiProvider; the caller passes the key',
}

/** Calls that name no app. */
const NO_APP: Record<string, [count: number, reason: string]> = {
  'api/routes/ask-mushi.ts': [1, 'a general question with no app open'],
  'console-knowledge-build/index.ts': [2, "Mushi Mushi's own help texts"],
}

const found = (() => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return []
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : name.endsWith('.ts') && !name.endsWith('.test.ts') ? [p] : []
  })
  // Only files with a word the scans look for are parsed.
  const WORTH = /openai|openrouter|anthropic|claude|together|fireworks|groq|deepseek|mistral|cohere|perplexity|voyageai|deepgram|assemblyai|elevenlabs|replicate|huggingface|googlegen|googleapis|\bx\.ai|\bfal\.|bedrock|embedding|completions|moderations|rerank|fine_tuning|model-custom|withPlatformRoute|\/(?:messages|responses|files|invoke|audio|images)\b|:(?:generate|stream|predict)/i
  return new Map(walk(ROOT).flatMap((f): Array<[string, Found]> => {
    const src = readFileSync(f, 'utf8')
    return WORTH.test(src) ? [[relative(ROOT, f).replaceAll('\\', '/'), scan(src)]] : []
  }))
})()

const counts = (pick: (f: Found) => number) =>
  Object.fromEntries([...found].filter(([, f]) => pick(f) > 0).map(([file, f]) => [file, pick(f)]).sort())
const listed = (list: Record<string, [number, string]>) => Object.fromEntries(Object.entries(list).map(([file, [n]]) => [file, n]).sort())

describe('model calls go through a place that reads the AI privacy setting', () => {
  it('a new direct call is seen', () => {
    const direct = "await fetch('https://api.openai.com/v1/embeddings', { method: 'POST', body: JSON.stringify({ input: diff }) })"
    expect(scan(direct).addresses).toBe(1)
    expect(scan('await fetch(`${base}/v1/chat/completions`, init)').addresses).toBe(1)
    expect(scan('await fetch(`https://bedrock-runtime.${region}.amazonaws.com/model/x/invoke`, init)').addresses).toBe(2)
    expect(scan('const a = new Anthropic({ apiKey })')).toMatchObject({ clients: 1, guarded: false })
    expect(scan('withAnthropicOrOpenAi(db, id, (key) => claudeGenerateText({ apiKey: key.key }), null, route)')).toMatchObject({ clients: 1, guarded: true })
    expect(scan("createEmbedding(text, { functionName: 'x' }); withPlatformRoute(db, app?.id ?? null, route, fns)").noApp).toBe(2)
    expect(scan("createEmbedding(text, { projectId, functionName: 'x' }); withPlatformRoute(db, projectId, route, fns)").noApp).toBe(0)
    // Not a call: a comment, an import.
    expect(scan("// POST https://api.openai.com/v1/embeddings\nimport { x } from './v1/embeddings'").addresses).toBe(0)
  })

  it('provider addresses are only in the listed files, as often as listed', () => {
    expect(counts((f) => f.addresses)).toEqual(listed(ADDRESSES))
  })

  it('a client is made only where a key comes from one of the places', () => {
    expect([...found].filter(([, f]) => f.clients > 0 && !f.guarded).map(([file]) => file).sort()).toEqual(Object.keys(CLIENTS_ELSEWHERE).sort())
  })

  it('a call names the app whose setting it follows', () => {
    expect(counts((f) => f.noApp)).toEqual(listed(NO_APP))
  })
})
