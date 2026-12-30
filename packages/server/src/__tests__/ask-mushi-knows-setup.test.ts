/**
 * FILE: ask-mushi-knows-setup.test.ts
 * PURPOSE: An ordinary question in Ask Mushi is answered from how the app on screen is set up
 *          (ask-mushi-state.ts), through the real routes on an in-memory database with the model
 *          replaced. What the model reads is the test: facts in our own words, "not known" for what
 *          could not be read, no secret, and nothing about an app this person may not read.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PERSON = '6000000b-0000-4000-8000-0000000000d1'
const APP = '1000000a-0000-4000-8000-0000000000d1'
const APP_2 = '1000000b-0000-4000-8000-0000000000d1'
const NOT_KNOWN = 'not known (it could not be read just now)'

const h = vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_AGENT_USER_IDS' ? '6000000a-0000-4000-8000-0000000000d1' : undefined) } }
  return {
    db: null as unknown,
    userId: '',
    writes: [] as string[],
    reads: [] as string[],
    manages: [] as string[],
    failed: [] as string[],
    slow: [] as string[],
    countsFail: false,
    sent: [] as Array<Array<{ role: string; content: string }>>,
    fetched: [] as string[],
    answer: {} as Record<string, unknown>,
  }
})
const key = { key: 'fake', source: 'env', model: null }

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', h.userId); c.set('authMethod', 'jwt'); await next() }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', async (original) => ({ ...(await original<object>()), claimTenantRateLimit: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/request-write-scope.ts', async (original) => ({ ...(await original<object>()), asRead: async (fn: () => Promise<unknown>) => { const w = h.writes; h.writes = h.reads; try { return await fn() } finally { h.writes = w } } }))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({ canManageProjectSdkConfig: async (_db: unknown, id: string) => h.manages.includes(id) }))
vi.mock('../../supabase/functions/api/shared.ts', async (original) => ({
  ...(await original<object>()),
  ownedProjectIds: async () => h.writes,
  enumerateAccessibleProjectIds: async () => h.writes,
}))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async (_db: unknown, _p: unknown, claude: (k: unknown) => Promise<unknown>) => ({ result: await claude(key), usedProvider: 'anthropic', fallbackUsed: false }),
  withPlatformRoute: async (_db: unknown, _p: unknown, _o: unknown, ways: { anthropic: (k: unknown) => Promise<unknown> }) => ({ result: await ways.anthropic(key), fallbackUsed: false }),
}))
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({
  claudeGenerateObject: async (a: { messages: never }) => { h.sent.push(a.messages); return { object: h.answer } },
  claudeStreamText: (a: { messages: never }) => { h.sent.push(a.messages); return { textStream: (async function* () { yield 'ok' })(), usage: Promise.resolve({}), experimental_providerMetadata: Promise.resolve({}) } },
}))

const { registerAskMushiRoutes } = await import('../../supabase/functions/api/routes/ask-mushi.ts')
const { isValidConsoleRoute } = await import('../../supabase/functions/_shared/console-routes.generated.ts')
const app = new Hono()
registerAskMushiRoutes(app as never)

const POST = '/v1/admin/ask-mushi/messages'
const STREAM = `${POST}/stream`
const ago = (days: number) => new Date(Date.now() - days * 86_400_000 - 60_000).toISOString()
const sdkKey = (over: Record<string, unknown> = {}) => ({ project_id: APP, is_active: true, scopes: ['report:write'], label: 'KEYLABEL-written', last_seen_at: ago(1), last_seen_origin: 'https://origin.example', last_seen_user_agent: 'UA-written', last_seen_endpoint_host: 'host.example', revoked_seen_at: null, ...over })
const SETTINGS = { project_id: APP, sdk_config_enabled: true, sdk_widget_position: 'bottom-left', sdk_widget_launcher: 'auto', notification_prefs: {}, discord_webhook_url: 'https://discord.example/api/webhooks/SECRET-1', github_repo_url: 'https://github.com/writtenowner/writtenrepo', github_installation_token_ref: 'vault:SECRET-2', autofix_mode: 'on_request', autofix_enabled: true }
const gap = (id: string, status = 'gap') => ({ id, projectId: APP, audience: 'app_owner', status, title: `TITLE ${id}`, summary: 'SUMMARY with writtenowner/writtenrepo and SECRET-3', fixHref: '/connect#connect-github' })
const storedGaps = (gaps: unknown[], checked_at = ago(0)) => [{ project_id: APP, checked_at, value: { projectId: APP, name: 'Shop', checkedAt: checked_at, gaps } }]

let db: FakeDb
let counts = { report_count: 3, fix_count: 1, merged_fix_count: 0, indexed_file_count: 9 }
beforeEach(() => {
  Object.assign(h, { userId: PERSON, writes: [APP, APP_2], reads: [APP, APP_2], manages: [APP, APP_2], failed: [], slow: [], countsFail: false, sent: [], fetched: [], answer: { kind: 'answer', text: 'ok', steps: [], navTargets: [], question: '', options: [] } })
  counts = { report_count: 3, fix_count: 1, merged_fix_count: 0, indexed_file_count: 9 }
  vi.stubGlobal('fetch', async (url: unknown) => { h.fetched.push(String(url)); throw new Error('no outside call') })
  h.db = db = makeFakeDb(
    {
      projects: [{ id: APP_2, name: 'Bakery', created_at: '2026-01-01', organization_id: null, owner_id: PERSON }, { id: APP, name: 'Shop', created_at: '2026-01-02', organization_id: null, owner_id: PERSON }],
      reports: [],
      project_settings: [structuredClone(SETTINGS)],
      project_api_keys: [sdkKey()],
      project_repos: [],
      qa_stories: [],
      setup_gap_results: storedGaps([gap('github_access:writtenowner/writtenrepo', 'ok')]),
      ask_mushi_messages: [],
      approvals: [],
    },
    {
      autoId: true,
      failRead: (t) => (h.failed.includes(t) ? 'the database did not answer' : null),
      readDelayMs: (t) => (h.slow.includes(t) ? 30_000 : 0),
      rpc: (fn) => (fn === 'console_project_counts' ? [{ project_id: APP, ...counts }] : null),
      rpcError: (fn) => (fn === 'console_project_counts' && h.countsFail ? { code: 'XX000', message: 'down' } : null),
    },
  )
})

async function ask(question: string, { path = STREAM, appId = APP as string | null, ...over }: Record<string, unknown> = {}) {
  const res = await app.request(path as string, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(appId ? { 'x-mushi-project-id': appId as string } : {}) },
    body: JSON.stringify({ route: '/dashboard', mode: 'chat', messages: [{ role: 'user', content: question }], ...over }),
  })
  expect(res.status).toBe(200)
  await res.text()
  const [system, ...turns] = h.sent.at(-1)!
  const last = turns.at(-1)!.content
  const at = last.indexOf('How this app is set up (')
  return { system: system!.content, last, block: at < 0 ? '' : last.slice(at, last.indexOf('\n\n', at)) }
}
/** The same question with nothing special about it has the block, so its absence below means something. */
const usual = async () => expect((await ask('Why do I get no alerts?')).block).toContain('Chats that get alerts: Discord.')
const settings = () => db.table('project_settings')[0]!

