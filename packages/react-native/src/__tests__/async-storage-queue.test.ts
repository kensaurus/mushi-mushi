import { afterEach, describe, it, expect, vi } from 'vitest'
import { ENCODED_BODY_FIELD, ENCODED_BODY_TYPE } from '@mushi-mushi/core'
import { AsyncStorageQueue } from '../storage/async-storage-queue'

const { store, read } = vi.hoisted(() => ({ store: new Map<string, string>(), read: { fails: false as boolean | string } }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => {
      if (read.fails) throw new Error(String(read.fails))
      return store.get(k) ?? null
    },
    setItem: async (k: string, v: string) => void store.set(k, v),
    removeItem: async (k: string) => void store.delete(k),
  },
}))

describe('the headers of a saved report', () => {
  afterEach(() => vi.unstubAllGlobals())
  const headersWith = async (config: { sdkPackage?: string; sdkVersion?: string; getUserToken: () => string | null }) => {
    store.clear()
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const queue = new AsyncStorageQueue({ apiEndpoint: 'https://api.example.com', apiKey: 'mushi_test_key', projectId: 'proj-abc', ...config })
    await queue.enqueue({ id: 'r1', projectId: 'proj-abc', description: 'x' })
    expect(await queue.flush()).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    return fetchMock.mock.calls[0]![1]!.headers as Record<string, string>
  }

  it('name the project, the SDK package and version, and carry the user token', async () => {
    expect(
      await headersWith({ sdkPackage: '@mushi-mushi/react-native', sdkVersion: '0.19.0', getUserToken: () => 'eyJhbG.test.token' }),
    ).toMatchObject({
      'Content-Type': 'application/json',
      'X-Mushi-Api-Key': 'mushi_test_key',
      'X-Mushi-Project': 'proj-abc',
      'X-Mushi-SDK-Package': '@mushi-mushi/react-native',
      'X-Mushi-SDK-Version': '0.19.0',
      'X-Mushi-User-Token': 'eyJhbG.test.token',
      'X-Mushi-Internal': 'report-submit',
    })
  })

  it('have no user token when nobody is signed in', async () => {
    const headers = await headersWith({ getUserToken: () => null })
    expect(headers['X-Mushi-User-Token']).toBeUndefined()
    expect(headers['X-Mushi-Project']).toBe('proj-abc')
  })
})

// The class is public, and an app's own state is often frozen (Immer, Redux Toolkit).
it('keeps a frozen report, says so, and does not add to it', async () => {
  store.clear()
  const queue = new AsyncStorageQueue({ apiEndpoint: 'https://api.example.com', apiKey: 'k', projectId: 'p' })
  await expect(queue.enqueue(Object.freeze({ id: 'r1', projectId: 'p', description: 'x' }))).resolves.toBe(true)
  await expect(queue.enqueue(Object.freeze({ id: 'r2', projectId: 'p', description: 'x', screenshotDataUrl: 'A'.repeat(1_100_000) }))).resolves.toBe(true)
  expect(await queue.size()).toBe(2)
})

