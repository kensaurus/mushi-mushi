/**
 * Hosted get_backend_health: its three routes take a console session, not an
 * API key. A key gets one plain error; a session gets the answer, or the
 * error of the part that failed, never an error text inside a result.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { apiRoutes, refusalOf } from '../../../../scripts/lib/caller-routes.mjs'
import { buildManifestTools } from '../../supabase/functions/mcp/manifest-tools.ts'

const PROJECT = 'a0000000-0000-4000-8000-0000000000aa'

function tool(apiCall: (path: string) => Promise<unknown>) {
  return buildManifestTools({
    apiCall,
    requireString: () => {},
    McpError: class extends Error {
      constructor(public code: number, message: string) {
        super(message)
      }
    },
    ERR_INVALID_PARAMS: -32602,
    ERR_INVALID_REQUEST: -32600,
  }).get_backend_health
}

// Reading the route table takes seconds on a busy machine: not in the first test's time.
beforeAll(() => void apiRoutes(), 30_000)

describe('hosted get_backend_health', () => {
  it('tells a key holder what to use instead, without asking the api', async () => {
    const apiCall = vi.fn(async () => ({}))
    const headers = { 'X-Mushi-Api-Key': 'mushi_x', Authorization: 'Bearer mushi_x' }
    await expect(tool(apiCall).handler({ projectId: PROJECT }, { authHeaders: headers })).rejects.toThrow(/console sign-in.*run_fullstack_audit/)
    expect(apiCall).not.toHaveBeenCalled()
  })

  it('answers a console session, on routes that exist', async () => {
    const asked: string[] = []
    const result = await tool(async (path) => {
      asked.push(path)
      return { path }
    }).handler({ projectId: PROJECT }, { authHeaders: { Authorization: 'Bearer jwt' } })
    expect(Object.keys(result as object)).toEqual(['schema', 'advisors', 'logs'])
    expect(asked).toHaveLength(3)
    for (const path of asked) expect(refusalOf({ method: 'GET', path, scopes: [] })).toMatch(/takes no API key/)
  })

  it('a part that fails is an error', async () => {
    const failing = tool(async (path) => {
      if (path.includes('/logs')) throw new Error('Upstream 502')
      return {}
    })
    const ctx = { authHeaders: { Authorization: 'Bearer jwt' } }
    await expect(failing.handler({ projectId: PROJECT }, ctx)).rejects.toThrow('Upstream 502')
    await expect(failing.handler({ projectId: PROJECT, includeLogs: false }, ctx)).resolves.toEqual({ schema: {}, advisors: {}, logs: null })
  })
})
