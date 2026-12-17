/**
 * FILE: packages/mcp/src/__tests__/stdio-config.test.ts
 * PURPOSE: A client that does not expand variables hands the stdio server the
 *          literal text `${MUSHI_API_KEY}`. That string used to be sent to the
 *          API as the key; it now counts as unset, and the setup-mode report
 *          says the client did not expand it and how to fix the client config.
 */

import { describe, expect, it } from 'vitest'
import { endpointKeySafety, isKeySafeEndpoint, missingApiKeyReport, resolveStdioCredentials, type CliConfigSnapshot } from '../stdio-config.js'

const DEFAULT_ENDPOINT = 'https://default.example/functions/v1/api'
const NO_CLI: CliConfigSnapshot = { path: '/home/u/.config/mushi/config.json', found: false }
const CLI_WITH_KEY: CliConfigSnapshot = {
  path: '/home/u/.config/mushi/config.json',
  found: true,
  apiKey: 'mushi_fromcli',
  projectId: '11111111-1111-4111-8111-111111111111',
}

describe('placeholder detection', () => {
  const keyFrom = (value: string) => resolveStdioCredentials({ MUSHI_API_KEY: value }, NO_CLI, DEFAULT_ENDPOINT)

  it.each(['${MUSHI_API_KEY}', '${env:MUSHI_API_KEY}', '$MUSHI_API_KEY', '${input:mushi-api-key}', '${MUSHI_API_KEY:-}', '%MUSHI_API_KEY%', '{{MUSHI_API_KEY}}', '  ${MUSHI_API_KEY}  '])(
    'flags %s',
    (value) => {
      const r = keyFrom(value)
      expect(r.apiKey).toBe('')
      expect(r.placeholders).toEqual([{ name: 'MUSHI_API_KEY', value: value.trim() }])
    },
  )

  it.each(['mushi_0123456789abcdef', 'mushi_with$dollar'])('accepts the real key %s', (value) => {
    const r = keyFrom(value)
    expect(r.apiKey).toBe(value)
    expect(r.placeholders).toEqual([])
  })

  it('accepts real project ids and endpoints', () => {
    const r = resolveStdioCredentials(
      { MUSHI_API_KEY: 'mushi_k', MUSHI_PROJECT_ID: '11111111-1111-4111-8111-111111111111', MUSHI_API_ENDPOINT: 'https://x.supabase.co/functions/v1/api' },
      NO_CLI,
      DEFAULT_ENDPOINT,
    )
    expect(r.placeholders).toEqual([])
    expect(r.endpoint).toBe('https://x.supabase.co/functions/v1/api')
  })
})

