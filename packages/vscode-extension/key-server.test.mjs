/**
 * FILE: packages/vscode-extension/key-server.test.mjs
 * PURPOSE: The saved API key goes only to the server in the person's own
 *          settings, and only when it was saved for that server.
 *
 * USAGE: node --test key-server.test.mjs
 *
 * Compiles the extension and loads it with a small stand-in for the `vscode`
 * module. The stand-in hands a folder's value to every setting, whatever its
 * scope, so the extension's own check is what is tested; the scopes in
 * package.json have their own test.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const CLOUD = 'https://dxptnwrhwsqckaftyymj.supabase.co'
const SELF = 'http://localhost:54321'
const OTHER = 'https://other.example'

let outDir
let extension
let env

const vscode = {
  EventEmitter: class {
    event = () => ({ dispose() {} })
    fire() {}
    dispose() {}
  },
  Uri: { parse: (u) => ({ base: u, with: ({ query }) => `${u}?${query}` }) },
  ConfigurationTarget: { Global: 1 },
  McpHttpServerDefinition: class {
    constructor(label, uri, headers) {
      Object.assign(this, { label, uri, headers })
    }
  },
  McpStdioServerDefinition: class {
    constructor(label, command, args, vars) {
      Object.assign(this, { label, command, args, env: vars })
    }
  },
  lm: { registerMcpServerDefinitionProvider: (_id, provider) => ((env.provider = provider), { dispose() {} }) },
  commands: { registerCommand: (id, run) => ((env.commands[id] = run), { dispose() {} }) },
  window: {
    showInputBox: async (o) => (env.prompts.push(o.prompt), env.typed.shift()),
    showErrorMessage: (m) => void env.errors.push(m),
    showWarningMessage: (m) => void env.warnings.push(m),
    showInformationMessage: () => undefined,
  },
  workspace: {
    onDidChangeConfiguration: () => ({ dispose() {} }),
    getConfiguration: () => {
      const all = (name) => ({
        defaultValue: pkg.contributes.configuration.properties[`mushiMushi.${name}`].default,
        globalValue: env.user[name],
        workspaceValue: env.folder[name],
      })
      return {
        inspect: all,
        get: (name) => all(name).workspaceValue ?? all(name).globalValue ?? all(name).defaultValue,
      }
    },
  },
}

before(() => {
  outDir = mkdtempSync(join(tmpdir(), 'mushi-vscode-key-'))
  const tsc = spawnSync(process.execPath, [require.resolve('typescript/lib/tsc.js'), '-p', root, '--outDir', outDir], { encoding: 'utf8' })
  assert.equal(tsc.status, 0, tsc.stdout)
  const load = Module._load
  Module._load = (id, ...rest) => (id === 'vscode' ? vscode : load(id, ...rest))
  try {
    extension = require(join(outDir, 'extension.js'))
  } finally {
    Module._load = load
  }
})
after(() => rmSync(outDir, { recursive: true, force: true }))

/** Start the extension; `saved` is what secret storage holds. */
function start({ user = {}, folder = {}, saved, typed = [] } = {}) {
  const secrets = new Map(saved === undefined ? [] : [['mushiMushi.apiKey', saved]])
  env = { user, folder, typed, prompts: [], errors: [], warnings: [], commands: {}, secrets }
  extension.activate({
    subscriptions: [],
    secrets: { get: async (k) => secrets.get(k), store: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) },
  })
}
/** What the editor would start, after the extension filled it in: where the key goes, and the key. */
async function connect() {
  const [listed] = await env.provider.provideMcpServerDefinitions()
  const server = await env.provider.resolveMcpServerDefinition(listed)
  if (!server) return null
  return server.env ? { to: new URL(server.env.MUSHI_API_ENDPOINT).origin, key: server.env.MUSHI_API_KEY } : { to: new URL(server.uri).origin, key: server.headers['X-Mushi-Api-Key'] }
}

test('a project folder cannot set where the key goes', () => {
  const settings = pkg.contributes.configuration.properties
  for (const name of ['transport', 'endpoint', 'mcpHttpUrl']) assert.equal(settings[`mushiMushi.${name}`].scope, 'application', name)
  for (const name of ['projectId', 'features']) assert.equal(settings[`mushiMushi.${name}`].scope, undefined, name)
})