describe.each([['one answer', POST], ['a stream', STREAM]])('what an ordinary question reads: %s', (_name, path) => {
  it('no chat is connected', async () => {
    Object.assign(settings(), { discord_webhook_url: null })
    const { block, system } = await ask('Why do I get no alerts?', { path })
    expect(block).toContain('Chats that get alerts: none, so no alert reaches a chat. Page: [Connect Slack, Discord or Teams](/integrations/config#integrations-slack)')
    expect(system).toContain('"How\n   this app is set up" first')
  })

  it('the app never checked in', async () => {
    db.table('project_api_keys')[0]!.last_seen_at = null
    const { block } = await ask('Why does nothing happen?', { path })
    expect(block).toContain('Mushi Mushi in the app was last seen: never.')
    expect(block).toContain('- Install the SDK in your app: not done. Page: [Install SDK](/onboarding?tab=sdk)')
    expect(block).toContain('Bug button: not in the app yet, because Mushi Mushi in the app never checked in.')
    expect(block).not.toContain('bottom-left')
    // Bugs are in the list, so "no bug yet" would be wrong.
    expect(block).toContain('- Receive your first bug report: not done: bugs arrived, but "Install the SDK in your app" comes first.')
  })

  it('all fine', async () => {
    const { block } = await ask('Where is the bug button?', { path })
    expect(block).toContain('- Install the SDK in your app: done.')
    expect(block).toContain('- Receive your first bug report: done.')
    expect(block).toMatch(/last seen: \d{4}-\d\d-\d\d \(1 day ago\)\./)
    expect(block).toContain("Bug button: shown, bottom-left of the screen unless the app's own code says otherwise. Page: [Bug button settings](/projects)")
    expect(block).toContain('Chats that get alerts: Discord.')
    expect(block).toContain('Alerts that are off: none.')
    expect(block).toContain('New bugs alert from every severity.')
    expect(block).toContain('Auto-fix: on, and a fix starts only when a person asks for it.')
    expect(block).toMatch(/Problems the last check found, .*: none\./)
    expect(block).not.toContain('not known')
  })

  it('stands outside the blocks of what others wrote, before the question', async () => {
    const { last } = await ask('Where is the bug button?', { path })
    expect(last.indexOf('How this app is set up (')).toBe(0)
    expect(last.endsWith('\n\nThe user asks:\nWhere is the bug button?')).toBe(true)
  })
})

