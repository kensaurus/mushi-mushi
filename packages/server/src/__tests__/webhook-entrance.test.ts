/**
 * The entrance of every function that takes deliveries from outside (answerAfterBody):
 * the signature is still checked on the bytes that were sent, a delivery refused before its
 * body was read has the body read away first, and a small one is answered without waiting.
 */
import { createHash, createHmac } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDb, makeFakeDb } from './__stubs__/fake-supabase'
import { makeTestSigner, snsSign } from './fixtures/sns-test-cert'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const TOPIC = 'arn:aws:sns:us-east-1:123456789012:alerts'
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789abcdef0123456789abcdef.pem'
const SECRETS: Record<string, string> = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  MUSHI_INTERNAL_CALLER_SECRET: 'internal-secret',
  SLACK_SIGNING_SECRET: 'slack-secret',
  STRIPE_SECRET_KEY: 'stripe-key',
  STRIPE_WEBHOOK_SECRET: 'stripe-secret',
  GITHUB_APP_WEBHOOK_SECRET: 'github-secret',
}

const state = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => state.client }))
vi.mock('jsr:@supabase/supabase-js@2', () => ({ createClient: () => state.client }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.client }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), ensureSentry: vi.fn(), withSentry: (_name: unknown, fn?: unknown) => fn ?? _name, sentryHonoErrorHandler: () => new Response('error', { status: 500 }) }))

const hmac = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('hex')
const signer = makeTestSigner()
/** Not ASCII, and with spaces JSON.stringify would not write: a body that was parsed and written again has another signature. */
const jsonText = (value: object) => JSON.stringify({ ...value, note: '保存 😀' }, null, 3) + '\n'

interface Delivery { body: string; headers: Record<string, string> }
interface Webhook {
  name: string
  /** The query of its address. */
  query?: string
  /** A delivery signed with `secret`; only the right one is let in. */
  sign: (secret: 'right' | 'wrong') => Delivery | Promise<Delivery>
  /** How its answer and its audit row say so. */
  accepted: { status: number; outcome?: string }
  refused: { status: number; outcome?: string }
}

let sns: typeof import('../../supabase/functions/_shared/sns-verify.ts')
let cursorSecret = ''
let seq = 0
const pick = (which: 'right' | 'wrong', secret: string) => (which === 'right' ? secret : 'another-secret')

