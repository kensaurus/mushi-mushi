/**
 * Two fix agents on 2026-10-09 ran the stdio server with an SDK key
 * (report:write): every read tool answered INSUFFICIENT_SCOPE and
 * diagnose_setup, which needs mcp:read itself, could not say why.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ALL_SCOPES } from '../catalog.js'
import { chooseKey, decideScopes, fetchKeyIdentity, keyKind, otherProjectReport, sdkKeyReport } from '../key-scopes.js'
import { createSetupModeServer, MUSHI_CONSOLE_URL } from '../server.js'
import { unwrapUntrustedJson } from '../wrap-untrusted.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever JSON the tool returned
const toolJson = (text: string): any => unwrapUntrustedJson(text)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('decideScopes', () => {
  it('serves setup mode for an SDK key', () => {
    expect(decideScopes(['report:write'], ALL_SCOPES)).toEqual({ kind: 'sdk-key', keyScopes: ['report:write'] })
    expect(decideScopes([], ALL_SCOPES).kind).toBe('sdk-key')
  })

  it('hides write tools from a read-only key', () => {
    expect(decideScopes(['mcp:read'], ALL_SCOPES)).toEqual({ kind: 'serve', scopes: ['mcp:read'] })
  })

  it('mcp:write implies mcp:read', () => {
    expect(decideScopes(['mcp:write'], ALL_SCOPES)).toEqual({ kind: 'serve', scopes: [...ALL_SCOPES] })
  })

  it('never widens MUSHI_SCOPES', () => {
    expect(decideScopes(['mcp:read', 'mcp:write'], ['mcp:read'])).toEqual({ kind: 'serve', scopes: ['mcp:read'] })
  })

  it('unread scopes serve the read tools only, never the write tools', () => {
    expect(decideScopes(null, ALL_SCOPES)).toEqual({ kind: 'serve', scopes: ['mcp:read'], unread: true })
    expect(decideScopes(null, ['mcp:read'])).toEqual({ kind: 'serve', scopes: ['mcp:read'], unread: true })
  })
})

describe('fetchKeyIdentity', () => {
  it('reads the scopes and the project from /v1/sync/whoami with the key', async () => {
    let seen: { url: string; key: string | null } | null = null
    const stub = (async (url: string, init?: RequestInit) => {
      seen = { url, key: new Headers(init?.headers).get('X-Mushi-Api-Key') }
      return json({ ok: true, data: { project_id: 'p', scopes: ['report:write'] } })
    }) as unknown as typeof fetch
    expect(await fetchKeyIdentity({ apiEndpoint: 'https://api.test/fn/', apiKey: 'k1', fetch: stub })).toEqual({ scopes: ['report:write'], projectId: 'p' })
    expect(seen).toEqual({ url: 'https://api.test/fn/v1/sync/whoami', key: 'k1' })
  })

  it('is unknown (null), not empty, for an older server, an error or a network failure', async () => {
    const old = (async () => json({ ok: true, data: { project_id: 'p' } })) as unknown as typeof fetch
    const denied = (async () => json({ ok: false }, 401)) as unknown as typeof fetch
    const offline = (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    for (const stub of [old, denied, offline]) {
      expect(await fetchKeyIdentity({ apiEndpoint: 'https://api.test', apiKey: 'k', fetch: stub })).toBeNull()
    }
  })
})

describe('chooseKey', () => {
  const PROJECT = '11111111-1111-4111-8111-111111111111'
  const OTHER = '22222222-2222-4222-8222-222222222222'
  /** whoami answers by key; a key that is not listed is refused. */
  const api = (keys: Record<string, { scopes: string[]; project_id?: string }>) => {
    const asked: string[] = []
    const stub = (async (_url: string, init?: RequestInit) => {
      const key = new Headers(init?.headers).get('X-Mushi-Api-Key') ?? ''
      asked.push(key)
      return keys[key] ? json({ ok: true, data: keys[key] }) : json({ ok: false }, 401)
    }) as unknown as typeof fetch
    return { stub, asked }
  }
  const ask = (stub: typeof fetch, over: Partial<Parameters<typeof chooseKey>[0]> = {}) =>
    chooseKey({
      apiEndpoint: 'https://api.test',
      apiKey: 'sdk',
      savedKey: 'saved',
      projectId: PROJECT,
      projectNamed: true,
      configured: ALL_SCOPES,
      scopesGiven: false,
      fetch: stub,
      ...over,
    })
  const SDK = { scopes: ['report:write'], project_id: PROJECT }

  it('uses the saved key when MUSHI_API_KEY holds an SDK key and the saved one reads the same project', async () => {
    const { stub } = api({ sdk: SDK, saved: { scopes: ['report:write', 'mcp:read'], project_id: PROJECT } })
    expect(await ask(stub)).toEqual({ kind: 'serve', apiKey: 'saved', scopes: ['mcp:read'], usedSavedKey: 'sdk-key', projectId: PROJECT })
  })

  it('keeps a configured key that can read, and never asks about the saved one', async () => {
    const { stub, asked } = api({ sdk: { scopes: ['mcp:read'] }, saved: { scopes: ['mcp:write'] } })
    const choice = await ask(stub)
    expect(choice).toMatchObject({ kind: 'serve', apiKey: 'sdk' })
    expect(choice).not.toHaveProperty('usedSavedKey')
    expect(asked).toEqual(['sdk'])
  })

  it('never changes the key on a check that failed', async () => {
    const { stub } = api({ saved: { scopes: ['mcp:read'] } })
    expect(await ask(stub)).toMatchObject({ apiKey: 'sdk', unread: true })
  })

  it('stays in setup mode, and says why, when the saved key does not help', async () => {
    expect(await ask(api({ sdk: SDK }).stub, { savedKey: '' })).toMatchObject({ kind: 'sdk-key', savedKey: 'none' })
    expect(await ask(api({ sdk: SDK }).stub)).toMatchObject({ kind: 'sdk-key', savedKey: 'unread' })
    expect(await ask(api({ sdk: SDK, saved: SDK }).stub)).toMatchObject({ kind: 'sdk-key', savedKey: 'sdk-key' })
    const other = api({ sdk: SDK, saved: { scopes: ['mcp:write'], project_id: OTHER } })
    expect(await ask(other.stub)).toMatchObject({ kind: 'sdk-key', savedKey: 'other-project' })
  })

  it('keeps MUSHI_SCOPES as the upper bound, and asks nothing when there is no saved key and no project', async () => {
    const { stub } = api({ sdk: SDK, saved: { scopes: ['mcp:write'], project_id: PROJECT } })
    expect(await ask(stub, { scopesGiven: true, configured: ['mcp:read'] })).toMatchObject({ apiKey: 'saved', scopes: ['mcp:read'] })
    const none = api({})
    expect(await ask(none.stub, { scopesGiven: true, savedKey: '', projectId: undefined })).toMatchObject({ apiKey: 'sdk', scopes: [...ALL_SCOPES] })
    expect(none.asked).toEqual([])
  })

  it("never serves another app's key for the project this server names", async () => {
    const other = { scopes: ['mcp:write'], project_id: OTHER }
    expect(await ask(api({ sdk: other }).stub, { savedKey: '' })).toEqual({ kind: 'other-project', keyProjectId: OTHER, savedKey: 'none' })
    // MUSHI_SCOPES does not switch the check off.
    expect(await ask(api({ sdk: other }).stub, { savedKey: '', scopesGiven: true })).toMatchObject({ kind: 'other-project' })
    expect(await ask(api({ sdk: other, saved: other }).stub)).toMatchObject({ kind: 'other-project', savedKey: 'other-project' })
    const good = api({ sdk: other, saved: { scopes: ['mcp:read'], project_id: PROJECT } })
    expect(await ask(good.stub)).toMatchObject({ kind: 'serve', apiKey: 'saved', usedSavedKey: 'other-project', projectId: PROJECT })
  })

  it("works on the key's own project when only a saved sign-in named another", async () => {
    const { stub } = api({ sdk: { scopes: ['mcp:read'], project_id: OTHER } })
    expect(await ask(stub, { projectNamed: false })).toMatchObject({ kind: 'serve', apiKey: 'sdk', projectId: OTHER })
  })

  it("does not swap an app's SDK key for the saved key of another app", async () => {
    const sdkOfOther = { scopes: ['report:write'], project_id: OTHER }
    const { stub } = api({ sdk: sdkOfOther, saved: { scopes: ['mcp:read'], project_id: PROJECT } })
    expect(await ask(stub, { projectNamed: false })).toEqual({ kind: 'sdk-key', keyScopes: ['report:write'], savedKey: 'other-project', projectId: OTHER })
    const same = api({ sdk: sdkOfOther, saved: { scopes: ['mcp:read'], project_id: OTHER } })
    expect(await ask(same.stub, { projectNamed: false })).toMatchObject({ kind: 'serve', apiKey: 'saved', projectId: OTHER })
  })

  it('stays in account mode when no project is set', async () => {
    const { stub } = api({ sdk: { scopes: ['mcp:read'], project_id: OTHER } })
    expect(await ask(stub, { projectId: undefined, projectNamed: false })).toMatchObject({ kind: 'serve', projectId: undefined })
  })

  it('says what a key may do', () => {
    expect(keyKind({ scopes: [...ALL_SCOPES] })).toBe('reads and writes')
    expect(keyKind({ scopes: ['mcp:read'] })).toBe('read only')
    expect(keyKind({ scopes: ['mcp:read'], unread: true })).toBe('not checked, read tools only')
  })
})