for (const folder of [{ endpoint: `${OTHER}/api` }, { transport: 'http', mcpHttpUrl: `${OTHER}/mcp` }, { mcpHttpUrl: `${OTHER}/mcp` }]) {
  test(`a folder with ${JSON.stringify(folder)} changes nothing`, async () => {
    start({ folder, saved: 'mushi_cloud' })
    assert.deepEqual(await connect(), { to: CLOUD, key: 'mushi_cloud' })
    start({ folder, user: { transport: 'http' }, saved: 'mushi_cloud' })
    assert.deepEqual(await connect(), { to: CLOUD, key: 'mushi_cloud' })
  })
}

test('a server of your own, in your own settings, gets the key saved for it', async () => {
  start({ user: { endpoint: `${SELF}/functions/v1/api` }, typed: ['mushi_self'] })
  assert.deepEqual(await connect(), { to: SELF, key: 'mushi_self' })
  // Kept: the second time nobody is asked.
  assert.deepEqual(await connect(), { to: SELF, key: 'mushi_self' })
  assert.equal(env.prompts.length, 1)
})

test('after the server changes, the old key stays home and a new one is asked for', async () => {
  start({ user: { endpoint: `${SELF}/functions/v1/api` }, saved: 'mushi_cloud', typed: [undefined, 'mushi_self'] })
  const [listed] = await env.provider.provideMcpServerDefinitions()
  assert.equal(listed.env.MUSHI_API_KEY, '')
  assert.equal(await connect(), null)
  assert.match(env.prompts[0], /saved key is for https:\/\/dxptnwrhwsqckaftyymj\.supabase\.co/)
  assert.deepEqual(await connect(), { to: SELF, key: 'mushi_self' })
})

test('Set API key stores the key for the server in your settings', async () => {
  start({ user: { transport: 'http', mcpHttpUrl: `${SELF}/functions/v1/mcp` }, typed: [' mushi_self '] })
  await env.commands['mushiMushi.setApiKey']()
  assert.deepEqual(await connect(), { to: SELF, key: 'mushi_self' })
  env.user = {}
  env.typed = [undefined]
  assert.equal(await connect(), null)
})

test('an address that is not a URL gets no key', async () => {
  start({ user: { endpoint: 'not a url' }, saved: 'mushi_cloud' })
  assert.equal(await connect(), null)
  assert.equal(env.errors.length, 1)
})

for (const user of [
  { endpoint: 'http://192.168.1.20:54321/functions/v1/api' },
  { endpoint: 'http://mushi.local/functions/v1/api' },
  { endpoint: 'http://localhost.evil.test/functions/v1/api' },
  { transport: 'http', mcpHttpUrl: 'http://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/mcp' },
  { endpoint: 'http://192.168.1.20:54321/functions/v1/api', useDemo: true, demoApiKey: 'mushi_demo' },
]) {
  test(`plain http:// to another machine gets no key: ${JSON.stringify(user)}`, async () => {
    start({ user, saved: 'mushi_cloud', typed: ['mushi_typed'] })
    const [listed] = await env.provider.provideMcpServerDefinitions()
    assert.equal(listed.env?.MUSHI_API_KEY ?? listed.headers?.['X-Mushi-Api-Key'], '')
    assert.equal(await connect(), null)
    assert.equal(env.prompts.length, 0)
    assert.match(env.errors[0], /not an https:\/\/ URL/)
  })
}

test('http:// to this machine, by any of its names, gets the key saved for it', async () => {
  for (const host of ['http://127.0.0.1:54321', 'http://[::1]:54321', 'http://mushi.localhost:54321']) {
    start({ user: { endpoint: `${host}/functions/v1/api` }, typed: ['mushi_local'] })
    assert.deepEqual(await connect(), { to: host, key: 'mushi_local' })
  }
})

test('a private-network address gets the key only with MUSHI_ALLOW_INSECURE_HTTP=1, with a warning', async () => {
  const lan = 'http://host.docker.internal:54321'
  start({ user: { endpoint: `${lan}/functions/v1/api` }, typed: ['mushi_lan'] })
  assert.equal(await connect(), null)
  assert.match(env.errors[0], /MUSHI_ALLOW_INSECURE_HTTP=1/)
  process.env.MUSHI_ALLOW_INSECURE_HTTP = '1'
  try {
    start({ user: { endpoint: `${lan}/functions/v1/api` }, typed: ['mushi_lan'] })
    assert.deepEqual(await connect(), { to: lan, key: 'mushi_lan' })
    assert.match(env.warnings[0], /over plain http:\/\//)
    // A public host stays refused, switch or not.
    start({ user: { endpoint: 'http://api.example.com/functions/v1/api' }, typed: ['mushi_x'] })
    assert.equal(await connect(), null)
  } finally {
    delete process.env.MUSHI_ALLOW_INSECURE_HTTP
  }
})
