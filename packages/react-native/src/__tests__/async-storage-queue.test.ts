import { afterEach, describe, it, expect, vi } from 'vitest'
import { ENCODED_BODY_FIELD, ENCODED_BODY_TYPE } from '@mushi-mushi/core'
import { AsyncStorageQueue, buildOfflineFlushHeaders } from '../storage/async-storage-queue'

const { store } = vi.hoisted(() => ({ store: new Map<string, string>() }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
    removeItem: async (k: string) => void store.delete(k),
  },
}))

describe('buildOfflineFlushHeaders', () => {
  it('includes project, SDK package/version, and user token headers', () => {
    const headers = buildOfflineFlushHeaders({
      apiEndpoint: 'https://api.example.com',
      apiKey: 'mushi_test_key',
      projectId: 'proj-abc',
      sdkPackage: '@mushi-mushi/react-native',
      sdkVersion: '0.19.0',
      getUserToken: () => 'eyJhbG.test.token',
    })

    expect(headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-Mushi-Api-Key': 'mushi_test_key',
      'X-Mushi-Project': 'proj-abc',
      'X-Mushi-SDK-Package': '@mushi-mushi/react-native',
      'X-Mushi-SDK-Version': '0.19.0',
      'X-Mushi-User-Token': 'eyJhbG.test.token',
      'X-Mushi-Internal': 'report-submit',
    })
  })

  it('omits user token header when anonymous', () => {
    const headers = buildOfflineFlushHeaders({
      apiEndpoint: 'https://api.example.com',
      apiKey: 'mushi_test_key',
      projectId: 'proj-abc',
      getUserToken: () => null,
    })

    expect(headers['X-Mushi-User-Token']).toBeUndefined()
    expect(headers['X-Mushi-Project']).toBe('proj-abc')
  })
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

  it('our own refusal still stops the pass', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } }, { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)
    const queue = await queued('a', 'b')
    expect(await queue.flush()).toBe(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await queue.size()).toBe(2)
  })
})