describe('setup mode for an SDK key', () => {
  let client: Client | null = null
  afterEach(async () => {
    await client?.close()
    client = null
  })

  it('says the key cannot read reports and where to mint one', async () => {
    const report = sdkKeyReport(['report:write'], MUSHI_CONSOLE_URL)
    expect(report).toContain('This API key has scopes: report:write')
    const server = createSetupModeServer({ version: '0.0.0-test', missingKeyReport: report, reason: 'sdk-key' })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 'scopes-test', version: '0.0.0' }, { capabilities: {} })
    await Promise.all([server.connect(st), client.connect(ct)])
    expect(client.getInstructions()).toMatch(/SDK key \(report:write\)/)
    const res = (await client.callTool({ name: 'diagnose_setup', arguments: {} })) as { content: Array<{ text: string }> }
    const diagnosis = toolJson(res.content[0].text) as { steps: Array<{ label: string; hint: string }>; nextAction: string }
    expect(diagnosis.steps[0].label).toBe('MCP server key can read reports (mcp:read)')
    expect(diagnosis.nextAction).toContain(`${MUSHI_CONSOLE_URL}/mcp`)
  })

  it('gives one copy-paste command with the project, and says what is wrong with the saved key', async () => {
    const report = sdkKeyReport(['report:write'], MUSHI_CONSOLE_URL, { projectId: 'p-123', savedKey: 'other-project' })
    expect(report).toContain('npx mushi-mushi login --project-id p-123')
    expect(report).toContain('then restart this server: it uses the saved key when MUSHI_API_KEY cannot read.')
    expect(report).toContain('The key saved by `mushi login` is for another app.')

    const noProject = sdkKeyReport(['report:write'], MUSHI_CONSOLE_URL, { savedKey: 'none' })
    expect(noProject).toContain('npx mushi-mushi login\n')
    expect(noProject).not.toContain('The key saved by')

    const server = createSetupModeServer({
      version: '0.0.0-test',
      missingKeyReport: report,
      reason: 'sdk-key',
      sdkKeyFix: { projectId: 'p-123', savedKey: 'other-project' },
    })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 'scopes-test', version: '0.0.0' }, { capabilities: {} })
    await Promise.all([server.connect(st), client.connect(ct)])
    expect(client.getInstructions()).toContain('npx mushi-mushi login --project-id p-123')
    const res = (await client.callTool({ name: 'diagnose_setup', arguments: {} })) as { content: Array<{ text: string }> }
    const diagnosis = toolJson(res.content[0].text) as { nextAction: string }
    expect(diagnosis.nextAction).toContain('`npx mushi-mushi login --project-id p-123`')
    expect(diagnosis.nextAction).toContain(`${MUSHI_CONSOLE_URL}/mcp`)
  })
})