describe('the facts', () => {
  it('names the alerts that are off, the severity and the open problems', async () => {
    Object.assign(settings(), { notification_prefs: { 'report.classified': false, 'fix.pr_opened': false, report_severity_min: 'high' }, autofix_mode: 'diagnose_only', sdk_widget_launcher: 'hidden' })
    db.tables.setup_gap_results = storedGaps([gap('slack_bot_token'), gap('github_access:writtenowner/writtenrepo'), gap('deploy_events', 'unknown'), gap('github_token_scopes')])
    const { block } = await ask('Why do I get no alerts?')
    expect(block).toContain('Alerts that are off: new bug sorted, fix ready to look at.')
    expect(block).toContain('New bugs alert from severity "high"; lower ones send no alert.')
    expect(block).toContain('Auto-fix: off.')
    expect(block).toContain('Bug button: hidden.')
    expect(block).toContain('- Slack does not let Mushi Mushi post')
    expect(block).toContain('- Mushi Mushi does not have all the GitHub access it needs')
    expect(block).toContain('Not known, because the last check could not read it: deploys.')
    // A token that can do too much breaks nothing.
    expect(block).not.toMatch(/recent deploy|token_scopes/)
  })

  it('does not count a chosen Slack channel that Mushi Mushi cannot post to', async () => {
    Object.assign(settings(), { discord_webhook_url: null, slack_channel_id: 'C-SECRET-4' })
    const { block } = await ask('Why do I get no alerts?')
    expect(block).toContain('Chats that get alerts: none')
    expect(block).toContain('A Slack channel is chosen, but Slack is not connected')
    Object.assign(settings(), { slack_bot_token_ref: 'vault:SECRET-5' })
    expect((await ask('Why do I get no alerts?')).block).toContain('Chats that get alerts: Slack.')
  })

  it('says that the app still sends a key that was turned off', async () => {
    db.table('project_api_keys')[0]!.last_seen_at = ago(6)
    db.table('project_api_keys').push(sdkKey({ is_active: false, revoked_seen_at: ago(0.5) }))
    expect((await ask('Why does nothing happen?')).block).toMatch(/still sends an API key that was turned off, last on \S+ \(less than a day ago\)/)
    // Mushi Mushi is in that app, also when the new key never checked in.
    db.table('project_api_keys')[0]!.last_seen_at = null
    expect((await ask('Why does nothing happen?')).block).toContain('Bug button: shown, bottom-left')
    // The app checked in with a good key after that: the old one is history, not a cause.
    db.table('project_api_keys')[0]!.last_seen_at = ago(0)
    expect((await ask('Why does nothing happen?')).block).not.toContain('turned off, last on')
  })

  it('every page it names is a page of the console', async () => {
    Object.assign(settings(), { discord_webhook_url: null, autofix_mode: 'diagnose_only', notification_prefs: { 'fix.dispatched': false, report_severity_min: 'high' }, github_repo_url: null })
    db.table('project_api_keys')[0]!.last_seen_at = null
    counts = { report_count: 0, fix_count: 0, merged_fix_count: 0, indexed_file_count: 0 }
    const { block } = await ask('What is missing?')
    const paths = [...block.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]!)
    expect(paths.length).toBeGreaterThan(8)
    expect(paths.filter((p) => !isValidConsoleRoute(p))).toEqual([])
  })
})

