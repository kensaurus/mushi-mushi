/** What a log line and a Sentry event may say: the host, our ids and routes, and no key and no search word. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanAddress, cleanDeep, cleanText, isSecretField } from '../../supabase/functions/_shared/clean-text.ts'

afterEach(() => vi.unstubAllGlobals())

const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
// Made-up keys, put together here so that no scanner takes them for real ones.
const BOT = `1234567890:${'AAbb-Cc_1'.repeat(4)}`
const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ4In0', 'c2lnbmF0dXJl'].join('.')

describe('addresses', () => {
  it.each([
    [`error sending request for url (https://discord.com/api/webhooks/123/${hex}): client error (Connect)`, 'error sending request for url (https://discord.com/…): client error (Connect)'],
    [`could not reach https://hooks.example.com/services/T0/B0/${hex}.`, 'could not reach https://hooks.example.com/….'],
    [`https://x.webhook.office.com/webhookb2/${hex}@tenant/IncomingWebhook/a)tail`, 'https://x.webhook.office.com/…'],
    [`failed: hooks.slack.com/services/T0/B0/${hex}`, 'failed: hooks.slack.com/…'],
    [`url (https://hooks.slack.com/services/T0/${hex}): refused`, 'url (https://hooks.slack.com/…): refused'],
    [`(hooks.slack.com/services/T0/${hex}): refused`, '(hooks.slack.com/…): refused'],
    ['https://name:fake-word@db.example.com', 'https://db.example.com'],
    ['postgresql://postgres:fake-word@db.example.com:5432/postgres', 'postgresql://db.example.com:5432/…'],
    ['https://shop.example.com?q=typed+words', 'https://shop.example.com/…'],
    ['https://shop.example.com#access_token=abc', 'https://shop.example.com/…'],
    ['https://shop.example.com', 'https://shop.example.com'],
    ['https://github.com/acme/shop/pull/12?w=1 is open', 'https://github.com/acme/shop/pull/12?… is open'],
    [`https://x-access-token:ghs_${hex}@github.com/acme/shop.git`, 'https://github.com/acme/shop.git'],
  ])('%s', (text, says) => expect(cleanText(text)).toBe(says))

  it('keeps the path of this server, never what was searched for', async () => {
    vi.resetModules()
    vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://abc.supabase.co' : undefined) } })
    const own = await import('../../supabase/functions/_shared/clean-text.ts')
    expect(own.cleanText('fetch failed: https://abc.supabase.co/rest/v1/reports?email=eq.someone%40example.com&text=ilike.(typed words)'))
      .toBe('fetch failed: https://abc.supabase.co/rest/v1/reports?… words)')
    expect(own.cleanText('https://other.supabase.co/rest/v1/reports?x=1')).toBe('https://other.supabase.co/…')
  })

  it('an address that cannot be read is not shown', () => expect(cleanAddress('nothing')).toBe('[redacted]'))
})

describe('keys', () => {
  it.each([
    ['our own', `key mushi_${hex} refused`],
    ['our webhook secret', `mushi_whk_${hex}`],
    ['a bot token in a path', `/bot${BOT}/getMe`],
    ['a login token', `sent ${JWT} again`],
    ['GitHub', `ghs_${hex}`],
    ['Resend', `re_Ab1cD2eF_a1b2c3${hex}`],
    ['Resend, small letters', `re_abcdefgh_${hex}`],
    ['Supabase', `sb_secret_${hex}`],
    ['a signing secret', `whsec_${hex}`],
    ['a model provider', `sk-ant-api03-${hex}`],
    ['Bearer', `Authorization: Bearer ${hex}`],
    ['Basic', `Basic ${hex}==`],
    ['a pair', `code=1&client_secret=${hex}&x=1`],
    ['a pair in JSON', `{"refresh_token": "${hex}"}`],
  ])('%s', (_name, text) => {
    expect(cleanText(text)).not.toMatch(/a1b2c3|AAbb|eyJzd/)
    expect(cleanText(text)).toMatch(/redacted/i)
  })

  const mixed = `Ab1${hex.toUpperCase()}${hex}`
  it.each([
    ['Atlassian', `ATATT3xFf_${mixed}`], ['Vercel', `vcp_${mixed}`], ['Google sign-in', `ya29.a0-${mixed}`],
    ['a Google refresh token', `1//0g${mixed}`], ['a Google client secret', `GOCSPX-${mixed}`], ['a newer Google key', `AQ.${mixed}`],
    ['Groq', `gsk_${mixed}`], ['xAI', `xai-${mixed}`], ['Hugging Face', `hf_${mixed}`], ['Perplexity', `pplx-${mixed}`],
    ['Replicate', `r8_${mixed}`], ['ElevenLabs', `sk_${hex}`], ['PostHog', `phx_${mixed}`], ['Docker', `dckr_pat_${mixed}`],
    ['Notion', `ntn_${mixed}`], ['RevenueCat', `appl_${mixed}`], ['a checkout session', `cs_live_${mixed}`],
    ['PayPal', `A21AA${mixed}`], ['Tremendous', `TEST_${mixed}`], ['a reporter token', `rk1_${hex}${hex}`],
    ['Discord', `MTA${hex.slice(0, 23)}.Gx1abc.${hex}abc`],
  ])('no part of it stays, with no word about it before: %s', (_name, key) => {
    for (const text of [`provider refused ${key} for this call`, `{"value":"${key}"}`]) {
      expect(cleanText(text)).not.toMatch(/a1b2c3|6c7d8e/i)
      expect(cleanText(text)).toContain('[redacted]')
      expect(cleanText(cleanText(text))).toBe(cleanText(text))
    }
  })

  it('a private key block, whole or cut off', () => {
    for (const kind of ['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED ']) {
      const [first, last] = ['BEGIN', 'END'].map((word) => `-----${word} ${kind}PRIVATE${' '}KEY-----`)
      expect(cleanText(`could not read ${first}\n${hex}\n${hex}\n${last} from the file`)).toBe('could not read [private key] from the file')
      expect(cleanText(`"${first}\\n${hex}`)).toBe('"[private key]')
    }
  })

  it('a payment keeps its id, not the part that opens it', () =>
    expect(cleanText(`pi_3Abc123Def456_secret_${hex} was refused`)).toBe('pi_3Abc123Def456_secret_[redacted] was refused'))

  it('letters and digits only: after the word that says what they are', () => {
    for (const text of [`invalid key: ${hex}${hex}`, `refresh_token is ${mixed}`, `SERVICE_KEY=${mixed}`, `{"secret":"${hex}"}`]) {
      expect(cleanText(text), text).not.toMatch(/a1b2c3/i)
    }
    expect(cleanText(`digest ${hex}${hex} differs`)).toBe(`digest ${hex}${hex} differs`)
  })

  it('an e-mail address', () => expect(cleanText('no row for someone@example.com')).toBe('no row for [REDACTED_EMAIL]'))
})

describe('a password in a sentence', () => {
  it.each([
    ['login failed, password: correcthorse', 'login failed, password: [redacted]'],
    ['password: not-so-weak', 'password: [redacted]'],
    ['pwd=correct horse', 'pwd=[redacted] horse'],
    ['{"password": "correct horse battery", "a": 1}', '{"password": "[redacted]", "a": 1}'],
    ['{"password":"with \\\" a mark","a":1}', '{"password":"[redacted]","a":1}'],
    ["passphrase: 'correct horse", "passphrase: '[redacted]"],
  ])('%s', (text, says) => {
    expect(cleanText(text)).toBe(says)
    expect(cleanText(says)).toBe(says)
  })
  it.each(['password: too short', 'Password: must have 12 characters', 'password: null', 'password reset sent'])('stays: %s', (text) => expect(cleanText(text)).toBe(text))
})

it.each([
  ['/v1/public/email/unsubscribe?t=short', '/v1/public/email/unsubscribe?…'],
  ['GET /api/v1/admin/reports?search=typed+words&page=2 took 3 s', 'GET /api/v1/admin/reports?… took 3 s'],
  ['(/v1/sdk/config?a=b).', '(/v1/sdk/config?…).'],
])('a route without what was asked of it: %s', (text, says) => {
  expect(cleanText(text)).toBe(says)
  expect(cleanText(says)).toBe(says)
})

it.each([
  'is it /v1/sdk/config? Yes',
  'mushi_reports_nightly_cleanup_2026_quarter_run did not run',
  're_enable_the_schedule_for_reports_2',
  '/v1/admin/projects/0b7c1b7e-1111-4222-8333-444455556666/reports',
  '/api/v1/internal/reports/0b7c1b7e-1111-4222-8333-444455556666/reclassify failed',
  '/v1/sdk/notification-preferences/unread-count',
  'mushi_recompute_tester_reputation_daily did not run',
  'invalid token: malformed jwt; password: required',
  'column reports.short_id does not exist (42703)',
  'commit 694036975d154ef92893970319497f87f4e560b9 at file:///src/functions/api/index.ts:12:34',
  'model xai-grok-4-fast-reasoning-20261101-latest is overloaded',
  'duplicate key value violates unique constraint "reports_project_id_fingerprint_key2"',
  'unique key src/components/ReportListWithALongName2.tsx',
  'No API key configured for project PROD_DEPLOYMENT_REGION_AP_NORTHEAST_1_PRIMARY',
  '2026-12-24T12:33:15.123Z took 1234567 ms on 10.0.0.5',
])('stays readable: %s', (text) => expect(cleanText(text)).toBe(text))

describe('an id', () => {
  const ID = '0b7c1b7e-1111-4222-8333-444455556666'
  it('stays in a field named as an id, and in no other', () => {
    expect(cleanDeep({ id: ID, projectId: ID, report_id: ID, reportIds: [ID], deep: { user_id: ID } }))
      .toEqual({ id: ID, projectId: ID, report_id: ID, reportIds: [ID], deep: { user_id: ID } })
    for (const field of ['value', 'sessionId', 'share_id', 'inviteId', 'invitation_id', 'keyId', 'code_id', 'secret_id', 'paid']) {
      expect(cleanDeep({ [field]: ID }), field).toEqual({ [field]: '<id>' })
    }
  })

  it('leaves every path but an admin or internal one, with the words kept', () => {
    expect(cleanText(`GET /v1/public/share/${ID}/pictures`)).toBe('GET /v1/public/share/<id>/pictures')
    expect(cleanText(`/api/v1/invitations/AbCdEf0123456789xyz/accept`)).toBe('/api/v1/invitations/<id>/accept')
    expect(cleanText(`https://mushi.kensaur.us/invite/${ID}`)).toBe('https://mushi.kensaur.us/invite/<id>')
    expect(cleanText(`/v1/sdk/admin/${ID}`)).toBe('/v1/sdk/admin/<id>')
    expect(cleanText(`/v1/admin/links/AbCdEf0123456789xyz/${ID}`)).toBe(`/v1/admin/links/<id>/${ID}`)
  })

  it('leaves a sentence', () => expect(cleanText(`no row for ${ID}`)).toBe('no row for <id>'))
})

it('cleaning twice changes nothing', () => {
  for (const text of ['/v1/sdk/x/0b7c1b7e-1111-4222-8333-444455556666/y', '/v1/admin/x/0b7c1b7e-1111-4222-8333-444455556666', `https://discord.com/api/webhooks/1/${hex}`, 'https://github.com/a/b?x=1', `mushi_${hex} token=${hex}`, `Bearer ${hex}`, 'x '.repeat(9000)]) {
    expect(cleanText(cleanText(text))).toBe(cleanText(text))
  }
})

describe('long texts', () => {
  it('is cut at a break, so no half key stays', () => {
    const text = `${'word '.repeat(1595)}sent ${JWT} end ${'word '.repeat(900)}`
    const says = cleanText(text)
    expect(says.length).toBeLessThan(8_100)
    expect(says).not.toContain('eyJ')
    expect(says).toContain(`(${text.length} characters)`)
  })

  it.each([
    ['one word', 'a'], ['digits', '1'], ['dots', 'a.'], ['our prefix', 'mushi_-'], ['schemes', 'https://'], ['at signs', 'a@'],
    ['quotes', `token"  `], ['jwt starts', 'eyJ.'], ['closing marks', 'https://x)'],
  ])('is quick: %s', (_name, part) => {
    const text = part.repeat(400_000)
    const start = performance.now()
    cleanText(text)
    expect(performance.now() - start).toBeLessThan(400)
  })
})

describe('a field named after a key', () => {
  it.each([
    'authorization', 'Cookie', 'set-cookie', 'password', 'db_password', 'secret', 'clientSecret', 'webhook_secret', 'token', 'accessToken', 'refresh_token',
    'reporter-token', 'x-mushi-user-token', 'bearer', 'apikey', 'apiKey', 'api-key', 'X-Api-Key', 'MUSHI_API_KEY', 'privateKey', 'service_role', 'SUPABASE_SERVICE_ROLE_KEY',
    'accesstoken', 'refreshtoken', 'reportertoken', 'private-key', 'privatekey', 'servicerole',
  ])('keeps its name only: %s', (field) => {
    expect(cleanDeep({ a: { [field]: 'short words' } })).toEqual({ a: { [field]: '[redacted]' } })
    expect(cleanDeep({ [field]: ['one', { two: 'three' }] })).toEqual({ [field]: '[redacted]' })
  })

  it.each([
    'key', 'keyId', 'key_prefix', 'dedupeKey', 'surface_key', 'idempotencyKey', 'publicKey', 'inputTokens', 'max_tokens', 'tokenCount', 'tokenHash', 'secret_id', 'secretKind', 'keySource', 'roleKey',
  ])('is not one: %s', (field) => expect(cleanDeep({ [field]: 'short words' })).toEqual({ [field]: 'short words' }))

  it('says whether there is one', () => {
    expect(cleanDeep({ hasGithubToken: false, token: null })).toEqual({ hasGithubToken: false, token: null })
    expect(isSecretField('token', undefined)).toBe(false)
  })
})

it('the name of a field is cleaned too, and no field gets lost', () => {
  const says = { '[REDACTED_EMAIL]': 1, '[REDACTED_EMAIL] (2)': 2, plain: 3 }
  expect(cleanDeep({ 'a@example.com': 1, 'b@example.com': 2, plain: 3 })).toEqual(says)
  expect(cleanDeep(says)).toEqual(says)
})

it('cleans every text inside a value, and an error with its cause texts', () => {
  const err = new Error(`url (https://discord.com/api/webhooks/1/${hex})`)
  const says = cleanDeep({ list: [`Bearer ${hex}`], err, n: 3, none: null, when: { ok: true } }) as Record<string, unknown>
  expect(JSON.stringify(says)).not.toContain('a1b2c3')
  expect(says).toMatchObject({ n: 3, none: null, when: { ok: true }, err: { name: 'Error', message: 'url (https://discord.com/…)' } })
})
