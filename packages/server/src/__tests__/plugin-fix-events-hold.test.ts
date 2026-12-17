/**
 * The project's webhooks and trackers while a report is on hold: no fix event leaves, because it names
 * the pull request and what it fixes. A status change (an id and a status) still does. The real
 * dispatchPluginEvent on an in-memory db, with the outgoing request captured.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const bodies: string[] = []
let dispatch: typeof import('../../supabase/functions/_shared/plugins.ts').dispatchPluginEvent
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body))
    return new Response('ok', { status: 200 })
  })
  ;({ dispatchPluginEvent: dispatch } = await import('../../supabase/functions/_shared/plugins.ts'))
}, 60_000)
beforeEach(() => void (bodies.length = 0))

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const db = (until: string | null) => {
  const d = makeFakeDb({
    project_plugins: [{ project_id: 'p', plugin_slug: 'zapier', webhook_url: 'https://hook.example.com/x', webhook_secret_vault_ref: 'plugin-secret', subscribed_events: [], config: null, is_active: true }],
    reports: [{ id: 'r', project_id: 'p', custom_metadata: until ? { security_check: { later: { until, reason: 'x' } } } : {} }],
  })
  // Without a signing secret nothing is ever sent, and these tests would prove nothing.
  Object.assign(d.options, { rpc: () => 'whsec-test' })
  return d
}
const payload = { report: { id: 'r' }, fix: { id: 'f', prUrl: 'https://github.com/a/b/pull/1', summary: 'The finding itself', error: 'The finding itself' } }
const EVENTS = ['fix.requested', 'fix.proposed', 'fix.applied', 'fix.failed']

describe('fix events and a report on hold', () => {
  it.each(EVENTS)('%s: nothing leaves while it is on hold', async (event) => {
    await dispatch(db(day(5)) as never, 'p', event, payload)
    expect(bodies).toEqual([])
  })

  it.each(EVENTS)('%s: sent without a hold, and once it is over', async (event) => {
    await dispatch(db(null) as never, 'p', event, payload)
    await dispatch(db(day(-1)) as never, 'p', event, payload)
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toContain('The finding itself')
  })

  it('a hold that cannot be read sends nothing', async () => {
    const d = db(null)
    Object.assign(d.options, { failRead: (t: string) => (t === 'reports' ? 'db down' : null) })
    await dispatch(d as never, 'p', 'fix.proposed', payload)
    expect(bodies).toEqual([])
  })

  it('a status change still goes: it holds only the id and the status', async () => {
    await dispatch(db(day(5)) as never, 'p', 'report.status_changed', { report: { id: 'r', status: 'fixed' }, previousStatus: 'fixing' })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).not.toContain('finding')
  })
})