const WEBHOOKS: Webhook[] = [
  {
    name: 'webhooks-github-indexer',
    sign: (w) => {
      const body = jsonText({ zen: 'x' })
      return { body, headers: { 'X-GitHub-Event': 'ping', 'X-GitHub-Delivery': `d-${++seq}`, 'X-Hub-Signature-256': `sha256=${hmac(pick(w, 'github-secret'), body)}` } }
    },
    accepted: { status: 202, outcome: 'accepted' },
    refused: { status: 401, outcome: 'rejected_signature' },
  },
  {
    name: 'stripe-webhooks',
    sign: (w) => {
      const body = jsonText({ id: `evt_${++seq}`, type: 'a.type.nobody.handles', data: { object: {} } })
      const t = Math.floor(Date.now() / 1000)
      return { body, headers: { 'stripe-signature': `t=${t},v1=${hmac(pick(w, 'stripe-secret'), `${t}.${body}`)}` } }
    },
    accepted: { status: 200 },
    refused: { status: 400 },
  },
  {
    name: 'telegram-webhook',
    query: `?project=${PROJECT}`,
    sign: (w) => ({ body: jsonText({ update_id: ++seq }), headers: { 'x-telegram-bot-api-secret-token': pick(w, 'telegram-secret') } }),
    accepted: { status: 200 },
    refused: { status: 401 },
  },
  {
    name: 'cursor-webhook',
    query: `?project=${PROJECT}`,
    sign: (w) => {
      const body = jsonText({ id: 'bc-1' })
      return { body, headers: { 'X-Webhook-Signature': `sha256=${hmac(pick(w, cursorSecret), body)}` } }
    },
    accepted: { status: 200 },
    refused: { status: 401 },
  },
  {
    name: 'slack-interactions',
    sign: (w) => {
      const body = new URLSearchParams({ payload: jsonText({ type: 'message_action', trigger_id: `t-${++seq}` }) }).toString()
      const t = String(Math.floor(Date.now() / 1000))
      return { body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': t, 'x-slack-signature': `v0=${hmac(pick(w, 'slack-secret'), `v0:${t}:${body}`)}` } }
    },
    accepted: { status: 200, outcome: 'accepted' },
    refused: { status: 401, outcome: 'rejected_signature' },
  },
  {
    name: 'webhooks-linear',
    sign: (w) => {
      const body = jsonText({ action: 'nothing', organizationId: 'org-1' })
      return { body, headers: { 'linear-event': 'NobodyHandlesThis', 'linear-delivery': `l-${++seq}`, 'linear-signature': hmac(pick(w, 'linear-secret'), body) } }
    },
    accepted: { status: 200, outcome: 'accepted' },
    // Linear gets 200, or it would send a delivery nobody can check again and again.
    refused: { status: 200, outcome: 'rejected_signature' },
  },
  {
    name: 'webhooks-linear-agent',
    sign: (w) => {
      const body = jsonText({ action: 'created', type: 'AgentSessionEvent', organizationId: 'org-1', data: { agentSession: { id: 's-1' } } })
      return { body, headers: { 'linear-delivery': `a-${++seq}`, 'linear-signature': hmac(pick(w, 'linear-secret'), body) } }
    },
    accepted: { status: 200, outcome: 'accepted' },
    refused: { status: 200, outcome: 'rejected_signature' },
  },
  {
    name: 'webhooks-cloudwatch',
    sign: (w) => {
      const m: Record<string, unknown> = { Type: 'UnsubscribeConfirmation', MessageId: `m-${++seq}`, Token: 't', TopicArn: TOPIC, Message: 'x 保存', SubscribeURL: `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${TOPIC}&Token=t`, Timestamp: new Date().toISOString(), SignatureVersion: '2', SigningCertURL: CERT_URL, Signature: '' }
      m.Signature = snsSign(w === 'right' ? signer.privateKey : makeTestSigner().privateKey, sns.snsStringToSign(sns.parseSnsBody(JSON.stringify(m))!)!, '2')
      return { body: JSON.stringify(m, null, 3), headers: { 'content-type': 'text/plain' } }
    },
    accepted: { status: 200, outcome: 'accepted' },
    refused: { status: 401, outcome: 'rejected_signature' },
  },
]

const send = new Map<string, (req: Request) => Promise<Response>>()
let db: FakeDb

beforeAll(async () => {
  const served: Array<(req: Request) => Promise<Response>> = []
  vi.stubGlobal('Deno', { env: { get: (k: string) => SECRETS[k] }, serve: (fn: never) => { served.push(fn) } })
  const at = '../../supabase/functions'
  sns = await import('../../supabase/functions/_shared/sns-verify.ts')
  cursorSecret = await (await import('../../supabase/functions/_shared/cursor-cloud.ts')).buildV0WebhookSecret(PROJECT, 'internal-secret')
  for (const { name } of WEBHOOKS) {
    served.length = 0
    await import(`${at}/${name}/index.ts`)
    send.set(name, served.at(-1)!)
  }
}, 120_000)

beforeEach(() => {
  db = makeFakeDb({
    project_settings: [{ project_id: PROJECT, cloudwatch_sns_topic_arn: TOPIC, linear_organization_id: 'org-1', linear_webhook_secret_ref: 'linear-secret', linear_actor_token_ref: 'linear-token', telegram_webhook_secret_hash: createHash('sha256').update('telegram-secret').digest('hex') }],
    webhook_audit_log: [],
    stripe_processed_events: [],
  })
  Object.assign(state, {
    client: {
      from: (table: string) => db.from(table),
      rpc: (fn: string, args: Record<string, unknown>) => {
        if (fn !== 'webhook_audit_open') return db.rpc(fn, args)
        const id = `audit-${++seq}`
        db.tables.webhook_audit_log!.push({ id, webhook_source: args.p_source, outcome: 'pending' })
        return { single: async () => ({ data: { id, delivery_replayed: false }, error: null, status: 200 }) }
      },
    },
  })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url) === CERT_URL ? new Response(signer.certPem) : new Response('{}'))))
})
afterEach(() => { vi.useRealTimers() })


