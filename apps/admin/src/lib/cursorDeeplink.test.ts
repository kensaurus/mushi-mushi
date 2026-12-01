import { describe, expect, it } from 'vitest'
import { buildCursorOrgDeeplink, buildStdioConfig, buildVsCodeOrgDeeplink } from './cursorDeeplink'

describe('buildStdioConfig', () => {
  it('pins the app with MUSHI_PROJECT_ID when given one', () => {
    const config = buildStdioConfig('p1', 'k', 'https://example.test/functions/v1/api')
    expect(config.env.MUSHI_PROJECT_ID).toBe('p1')
    expect(config.env.MUSHI_FEATURES).toBe('core')
  })

  it('leaves MUSHI_PROJECT_ID out for null, so the server reads the git remote', () => {
    const config = buildStdioConfig(null, 'k', 'https://example.test/functions/v1/api')
    expect('MUSHI_PROJECT_ID' in config.env).toBe(false)
    expect(config.env.MUSHI_API_KEY).toBe('k')
  })
})

describe('cursorDeeplink', () => {
  const accountLabel = 'My Account'
  const apiKey = 'mcp-test-key'
  const apiEndpoint = 'https://example.supabase.co/functions/v1/api'

  it('buildCursorOrgDeeplink base64-encodes config under the Cursor deeplink authority', () => {
    const url = buildCursorOrgDeeplink(accountLabel, apiKey, apiEndpoint)
    expect(url).toMatch(/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?/)

    const params = new URLSearchParams(url.split('?')[1]!)
    const config = JSON.parse(atob(decodeURIComponent(params.get('config')!)))
    expect(config.env.MUSHI_API_ENDPOINT).toBe(apiEndpoint)
    expect(config.env.MUSHI_API_KEY).toBe(apiKey)
  })

  it('buildVsCodeOrgDeeplink uses vscode:mcp/install with URL-encoded JSON config', () => {
    const url = buildVsCodeOrgDeeplink(accountLabel, apiKey, apiEndpoint)
    expect(url.startsWith('vscode:mcp/install?')).toBe(true)
    expect(url).not.toContain('anysphere.cursor-deeplink')
    expect(url).not.toMatch(/config=[A-Za-z0-9+/=]+/) // not raw base64 in query

    const params = new URLSearchParams(url.slice('vscode:mcp/install?'.length))
    expect(params.get('name')).toBeTruthy()
    const config = JSON.parse(decodeURIComponent(params.get('config')!))
    expect(config.type).toBe('stdio')
    expect(config.env.MUSHI_API_ENDPOINT).toBe(apiEndpoint)
    expect(config.env.MUSHI_API_KEY).toBe(apiKey)
  })
})