describe('resolveStdioCredentials', () => {
  it('never uses an unexpanded ${MUSHI_API_KEY} as the key', () => {
    const r = resolveStdioCredentials({ MUSHI_API_KEY: '${MUSHI_API_KEY}' }, NO_CLI, DEFAULT_ENDPOINT)
    expect(r.apiKey).toBe('')
    expect(r.apiKeySource).toBe('')
    expect(r.placeholders).toEqual([{ name: 'MUSHI_API_KEY', value: '${MUSHI_API_KEY}' }])
  })

  it('falls through a placeholder to the CLI config key, like an empty value', () => {
    const r = resolveStdioCredentials({ MUSHI_API_KEY: '${env:MUSHI_API_KEY}' }, CLI_WITH_KEY, DEFAULT_ENDPOINT)
    expect(r.apiKey).toBe('mushi_fromcli')
    expect(r.apiKeySource).toBe('cli-config')
    expect(r.placeholders.map((p) => p.name)).toEqual(['MUSHI_API_KEY'])
  })

  it('treats placeholder project ids and endpoints as unset too', () => {
    const r = resolveStdioCredentials(
      { MUSHI_API_KEY: 'mushi_real', MUSHI_PROJECT_ID: '$MUSHI_PROJECT_ID', MUSHI_API_ENDPOINT: '${MUSHI_API_ENDPOINT}' },
      NO_CLI,
      DEFAULT_ENDPOINT,
    )
    expect(r).toMatchObject({ apiKey: 'mushi_real', apiKeySource: 'env', projectId: '', endpoint: DEFAULT_ENDPOINT })
    expect(r.placeholders.map((p) => p.name)).toEqual(['MUSHI_PROJECT_ID', 'MUSHI_API_ENDPOINT'])
  })

  it('keeps the existing precedence for real values: env beats CLI config beats default', () => {
    const r = resolveStdioCredentials(
      { MUSHI_API_KEY: ' mushi_env ', MUSHI_API_ENDPOINT: 'https://self.host/functions/v1/api' },
      { ...CLI_WITH_KEY, endpoint: 'https://cli.host/functions/v1/api' },
      DEFAULT_ENDPOINT,
    )
    expect(r).toMatchObject({
      apiKey: 'mushi_env',
      apiKeySource: 'env',
      projectId: CLI_WITH_KEY.projectId,
      endpoint: 'https://self.host/functions/v1/api',
      placeholders: [],
    })
    // `${MUSHI_API_KEY:-}` expanded by the client to '' still falls through.
    expect(resolveStdioCredentials({ MUSHI_API_KEY: '' }, CLI_WITH_KEY, DEFAULT_ENDPOINT).apiKey).toBe('mushi_fromcli')
  })

  it('accepts an http endpoint for a local self-host', () => {
    const r = resolveStdioCredentials({ MUSHI_API_KEY: 'mushi_local', MUSHI_API_ENDPOINT: 'http://127.0.0.1:54321/functions/v1/api' }, CLI_WITH_KEY, DEFAULT_ENDPOINT)
    expect(r.apiKey).toBe('mushi_local')
    expect(r.endpoint).toBe('http://127.0.0.1:54321/functions/v1/api')
    expect(r.endpointError).toBeNull()
  })

  it('accepts http:// to this machine by any of its names, and no other host', () => {
    for (const ok of ['http://localhost:54321/functions/v1/api', 'http://[::1]:54321/functions/v1/api', 'http://127.0.0.2:8080/api', 'http://mushi.localhost/api']) {
      expect(isKeySafeEndpoint(ok), ok).toBe(true)
    }
    for (const bad of ['http://mushi.local/api', 'http://localhost.evil.test/api', 'http://127.0.0.1.nip.io/api', 'http://192.168.1.20:54321/api', 'http://[::2]/api']) {
      expect(isKeySafeEndpoint(bad), bad).toBe(false)
    }
  })

  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'not a url',
    'ftp://files.example/api',
    '//host.example/api',
    // Plain http:// to another machine would carry the key unencrypted.
    'http://192.168.1.20:54321/functions/v1/api',
    'http://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api',
    'http://mushi.local/functions/v1/api',
  ])(
    'refuses the configured endpoint %s, and never falls back to the default with the key',
    (endpoint) => {
      const fromCli = resolveStdioCredentials({}, { ...CLI_WITH_KEY, endpoint }, DEFAULT_ENDPOINT)
      expect(fromCli.endpoint).toBe('')
      expect(fromCli.endpointError).toContain(`"endpoint" in ${CLI_WITH_KEY.path}`)
      const fromEnv = resolveStdioCredentials({ MUSHI_API_ENDPOINT: endpoint }, CLI_WITH_KEY, DEFAULT_ENDPOINT)
      expect(fromEnv.endpoint).toBe('')
      expect(fromEnv.endpointError).toContain('MUSHI_API_ENDPOINT')
    },
  )
})

describe('the CLI config key goes only to the server it was saved for', () => {
  const SELF = 'http://localhost:54321/functions/v1/api'
  it.each([
    ['saved with no address (the cloud)', CLI_WITH_KEY, SELF],
    ['saved for another server', { ...CLI_WITH_KEY, endpoint: 'https://cli.host/functions/v1/api' }, SELF],
    ['same host on another port', { ...CLI_WITH_KEY, endpoint: 'http://localhost:8000/functions/v1/api' }, SELF],
  ] as const)('leaves it out: %s', (_what, cli, endpoint) => {
    const r = resolveStdioCredentials({ MUSHI_API_ENDPOINT: endpoint }, cli, DEFAULT_ENDPOINT)
    expect(r).toMatchObject({ apiKey: '', apiKeySource: '', endpoint, savedKeyFor: cli.endpoint ?? DEFAULT_ENDPOINT })
    const report = missingApiKeyReport({ env: { MUSHI_API_ENDPOINT: endpoint }, cli, resolved: r })
    expect(report).toContain(`which is not sent to ${endpoint}`)
    expect(report).toContain(`mushi login --endpoint ${endpoint}`)
    expect(report).not.toContain(CLI_WITH_KEY.apiKey)
  })

  it('leaves it out when the CLI endpoint was changed after the key was saved', () => {
    const cli = { ...CLI_WITH_KEY, endpoint: SELF, apiKeyEndpoint: DEFAULT_ENDPOINT }
    expect(resolveStdioCredentials({}, cli, DEFAULT_ENDPOINT).apiKey).toBe('')
    expect(resolveStdioCredentials({ MUSHI_API_ENDPOINT: DEFAULT_ENDPOINT }, cli, DEFAULT_ENDPOINT).apiKey).toBe('mushi_fromcli')
  })

  it('uses it for the same server on another path, and a key given with the address always', () => {
    const cli = { ...CLI_WITH_KEY, endpoint: SELF }
    expect(resolveStdioCredentials({ MUSHI_API_ENDPOINT: SELF.replace('/v1/api', '/v2/api/') }, cli, DEFAULT_ENDPOINT).apiKey).toBe('mushi_fromcli')
    expect(resolveStdioCredentials({}, cli, DEFAULT_ENDPOINT).apiKey).toBe('mushi_fromcli')
    expect(resolveStdioCredentials({ MUSHI_API_ENDPOINT: 'https://other.host/api', MUSHI_API_KEY: 'mushi_other' }, cli, DEFAULT_ENDPOINT)).toMatchObject({ apiKey: 'mushi_other', savedKeyFor: null })
  })
})

