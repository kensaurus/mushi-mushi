/**
 * POST /v1/internal/notices/tick with { way: 'email' }: only the server's own callers, a dry run answers with
 * counts at once, and without `way` it is still the round of phone notices.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
const calls = vi.hoisted(() => ({ mail: [] as unknown[], phone: 0, denied: false }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => (calls.denied ? new Response('no', { status: 401 }) : null) }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: () => undefined }))
vi.mock('../../supabase/functions/_shared/bug-notices-run.ts', () => ({ runBugNotices: async () => { calls.phone += 1; return {} } }))
vi.mock('../../supabase/functions/_shared/needs-you-mail-run.ts', () => ({ runNeedsYouMails: async (_db: unknown, opts: unknown) => { calls.mail.push(opts); return { dry_run: true, people: { mail: 2 } } } }))
const { Hono } = await import('hono')
const { registerBugNoticeRoutes } = await import('../../supabase/functions/api/routes/bug-notices.ts')

const post = async (body?: unknown) => {
  const app = new Hono()
  registerBugNoticeRoutes(app as never)
  const res = await app.request('/v1/internal/notices/tick', { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })
  return { status: res.status, text: await res.text() }
}

beforeEach(() => {
  calls.mail = []
  calls.phone = 0
  calls.denied = false
})

describe('POST /v1/internal/notices/tick', () => {
  it('a dry run answers with its counts', async () => {
    const res = await post({ way: 'email', dry_run: true })
    expect(res.status).toBe(200)
    expect(JSON.parse(res.text).data.people.mail).toBe(2)
    expect(calls).toMatchObject({ mail: [{ dryRun: true }], phone: 0 })
  })

  it('a real round runs in the background and is never mistaken for a dry one', async () => {
    expect((await post({ way: 'email', dry_run: 'true' })).status).toBe(202)
    expect(calls).toMatchObject({ mail: [undefined], phone: 0 })
  })

  it('without `way` it is the round of phone notices', async () => {
    for (const body of [undefined, { trigger: 'cron' }]) expect((await post(body)).status).toBe(202)
    expect(calls).toMatchObject({ mail: [], phone: 2 })
  })

  it('refuses everybody else', async () => {
    calls.denied = true
    expect((await post({ way: 'email', dry_run: true })).status).toBe(401)
    expect(calls).toMatchObject({ mail: [], phone: 0 })
  })
})
