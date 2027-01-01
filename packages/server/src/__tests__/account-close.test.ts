/**
 * Closing an account (api/routes/account-close.ts): what blocks it, what goes, and that a team the
 * person leaves keeps working. The project delete itself is project-files-delete.test.ts.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ME = 'a000000a-0000-4000-8000-000000000000'
const MATE = 'a000000b-0000-4000-8000-000000000000'
const SOLO = '5000000a-0000-4000-8000-000000000000'
const TEAM = '5000000b-0000-4000-8000-000000000000'
const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'
const SHARED = '1000000c-0000-4000-8000-000000000000'
const BOSS = 'a000000c-0000-4000-8000-000000000000'
const OTHER = '5000000c-0000-4000-8000-000000000000'
const THEIRS = '1000000d-0000-4000-8000-000000000000'

let db: FakeDb
let log: string[]
let fileFail: string | null
let deleteUserError: string | null
const mails: Array<{ to: string; subject: string; text: string; replyTo?: string }> = []
let env: Record<string, string> = {}
/** What the mail provider answers; `{ ok: false }` is a server without a sender or a key. */
let sent: { ok: boolean; reason?: string }

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/email.ts', () => ({
  emailProviderConfigured: () => sent.ok,
  sendTransactionalEmail: async (m: { to: string; subject: string; text: string; replyTo?: string }) => {
    if (sent.ok) mails.push(m)
    return sent
  },
}))
vi.mock('../../supabase/functions/_shared/project-files.ts', () => ({
  deleteProjectFiles: async (_db: unknown, id: string) => {
    if (id === fileFail) return { status: 'failed', deleted: 0, error: 'storage down' }
    log.push(`files ${id}`)
    return { status: 'done', deleted: 1 }
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', ME)
    c.set('authMethod', 'jwt')
    await next()
  },
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env[k] } }
  const { registerAccountCloseRoutes } = await import('../../supabase/functions/api/routes/account-close.ts')
  app = new Hono()
  registerAccountCloseRoutes(app as never)
}, 60_000)

beforeEach(() => {
  env = { MUSHI_INSTANCE_MODE: 'hosted' }
  sent = { ok: true }
  log = []
  mails.length = 0
  fileFail = null
  deleteUserError = null
  db = makeFakeDb({
    organizations: [{ id: SOLO, name: 'Mine', owner_id: ME }, { id: TEAM, name: 'Crew', owner_id: ME }],
    organization_members: [
      { organization_id: SOLO, user_id: ME, role: 'owner' },
      { organization_id: TEAM, user_id: ME, role: 'owner' },
      { organization_id: TEAM, user_id: MATE, role: 'owner' },
    ],
    projects: [
      { id: P1, name: 'One', slug: 'one', organization_id: SOLO, owner_id: ME },
      { id: P2, name: 'Old', slug: 'old', organization_id: null, owner_id: ME },
      { id: SHARED, name: 'Crew app', slug: 'crew', organization_id: TEAM, owner_id: ME },
    ],
    reports: [
      { id: '2000000a-0000-4000-8000-000000000000', project_id: P1, screenshot_path: null },
      { id: '2000000b-0000-4000-8000-000000000000', project_id: P2, screenshot_path: null },
      { id: '2000000c-0000-4000-8000-000000000000', project_id: SHARED, screenshot_path: null },
    ],
    report_comments: [{ id: 'c1', report_id: '2000000a-0000-4000-8000-000000000000', body: 'hi' }],
    project_api_keys: [
      { id: 'sdk', project_id: SHARED, owner_user_id: ME, is_active: true, scopes: ['report:write'] },
      { id: 'mixed', project_id: SHARED, owner_user_id: ME, is_active: true, scopes: ['report:write', 'mcp:read', 'mcp:write'] },
      { id: 'agent', project_id: SHARED, owner_user_id: ME, is_active: true, scopes: ['mcp:read'] },
      { id: 'mates', project_id: SHARED, owner_user_id: MATE, is_active: true, scopes: ['mcp:read'] },
    ],
    byok_audit_log: [{ id: 'b', actor_user_id: ME }],
    end_users: [{ id: 'person', external_user_id: ME }],
    user_push_subscriptions: [{ user_id: ME, user_agent: 'Phone', created_at: '2026-12-01' }, { user_id: MATE, user_agent: 'Theirs', created_at: '2026-12-02' }],
    user_notice_settings: [{ user_id: ME, time_zone: 'Asia/Tokyo' }, { user_id: MATE, time_zone: 'UTC' }],
    needs_you_mails: [{ user_id: ME, last_mail_at: '2026-12-03' }, { user_id: MATE, last_mail_at: '2026-12-04' }],
  })
  const realRpc = db.rpc.bind(db)
  Object.assign(db as unknown as Record<string, unknown>, {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      // The heir comes from the database's team_heir (MB-106); the fake answers it the same way.
      if (fn === 'team_heir') return realRpc(fn, args)
      log.push(`${fn} ${String(args.p_end_user_id)}`)
      return { data: {}, error: null }
    },
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: { email: id === MATE ? 'mate@example.com' : 'Me@Example.com', created_at: '2026-01-01' } }, error: null }),
        signOut: async (_t: string, scope: string) => {
          log.push(`signOut ${scope}`)
          return { error: null }
        },
        deleteUser: async (id: string) => {
          if (deleteUserError) return { error: { message: deleteUserError } }
          log.push(`deleteUser ${id}`)
          return { error: null }
        },
      },
    },
  })
})

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, json: (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } } }
}
const close = (confirm_email = 'me@example.com') => call('POST', '/v1/admin/me/close', { confirm_email })
const ids = (t: string) => db.table(t).map((r) => r.id)
const key = (id: string) => db.table('project_api_keys').find((k) => k.id === id)

