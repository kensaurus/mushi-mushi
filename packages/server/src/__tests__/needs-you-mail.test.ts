/**
 * FILE: packages/server/src/__tests__/needs-you-mail.test.ts
 * PURPOSE: The mail to somebody a bug needs and nothing else would tell (ADR 0159, amended 2027-01-01): who
 *          gets one, at most once a day, never about what they saw in the console or a sample bug, with a stop
 *          link, off until it is switched on, and a dry run that changes nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: (k: string) => process.env[k] } }
const queues = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]>, broken: null as string | null }))
vi.mock('../../supabase/functions/_shared/fix-queue-load.ts', () => ({
  loadFixQueues: async (db: { from: (t: string) => { select: (c: string) => { in: (c: string, v: string[]) => Promise<unknown> } } }, ids: string[]) => {
    await db.from(queues.broken && ids.includes(queues.broken) ? 'broken' : 'fix_attempts').select('id').in('project_id', ids)
    return new Map(ids.map((id) => [id, { needs_you: queues.rows[id] ?? [], counts: { needs_you: (queues.rows[id] ?? []).length } }]))
  },
}))
const { runNeedsYouMails } = await import('../../supabase/functions/_shared/needs-you-mail-run.ts')
const { needsYouMail, planMail } = await import('../../supabase/functions/_shared/needs-you-mail.ts')
const { verifyUnsubscribeToken } = await import('../../supabase/functions/_shared/lifecycle-unsubscribe.ts')
const { accessibleProjectIds, writableApps } = await import('../../supabase/functions/_shared/project-access.ts')

const HOUR = 3_600_000
const NOON = new Date('2027-01-02T12:00:00Z')
const at = (hours: number) => new Date(NOON.getTime() + hours * HOUR)
const OWNER = '00000000-0000-4000-8000-000000000001'
const VIEWER = '00000000-0000-4000-8000-000000000002'
const SECRET = 'a-secret-of-this-test'

const ready = (id: string, over: Row = {}) => ({
  report_id: id, title: `Bug ${id}`, title_by_ai: true, attempt: { id: `a-${id}` }, at: '2027-01-02T01:00:00Z',
  bug_state: { state: 'ready_to_review', label: '', line: '', action: { kind: 'none', label: '' }, fix_offered: false }, ...over,
})
const report = (id: string, custom_metadata: Row | null = null): Row => ({ id, custom_metadata })
const tables = (over: Record<string, Row[]> = {}): Record<string, Row[]> => ({
  mushi_runtime_config: [{ key: 'needs_you_emails_enabled', value: 'true' }],
  organization_members: [
    { user_id: OWNER, organization_id: 'o', role: 'owner', last_active_at: null },
    { user_id: VIEWER, organization_id: 'o', role: 'viewer', last_active_at: null },
  ],
  project_members: [],
  projects: [{ id: 'p', name: 'Shop', organization_id: 'o', owner_id: OWNER }],
  project_settings: [{ project_id: 'p', slack_channel_id: null }],
  telegram_chat_bindings: [], user_push_subscriptions: [], user_notice_settings: [], lifecycle_email_optout: [], synthetic_accounts: [], operator_users: [], needs_you_mails: [], fix_attempts: [],
  reports: [report('1'), report('2'), report('3')],
  ...over,
})
let broken: string | null
const makeDb = (over: Record<string, Row[]> = {}) =>
  makeFakeDb(tables(over), {
    uniques: { needs_you_mails: ['user_id'] },
    defaults: { needs_you_mails: () => ({ waiting: {}, told: null, last_mail_at: null, round_at: '2027-01-01T00:00:00.000Z' }) },
    failRead: (t) => (t === 'broken' || t === broken ? 'upstream timeout' : null),
  })

type Mail = { to: string; subject: string; text: string; html: string; headers: Record<string, string>; ai?: string; idempotencyKey: string }
let sent: Mail[]
let answer: unknown
let deps: Record<string, unknown>
const run = (db: unknown, now = NOON, dryRun = false) => runNeedsYouMails(db as never, { now, dryRun }, deps as never)

beforeEach(() => {
  sent = []
  broken = null
  answer = { ok: true, id: 'm' }
  queues.rows = { p: [ready('1')] }
  queues.broken = null
  deps = {
    appsOf: async (db: never, id: string) => writableApps(db, id, await accessibleProjectIds(db, id, { strict: true })),
    addressOf: async () => 'owner@example.com',
    send: async (m: Mail) => { sent.push(m); return answer },
    sender: () => true,
    stopSecret: () => SECRET,
  }
})

describe('runNeedsYouMails: who gets a mail', () => {
  it('mails the person who may decide, with the title, a link to the bug and a stop link that works signed out', async () => {
    const res = await run(makeDb())
    expect(res).toMatchObject({ skipped: null, dry_run: false, waiting: 0, people: { mail: 1 } })
    expect(sent).toHaveLength(1)
    const mail = sent[0]!
    expect(mail).toMatchObject({ to: 'owner@example.com', subject: 'A fix is ready in Shop', ai: 'the report title' })
    expect(mail.text).toContain('Bug 1')
    expect(mail.text).toContain('/reports/1?project=p')
    const stop = /^<(.+)>$/.exec(mail.headers['List-Unsubscribe']!)![1]!
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    expect(mail.text).toContain(stop)
    expect(await verifyUnsubscribeToken(new URL(stop, 'https://x.example').searchParams.get('t'), SECRET)).toBe(OWNER)
  })

  it.each(['hosted', 'self-hosted'])('the same words and stop link from a %s server, and no advert for other apps', async (mode) => {
    vi.stubEnv('MUSHI_INSTANCE_MODE', mode)
    vi.stubEnv('MUSHI_API_PUBLIC_URL', 'https://api.example')
    await run(makeDb())
    vi.unstubAllEnvs()
    for (const body of [sent[0]!.text, sent[0]!.html]) {
      expect(body).toContain('Bug 1')
      expect(body).toContain('/reports/1?project=p')
      expect(body).toContain('https://api.example/v1/public/email/unsubscribe?t=')
      expect(body).not.toContain('More from KENSAURUS')
    }
  })

  it.each([
    ['a device', { user_push_subscriptions: [{ id: 1, user_id: OWNER }] }, 'has_device'],
    ['a Slack channel', { project_settings: [{ project_id: 'p', slack_channel_id: 'C1' }] }, 'has_channel'],
    ['a Discord channel', { project_settings: [{ project_id: 'p', discord_webhook_url: 'https://d.example' }] }, 'has_channel'],
    ['a linked Telegram chat', { telegram_chat_bindings: [{ project_id: 'p' }] }, 'has_channel'],
    ['stopped these mails', { lifecycle_email_optout: [{ user_id: OWNER }] }, 'stopped_mails'],
    ['a test account', { synthetic_accounts: [{ user_id: OWNER }] }, 'test_account'],
  ] as const)('not somebody with %s', async (_what, over, outcome) => {
    const res = await run(makeDb(over as never))
    expect(sent).toEqual([])
    expect(res.people).toMatchObject({ mail: 0, [outcome]: 1 })
  })

  it('a channel on one of two apps is enough: this person set one up', async () => {
    const res = await run(makeDb({
      projects: [{ id: 'p', name: 'Shop', organization_id: 'o', owner_id: OWNER }, { id: 'q', name: 'Blog', organization_id: 'o', owner_id: OWNER }],
      project_settings: [{ project_id: 'q', teams_webhook_url: 'https://t.example' }],
    }))
    expect(res.people.has_channel).toBe(1)
  })

  it.each(['mushi_sample', 'admin_test_report', 'mushi-marketing-seed', 'cli_wizard'])('nothing about a sample or test report (%s)', async (source) => {
    const db = makeDb({ reports: [report('1', { source })] })
    await run(db)
    await run(db, at(30))
    expect(sent).toEqual([])
  })

  it('not without a confirmed address, and the bug still waits', async () => {
    const db = makeDb()
    deps.addressOf = async () => null
    expect((await run(db)).people.no_address).toBe(1)
    deps.addressOf = async () => 'owner@example.com'
    await run(db, at(1))
    expect(sent).toHaveLength(1)
  })

  it('a kind switched off in the notice settings stays off', async () => {
    await run(makeDb({ user_notice_settings: [{ user_id: OWNER, serious: true, ready: false, stuck: true }] }))
    expect(sent).toEqual([])
  })
})

describe('runNeedsYouMails: how often', () => {
  it('one mail for a bug, and one in 24 hours with everything that came meanwhile', async () => {
    const db = makeDb()
    await run(db)
    for (const h of [1, 2, 23]) {
      if (h === 2) queues.rows = { p: [ready('1'), ready('2'), ready('3')] }
      await run(db, at(h))
    }
    expect(sent).toHaveLength(1)
    await run(db, at(24))
    expect(sent.map((m) => m.subject)).toEqual(['A fix is ready in Shop', '2 things need you in Shop'])
    for (const h of [25, 48, 72, 96]) await run(db, at(h))
    expect(sent).toHaveLength(2)
  })

  it.each([
    ['ready, then a visit: no mail', 0.1, 0.2, 0],
    ['a visit, then ready: a mail', 0.3, 0.1, 1],
  ] as const)('both between two rounds: %s', async (_what, readyAt, visitAt, mails) => {
    queues.rows = { p: [] }
    const db = makeDb({ fix_attempts: [{ id: 'a-2', completed_at: at(readyAt).toISOString() }] })
    await run(db)
    queues.rows = { p: [ready('2')] }
    db.tables.organization_members![0]!.last_active_at = at(visitAt).toISOString()
    for (const h of [1, 2, 3]) await run(db, at(h))
    expect(sent).toHaveLength(mails)
  })

  it('on the first look a fix they started is news when it ended after they left', async () => {
    const db = makeDb({
      fix_attempts: [{ id: 'a-1', completed_at: '2027-01-02T04:00:00Z' }],
      organization_members: [{ user_id: OWNER, organization_id: 'o', role: 'owner', last_active_at: '2027-01-02T02:00:00Z' }],
    })
    await run(db)
    expect(sent).toHaveLength(1)
  })

  it('a new bug waits an hour; a visit to the console since it needs them drops it', async () => {
    queues.rows = { p: [] }
    const db = makeDb({ fix_attempts: [{ id: 'a-2', completed_at: at(0.9).toISOString() }] })
    await run(db)
    queues.rows = { p: [ready('2')] }
    expect((await run(db, at(1))).people.later).toBe(1)
    db.tables.organization_members![0]!.last_active_at = at(1.5).toISOString()
    expect((await run(db, at(2))).people.seen).toBe(1)
    await run(db, at(30))
    expect(sent).toEqual([])
  })

  it('without a visit the same bug is mailed in the next round', async () => {
    queues.rows = { p: [] }
    const db = makeDb({ organization_members: [{ user_id: OWNER, organization_id: 'o', role: 'owner', last_active_at: at(0).toISOString() }], fix_attempts: [{ id: 'a-2', completed_at: at(0.5).toISOString() }] })
    await run(db)
    queues.rows = { p: [ready('2')] }
    await run(db, at(1))
    await run(db, at(2))
    expect(sent).toHaveLength(1)
  })

  it('on the first look a bug older than the last visit is not news', async () => {
    const db = makeDb({ organization_members: [{ user_id: OWNER, organization_id: 'o', role: 'owner', last_active_at: '2027-01-02T02:00:00Z' }] })
    expect((await run(db)).people.seen).toBe(1)
    await run(db, at(30))
    expect(sent).toEqual([])
  })

  it('a visit to a team they only read in counts too', async () => {
    const db = makeDb({ organization_members: [
      { user_id: OWNER, organization_id: 'o', role: 'owner', last_active_at: null },
      { user_id: OWNER, organization_id: 'x', role: 'viewer', last_active_at: at(-1).toISOString() },
    ] })
    expect((await run(db)).people.seen).toBe(1)
  })

  it('two rounds at once send one mail', async () => {
    const db = makeDb()
    await Promise.all([run(db), run(db)])
    expect(sent).toHaveLength(1)
  })

  it('a refused mail is tried again; one that may have gone out is not', async () => {
    const db = makeDb()
    answer = { ok: false, reason: 'http_error', error: 'Resend 500: x' }
    expect((await run(db)).people.failed).toBe(1)
    answer = { ok: false, reason: 'network_error', error: 'timeout' }
    await run(db, at(1))
    expect(sent).toHaveLength(2)
    expect(sent[0]!.idempotencyKey).toBe(sent[1]!.idempotencyKey)
    for (const h of [2, 26]) await run(db, at(h))
    expect(sent).toHaveLength(2)
  })
})

describe('runNeedsYouMails: off, dry and failed reads', () => {
  it('sends nothing until it is switched on', async () => {
    const db = makeDb({ mushi_runtime_config: [{ key: 'needs_you_emails_enabled', value: 'false' }] })
    expect((await run(db)).skipped).toBe('off')
    expect((await run(makeDb({ mushi_runtime_config: [] }))).skipped).toBe('off')
    expect([sent, db.tables.needs_you_mails]).toEqual([[], []])
  })

  it('sends nothing without a sender or a stop link', async () => {
    deps.sender = () => false
    expect((await run(makeDb())).skipped).toBe('no_sender')
    deps.sender = () => true
    deps.stopSecret = () => null
    expect((await run(makeDb())).skipped).toBe('no_stop_link')
    expect(sent).toEqual([])
  })

  it('a dry run says how many, also while it is off, and writes and sends nothing', async () => {
    const db = makeDb({ mushi_runtime_config: [], operator_users: [{ user_id: OWNER }] })
    const before = structuredClone(db.tables)
    const res = await run(db, NOON, true)
    expect(res).toMatchObject({ dry_run: true, ready: false, skipped: null, operators: 1, people: { mail: 1 } })
    expect(JSON.stringify(res)).not.toMatch(/@|00000000-/)
    expect(sent).toEqual([])
    expect(db.tables).toEqual(before)
  })

  it.each(['user_push_subscriptions', 'lifecycle_email_optout', 'synthetic_accounts', 'project_settings', 'telegram_chat_bindings', 'user_notice_settings'])('when %s cannot be read nobody is mailed', async (table) => {
    broken = table
    await expect(run(makeDb())).rejects.toThrow()
    expect(sent).toEqual([])
  })

  it('a failed read of Needs you leaves the memory as it was', async () => {
    queues.broken = 'p'
    const db = makeDb()
    expect((await run(db)).people.unread).toBe(1)
    expect(db.tables.needs_you_mails![0]).toMatchObject({ told: null, waiting: {} })
  })
})

describe('the words', () => {
  const links = { page: (p: string) => `https://console.example${p}`, stop: 'https://api.example/stop' }
  const item = (over: Row = {}) => ({ key: 'ready:a', kind: 'ready', report_id: 'r', project_id: 'p', app: 'Shop', title: 'Pay button does nothing', titleByAi: true, urgent: false, failed: false, since: null, attempt_id: null, ...over }) as never
  const said = (m: { doc: { blocks: unknown[] } }) => JSON.stringify(m.doc.blocks)

  it('a title in the words of the person who reported it is not quoted', () => {
    const mail = needsYouMail([item({ titleByAi: false, title: 'Win money at evil.example/now' })], links)
    expect(mail.byAi).toBe(false)
    expect(said(mail)).not.toContain('evil')
    expect(said(mail)).toContain('Open the bug to read what was reported.')
  })

  it('no address in a title becomes a link, and a long title is cut', () => {
    const mail = said(needsYouMail([item({ title: `See https://evil.example/a, www.evil.example and evil.example/b ${'x'.repeat(300)}` })], links))
    expect(mail).not.toContain('evil.example')
    expect(mail).toContain('…')
  })

  it('a file name stays', () => {
    expect(said(needsYouMail([item({ title: 'checkout.ts throws on load' })], links))).toContain('checkout.ts throws on load')
  })

  it('a full memory mails nothing it could not remember', () => {
    const told = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`ready:${i}`, '2027-01-02']))
    const items = [...Object.keys(told).map((key) => item({ key })), item({ key: 'ready:new', since: '2027-01-01T00:00:00Z' })]
    const wants = { serious: true, ready: true, stuck: true }
    expect(planMail({ waiting: {}, told, last_mail_at: null }, items, { activeAt: null, lastRound: null, wants, now: NOON }).batch).toEqual([])
  })
})