describe('missingApiKeyReport', () => {
  it('says the client did not expand the variable and names the client-side fixes', () => {
    const env = { MUSHI_API_KEY: '${MUSHI_API_KEY}' }
    const report = missingApiKeyReport({ env, cli: NO_CLI, resolved: resolveStdioCredentials(env, NO_CLI, DEFAULT_ENDPOINT) })
    expect(report).toContain('env MUSHI_API_KEY        → set to the unexpanded placeholder ${MUSHI_API_KEY}')
    expect(report).toContain('did not expand the variable reference')
    expect(report).toMatch(/Claude Desktop does not expand variables/)
    expect(report).toMatch(/\$\{env:MUSHI_API_KEY\}/)
    expect(report).toMatch(/serving setup mode/)
  })

  it('keeps the plain missing-key report free of placeholder advice', () => {
    const report = missingApiKeyReport({ env: {}, cli: NO_CLI, resolved: resolveStdioCredentials({}, NO_CLI, DEFAULT_ENDPOINT) })
    expect(report).toContain('env MUSHI_API_KEY        → not set')
    expect(report).toContain(NO_CLI.path)
    expect(report).not.toContain('did not expand')
    expect(report).toContain(`MUSHI_API_ENDPOINT  unset → ${DEFAULT_ENDPOINT}`)
  })
})

describe('plain http:// to the private network needs MUSHI_ALLOW_INSECURE_HTTP=1', () => {
  const LAN = 'http://host.docker.internal:54321/functions/v1/api'

  it('refuses a private-network address by default and names the switch', () => {
    const r = resolveStdioCredentials({ MUSHI_API_KEY: 'mushi_k', MUSHI_API_ENDPOINT: LAN }, NO_CLI, DEFAULT_ENDPOINT)
    expect(r.endpoint).toBe('')
    expect(r.endpointError).toContain('MUSHI_ALLOW_INSECURE_HTTP=1')
  })

  it('allows it with the switch, with a warning', () => {
    const r = resolveStdioCredentials({ MUSHI_API_KEY: 'mushi_k', MUSHI_API_ENDPOINT: LAN, MUSHI_ALLOW_INSECURE_HTTP: '1' }, NO_CLI, DEFAULT_ENDPOINT)
    expect(r).toMatchObject({ endpoint: LAN, endpointError: null, apiKey: 'mushi_k' })
    expect(r.endpointWarning).toMatch(/over plain http:\/\//)
  })

  it('never allows a public host, and does not offer the switch', () => {
    const r = resolveStdioCredentials({ MUSHI_API_KEY: 'mushi_k', MUSHI_API_ENDPOINT: 'http://api.example.com/api', MUSHI_ALLOW_INSECURE_HTTP: '1' }, NO_CLI, DEFAULT_ENDPOINT)
    expect(r.endpoint).toBe('')
    expect(r.endpointError).not.toContain('MUSHI_ALLOW_INSECURE_HTTP')
    for (const [url, want] of [['http://10.1.2.3/api', 'lan'], ['http://172.16.0.1/api', 'lan'], ['http://172.32.0.1/api', 'no'], ['http://mushi.local/api', 'lan'], ['https://x.example/api', 'safe']] as const) {
      expect(endpointKeySafety(url), url).toBe(want)
    }
  })
})
