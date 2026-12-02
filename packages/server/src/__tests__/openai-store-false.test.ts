/**
 * FILE: packages/server/src/__tests__/openai-store-false.test.ts
 * PURPOSE: No completion is kept on OpenAI's side. Chat completions go out
 *          with `store: false` (openai-compat.ts on OpenAI's host, and the
 *          fine-tune classifier's raw fetch). The Responses API stores by
 *          default, so any edge code that calls it must send `store: false`
 *          too: the guard below reads every edge source file.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const { withMaxCompletionTokens } = await import('../../supabase/functions/_shared/openai-compat.ts')

const FUNCTIONS = fileURLToPath(new URL('../../supabase/functions/', import.meta.url))

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

describe('OpenAI keeps no completions', () => {
  it('sends store:false on chat completions, and keeps a caller that set store itself', async () => {
    const sent: Array<Record<string, unknown>> = []
    const fetch = withMaxCompletionTokens((async (_u: RequestInfo | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)))
      return new Response('{}')
    }) as typeof globalThis.fetch)
    await fetch('https://api.openai.com/v1/chat/completions', { body: JSON.stringify({ model: 'm' }) })
    await fetch('https://api.openai.com/v1/chat/completions', { body: JSON.stringify({ model: 'm', store: true }) })
    expect(sent.map((b) => b.store)).toEqual([false, true])
  })

  it('every raw chat-completions or Responses API call in edge code sends store:false', () => {
    const missing: string[] = []
    for (const file of sources(FUNCTIONS)) {
      const text = readFileSync(file, 'utf8')
      const rel = relative(FUNCTIONS, file).split(sep).join('/')
      // The fetch wrappers that only inspect the path, never call it.
      if (rel === '_shared/openai-compat.ts' || rel === '_shared/route-request-params.ts' || rel === '_shared/vendor-cost.ts') continue
      const callsResponses = /['"`][^'"`]*\/responses['"`]|\.responses\.create\(|openai\.responses\(/.test(text)
      const callsChat = /['"`][^'"`]*\/chat\/completions['"`]/.test(text)
      if ((callsResponses || callsChat) && !/store:\s*false/.test(text)) missing.push(rel)
    }
    expect(missing).toEqual([])
  })
})
