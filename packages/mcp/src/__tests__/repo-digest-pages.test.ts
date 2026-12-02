/**
 * get_repo_digest answers in pages. A default digest is about 200,000
 * characters; Claude Code shows an MCP result inline only up to 50,000 and
 * writes a larger one to a file, so one page stays under 40,000 and
 * page.next_cursor reads on, at the commit the first page pinned.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMushiServer } from '../server.js'
import { pageRepoDigest, parseRepoDigestCursor, REPO_DIGEST_PAGE_MAX_CHARS, REPO_DIGEST_WRAP_RESERVE_CHARS } from '../report-shapes.js'

const API = 'https://api.test.mushimushi.dev'
const PROJECT = '11111111-1111-4111-8111-111111111111'
const SHA = 'b'.repeat(40)
const LINE = 'export const value = "quoted";\tconsole.log(`a ${value}`)\n'
const TEXT = LINE.repeat(Math.ceil(200_000 / LINE.length))
const FILES = Array.from({ length: 300 }, (_, i) => ({ path: `src/file-${i}.ts`, tokens: 500, truncated: false }))

let client: Client | null = null
afterEach(async () => {
  await client?.close()
  client = null
})

async function connect(urls: string[]): Promise<Client> {
  const server = createMushiServer({
    version: '0.0.0-test',
    apiEndpoint: API,
    apiKey: 'mushi_test_key_0123456789', // gitleaks:allow
    projectId: PROJECT,
    fetch: (async (url: string | URL | Request) => {
      urls.push(String(url))
      const data = { sha: SHA, ref: 'main', total_tokens: 50_000, budget_tokens: 50_000, files: FILES, dropped: FILES, redacted: [], text: TEXT }
      return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch,
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'repo-digest-pages-test', version: '0.0.0' }, { capabilities: {} })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  client = c
  return c
}

const textOf = (res: unknown) => ((res as { content: Array<{ text: string }> }).content[0]!.text)

/** The JSON inside the data delimiters every get_repo_digest result is wrapped in. */
function unwrap(raw: string): string {
  expect(raw.startsWith('<mushi-data role="get_repo_digest">\n')).toBe(true)
  const open = raw.indexOf('\n<content>\n')
  const close = raw.lastIndexOf('\n</content>\n</mushi-data>')
  expect(open).toBeGreaterThan(0)
  expect(close).toBeGreaterThan(open)
  return raw.slice(open + '\n<content>\n'.length, close)
}

describe('get_repo_digest pages', () => {
  it('the default answer is under the 50,000-character inline limit, and the pages add up to the whole text', async () => {
    const urls: string[] = []
    const c = await connect(urls)
    const first = textOf(await c.callTool({ name: 'get_repo_digest', arguments: {} }))
    expect(first.length).toBeLessThanOrEqual(REPO_DIGEST_PAGE_MAX_CHARS)
    expect(first.length).toBeLessThan(50_000)
    let page = JSON.parse(unwrap(first)) as { text: string; files?: unknown[]; files_not_listed?: number; page: { next_cursor: string | null } }
    expect(page.files).toHaveLength(100)
    expect(page.files_not_listed).toBe(200)
    let collected = page.text
    let n = 1
    while (page.page.next_cursor) {
      const raw = textOf(await c.callTool({ name: 'get_repo_digest', arguments: { cursor: page.page.next_cursor } }))
      expect(raw.length).toBeLessThanOrEqual(REPO_DIGEST_PAGE_MAX_CHARS)
      page = JSON.parse(unwrap(raw))
      expect(page.files).toBeUndefined()
      collected += page.text
      n++
      expect(n).toBeLessThan(20)
    }
    expect(collected).toBe(TEXT)
    expect(n).toBeGreaterThan(4)
    for (const u of urls.slice(1)) expect(new URL(u).searchParams.get('ref')).toBe(SHA)
  })

  it('tools/list declares anthropic/maxResultSizeChars, and a large pageChars page stays under it', async () => {
    const c = await connect([])
    const tool = (await c.listTools()).tools.find((t) => t.name === 'get_repo_digest')!
    expect(tool._meta?.['anthropic/maxResultSizeChars']).toBe(150_000)
    const raw = textOf(await c.callTool({ name: 'get_repo_digest', arguments: { pageChars: 150_000 } }))
    expect(raw.length).toBeLessThanOrEqual(150_000)
    expect(raw.length).toBeGreaterThan(100_000)
  })

  it('refuses a cursor it did not issue', async () => {
    const c = await connect([])
    const res = await c
      .callTool({ name: 'get_repo_digest', arguments: { cursor: 'page-2' } })
      .catch((e: Error) => ({ isError: true, content: [{ type: 'text', text: e.message }] }))
    expect(res.isError).toBe(true)
  })

  it('a small page still moves forward on every call and adds up to the whole text', () => {
    let page = pageRepoDigest({ sha: SHA, text: TEXT, files: FILES }, 0, 10_000)
    expect(JSON.stringify(page, null, 2).length).toBeLessThanOrEqual(10_000 - REPO_DIGEST_WRAP_RESERVE_CHARS)
    expect((page.files as unknown[]).length).toBeGreaterThan(0)
    expect(page.files_not_listed).toBe(FILES.length - (page.files as unknown[]).length)
    let collected = page.text as string
    let calls = 1
    for (;;) {
      const next = (page.page as { next_cursor: string | null }).next_cursor
      if (!next) break
      const cursor = parseRepoDigestCursor(next)!
      expect(cursor.offset).toBe(collected.length)
      page = pageRepoDigest({ sha: SHA, text: TEXT, files: FILES }, cursor.offset, 10_000)
      expect((page.text as string).length).toBeGreaterThan(0)
      expect(JSON.stringify(page, null, 2).length).toBeLessThanOrEqual(10_000 - REPO_DIGEST_WRAP_RESERVE_CHARS)
      collected += page.text as string
      calls++
      expect(calls).toBeLessThan(100)
    }
    expect(collected).toBe(TEXT)
  })

  it('cuts at a line end and parses only its own cursors', () => {
    const page = pageRepoDigest({ sha: SHA, text: TEXT }, 0, 10_000)
    expect((page.text as string).endsWith('\n')).toBe(true)
    expect(parseRepoDigestCursor(`${SHA}:123`)).toEqual({ sha: SHA, offset: 123 })
    expect(parseRepoDigestCursor('main:5')).toBeNull()
    expect(parseRepoDigestCursor(`${SHA}:-1`)).toBeNull()
  })
})
