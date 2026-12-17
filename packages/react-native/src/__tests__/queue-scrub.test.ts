/**
 * React Native's offline queue runs core's last scrub before it stores a report: nothing it keeps or
 * later sends holds an email, a token or a sign-in code, and who the report is about stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
    removeItem: async (k: string) => void store.delete(k),
  },
}))

import { AsyncStorageQueue } from '../storage/async-storage-queue'
import { setStorageLoadersForTests, type WebCryptoLike } from '../storage/secure-storage'

const EMAIL = 'jake@example.com'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'
const CODE = '4f9c2a71e8'
const TEXT = `Mail ${EMAIL}, token ${JWT}, back from https://app.example/callback?code=${CODE}`

let bodies: string[]
beforeEach(() => {
  store.clear()
  bodies = []
  vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
    bodies.push(String(init.body))
    return new Response('{}', { status: 200 })
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('the offline queue scrubs before it stores', () => {
  it('stores and sends no email, token or sign-in code; keeps the person', async () => {
    const queue = new AsyncStorageQueue({ apiEndpoint: 'https://api.test', apiKey: 'k', projectId: 'p', secureStorage: false })
    await queue.enqueue({
      id: 'r1',
      projectId: 'p',
      description: TEXT,
      metadata: { note: TEXT, screen: { title: TEXT }, user: { id: 'u1', email: EMAIL } },
      consoleLogs: [{ level: 'error', message: TEXT, timestamp: 1 }],
      environment: { url: `https://app.example/cb?code=${CODE}` },
    })
    const stored = [...store.values()].join('\n')
    await queue.flush()
    expect(bodies).toHaveLength(1)
    for (const secret of [JWT, CODE]) {
      expect(stored, secret).not.toContain(secret)
      expect(bodies[0], secret).not.toContain(secret)
    }
    const sent = JSON.parse(bodies[0]!) as { description: string; metadata: Record<string, unknown> }
    expect(sent.description).not.toContain(EMAIL)
    expect(JSON.stringify(sent.metadata.note)).not.toContain(EMAIL)
    expect(sent.metadata.user).toEqual({ id: 'u1', email: EMAIL })
  })
})

describe('the offline queue when encryption is installed and fails', () => {
  afterEach(() => setStorageLoadersForTests(null))
  const secure = { getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }
  const failing: WebCryptoLike = {
    getRandomValues: (b) => globalThis.crypto.getRandomValues(b),
    subtle: { importKey: globalThis.crypto.subtle.importKey.bind(globalThis.crypto.subtle), encrypt: async () => { throw new Error('OperationError') } } as unknown as SubtleCrypto,
  }

  it('stores nothing, and enqueue says so', async () => {
    setStorageLoadersForTests({ secure: async () => secure, async: async () => null, crypto: async () => failing })
    const queue = new AsyncStorageQueue({ apiEndpoint: 'https://api.test', apiKey: 'k', projectId: 'p', secureStorage: true })
    expect(await queue.enqueue({ id: 'r9', projectId: 'p', description: TEXT })).toBe(false)
    expect([...store.values()].join('')).not.toContain('r9')
  })

  it('without crypto installed it stores the report, as documented', async () => {
    setStorageLoadersForTests({ secure: async () => secure, async: async () => null, crypto: async () => null })
    const queue = new AsyncStorageQueue({ apiEndpoint: 'https://api.test', apiKey: 'k', projectId: 'p', secureStorage: true })
    expect(await queue.enqueue({ id: 'r10', projectId: 'p', description: 'plain' })).toBe(true)
  })
})
