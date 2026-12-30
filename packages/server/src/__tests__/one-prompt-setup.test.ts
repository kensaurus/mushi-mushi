/**
 * FILE: one-prompt-setup.test.ts
 * PURPOSE: One prompt setup (ADR 0170), driven through the real routes on an
 *          in-memory database: an agent's plan changes nothing; only a signed-in
 *          owner or admin presses, once, for the rows they left in; what changed
 *          since is left alone; one undo puts the rest back.
 */

import { readFileSync } from 'node:fs'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-0000000000b1'
const OTHER_PROJECT = '1000000b-0000-4000-8000-0000000000b1'
const AGENT_USER = '6000000a-0000-4000-8000-0000000000b1'
const PERSON = '6000000b-0000-4000-8000-0000000000b1'

const state = vi.hoisted(() => ({
  db: null as unknown,
  userId: '',
  key: false,
  role: 'owner',
  manages: true,
  projects: [] as string[],
  audit: [] as Array<{ action: string; meta: Record<string, unknown> }>,
  failSettingsWrite: false,
}))
const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  type Ctx = { set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response }
  const sign = async (c: Ctx, next: () => Promise<void>) => {
    c.set('userId', state.userId)
    c.set('authMethod', state.key ? 'apiKey' : 'jwt')
    if (state.key) c.set('apiKeyPrefix', 'mushi_test01')
    await next()
  }
  // As the real one: an API key is not a console session.
  const jwtAuth = async (c: Ctx, next: () => Promise<void>) => (state.key ? c.json({ ok: false, error: { code: 'UNAUTHORIZED' } }, 401) : await sign(c, next))
  const requireServiceRoleAuth = (req: Request) => (req.headers.get('authorization') === 'Bearer service-role-key' ? null : new Response('{}', { status: 401 }))
  return { adminOrApiKey: () => sign, apiKeyAuth: sign, jwtAuth, requireServiceRoleAuth }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({
  logAudit: async (_db: unknown, _p: string, _u: string, action: string, _t: string, _id: string, meta: Record<string, unknown>) => {
    state.audit.push({ action, meta })
  },
}))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  claimTenantRateLimit: async () => ({ allowed: true }),
}))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({
  canManageProjectSdkConfig: async () => state.manages,
  invokeFixWorker: async () => {},
  ingestReport: async () => ({}),
  triggerClassification: async () => {},
}))
vi.mock('../../supabase/functions/api/shared.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  callerProjectIds: async () => state.projects,
  callerCanAccessProject: async (_c: unknown, _db: unknown, _u: string, id: string) => ({ allowed: state.projects.includes(id), role: state.role }),
}))

let app: Hono
let normalize: (row: never) => { widget: Record<string, unknown>; assistant: Record<string, unknown> }
beforeAll(async () => {
  process.env.MUSHI_AGENT_USER_IDS = AGENT_USER
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  app = new Hono()
  ;(await import('../../supabase/functions/api/routes/setup.ts')).registerSetupRoutes(app as never)
  ;(await import('../../supabase/functions/api/routes/approvals.ts')).registerApprovalsRoutes(app as never)
  normalize = (await import('../../supabase/functions/_shared/sdk-config.ts')).normalizeSdkConfig as never
}, 30_000)

const START = {
  project_id: PROJECT,
  sdk_config_enabled: true,
  sdk_widget_position: 'bottom-right',
  sdk_widget_theme: 'auto',
  sdk_widget_accent: null,
  sdk_widget_trigger_text: null,
  sdk_screenshot_sensitive_hint: null,
  assistant_enabled: true,
  assistant_label: null,
  assistant_greeting: 'Hello',
  assistant_suggestions: null,
  notification_prefs: { 'fix.merged': false, 'fix.pr_opened': true, report_severity_min: 'low' },
  slack_channel_id: 'C1',
  fix_branch_template: null,
}