/** The body in pieces, read only when asked for; `sent` counts what was taken. */
function pieces(bytes: Uint8Array, sent = { bytes: 0 }, size = 64 * 1024): ReadableStream<Uint8Array> {
  return new ReadableStream(
    {
      pull(ctl) {
        if (sent.bytes >= bytes.length) return ctl.close()
        const piece = bytes.slice(sent.bytes, sent.bytes + size)
        sent.bytes += piece.length
        ctl.enqueue(piece)
      },
    },
    { highWaterMark: 0 },
  )
}
const request = (hook: Webhook, body: BodyInit, headers: Record<string, string> = {}, over: { method?: string; query?: string } = {}) =>
  new Request(`https://edge.test/${hook.name}${over.query ?? hook.query ?? ''}`, { method: over.method ?? 'POST', headers: { 'content-type': 'application/json', ...headers }, body, duplex: 'half' } as RequestInit)
const outcome = () => db.tables.webhook_audit_log!.at(-1)?.outcome

describe.each(WEBHOOKS)('$name', (hook) => {
  it.each([['with a length', true], ['without a length, in small pieces', false]])('a signed delivery passes and a wrong signature does not, %s', async (_how, declared) => {
    for (const which of ['right', 'wrong'] as const) {
      const { body, headers } = await hook.sign(which)
      const bytes = new TextEncoder().encode(body)
      const res = await send.get(hook.name)!(request(hook, pieces(bytes, undefined, 7), { ...headers, ...(declared ? { 'content-length': String(bytes.length) } : {}) }))
      const want = which === 'right' ? hook.accepted : hook.refused
      expect([which, res.status, want.outcome && outcome()]).toEqual([which, want.status, want.outcome])
    }
  })

  // Telegram's secret comes in a header and does not cover the body.
  if (hook.name !== 'telegram-webhook') it('one byte more than was signed is refused', async () => {
    const { body, headers } = await hook.sign('right')
    const res = await send.get(hook.name)!(request(hook, hook.name === 'webhooks-cloudwatch' ? body.replace('x 保存', 'xx 保存') : `${body} `, headers))
    expect([res.status, hook.refused.outcome && outcome()]).toEqual([hook.refused.status, hook.refused.outcome])
  })

  it('a large body refused before it was read is read away before the answer', async () => {
    const sent = { bytes: 0 }
    const bytes = new Uint8Array(3 * 1024 * 1024).fill(97)
    const wrong = hook.name === 'webhooks-github-indexer' ? request({ ...hook, name: 'webhooks-github-indexer/nowhere' }, pieces(bytes, sent)) : request(hook, pieces(bytes, sent), {}, { method: 'PUT' })
    const res = await send.get(hook.name)!(wrong)
    expect([res.status, sent.bytes]).toEqual([hook.name === 'webhooks-github-indexer' ? 404 : 405, bytes.length])
  })

  it('a small one is answered at once: no timer has to run', async () => {
    vi.useFakeTimers()
    const res = await send.get(hook.name)!(hook.name === 'webhooks-github-indexer' ? request({ ...hook, name: 'webhooks-github-indexer/nowhere' }, '{}') : request(hook, '{}', {}, { method: 'PUT' }))
    expect(res.status).toBeGreaterThanOrEqual(404)
    expect(vi.getTimerCount()).toBe(0)
  })
})