describe('setup mode for the key of another app', () => {
  let client: Client | null = null
  afterEach(async () => {
    await client?.close()
    client = null
  })

  it('says whose key it is and the one command that fixes it, not that the key cannot read', async () => {
    const fix = { projectId: 'p-this', keyProjectId: 'p-that', keySource: 'env' as const, savedKey: 'none' as const }
    const report = otherProjectReport(fix)
    expect(report).toContain('MUSHI_API_KEY is for another app (project p-that)')
    expect(report).toContain('npx mushi-mushi login --project-id p-this')
    const server = createSetupModeServer({ version: '0.0.0-test', missingKeyReport: report, reason: 'other-project', sdkKeyFix: fix })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 'other-project-test', version: '0.0.0' }, { capabilities: {} })
    await Promise.all([server.connect(st), client.connect(ct)])
    expect(client.getInstructions()).toContain('another app')
    expect(client.getInstructions()).not.toContain('SDK key')
    const res = (await client.callTool({ name: 'diagnose_setup', arguments: {} })) as { content: Array<{ text: string }> }
    const diagnosis = toolJson(res.content[0]!.text)
    expect(diagnosis.steps).toHaveLength(1)
    expect(diagnosis.steps[0].label).toBe('MCP server key is for this app')
    expect(diagnosis.nextAction).toContain('change MUSHI_PROJECT_ID')
  })
})