let db: FakeDb
beforeEach(() => {
  db = makeFakeDb(
    { approvals: [], project_settings: [structuredClone(START)] },
    {
      autoId: true,
      partialUniques: { approvals: { keys: ['project_id', 'target_key'], where: (r) => r.status === 'pending' } },
      failWrite: (table) => (table === 'project_settings' && state.failSettingsWrite ? 'write failed' : null),
    },
  )
  Object.assign(state, { db, userId: PERSON, key: false, role: 'owner', manages: true, projects: [PROJECT], audit: [], failSettingsWrite: false })
})

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> }
}
const settings = () => db.table('project_settings')[0]!
const CHANGES = [
  { set: 'button.colour', to: '#3b5bdb', why: 'your brand blue' },
  { set: 'button.corner', to: 'bottom-left', why: 'the chat sits on the right' },
  { set: 'alerts.from', to: 'high', why: 'you asked for less noise' },
  { set: 'alerts.fixReady', to: false },
  { set: 'assistant.questions', to: ['How do I pay?', 'Where is my order?'] },
]
async function propose(changes: unknown[] = CHANGES, wish = 'Our blue, bottom left, fewer alerts') {
  state.key = true
  const res = await call('POST', `/v1/admin/projects/${PROJECT}/setup`, { wish, changes })
  state.key = false
  return res
}
const press = (id: string, body: unknown = {}) => call('POST', `/v1/admin/approvals/${id}/approve`, body)
const undo = (id: string) => call('POST', `/v1/admin/approvals/${id}/undo`)
const states = (json: Record<string, any>) => Object.fromEntries(json.data.approval.result.rows.map((r: { set: string; state: string }) => [r.set, r.state]))

describe('an agent proposes', () => {
  it('reads every setting with its value now, and no column names', async () => {
    state.key = true
    const { json } = await call('GET', `/v1/admin/projects/${PROJECT}/setup`)
    const byId = Object.fromEntries(json.data.settings.map((s: { id: string; now: unknown }) => [s.id, s.now]))
    expect(byId).toMatchObject({ 'button.colour': 'auto', 'button.corner': 'bottom-right', 'alerts.from': 'low', 'alerts.fixReady': true, 'assistant.questions': [] })
    expect(json.data.settings[0]).not.toHaveProperty('column')
    expect(json.data.staysWithThePerson.length).toBeGreaterThan(0)
  })

  it('a plan changes nothing, and links the page where the person presses', async () => {
    const res = await propose()
    expect(res.status).toBe(200)
    expect(res.json.data.url).toContain(`approvals?id=${res.json.data.plan.id}`)
    expect(res.json.data.plan.rows[0]).toEqual({ set: 'button.colour', what: 'Feedback button colour', was: 'auto', to: '#3b5bdb', why: 'your brand blue' })
    expect(settings()).toEqual(START)
    expect(db.table('approvals')).toMatchObject([{ kind: 'settings_setup', status: 'pending', requested_by_key_prefix: 'mushi_test01' }])
  })

  it.each([
    ['an unknown setting', [{ set: 'assistant.enabled', to: true }], 'assistant.enabled'],
    ['a value outside its choices', [CHANGES[0], { set: 'button.corner', to: 'middle' }], 'button.corner'],
    ['a colour that is not one', [{ set: 'button.colour', to: 'red; }' }], 'button.colour'],
    ['a branch pattern the Settings page refuses too', [CHANGES[0], { set: 'fixes.branch', to: 'my-fixes/{date}' }], 'fixes.branch'],
    ['a text that is too long', [{ set: 'button.label', to: 'x'.repeat(25) }], 'button.label'],
    ['hiding the screenshot notice', [{ set: 'screenshot.notice', to: false }], 'screenshot.notice'],
    ['a setting twice', [CHANGES[0], CHANGES[0]], 'twice'],
    ['no change at all', [], 'changes'],
  ])('%s refuses the whole plan and says which', async (_name, changes, says) => {
    const res = await propose(changes as unknown[])
    expect(res.status).toBe(400)
    expect(res.json.error.message).toContain(says)
    expect(db.table('approvals')).toHaveLength(0)
  })

  it('what is set already is an answer, not an error: no request, and a plan that waits keeps waiting', async () => {
    const waiting = (await propose()).json.data.plan.id
    const res = await propose([{ set: 'button.theme', to: 'auto' }])
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ status: 'no_change', plan: { rows: [], already: ['button.theme'] } })
    expect(res.json.data.url).toBeUndefined()
    expect(db.table('approvals')).toMatchObject([{ id: waiting, status: 'pending' }])
    expect((await press(waiting)).status).toBe(200)
  })

  it('names the chats that get alerts, and says when there is none, without an address', async () => {
    const read = () => call('GET', `/v1/admin/projects/${PROJECT}/setup`)
    const none = 'Slack, Discord and Teams are not connected, so no chat gets these alerts yet.'
    expect((await read()).json.data.alertChannels).toEqual(['Slack'])
    expect((await propose()).json.data.plan.notes).not.toContain(none)

    Object.assign(settings(), { slack_channel_id: null, discord_webhook_url: 'https://discord.example/hook/abc', slack_webhook_url: 'https://slack.example/hook/abc' })
    const seen = [await read(), await propose()]
    expect(seen[0]!.json.data.alertChannels).toEqual(['Slack', 'Discord'])
    expect(JSON.stringify([seen, db.table('approvals')])).not.toContain('.example/hook')

    Object.assign(settings(), { discord_webhook_url: null, slack_webhook_url: null })
    expect((await read()).json.data.alertChannels).toEqual([])
    expect((await propose()).json.data.plan.notes).toContain(none)
    expect((await propose([CHANGES[1]])).json.data.plan.notes).not.toContain(none)
  })

  it("a person's own answers take the same way: a plan first, then the press", async () => {
    const res = await call('POST', `/v1/admin/projects/${PROJECT}/setup`, { wish: 'My answers in Set up', changes: [CHANGES[1]] })
    expect(res.json.data.status).toBe('waiting_for_the_person')
    expect(settings()).toEqual(START)
    const { json } = await call('GET', '/v1/admin/approvals?status=pending')
    expect(json.data.approvals).toMatchObject([{ kind: 'settings_setup', requestedBy: { keyPrefix: null, userId: PERSON } }])
    expect((await press(res.json.data.plan.id)).status).toBe(200)
    expect(settings()).toMatchObject({ sdk_widget_position: 'bottom-left' })
  })

  it('something that looks like a key refuses the plan', async () => {
    const res = await propose([{ set: 'assistant.greeting', to: `Use sk-ant-api03-${'a1B2'.repeat(20)}` }])
    expect(res.status).toBe(422)
    expect(db.table('approvals')).toHaveLength(0)
  })

  it('a newer plan replaces the waiting one, which can no longer be pressed', async () => {
    const first = (await propose()).json.data.plan.id
    const second = (await propose([CHANGES[1]])).json.data.plan.id
    const late = await press(first)
    expect(late.status).toBe(409)
    expect(settings()).toEqual(START)
    expect((await press(second)).status).toBe(200)
    expect(settings()).toMatchObject({ sdk_widget_position: 'bottom-left', sdk_widget_accent: null })
  })

  it('another app is not found', async () => {
    state.key = true
    expect((await call('GET', `/v1/admin/projects/${OTHER_PROJECT}/setup`)).status).toBe(404)
    expect((await call('POST', `/v1/admin/projects/${OTHER_PROJECT}/setup`, { wish: 'x', changes: CHANGES })).status).toBe(404)
  })
})

