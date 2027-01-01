/**
 * FILE: packages/server/src/__tests__/qa-story-page-reader.test.ts
 * PURPOSE: Without Firecrawl credits or a Firecrawl key, a passive story on an operator's app runs
 *          through the page reader; a story with page actions, or a tenant's, does not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { READER_UNAVAILABLE, readerMayRun, runPageReader, storyNeedsBrowser } from '../../supabase/functions/qa-story-runner/page-reader.ts'

const OPERATOR = '00000000-0000-4000-8000-0000000000aa'
const TENANT = '00000000-0000-4000-8000-0000000000bb'

function setOperators(ids: string) {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? ids : undefined) } }
}
afterEach(() => {
  delete (globalThis as { Deno?: unknown }).Deno
})

/** A db whose projects read answers this owner. */
function db(owner: string) {
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: { owner_id: owner }, error: null }) }
  return { from: () => chain } as never
}

const reply = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch

describe('storyNeedsBrowser', () => {
  it('waits and screenshots are passive; a click or typing needs a browser', () => {
    expect(storyNeedsBrowser(null)).toBe(false)
    expect(storyNeedsBrowser('{"assertContains":["Hello"]}')).toBe(false)
    expect(storyNeedsBrowser('[{"type":"wait","milliseconds":3000},{"type":"screenshot"}]')).toBe(false)
    expect(storyNeedsBrowser('{"actions":[{"type":"click","selector":"#go"}]}')).toBe(true)
    expect(storyNeedsBrowser('[{"type":"write","text":"hi"}]')).toBe(true)
    expect(storyNeedsBrowser('not json')).toBe(false)
  })
})

describe('readerMayRun', () => {
  const passive = { project_id: 'p', script: '{"assertContains":["Hello"]}' }
  it("runs a passive https story on an operator's app only", async () => {
    setOperators(OPERATOR)
    expect(await readerMayRun(db(OPERATOR), passive, 'https://app.example.com/')).toBe(true)
    expect(await readerMayRun(db(TENANT), passive, 'https://app.example.com/')).toBe(false)
    expect(await readerMayRun(db(OPERATOR), passive, 'http://app.example.com/')).toBe(false)
    expect(await readerMayRun(db(OPERATOR), passive, null)).toBe(false)
    expect(await readerMayRun(db(OPERATOR), { project_id: 'p', script: '[{"type":"click"}]' }, 'https://app.example.com/')).toBe(false)
  })
})

describe('runPageReader', () => {
  const setEnv = (env: Record<string, string>) => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env[k] } }
  }
  beforeEach(() => setEnv({}))
  const story = { name: 'Home loads', script: '{"assertContains":["Welcome"],"mustNotContain":["Error"]}', prompt: null }
  it('scores the text checks on the page text', async () => {
    expect(await runPageReader(story, 'https://app.example.com/', reply(200, '# Welcome back'))).toMatchObject({ status: 'passed', error_message: null })
    const failed = await runPageReader(story, 'https://app.example.com/', reply(200, 'Error: something broke'), 0)
    expect(failed.status).toBe('failed')
    expect(failed.assertion_failures.length).toBe(2)
  })
  it("the reader's own trouble is a quiet skip, never a failure of the app", async () => {
    for (const r of [reply(429, 'slow down'), reply(503, 'down'), (async () => { throw new Error('offline') }) as unknown as typeof fetch]) {
      expect(await runPageReader(story, 'https://app.example.com/', r)).toMatchObject({ status: 'skipped', error_message: READER_UNAVAILABLE })
    }
  })
  it('asks the reader for the target as markdown, fresh from the site', async () => {
    let asked = ''
    let headers: Record<string, string> = {}
    const spy = (async (u: string, init: { headers: Record<string, string> }) => {
      asked = u
      headers = init.headers
      return new Response('Welcome', { status: 200 })
    }) as unknown as typeof fetch
    await runPageReader(story, 'https://app.example.com/a?b=1', spy)
    expect(asked).toBe('https://r.jina.ai/https://app.example.com/a?b=1')
    expect(headers).toMatchObject({ 'X-Return-Format': 'markdown', 'X-No-Cache': 'true' })
    expect(headers).not.toHaveProperty('Authorization')
    setEnv({ JINA_API_KEY: 'test-key' })
    await runPageReader(story, 'https://app.example.com/', spy)
    expect(headers.Authorization).toBe('Bearer test-key')
  })
  it('reads a page again before it calls the story failed', async () => {
    const answers = (...bodies: string[]) => {
      const seen = { reads: 0 }
      const impl = (async () => new Response(bodies[Math.min(seen.reads++, bodies.length - 1)], { status: 200 })) as unknown as typeof fetch
      return { seen, impl }
    }
    const slow = answers('Loading', 'Welcome back')
    expect((await runPageReader(story, 'https://app.example.com/', slow.impl, 0)).status).toBe('passed')
    expect(slow.seen.reads).toBe(2)
    const broken = answers('Loading')
    expect((await runPageReader(story, 'https://app.example.com/', broken.impl, 0)).status).toBe('failed')
    expect(broken.seen.reads).toBe(2)
    const fine = answers('Welcome')
    await runPageReader(story, 'https://app.example.com/', fine.impl, 0)
    expect(fine.seen.reads).toBe(1)
  })
})