describe('what could not be read is not known, never off or missing', () => {
  it.each([
    ['project_api_keys', ['Bug button: whether people see it is ' + NOT_KNOWN + '.', 'Generate an API key', 'Install the SDK in your app', 'Receive your first bug report', 'Mushi Mushi in the app was last seen']],
    ['project_settings', ['Connect Sentry (optional)', 'Bug button, chats that get alerts, alerts and auto-fix']],
    ['qa_stories', ['Set up a QA story (optional)']],
  ])('%s', async (table, names) => {
    db.tables.project_repos = [{ project_id: APP, github_app_installation_id: null }]
    h.failed = [table]
    const { block } = await ask('Why does nothing happen?')
    for (const name of names) expect(block).toContain(name.endsWith('.') ? name : `${name}: ${NOT_KNOWN}.`)
    expect(block).not.toMatch(/last seen: never|chats that get alerts: none|Auto-fix: off/i)
  })

  it('the numbers of bugs and fixes', async () => {
    h.countsFail = true
    h.failed = ['reports', 'fix_attempts']
    const { block } = await ask('Why does nothing happen?')
    expect(block).toContain(`- Receive your first bug report: ${NOT_KNOWN}.`)
    expect(block).toContain(`- Start your first fix: ${NOT_KNOWN}.`)
    expect(block).toContain('- Install the SDK in your app: done.')
  })

  it('the last check: none stored, older than a day, or unreadable, and none is started', async () => {
    const unknown = 'Other problems with the connections: not known (there is no result from the last day).'
    db.tables.setup_gap_results = []
    expect((await ask('Why?')).block).toContain(unknown)
    db.tables.setup_gap_results = storedGaps([gap('slack_bot_token')], ago(2))
    expect((await ask('Why?')).block).toContain(unknown)
    db.tables.setup_gap_results = storedGaps([gap('slack_bot_token')])
    h.failed = ['setup_gap_results']
    expect((await ask('Why?')).block).toContain(unknown)
    expect(h.fetched).toEqual([])
  })

  it('what the last check could not read is not "none"', async () => {
    db.tables.setup_gap_results = storedGaps([gap('github_access:writtenowner/writtenrepo', 'unknown'), gap('slack_bot_token', 'unknown'), gap('llm_budget', 'ok')])
    const { block } = await ask('Why do I get no alerts?')
    expect(block).toMatch(/Problems the last check found, .*: none in what it could read\./)
    expect(block).toContain('Not known, because the last check could not read it: GitHub access, Slack.')
  })

  it('a stored result of another shape costs the block, not the answer', async () => {
    await usual()
    db.tables.setup_gap_results = storedGaps([{ status: 'gap' }])
    for (const path of [POST, STREAM]) expect((await ask('Why?', { path })).last).toContain('The user asks:\nWhy?')
  })

  it('a read that hangs holds the answer up for a short time only, and the rest is there', async () => {
    h.slow = ['project_settings', 'setup_gap_results']
    const started = Date.now()
    const { block } = await ask('Why do I get no alerts?')
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(block).toContain(`Bug button, chats that get alerts, alerts and auto-fix: ${NOT_KNOWN}.`)
    expect(block).toContain('Other problems with the connections: not known')
  })
})