describe('a person presses', () => {
  it('saves every row at once, keeps the other alert switches, and the app reads it', async () => {
    const { id } = (await propose()).json.data.plan
    const res = await press(id)
    expect(res.status).toBe(200)
    expect(states(res.json)).toEqual({ 'button.colour': 'set', 'button.corner': 'set', 'alerts.from': 'set', 'alerts.fixReady': 'set', 'assistant.questions': 'set' })
    expect(settings()).toMatchObject({
      sdk_widget_accent: '#3b5bdb', sdk_widget_position: 'bottom-left', assistant_greeting: 'Hello', slack_channel_id: 'C1',
      notification_prefs: { 'fix.merged': false, 'fix.pr_opened': false, report_severity_min: 'high' },
    })
    expect(normalize(settings() as never)).toMatchObject({ widget: { accent: '#3b5bdb', position: 'bottom-left' }, assistant: { suggestions: ['How do I pay?', 'Where is my order?'] } })
    expect(state.audit.map((a) => a.action)).toEqual(['approval.approved', 'settings.updated'])
  })

  it('a row left out stays as it was', async () => {
    const { id } = (await propose()).json.data.plan
    const res = await press(id, { only: ['button.corner'] })
    expect(states(res.json)).toMatchObject({ 'button.corner': 'set', 'button.colour': 'out', 'alerts.from': 'out' })
    expect(settings()).toMatchObject({ sdk_widget_position: 'bottom-left', sdk_widget_accent: null, notification_prefs: START.notification_prefs })
  })

  it.each([[[]], [['button.theme']], ['all']])('only = %j is refused and the plan keeps waiting', async (only) => {
    const { id } = (await propose()).json.data.plan
    expect((await press(id, { only })).status).toBe(400)
    expect(db.table('approvals')[0]).toMatchObject({ status: 'pending' })
  })

  it('a setting changed since the plan is left alone and says so', async () => {
    const { id } = (await propose()).json.data.plan
    settings().sdk_widget_accent = '#ff0000'
    const res = await press(id)
    expect(states(res.json)).toMatchObject({ 'button.colour': 'changed', 'button.corner': 'set' })
    expect(settings().sdk_widget_accent).toBe('#ff0000')
  })

  it('two presses at once save it once', async () => {
    const { id } = (await propose()).json.data.plan
    const both = await Promise.all([press(id), press(id)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
  })

  it('a failed save changes nothing and says so', async () => {
    const { id } = (await propose()).json.data.plan
    state.failSettingsWrite = true
    const res = await press(id)
    expect(res.status).toBe(409)
    expect(res.json.error.message).toContain('Nothing was changed')
    expect(settings()).toEqual(START)
    expect(db.table('approvals')[0]).toMatchObject({ status: 'failed' })
  })

  it('an API key, an agent account, a member, another app and Slack cannot press; the plan keeps waiting', async () => {
    const { id } = (await propose()).json.data.plan
    state.key = true
    expect((await press(id)).status).toBe(401)
    state.key = false
    state.userId = AGENT_USER
    expect((await press(id)).json.error.code).toBe('AGENT_ACCOUNT')
    state.userId = PERSON
    state.manages = false
    state.role = 'member'
    expect((await press(id)).status).toBe(403)
    state.manages = true
    state.role = 'owner'
    state.projects = [OTHER_PROJECT]
    expect((await press(id)).status).toBe(404)
    state.projects = [PROJECT]
    const slack = await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: PERSON, decidedVia: 'slack' }, { authorization: 'Bearer service-role-key' })
    expect(slack.json.error.code).toBe('OPEN_IN_CONSOLE')
    expect(settings()).toEqual(START)
    expect(db.table('approvals')[0]).toMatchObject({ status: 'pending' })
  })

  it('a plan older than a day never runs', async () => {
    const { id } = (await propose()).json.data.plan
    db.table('approvals')[0]!.expires_at = new Date(Date.now() - 1000).toISOString()
    expect((await press(id)).status).toBe(409)
    expect(settings()).toEqual(START)
  })
})

