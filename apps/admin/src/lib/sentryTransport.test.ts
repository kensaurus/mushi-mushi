import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeCircuitBreakingTransport } from './sentry'

type Options = Parameters<typeof makeCircuitBreakingTransport>[0]
type Envelope = Parameters<ReturnType<typeof makeCircuitBreakingTransport>['send']>[0]

const OPTIONS = {
  url: 'https://o1.ingest.sentry.io/api/1/envelope/?sentry_key=test',
  recordDroppedEvent: vi.fn(),
} as unknown as Options

const envelope = (id: string) =>
  [{ event_id: id, sent_at: new Date().toISOString() }, [[{ type: 'event' }, { event_id: id, message: `event ${id}` }]]] as unknown as Envelope

function fetchAnswering(...statuses: number[]) {
  let i = 0
  return vi.fn(async (_url: string, _init?: RequestInit) => new Response('', { status: statuses[Math.min(i++, statuses.length - 1)] }))
}

afterEach(() => vi.restoreAllMocks())

describe('console Sentry transport', () => {
  it('sends each event to Sentry over fetch', async () => {
    const fetchImpl = fetchAnswering(200)
    const transport = makeCircuitBreakingTransport(OPTIONS, fetchImpl as never)

    const res = await transport.send(envelope('a1'))

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][0]).toBe(OPTIONS.url)
    expect(String(fetchImpl.mock.calls[0][1]?.body)).toContain('"message":"event a1"')
    expect(res.statusCode).toBe(200)
  })

  it('stops sending after three rejected keys in a row', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = fetchAnswering(403)
    const transport = makeCircuitBreakingTransport(OPTIONS, fetchImpl as never)

    for (const id of ['b1', 'b2', 'b3']) await transport.send(envelope(id))
    await transport.send(envelope('b4'))

    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('a delivered event resets the count of rejections', async () => {
    const fetchImpl = fetchAnswering(403, 403, 200, 403, 403, 200)
    const transport = makeCircuitBreakingTransport(OPTIONS, fetchImpl as never)

    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']) await transport.send(envelope(id))

    expect(fetchImpl).toHaveBeenCalledTimes(6)
  })
})