describe('before closing', () => {
  it('lists what goes and what stays', async () => {
    expect((await call('GET', '/v1/admin/me/close')).json.data).toEqual({
      apps: [{ id: P1, name: 'One' }, { id: P2, name: 'Old' }],
      reports: 2,
      teams_deleted: 1,
      teams_left: [{ name: 'Crew', members_staying: 1 }],
      teams_losing: [],
      blockers: [],
      hosted: true,
      sends_email: true,
    })
  })

  it('exports the apps that would go, and no other app', async () => {
    const head = await call('GET', '/v1/admin/me/export')
    expect((head.json.data!.apps as Array<{ id: string }>).map((a) => a.id)).toEqual([P1, P2])
    // The devices and choices of this person, and nobody else's.
    expect(head.json.data!.notices).toMatchObject({ devices: [{ user_agent: 'Phone' }], settings: { time_zone: 'Asia/Tokyo' }, mails: { last_mail_at: '2026-12-03' } })
    const page = await call('GET', `/v1/admin/me/export?app=${P1}`)
    expect(page.json.data).toMatchObject({ reports: [{ project_id: P1 }], comments: [{ body: 'hi' }], next: null })
    expect((await call('GET', `/v1/admin/me/export?app=${SHARED}`)).status).toBe(404)
  })
})

describe('what blocks it, with nothing deleted', () => {
  it.each<[string, () => void]>([
    ['PLAN_ACTIVE', () => db.table('billing_subscriptions').push({ organization_id: SOLO, status: 'active' })],
    ['ONLY_OWNER', () => void (db.table('organization_members').find((m) => m.user_id === MATE)!.role = 'member')],
    ['LEGAL_HOLD', () => db.table('project_retention_policies').push({ project_id: P1, legal_hold: true })],
    ['PUBLIC_DEMO_PROJECT', () => db.table('mushi_runtime_config').push({ key: 'demo_project_id', value: P1 })],
    ['GIFT_CARD_PENDING', () => {
      db.table('mushi_testers').push({ id: 't', auth_user_id: ME })
      db.table('tester_redemptions').push({ id: 'r', tester_id: 't', status: 'pending' })
    }],
  ])('%s', async (code, setUp) => {
    setUp()
    expect(((await call('GET', '/v1/admin/me/close')).json.data!.blockers as Array<{ code: string }>).map((b) => b.code)).toEqual([code])
    const res = await close()
    expect(res.status).toBe(409)
    expect(res.json.error!.code).toBe(code)
    expect(log).toEqual([])
    expect(ids('projects')).toHaveLength(3)
  })

  it('a wrong email', async () => {
    expect((await close('someone@example.com')).status).toBe(400)
    expect(log).toEqual([])
  })
})

