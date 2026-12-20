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
import { personMark } from '@mushi-mushi/core'
import { createReporterOwner } from '../storage/reporter-owner'

beforeEach(() => store.clear())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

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

describe('a new run on a device the last person used', () => {
  let clock = 1_000
  beforeEach(() => {
    clock = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })
  /** The last run: person-a signed in with identify() (an old-style mark) and the token is stored. */
  function lastPersonWasA() {
    store.set('@mushi:reporter_token', 'mushi_a')
    store.set('@mushi:owner_i:p', personMark('person-a'))
  }

  it('A by identify, then B by token: A\'s token is gone before B\'s first call', async () => {
    lastPersonWasA()
    const run = start()
    expect(await run.owner.token()).not.toBe('mushi_a')
    run.owner.claim('t', 'person-b')
    const b = await run.owner.token()
    expect(b).not.toBe('mushi_a')
    expect(store.get('@mushi:reporter_token')).toBe(b)
    expect(store.get('@mushi:owner_i:p')).toBeFalsy()
    expect(store.get('@mushi:marks:p')).toMatch(/^s2:[0-9a-f]{64}$/)
  })

  it('opens them for the same person named either way (yen-yen)', async () => {
    lastPersonWasA()
    const run = start()
    run.owner.claim('t', 'person-a')
    expect(await run.owner.token()).toBe('mushi_a')
    expect(run.owner.confirmed()).toBe(true)
    const next = start()
    next.owner.claim('i', 'person-a')
    expect(await next.owner.token()).toBe('mushi_a')
  })

  it('links the other way\'s id within 30 s once; after 31 s, or a second one, forgets', async () => {
    const run = start()
    run.owner.claim('i', 'internal-a')
    await run.owner.token()
    clock += 29_000
    run.owner.claim('t', 'a@example.com')
    expect(await run.owner.token()).toBe('mushi_stored')
    run.owner.claim('t', 'b@example.com')
    expect(await run.owner.token()).not.toBe('mushi_stored')

    const late = start()
    late.owner.claim('i', 'internal-a')
    const a = await late.owner.token()
    clock += 31_000
    late.owner.claim('t', 'someone@example.com')
    expect(await late.owner.token()).not.toBe(a)
  })

  it('keeps them closed while the marks can\'t be read, and forgets nothing', async () => {
    lastPersonWasA()
    const get = store.get.bind(store)
    const failing = vi.spyOn(store, 'get').mockImplementation((k: string) => {
      if (k.startsWith('@mushi:owner_') || k.startsWith('@mushi:marks')) throw new Error('read failed')
      return get(k)
    })
    const run = start()
    run.owner.claim('i', 'person-a')
    expect(await run.owner.token()).not.toBe('mushi_a')
    expect(run.owner.confirmed()).toBe(false)
    expect(store.get('@mushi:reporter_token')).toBe('mushi_a')
    expect(run.onForget).not.toHaveBeenCalled()
    failing.mockRestore()
    const next = start()
    next.owner.claim('i', 'person-a')
    expect(await next.owner.token()).toBe('mushi_a')
  })

  it('a null identity token closes them and forgets nothing; the same person reopens them', async () => {
    const run = start()
    run.owner.claim('t', 'a@example.com')
    expect(await run.owner.token()).toBe('mushi_stored')
    run.owner.unconfirm()
    expect(await run.owner.token()).not.toBe('mushi_stored')
    expect(run.onForget).not.toHaveBeenCalled()
    run.owner.claim('t', 'a@example.com')
    expect(await run.owner.token()).toBe('mushi_stored')
  })

  it('a null token leaves a visitor\'s reports open only where nobody was ever marked', async () => {
    const guest = start()
    guest.owner.unconfirm()
    expect(await guest.owner.token()).toBe('mushi_stored')
    lastPersonWasA()
    const marked = start()
    marked.owner.unconfirm()
    expect(await marked.owner.token()).not.toBe('mushi_a')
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