describe('fix branch names', () => {
  const PATTERN = 'hotfix/MUSHI-{reportId}-{category}'

  it('shows the standard pattern as it is, sets the new one, and the undo empties the column again', async () => {
    const plan = (await propose([{ set: 'fixes.branch', to: PATTERN, why: 'your repo names branches like this' }])).json.data.plan
    expect(plan.rows).toMatchObject([{ what: 'Fix branch names', was: 'mushi/fix-{id6}', to: PATTERN }])
    // Only Mushi Mushi's own agent reads the pattern (fix-worker); the others name their branches themselves.
    expect(plan.notes.join(' ')).toMatch(/Cursor.*keep their own branch names/)
    expect((await press(plan.id)).status).toBe(200)
    expect(settings().fix_branch_template).toBe(PATTERN)
    expect((await undo(plan.id)).status).toBe(200)
    expect(settings()).toEqual({ ...START, sdk_config_updated_at: expect.any(String) })
  })

  it('an empty text means the standard pattern, so it is no change', async () => {
    const res = await propose([{ set: 'fixes.branch', to: '' }])
    expect(res.json.data).toMatchObject({ status: 'no_change', plan: { already: ['fixes.branch'] } })
  })
})

describe('one undo', () => {
  const pressed = async (only?: string[]) => {
    const { id } = (await propose()).json.data.plan as { id: string }
    await press(id, only ? { only } : {})
    return id
  }

  it('puts every row back, empty values included', async () => {
    const id = await pressed()
    const res = await undo(id)
    expect(res.status).toBe(200)
    expect(new Set(Object.values(states(res.json)))).toEqual(new Set(['back']))
    expect(res.json.data.approval.result.undoneAt).toBeTruthy()
    expect(settings()).toMatchObject({ ...START, assistant_suggestions: [] })
  })

  it('keeps what the person changed afterwards, and what was left out', async () => {
    const id = await pressed(['button.colour', 'button.corner'])
    settings().sdk_widget_position = 'top-left'
    const res = await undo(id)
    expect(states(res.json)).toMatchObject({ 'button.colour': 'back', 'button.corner': 'kept', 'alerts.from': 'out' })
    expect(settings()).toMatchObject({ sdk_widget_accent: null, sdk_widget_position: 'top-left' })
  })

  it('works once, and not for a key, an agent account or a member', async () => {
    const id = await pressed()
    state.key = true
    expect((await undo(id)).status).toBe(401)
    state.key = false
    state.userId = AGENT_USER
    expect((await undo(id)).status).toBe(403)
    state.userId = PERSON
    state.manages = false
    expect((await undo(id)).status).toBe(403)
    state.manages = true
    expect(settings().sdk_widget_accent).toBe('#3b5bdb')
    const both = await Promise.all([undo(id), undo(id)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
  })

  it('a failed undo changes nothing and can be tried again', async () => {
    const id = await pressed()
    state.failSettingsWrite = true
    expect((await undo(id)).status).toBe(500)
    expect(settings().sdk_widget_accent).toBe('#3b5bdb')
    state.failSettingsWrite = false
    expect((await undo(id)).status).toBe(200)
  })

  it('there is nothing to undo on a plan nobody pressed', async () => {
    const { id } = (await propose()).json.data.plan
    expect((await undo(id)).status).toBe(409)
  })
})

describe('the list and the shared core', () => {
  it('holds only these settings: none signs in, spends, connects, or takes the button or the notice away', async () => {
    const { SETUP_SETTINGS } = await import('../../supabase/functions/_shared/setup-settings.ts')
    expect(SETUP_SETTINGS.map((s) => s.id)).toEqual([
      'button.colour', 'button.corner', 'button.theme', 'button.label', 'screenshot.notice',
      'assistant.name', 'assistant.greeting', 'assistant.questions',
      'alerts.from', 'alerts.bug', 'alerts.fixStarted', 'alerts.fixReady', 'alerts.weekly',
      'fixes.branch',
    ])
  })

  it('says that connecting GitHub, Linear and the chats stays with the person', async () => {
    const { SETUP_YOURS } = await import('../../supabase/functions/_shared/setup-settings.ts')
    expect(SETUP_YOURS.join(' ')).toMatch(/Connecting GitHub, Linear, Slack, Discord or Teams/)
  })

  it('every setting reads back what was written, and its old value too', async () => {
    const { SETUP_SETTINGS, setupUpdate, setupValues } = await import('../../supabase/functions/_shared/setup-settings.ts')
    const other: Record<string, unknown> = { switch: false, text: 'New', list: ['A', 'B'] }
    for (const s of SETUP_SETTINGS) {
      const to = (s.id === 'button.colour' ? '#112233' : s.type === 'choice' ? s.choices!.at(-1) : other[s.type]) as never
      const after = { ...START, ...setupUpdate({ [s.id]: to }, START) }
      expect(setupValues(after)[s.id], s.id).toEqual(to)
      const back = { ...after, ...setupUpdate({ [s.id]: setupValues(START)[s.id]! }, after) }
      expect(setupValues(back), s.id).toEqual(setupValues(START))
    }
  })

  it('an undo hides a notice again that was hidden before', async () => {
    const { setupUpdate, setupValues } = await import('../../supabase/functions/_shared/setup-settings.ts')
    const hidden = { ...START, sdk_screenshot_sensitive_hint: '' }
    expect(setupUpdate({ 'screenshot.notice': setupValues(hidden)['screenshot.notice']! }, START)).toMatchObject({ sdk_screenshot_sensitive_hint: '' })
  })

  it('the core imports nothing, so any app can take it', () => {
    const source = readFileSync(new URL('../../supabase/functions/_shared/setup-core.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/^\s*import\s|\bimport\(|\brequire\(|\bDeno\./m)
  })
})