describe('closing', () => {
  it('deletes their apps and team, then the sign-in last, and sends one email', async () => {
    const res = await close()
    expect(res.json).toEqual({ ok: true, data: { closed: true, email_sent: true } })
    expect(ids('projects')).toEqual([SHARED])
    expect(ids('organizations')).toEqual([TEAM])
    expect(log).toContain('erase_end_user person')
    expect(log.slice(-2)).toEqual(['signOut global', `deleteUser ${ME}`])
    expect(db.table('byok_audit_log')[0].actor_user_id).toBeNull()
    expect(mails.map((m) => [m.to, m.subject])).toEqual([['Me@Example.com', 'Your Mushi Mushi account is closed']])
  })

  // MB-106: leaving a team is one membership delete; trg_team_member_removed hands the team's apps and
  // the keys acting as them to the team's owner in that delete's transaction, which this fake does not
  // run. Proved on Postgres, in this file's order: team-removal-takes-access.runtime.test.ts ("account
  // close as account-close.ts does it"). Here: what the trigger reads is in place when the row goes.
  it('leaves a shared team through its membership row, with the new owner set first and the keys left to the database', async () => {
    const atDelete: Array<{ owner: unknown; keys: Array<[unknown, unknown, unknown]>; appOwner: unknown }> = []
    ;(db as unknown as { options: { onDelete?: (t: string, rows: Array<Record<string, unknown>>) => void } }).options.onDelete = (table, rows) => {
      if (table !== 'organization_members' || !rows.some((m) => m.organization_id === TEAM && m.user_id === ME)) return
      atDelete.push({
        owner: db.table('organizations').find((o) => o.id === TEAM)!.owner_id,
        appOwner: db.table('projects').find((p) => p.id === SHARED)!.owner_id,
        keys: ['sdk', 'mixed', 'agent'].map((id) => [id, key(id).owner_user_id, key(id).is_active]),
      })
    }
    await close()
    expect(atDelete).toEqual([{
      owner: MATE,
      // Untouched until the trigger runs: it moves what acts as them and revokes what they made.
      appOwner: ME,
      keys: [['sdk', ME, true], ['mixed', ME, true], ['agent', ME, true]],
    }])
    expect(key('mates')).toMatchObject({ owner_user_id: MATE, is_active: true, scopes: ['mcp:read'] })
    expect(db.table('organizations')[0].owner_id).toBe(MATE)
    expect(db.table('organization_members').filter((m) => m.organization_id === TEAM).map((m) => m.user_id)).toEqual([MATE])
  })

  it('what belongs to the team stays: pending invitations go out in an owner’s name, finished jobs stay, queued ones go', async () => {
    db.table('invitations').push(
      { id: 'pending', organization_id: TEAM, invited_by: ME, accepted_at: null, revoked_at: null },
      { id: 'accepted', organization_id: TEAM, invited_by: ME, accepted_at: '2026-11-01', revoked_at: null },
    )
    db.table('intelligence_generation_jobs').push(
      { id: 'queued', project_id: SHARED, requested_by: ME, status: 'queued' },
      { id: 'done', project_id: SHARED, requested_by: ME, status: 'completed' },
    )
    expect((await close()).json.data).toMatchObject({ closed: true })
    expect(db.table('invitations').map((i) => [i.id, i.invited_by])).toEqual([['pending', MATE], ['accepted', ME]])
    expect(ids('intelligence_generation_jobs')).toEqual(['done'])
  })

  it('names what a staying team loses before the close, and tells its owners once after', async () => {
    db.table('work_hosts').push({ id: 'h1', owner_user_id: ME, hostname: 'abc', revoked_at: null })
    db.table('work_lanes').push({ id: 'l1', host_id: 'h1', project_id: SHARED })
    db.table('byok_keys').push({ id: 'k1', owner_user_id: ME })
    Object.assign(db.table('organizations').find((o) => o.id === TEAM)!, { review_followup_enabled: true, review_followup_key_id: 'k1' })
    expect((await call('GET', '/v1/admin/me/close')).json.data!.teams_losing).toEqual([
      { name: 'Crew', lines: ['The worker "abc" stops.', 'Review follow-ups turn off: they use your own Cursor key.'] },
    ])
    await close()
    const toMate = mails.filter((m) => m.to === 'mate@example.com')
    expect(toMate.map((m) => m.subject)).toEqual(['Me@Example.com closed their Mushi Mushi account'])
  })

  it('a team that loses nothing gets no email', async () => {
    await close()
    expect(mails.map((m) => m.to)).toEqual(['Me@Example.com'])
  })

  it('a member who is not an owner hands their published app and report key to the team owner', async () => {
    db.table('organizations').push({ id: OTHER, name: 'Boss team', owner_id: BOSS })
    db.table('organization_members').push({ organization_id: OTHER, user_id: ME, role: 'member' }, { organization_id: OTHER, user_id: BOSS, role: 'owner' })
    db.table('projects').push({ id: THEIRS, name: 'Boss app', slug: 'boss', organization_id: OTHER, owner_id: BOSS })
    db.table('published_apps').push({ id: 'pub', organization_id: OTHER, project_id: THEIRS, owner_user_id: ME })
    db.table('project_api_keys').push({ id: 'boss-sdk', project_id: THEIRS, owner_user_id: ME, is_active: true, scopes: ['report:write'] })
    expect((await call('GET', '/v1/admin/me/close')).json.data!.blockers).toEqual([])
    expect((await close()).json.data).toMatchObject({ closed: true })
    expect(db.table('published_apps')[0].owner_user_id).toBe(BOSS)
    // The report key goes to BOSS through the membership delete's trigger (MB-106, proved on Postgres).
    expect(db.table('organization_members').filter((m) => m.organization_id === OTHER).map((m) => m.user_id)).toEqual([BOSS])
  })

  it("hands the team to the same owner the database's trigger uses: the team's owner first, else the oldest other owner", async () => {
    const LATE = 'a000000c-0000-4000-8000-000000000000'
    db.table('organizations').push({ id: OTHER, name: 'Two owners', owner_id: BOSS })
    // The later owner comes first in the table; the team's owner_id names BOSS.
    db.table('organization_members').push(
      { organization_id: OTHER, user_id: LATE, role: 'owner', created_at: '2026-06-01' },
      { organization_id: OTHER, user_id: BOSS, role: 'owner', created_at: '2026-01-01' },
      { organization_id: OTHER, user_id: ME, role: 'admin', created_at: '2026-02-01' },
    )
    db.table('projects').push({ id: THEIRS, name: 'Boss app', slug: 'boss', organization_id: OTHER, owner_id: BOSS })
    db.table('published_apps').push({ id: 'pub', organization_id: OTHER, project_id: THEIRS, owner_user_id: ME })
    expect((await close()).json.data).toMatchObject({ closed: true })
    expect(db.table('published_apps')[0].owner_user_id).toBe(BOSS)
    expect(db.rpcCalls.filter((c) => c.fn === 'team_heir').map((c) => c.args.p_org)).toContain(OTHER)
  })

  it('when they are the team owner_id, the oldest other owner takes the team and its published apps', async () => {
    const LATE = 'a000000c-0000-4000-8000-000000000000'
    db.table('organizations').push({ id: OTHER, name: 'Mine with owners', owner_id: ME })
    db.table('organization_members').push(
      { organization_id: OTHER, user_id: LATE, role: 'owner', created_at: '2026-06-01' },
      { organization_id: OTHER, user_id: BOSS, role: 'owner', created_at: '2026-01-01' },
      { organization_id: OTHER, user_id: ME, role: 'owner', created_at: '2025-12-01' },
    )
    db.table('published_apps').push({ id: 'pub', organization_id: OTHER, project_id: THEIRS, owner_user_id: ME })
    expect((await close()).json.data).toMatchObject({ closed: true })
    expect(db.table('organizations').find((o) => o.id === OTHER)!.owner_id).toBe(BOSS)
    expect(db.table('published_apps')[0].owner_user_id).toBe(BOSS)
  })

  it('a published app or report key in a team they are not in goes to that team owner, and is not listed as a team they leave', async () => {
    db.table('organizations').push({ id: OTHER, name: 'Not mine', owner_id: BOSS })
    db.table('organization_members').push({ organization_id: OTHER, user_id: BOSS, role: 'owner' })
    db.table('projects').push({ id: THEIRS, name: 'Boss app', slug: 'boss', organization_id: OTHER, owner_id: BOSS })
    db.table('published_apps').push({ id: 'pub', organization_id: OTHER, project_id: THEIRS, owner_user_id: ME })
    db.table('project_api_keys').push({ id: 'boss-sdk', project_id: THEIRS, owner_user_id: ME, is_active: true, scopes: ['report:write'] })
    expect((await call('GET', '/v1/admin/me/close')).json.data!.teams_left).toEqual([{ name: 'Crew', members_staying: 1 }])
    expect((await close()).json.data).toMatchObject({ closed: true })
    expect(db.table('published_apps')[0].owner_user_id).toBe(BOSS)
    expect(key('boss-sdk')).toMatchObject({ owner_user_id: BOSS, is_active: true, scopes: ['report:write'] })
    expect(ids('projects')).toContain(THEIRS)
  })

  it('stops when an app cannot be deleted: the account still works, no email, and a retry finishes', async () => {
    fileFail = P2
    const res = await close()
    expect(res.status).toBe(503)
    expect(ids('projects')).toContain(P2)
    expect(log.some((l) => l.startsWith('deleteUser') || l.startsWith('signOut'))).toBe(false)
    expect(key('agent')).toMatchObject({ is_active: true })
    expect(mails).toEqual([])
    fileFail = null
    expect((await close()).json.data).toMatchObject({ closed: true })
  })

  it('says so when the sign-in cannot be deleted, and sends no email', async () => {
    deleteUserError = 'auth down'
    const res = await close()
    expect(res.status).toBe(503)
    expect(res.json.error!.code).toBe('ACCOUNT_CLOSE_FAILED')
    expect(mails).toEqual([])
  })
})