// ADR 0155: a report that is not accepted as plain JSON.
describe('a report that does not get through', () => {
  const hostPage = () => new Response('<html></html>', { status: 403, headers: { 'Content-Type': 'text/html' } })
  const queued = async (...ids: string[]) => {
    store.clear()
    const queue = new AsyncStorageQueue({ apiEndpoint: 'https://api.example.com', apiKey: 'k', projectId: 'p' })
    for (const id of ids) await queue.enqueue({ id, projectId: 'p', description: id })
    return queue
  }
  const decode = (body: unknown) =>
    JSON.parse(atob((JSON.parse(String(body)) as Record<string, string>)[ENCODED_BODY_FIELD]!)) as { id: string }
  afterEach(() => vi.unstubAllGlobals())

  it('arrives encoded', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const queue = await queued('kept')
    expect(await queue.flush()).toBe(1)
    const second = fetchMock.mock.calls[1]![1]!
    expect(second.headers).toMatchObject({ 'Content-Type': ENCODED_BODY_TYPE, 'X-Mushi-Api-Key': 'k' })
    expect(decode(second.body).id).toBe('kept')
    expect(await queue.size()).toBe(0)
  })

  it('refused in both forms, it stays and does not hold up the ones behind it', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = String(init.body)
      const id = body.includes(ENCODED_BODY_FIELD) ? decode(body).id : (JSON.parse(body) as { id: string }).id
      return id === 'kept' ? hostPage() : Response.json({ ok: true })
    })
    const queue = await queued('kept', 'plain-1', 'plain-2')
    expect(await queue.flush()).toBe(2)
    expect(await queue.size()).toBe(1)
  })

  it.each([400, 415])('a server too old to read the encoded form (%i): it stays, and the next pass sends it plain', async (status) => {
    let refuse = 1
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (String(init.body).includes(ENCODED_BODY_FIELD)) return Response.json({ error: { code: 'VALIDATION_ERROR' } }, { status })
      return refuse-- > 0 ? hostPage() : Response.json({ ok: true })
    })
    const queue = await queued('kept')
    expect(await queue.flush()).toBe(0)
    expect(await queue.size()).toBe(1)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    expect(await queue.flush()).toBe(1)
    vi.restoreAllMocks()
  })

  it('a kept report waits 10 minutes, and ends 24 hours after its first refusal', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T00:00:00Z') })
    try {
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => hostPage())
      vi.stubGlobal('fetch', fetchMock)
      const queue = await queued('kept')
      const passAt = async (minutes: number) => {
        vi.setSystemTime(new Date(Date.parse('2026-12-24T00:00:00Z') + minutes * 60_000))
        fetchMock.mockClear()
        await queue.flush()
        return [fetchMock.mock.calls.length, await queue.size()]
      }
      expect(await passAt(0)).toEqual([2, 1])
      expect(await passAt(9)).toEqual([0, 1])
      expect(await passAt(11)).toEqual([2, 1])
      expect(await passAt(23 * 60)).toEqual([2, 1])
      expect(await passAt(24 * 60 + 1)).toEqual([2, 0])
    } finally {
      vi.useRealTimers()
    }
  })

  /** A server that answers by report id: an answer given once, or the last one for good. All others arrive. */
  function server(answers: Record<string, Array<() => Response | Promise<Response>>> = {}) {
    const got: Array<{ id: string; screenshotDataUrl?: string }> = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const report = JSON.parse(String(init.body)) as (typeof got)[number]
      got.push(report)
      const next = answers[report.id]
      return next ? (next.length > 1 ? next.shift()! : next[0]!)() : Response.json({ ok: true })
    })
    return { got, ids: () => got.map((r) => r.id) }
  }
  const refusal = (status: number, code: string) => () => Response.json({ ok: false, error: { code } }, { status })
  const kept = () => (JSON.parse([...store.values()].join('') || '[]') as Array<{ report: { id: string } }>).map((q) => q.report.id)
  // Stored as plain text here, so that a test can read what is left.
  const plain = async (...ids: string[]) => {
    store.clear()
    const queue = new AsyncStorageQueue({ apiEndpoint: 'https://api.example.com', apiKey: 'k', projectId: 'p', secureStorage: false })
    for (const id of ids) await queue.enqueue({ id, projectId: 'p', description: id })
    return queue
  }

  it.each([
    [400, 'VALIDATION_ERROR'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [422, 'VALIDATION_ERROR'],
  ])('%i %s will never change: it goes, and no longer blocks the ones behind it', async (status, code) => {
    const { ids } = server({ a: [refusal(status, code)] })
    const queue = await plain('a', 'b')
    expect(await queue.flush()).toBe(1)
    expect(ids()).toEqual(['a', 'b'])
    expect(kept()).toEqual([])
  })

  it.each([
    [401, 'INVALID_API_KEY'],
    [402, 'QUOTA_EXCEEDED'],
  ])('%i %s can be put right: all stay, and arrive after that', async (status, code) => {
    const { ids } = server({ a: [refusal(status, code), async () => Response.json({ ok: true })] })
    const queue = await plain('a', 'b')
    expect(await queue.flush()).toBe(0)
    expect(ids()).toEqual(['a'])
    expect(kept()).toEqual(['a', 'b'])
    expect(await queue.flush()).toBe(2)
    expect(kept()).toEqual([])
  })

  it('403 for a key without the right scope: it stays for a day, the others go on, and it arrives once that is put right', async () => {
    const { ids } = server({ a: [refusal(403, 'INSUFFICIENT_SCOPE'), async () => Response.json({ ok: true })] })
    const queue = await plain('a', 'b')
    expect(await queue.flush()).toBe(1)
    expect(ids()).toEqual(['a', 'b'])
    expect(kept()).toEqual(['a'])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    expect(await queue.flush()).toBe(1)
    vi.restoreAllMocks()
    expect(kept()).toEqual([])
  })

  it('twelve reports with pictures: every word is kept, and the newest pictures', async () => {
    const queue = await plain()
    const picture = 'data:image/jpeg;base64,' + 'A'.repeat(300_000)
    for (let i = 0; i < 12; i++) {
      expect(await queue.enqueue({ id: `r${i}`, projectId: 'p', description: `words ${i}`, screenshotDataUrl: picture })).toBe(true)
    }
    const text = [...store.values()].join('')
    const reports = (JSON.parse(text) as Array<{ report: { description: string; screenshotDataUrl?: string } }>).map((q) => q.report)
    expect(reports.map((r) => r.description)).toEqual(Array.from({ length: 12 }, (_, i) => `words ${i}`))
    expect(reports.map((r) => r.screenshotDataUrl === picture)).toEqual([...Array(9).fill(false), true, true, true])
    expect(text.length).toBeLessThanOrEqual(1_000_000)
  })

  it('saving while the list can not be read: says no, and the list stays complete', async () => {
    const queue = await plain('a', 'b')
    read.fails = 'storage is busy'
    const saved = await queue.enqueue({ id: 'c', projectId: 'p', description: 'c' }).finally(() => { read.fails = false })
    expect(saved).toBe(false)
    expect(kept()).toEqual(['a', 'b'])
    expect(await queue.enqueue({ id: 'c', projectId: 'p', description: 'c' })).toBe(true)
    expect(kept()).toEqual(['a', 'b', 'c'])
  })

  it('a pass and a count while the list can not be read: nothing, and no error', async () => {
    const queue = await plain('a')
    read.fails = 'storage is busy'
    const answers = [await queue.flush(), await queue.size()]
    read.fails = false
    expect(answers).toEqual([0, 0])
    expect(kept()).toEqual(['a'])
  })

  it.each([
    ['too long for Android to read', () => { read.fails = 'Row too big to fit into CursorWindow requiredPos=0, totalPos=1' }],
    ['not a list', () => { store.set([...store.keys()][0]!, 'mushi') }],
  ])('a stored value that is %s: a new report can still be kept', async (_, spoil) => {
    const queue = await plain('a')
    spoil()
    const saved = await queue.enqueue({ id: 'b', projectId: 'p', description: 'b' }).finally(() => { read.fails = false })
    expect(saved).toBe(true)
    expect(kept()).toEqual(['b'])
  })

  it('too large with its picture: the text goes alone', async () => {
    const { got } = server({ a: [refusal(413, 'PAYLOAD_TOO_LARGE'), async () => Response.json({ ok: true })] })
    const queue = await plain()
    await queue.enqueue({ id: 'a', projectId: 'p', description: 'a', screenshotDataUrl: 'data:image/png;base64,AA' })
    expect(await queue.flush()).toBe(1)
    expect(got.map((r) => !!r.screenshotDataUrl)).toEqual([true, false])
    expect(kept()).toEqual([])
  })

  describe('while a pass is running', () => {
    const slow = () => {
      let answer!: (ok: boolean) => void
      const waits = new Promise<Response>((resolve) => { answer = (ok) => resolve(Response.json({ ok }, { status: ok ? 200 : 401 })) })
      return { answer, waits: () => waits }
    }

    it.each([[true, ['new']], [false, ['a', 'new']]])('a report saved then is still there after it (sent: %s)', async (ok, left) => {
      const { waits, answer } = slow()
      const { ids } = server({ a: [waits] })
      const queue = await plain('a')
      const pass = queue.flush()
      await vi.waitFor(() => expect(ids()).toEqual(['a']))
      expect(await queue.enqueue({ id: 'new', projectId: 'p', description: 'new' })).toBe(true)
      answer(ok)
      await pass
      expect(kept()).toEqual(left)
    })

    it('a second one, from this queue or a new one of the app, sends nothing twice', async () => {
      const { waits, answer } = slow()
      const { ids } = server({ a: [waits] })
      const queue = await plain('a', 'b')
      const again = new AsyncStorageQueue({ apiEndpoint: 'https://api.example.com', apiKey: 'k', projectId: 'p', secureStorage: false })
      const passes: Array<Promise<number>> = []
      // One after the other: Vitest fails two imports of a mocked package at the same moment.
      for (const each of [queue, queue, again]) {
        passes.push(each.flush())
        await new Promise((r) => setTimeout(r, 30))
      }
      expect(ids()).toEqual(['a'])
      answer(true)
      await Promise.all(passes)
      expect(ids()).toEqual(['a', 'b'])
      expect(kept()).toEqual([])
    })
  })

  it('a list that can not be read for a moment is not emptied', async () => {
    const { ids } = server({ a: [async () => { read.fails = 'storage is busy'; return Response.json({ ok: true }) }, async () => Response.json({ ok: true })] })
    const queue = await plain('a', 'b', 'c')
    await queue.flush().finally(() => { read.fails = false })
    expect(ids()).toEqual(['a', 'b', 'c'])
    expect(kept()).toEqual(['a', 'b', 'c'])
    // The server knows them by their id: sent again, each is still one report.
    await queue.flush()
    expect(kept()).toEqual([])
  })

  it('two reports saved at the same moment are both stored', async () => {
    const queue = await plain()
    await Promise.all(['a', 'b'].map((id) => queue.enqueue({ id, projectId: 'p', description: id })))
    expect(kept()).toEqual(['a', 'b'])
  })

  it('a send that gets no answer ends by itself, and the next pass can start', async () => {
    let hang = true
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      if (!hang) return Promise.resolve(Response.json({ ok: true }))
      signals.push(init.signal!)
      // Without a signal it hangs for good, as on Android.
      return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    })
    const queue = await plain('a')
    vi.useFakeTimers()
    try {
      const pass = queue.flush()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(await pass).toBe(0)
      expect(signals).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
    hang = false
    expect(await queue.flush()).toBe(1)
  })
})
