import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ mutate: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetchMutate: api.mutate }))
vi.mock('./env', () => ({ RESOLVED_EXTERNAL_API_URL: 'https://api.example.test/functions/v1/api' }))
vi.mock('./appPath', () => ({ appUrl: (p: string) => `https://console.example.test${p}` }))

import { connectLazycow, lazycowConnectCode } from './lazycowConnect'

const P = '1000000a-0000-4000-8000-000000000001'
/** As Lazycow reads it: `mushi1.`, then base64url JSON. */
const read = (code: string) => JSON.parse(Buffer.from(code.replace(/^mushi1\./, ''), 'base64url').toString('utf8'))

beforeEach(() => api.mutate.mockReset())

describe('lazycowConnectCode', () => {
  it('is mushi1. and unpadded base64url of the five fields, whatever the name holds', () => {
    for (const name of ['Cheezu', 'つまごい カメラ', 'a', 'ab', 'abc', '??>>~~ÿÿ📷']) {
      const c = { api: 'https://api.example.test/functions/v1/api', project: P, name, key: 'mushi_abc', view: 'https://console.example.test/releases?view=videos' }
      const code = lazycowConnectCode(c)
      expect(code).toMatch(/^mushi1\.[A-Za-z0-9_-]+$/)
      expect(read(code)).toEqual(c)
    }
  })

  it('stays the same text for the same connection', () => {
    expect(lazycowConnectCode({ api: 'a', project: 'p', name: 'n', key: 'k', view: 'v' })).toBe('mushi1.eyJhcGkiOiJhIiwicHJvamVjdCI6InAiLCJuYW1lIjoibiIsImtleSI6ImsiLCJ2aWV3IjoidiJ9')
  })
})

describe('connectLazycow', () => {
  it('makes one key for this app that reaches its videos only, and packs it', async () => {
    api.mutate.mockResolvedValue({ ok: true, data: { key: 'mushi_secret' } }) // gitleaks:allow
    const code = await connectLazycow(P, 'Cheezu')
    expect(api.mutate).toHaveBeenCalledTimes(1)
    const [path, init] = api.mutate.mock.calls[0]
    expect(path).toBe(`/v1/admin/projects/${P}/keys`)
    expect(JSON.parse(init.body)).toEqual({ scopes: ['videos:write'], label: 'Lazycow videos' })
    expect(read(code)).toEqual({
      api: 'https://api.example.test/functions/v1/api',
      project: P,
      name: 'Cheezu',
      key: 'mushi_secret', // gitleaks:allow
      view: `https://console.example.test/releases?view=videos&project=${P}`,
    })
  })

  it('says why when the key is refused', async () => {
    api.mutate.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can make keys.' } })
    await expect(connectLazycow(P, 'Cheezu')).rejects.toThrow('Only an owner or admin can make keys.')
  })
})
