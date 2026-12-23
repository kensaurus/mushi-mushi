/**
 * What a sender may and may not decide about the stored report, through the
 * real ingest: server-only metadata, the Sentry link, page addresses, and whose
 * report it is.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '00000000-0000-4000-8000-0000000000aa'
const B = '4f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
let db: FakeDb
let background: Array<Promise<unknown>>

vi.mock('../../supabase/functions/_shared/anti-gaming.ts', () => ({ checkAntiGaming: async () => ({ allowed: true, flagged: false }) }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => logger }
  return { log: logger }
})
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: (p: Promise<unknown>) => void background.push(p) }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ checkIngestQuota: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ logAntiGamingEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/reputation.ts', () => ({ awardPoints: async () => {}, awardPointsForEndUser: async () => {} }))
vi.mock('../../supabase/functions/_shared/end-user-resolver.ts', () => ({ resolveEndUser: async (_db: unknown, o: { externalUserId: string }) => ({ id: `unsigned:${o.externalUserId}` }) }))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({ verifyEndUserToken: async () => ({ endUserId: B, externalUserId: 'person-b', organizationId: 'org' }) }))
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({ projectOrgRow: async () => ({ data: { organization_id: 'org' } }) }))
vi.mock('../../supabase/functions/_shared/notifications.ts', () => ({ createNotification: async () => {}, buildNotificationMessage: () => '' }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: async () => {} }))
vi.mock('../../supabase/functions/_shared/slack.ts', () => ({ sendBotMessage: async () => {}, sendSlackText: async () => {} }))
vi.mock('../../supabase/functions/_shared/sdk-observation.ts', () => ({ upsertProjectSdkObservationAsync: () => {} }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: async () => true }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({ emitFunnelStep: async () => {}, funnelStepMemo: { claim: () => false, release: () => {} } }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ dbError: () => new Response() }))

const { ingestReport } = await import('../../supabase/functions/api/helpers.ts')

async function ingest(over: Record<string, unknown> = {}, userToken?: string): Promise<Record<string, any>> {
  const res = await ingestReport(db as never, P, {
    projectId: P,
    category: 'bug',
    description: `The submit button does nothing when clicked ${Math.random()}`,
    environment: {
      userAgent: 'unit', platform: 'Win32', language: 'en', viewport: { width: 1, height: 1 },
      url: 'https://example.com/checkout', referrer: '', timestamp: new Date().toISOString(), timezone: 'UTC',
    },
    reporterToken: 'mushi_sender-fields', // gitleaks:allow
    createdAt: new Date().toISOString(),
    ...over,
  }, { skipClassification: true, userToken })
  expect(res).toMatchObject({ ok: true })
  await Promise.allSettled(background)
  return db.table('reports').find((r) => r.id === res.reportId) as Record<string, any>
}

beforeEach(() => {
  background = []
  db = makeFakeDb({ reports: [], processing_queue: [], usage_events: [], projects: [{ id: P, owner_id: 'o' }], project_settings: [{ project_id: P, sentry_dsn: 'https://k@sentry.acme.test/1', sdk_capture_replay: false }] })
})

describe('metadata', () => {
  it('a replay path, a hold or a fold from the sender is not stored', async () => {
    const row = await ingest({ metadata: { replayPath: 'storage://supabase/screenshots/x/replays/a.json', replayEvents: [{}], security_check: { later: { until: '2099-01-01' } }, folded_into: { pr_number: 1 }, sentry: { issueUrl: 'https://evil.example' }, screen: 'checkout' } })
    expect(row.custom_metadata).toMatchObject({ screen: 'checkout' })
    for (const key of ['replayPath', 'replayEvents', 'security_check', 'folded_into', 'sentry']) expect(row.custom_metadata).not.toHaveProperty(key)
  })
})

describe('labels the app or the SDK sets', () => {
  it('a long one is cut, never a reason to refuse the report', async () => {
    const long = 'v'.repeat(5000)
    const row = await ingest({ appVersion: long, sdkPackage: long, sdkVersion: long, sessionId: long, proactiveTrigger: long, userCategory: long, sentryContext: { release: long, environment: long, transactionName: long } })
    expect([row.app_version, row.sdk_package, row.sdk_version, row.session_id, row.proactive_trigger].map((v) => v.length)).toEqual([200, 120, 40, 200, 200])
    expect(row.user_category.length).toBeLessThanOrEqual(128)
  })

  it('the version inside the metadata too', async () => {
    expect((await ingest({ metadata: { appVersion: 'v'.repeat(5000) } })).app_version).toHaveLength(200)
  })

  it('never in the middle of an emoji', async () => {
    expect((await ingest({ appVersion: `${'v'.repeat(199)}😀` })).app_version).toBe('v'.repeat(199))
  })

  it('a normal one is stored as sent', async () => {
    const row = await ingest({ appVersion: 'sentry-webhook-glot-it@1.115.0+build.42', sdkPackage: '@mushi-mushi/react-native', sdkVersion: '1.37.2' })
    expect(row).toMatchObject({ app_version: 'sentry-webhook-glot-it@1.115.0+build.42', sdk_package: '@mushi-mushi/react-native', sdk_version: '1.37.2' })
  })
})

describe('text an older SDK sends unscrubbed', () => {
  const EMAIL = 'jake@example.com'
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'
  const CODE = '4f9c2a71e8'
  const TEXT = `Mail ${EMAIL}, token ${JWT}, back from https://app.example/callback?code=${CODE}`
  it('the description, the metadata and console lines are stored scrubbed; the person is kept', async () => {
    const row = await ingest({
      description: `The submit button does nothing. ${TEXT}`,
      metadata: { note: TEXT, page: { title: TEXT }, user: { id: 'u1', email: EMAIL }, userEmail: EMAIL },
      consoleLogs: [{ level: 'error', message: TEXT, timestamp: Date.now() }],
    })
    const { user, userEmail, ...meta } = row.custom_metadata
    for (const secret of [EMAIL, JWT, CODE]) {
      expect(row.description, secret).not.toContain(secret)
      expect(JSON.stringify(meta), secret).not.toContain(secret)
      expect(JSON.stringify(row.console_logs), secret).not.toContain(secret)
    }
    expect(user).toMatchObject({ id: 'u1', email: EMAIL })
    expect(userEmail).toBe(EMAIL)
  })

  it('tags, the category and the picked element are stored scrubbed, a full ISO time as written', async () => {
    const row = await ingest({
      description: 'The submit button does nothing at all.',
      userCategory: `billing ${EMAIL}`,
      tags: { owner: EMAIL, order: '090-1234-5678' },
      metadata: { at: '2026-12-17T12:30:45.123-0500' },
      selectedElement: { tagName: 'BUTTON', id: `row-${EMAIL}`, className: 'btn', xpath: `//*[@id="${EMAIL}"]`, textContent: TEXT },
    })
    expect(JSON.stringify([row.user_category, row.tags, row.selected_element, row.custom_metadata])).not.toContain(EMAIL)
    expect(JSON.stringify(row.selected_element)).not.toContain(CODE)
    expect(row.tags).toMatchObject({ order: '090-1234-5678' })
    expect(row.custom_metadata).toMatchObject({ at: '2026-12-17T12:30:45.123-0500' })
  })
})

describe('the Sentry link', () => {
  it.each([
    ['https://acme.sentry.io/issues/1', true],
    ['https://sentry.acme.test/issues/1', true],
    ['https://evil.example/login', false],
    ['http://sentry.io/issues/1', false],
  ])('%s: kept = %s', async (issueUrl, kept) => {
    const row = await ingest({ sentryContext: { eventId: 'e1', issueUrl } })
    expect(row.custom_metadata.sentry).toEqual({ eventId: 'e1', ...(kept ? { issueUrl } : {}) })
  })
})

describe('page addresses from an older SDK', () => {
  it('lose the sign-in code, the token and the email, wherever the report carries them', async () => {
    const env = { userAgent: 'unit', platform: 'Win32', language: 'en', viewport: { width: 1, height: 1 }, timestamp: 'x', timezone: 'UTC' }
    const row = await ingest({
      environment: { ...env, url: 'https://a.test/cb?code=S3CRET&tab=1', referrer: 'https://a.test/#access_token=S3CRET' },
      timeline: [{ ts: 1, kind: 'route', payload: { href: 'https://a.test/cb#id_token=S3CRET' } }, { ts: 2, kind: 'click', payload: { tag: 'a', text: 'jake@example.com' } }],
      breadcrumbs: [{ timestamp: 1, category: 'ui.click', level: 'info', message: 'Clicked jake@example.com', data: { to: '/x?token=S3CRET' } }],
      networkLogs: [{ method: 'GET', url: '/api/x?token=S3CRET', status: 200, duration: 1, timestamp: 1 }, { method: 'GET', url: 'https://a.test/x?code=S3CRET', status: 200, duration: 1, timestamp: 1 }],
    })
    expect(JSON.stringify(row)).not.toMatch(/S3CRET|jake@/)
    expect(row.environment.url).toBe('https://a.test/cb?code=[Scrubbed]&tab=1')
    expect(row.network_logs[0].url).toContain('/api/x?token=')
  })
})

describe('whose report it is', () => {
  it('a report that names another person is not given to the person signed in now', async () => {
    const row = await ingest({ metadata: { user: { id: 'person-a' } } }, 'token-of-b')
    expect(row.end_user_id).toBe('unsigned:person-a')
    expect(row.reporter_user_id).toBe('person-a')
  })

  it('a report by the person signed in, or one that names nobody, is linked to them', async () => {
    expect((await ingest({ metadata: { user: { id: 'person-b' } } }, 'token-of-b')).end_user_id).toBe(B)
    expect((await ingest({}, 'token-of-b')).end_user_id).toBe(B)
  })
})
