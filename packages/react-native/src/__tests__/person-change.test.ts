/**
 * React Native: after a sign-out, or when another person signs in, the device
 * starts as a new reporter; and a report saved offline goes out only with its
 * own author's identity, from its own project.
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
import { createReporterOwner } from '../storage/reporter-owner'

beforeEach(() => store.clear())
afterEach(() => vi.unstubAllGlobals())

/** One app start: the stored token loads after the first calls, as in the provider. */
function start(stored = 'mushi_stored') {
  let n = 0
  const token = { current: 'rn-anon' }
  const saved = store.get('@mushi:reporter_token') ?? stored
  const ready = { current: Promise.resolve().then(() => void (token.current = saved)) }
  const onForget = vi.fn()
  const owner = createReporterOwner({ projectId: 'p', secureStorage: false, token, ready, newToken: () => `mushi_new_${saved}_${++n}`, onForget })
  return { owner, onForget, settled: async () => (await ready.current, token.current) }
}

describe('whose reports the device token opens', () => {
  it('a first sign-in, a token refresh and a restart keep it', async () => {
    const a = start()
    a.owner.claim('i', 'person-a')
    a.owner.claim('t', 'a@example.com')
    a.owner.claim('t', 'a@example.com')
    expect(await a.settled()).toBe('mushi_stored')
    const again = start()
    again.owner.claim('i', 'person-a')
    expect(await again.settled()).toBe('mushi_stored')
    expect(again.onForget).not.toHaveBeenCalled()
  })

  it('a sign-out replaces it, also when called before the stored token has loaded', async () => {
    const a = start()
    a.owner.forget()
    const fresh = await a.settled()
    expect(fresh).toMatch(/^mushi_new_/)
    expect(store.get('@mushi:reporter_token')).toBe(fresh)
    expect(a.onForget).toHaveBeenCalledTimes(1)
  })

  it('another person replaces it: at once, and after a restart with no sign-out call', async () => {
    const a = start()
    a.owner.claim('i', 'person-a')
    a.owner.claim('i', 'person-b')
    expect(a.onForget).toHaveBeenCalledTimes(1)
    const b = await a.settled()
    expect(b).toMatch(/^mushi_new_/)
    const restarted = start()
    restarted.owner.claim('i', 'person-c')
    expect(await restarted.settled()).not.toBe(b)
  })

  it('keeps a mark of the last person, never their id', async () => {
    const a = start()
    a.owner.claim('i', 'a@example.com')
    await a.settled()
    expect(JSON.stringify([...store])).not.toContain('a@example.com')
  })
})

describe('reports saved offline', () => {
  const saved = (id: string, author?: string, projectId = 'p') => ({ id, projectId, description: 'Saved while offline', metadata: author ? { user: { id: author } } : {} })
  let sent: Array<{ id: string; identity: string | null }>
  let fail: string | null
  const queueFor = (person: string | null, projectId = 'p') =>
    new AsyncStorageQueue({ apiEndpoint: 'https://api.test', apiKey: 'k', projectId, secureStorage: false, getUserId: () => person, getUserToken: () => (person ? `token-of-${person}` : null) })
  beforeEach(() => {
    sent = []
    fail = null
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
      const id = JSON.parse(String(init.body)).id as string
      if (id === fail) return new Response('{}', { status: 400 })
      sent.push({ id, identity: new Headers(init.headers).get('X-Mushi-User-Token') })
      return new Response('{}', { status: 200 })
    })
  })

  it('A\'s report never goes out with B\'s token', async () => {
    await queueFor('a').enqueue(saved('r1', 'a'))
    await queueFor('b').flush()
    expect(sent).toEqual([{ id: 'r1', identity: null }])
  })

  it('A\'s report goes out as A when A is signed in, a visitor\'s as nobody', async () => {
    await queueFor('a').enqueue(saved('r1', 'a'))
    await queueFor('a').enqueue(saved('r2'))
    await queueFor('a').flush()
    expect(sent).toEqual([{ id: 'r1', identity: 'token-of-a' }, { id: 'r2', identity: null }])
  })

  it('two projects each send only their own', async () => {
    await queueFor(null, 'p').enqueue(saved('mine', undefined, 'p'))
    await queueFor(null, 'q').enqueue(saved('theirs', undefined, 'q'))
    expect(await queueFor(null, 'q').flush()).toBe(1)
    expect(sent.map((s) => s.id)).toEqual(['theirs'])
    expect(await queueFor(null, 'p').flush()).toBe(1)
    expect(sent.map((s) => s.id)).toEqual(['theirs', 'mine'])
  })

  it('a report that cannot be sent keeps itself and the ones after it', async () => {
    for (const id of ['r1', 'r2', 'r3']) await queueFor(null).enqueue(saved(id))
    fail = 'r2'
    expect(await queueFor(null).flush()).toBe(1)
    expect(await queueFor(null).size()).toBe(2)
  })
})