// A self-hosted server has its own backups, logs and invoices, and its own person to write to.
describe('what the emails and answers say, by server', () => {
  const HOSTED = "Your Mushi Mushi account is closed. We deleted your sign-in and 2 apps with their reports.\n\nCopies in our backups are gone within 7 days, and in our host's backups and logs within 365 days. Invoices are kept as tax law requires.\n\nIf you did not do this, reply to this email or write to help@hosted.example."
  const OURS = /7 days|365 days|[Ii]nvoice|gmail\.com|kensaur/

  it('hosted: the terms and the address, word for word', async () => {
    env.SUPPORT_EMAIL = 'help@hosted.example'
    await close()
    expect(mails[0]).toMatchObject({ text: HOSTED, replyTo: 'help@hosted.example' })
  })

  it('self-hosted without an address: no hosted terms, and it names the person who runs the server', async () => {
    env = {}
    db.table('work_hosts').push({ id: 'h1', owner_user_id: ME, hostname: 'abc', revoked_at: null })
    db.table('work_lanes').push({ id: 'l1', host_id: 'h1', project_id: SHARED })
    expect((await call('GET', '/v1/admin/me/close')).json.data!.hosted).toBe(false)
    await close()
    expect(mails).toHaveLength(2)
    for (const m of mails) {
      expect(m.text).not.toMatch(OURS)
      expect(m.text).toContain('the person who runs this server')
      expect(m.replyTo).toBeUndefined()
    }
    expect(mails[0].text).toBe('Your Mushi Mushi account is closed. We deleted your sign-in and 2 apps with their reports.\n\nIf you did not do this, write to the person who runs this server.')
  })

  it('self-hosted with its own address names that one', async () => {
    env = { SUPPORT_EMAIL: 'admin@own.example' }
    await close()
    expect(mails[0]).toMatchObject({ replyTo: 'admin@own.example' })
    expect(mails[0].text).toMatch(/reply to this email or write to admin@own\.example\.$/)
    expect(mails[0].text).not.toMatch(OURS)
  })

  it('a close that stops names nobody of ours on a self-hosted server', async () => {
    env = {}
    deleteUserError = 'auth down'
    expect((await close()).json.error!.message).toBe('Your apps are deleted, but your account could not be closed. Sign in and try again, or write to the person who runs this server.')
  })

  it('says whether the email went out', async () => {
    sent = { ok: false, reason: 'no_sender' }
    expect((await call('GET', '/v1/admin/me/close')).json.data!.sends_email).toBe(false)
    expect((await close()).json.data).toEqual({ closed: true, email_sent: false })
  })
})