describe('who and when', () => {
  it('an app this person may not read has no block, on either route', async () => {
    await usual()
    h.writes = h.reads = [APP_2]
    for (const path of [POST, STREAM]) expect((await ask('Why do I get no alerts?', { path })).last).not.toMatch(/How this app is set up|bottom-left|Discord/)
  })

  it('no app on screen has no block, although another app of the team answers', async () => {
    await usual()
    expect((await ask('Why do I get no alerts?', { appId: null })).block).toBe('')
  })

  it('a viewer reads the facts of the app on screen, without the offer', async () => {
    Object.assign(h, { writes: [APP_2], reads: [APP, APP_2], manages: [APP_2] })
    const { block } = await ask('Why do I get no alerts?')
    expect(block).toContain('Chats that get alerts: Discord.')
    expect(block).not.toContain('/onboarding?tab=prompt')
  })

  it('an owner or admin gets the offer, the agent account does not', async () => {
    const offer = 'This person may change the setup: [Set up or fix with one prompt](/onboarding?tab=prompt)'
    expect((await ask('Why do I get no alerts?')).block).toContain(offer)
    h.userId = '6000000a-0000-4000-8000-0000000000d1'
    const { block } = await ask('Why do I get no alerts?')
    expect(block).toContain('Chats that get alerts')
    expect(block).not.toContain(offer)
  })

  it.each(['pr-summary', 'long'])('%s writes a text and gets no block', async (intent) => {
    await usual()
    for (const path of [POST, STREAM]) expect((await ask('Write it', { path, intent })).block).toBe('')
  })

  it('a plan turn and the console guide get no block', async () => {
    await usual()
    h.sent = []
    h.answer = { changes: [], stays: [], question: '', options: [] }
    await ask('make the button green', { path: POST, intent: 'setup' })
    expect(JSON.stringify(h.sent)).not.toContain('How this app is set up')
    h.answer = { kind: 'answer', text: 'ok', steps: [], navTargets: [], question: '', options: [] }
    expect((await ask('Where is the bug button?', { path: POST, mode: 'navigate' })).block).toBe('')
  })

  it('a question changes nothing and makes no plan', async () => {
    await usual()
    const before = structuredClone(db.table('project_settings'))
    for (const path of [POST, STREAM]) await ask('Why do I get no alerts?', { path })
    expect(db.table('approvals')).toEqual([])
    expect(db.table('project_settings')).toEqual(before)
    expect(h.fetched).toEqual([])
  })

  it('no address, key, repo or text somebody wrote is in what the model reads', async () => {
    Object.assign(settings(), { slack_channel_id: 'C-SECRET-4', slack_webhook_url: 'https://hooks.slack.example/SECRET-6', teams_webhook_url: 'https://teams.example/SECRET-7', sdk_widget_trigger_text: 'WRITTEN button', assistant_greeting: 'WRITTEN greeting' })
    db.tables.setup_gap_results = storedGaps([gap('github_access:writtenowner/writtenrepo'), gap('review_followup_key'), gap('llm_budget')])
    const { block } = await ask('Why do I get no alerts?')
    expect(block).toContain('Chats that get alerts: Slack, Discord, Teams.')
    expect(block).not.toMatch(/SECRET|vault:|https?:|written|KEYLABEL|UA-|\.example|SUMMARY|TITLE/i)
    expect(JSON.stringify(h.sent)).not.toMatch(/SECRET|vault:|https?:|writtenowner|KEYLABEL|\.example/)
  })
})
