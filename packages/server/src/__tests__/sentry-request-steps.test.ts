/**
 * An event in Sentry says what its own request did before: method, host and status. One worker
 * answers many requests at once, so the steps of another one never get on it.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

interface Step { category: string; message?: string; data?: Record<string, unknown> }
interface Event { breadcrumbs?: Step[]; tags?: Record<string, unknown> }
interface Options { beforeBreadcrumb: (step: Step) => Step | null; beforeSend: (event: Event) => Event | null }

const sdk = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn(), setTag: vi.fn() }))
vi.mock('npm:@sentry/deno@^9', () => sdk)

let options: Options
/** The one list the SDK keeps for the whole worker. */
const shared: Step[] = []
const add = (step: Step) => { const kept = options.beforeBreadcrumb(step); if (kept) shared.push(kept) }
const send = () => options.beforeSend({ breadcrumbs: [...shared] })!
const fetched = (url: string, status = 200): Step => ({ category: 'fetch', data: { method: 'POST', url, status_code: status, request_body_size: 12 } })
const tick = () => new Promise((r) => setTimeout(r, 1))

type Sentry = typeof import('../../supabase/functions/_shared/sentry.ts')
let sentry: Sentry
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SENTRY_DSN_SERVER' ? 'https://a@o1.ingest.sentry.io/1' : undefined) } })
  sentry = await import('../../supabase/functions/_shared/sentry.ts')
  sentry.ensureSentry('api')
  options = sdk.init.mock.calls[0][0] as Options
})
afterAll(() => vi.unstubAllGlobals())

it('keeps method, host and status of a request to outside, and nothing else', async () => {
  let event: Event = {}
  await sentry.withSentry('api', async () => {
    add(fetched('https://hooks.example.com/services/T0/B0/made-up-key?q=typed+words', 404))
    add({ category: 'console', message: 'a line with typed words', data: { arguments: ['typed words'] } })
    add({ category: 'sentry.event', message: 'the text of an earlier event' })
    await tick()
    event = send()
    return new Response('ok')
  })(new Request('https://x.test/'))

  expect(event.breadcrumbs?.map((s) => s.data)).toEqual([{ method: 'POST', host: 'hooks.example.com', status_code: 404 }])
  expect(JSON.stringify(event)).not.toMatch(/made-up-key|typed|earlier event/)
})

it.each(['withSentry', 'answerAfterBody'] as const)('%s: requests at the same time do not share steps or a trace id', async (entrance) => {
  const { answerAfterBody } = await import('../../supabase/functions/_shared/read-body-capped.ts')
  const events: Record<string, Event> = {}
  const handler = async (req: Request) => {
    const name = new URL(req.url).hostname.split('.')[0]!
    sentry.tagLangfuseTrace(`trace-${name}`)
    for (let i = 0; i < 3; i++) { add(fetched(`https://${name}-${i}.example.com/`)); await tick() }
    events[name] = send()
    return new Response('ok')
  }
  const serve = entrance === 'withSentry' ? sentry.withSentry('api', handler) : answerAfterBody(handler)
  await Promise.all([serve(new Request('https://one.test/')), serve(new Request('https://two.test/'))])

  for (const name of ['one', 'two']) {
    expect(events[name]!.breadcrumbs?.map((s) => s.data?.host)).toEqual([0, 1, 2].map((i) => `${name}-${i}.example.com`))
    expect(events[name]!.tags?.['langfuse.trace_id']).toBe(`trace-${name}`)
  }
})

it('an event outside a request has no steps', () => {
  add(fetched('https://hooks.example.com/services/made-up-key'))
  expect(send().breadcrumbs).toBeUndefined()
})

it('keeps the last 30 steps', async () => {
  let event: Event = {}
  await sentry.withSentry('api', async () => {
    for (let i = 0; i < 40; i++) add(fetched(`https://host-${i}.example.com/`))
    event = send()
    return new Response('ok')
  })(new Request('https://x.test/'))
  expect(event.breadcrumbs).toHaveLength(30)
  expect(event.breadcrumbs![29]!.data?.host).toBe('host-39.example.com')
})
