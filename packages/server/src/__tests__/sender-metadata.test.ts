/**
 * Anyone can send a report with an app's public key, so its metadata may not
 * carry the notes only the server writes (sender-metadata.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { scrubReport } from '../../../core/src/index'
import type { MushiReport } from '../../../core/src/index'
import { cleanSenderMetadata, scrubSenderMetadata, senderSentryUrl } from '../../supabase/functions/_shared/sender-metadata.ts'
import { scrubText } from '../../supabase/functions/_shared/scrub-url.ts'

describe('cleanSenderMetadata', () => {
  it('drops every key the server trusts later, and keeps the rest', () => {
    const host = { user: { id: 'u1' }, source: 'captureException', componentStack: 'at App', resolution: '1920x1080', cap: 3 }
    const forged = {
      replayPath: 'storage://supabase/screenshots/other/replays/a.json',
      replayEvents: [{ type: 4 }],
      replayEventCount: 9,
      sentry: { issueUrl: 'https://evil.example' },
      security_check: { later: { until: '2099-01-01' } },
      auto_paused: { at: 'x' },
      waiting_on_owner: { since: 'x' },
      accepted_risk: { until: 'x' },
      folded_into: { pr_number: 1 },
      fix_rejected: {},
      close_notice: {},
    }
    expect(cleanSenderMetadata({ ...host, ...forged })).toEqual(host)
    expect(cleanSenderMetadata({ resolution: { kind: 'acceptance' }, expired: { at: 'x' }, title: 't' })).toEqual({ title: 't' })
    expect(cleanSenderMetadata(undefined)).toEqual({})
  })

  it('ingest cleans and scrubs the metadata before it reads or stores any of it', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/helpers.ts'), 'utf8')
    const at = src.indexOf('report.metadata = scrubSenderMetadata(cleanSenderMetadata(report.metadata), scrubText)')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(src.indexOf('...(report.metadata ?? {})'))
  })
})

describe('senderSentryUrl', () => {
  it('keeps a Sentry address, or one on the app\'s own Sentry', () => {
    for (const ok of ['https://sentry.io/issues/1', 'https://acme.sentry.io/issues/?query=abc']) expect(senderSentryUrl(ok)).toBe(ok)
    const own = 'https://sentry.acme.test/issues/1'
    expect(senderSentryUrl(own, 'https://key@sentry.acme.test/4')).toBe(own)
  })

  it('refuses another host, another scheme and a look-alike', () => {
    for (const bad of [
      'https://evil.example/login', 'http://sentry.io/issues/1', 'javascript:alert(1)', 'https://sentry.io.evil.example/', 'https://notsentry.io/',
      'https://sentry.io@evil.example/', 'https://a:b@sentry.io/', 'not a url', '', null, 7,
    ]) expect(senderSentryUrl(bad)).toBeNull()
    expect(senderSentryUrl('https://evil.example/', 'https://key@sentry.acme.test/4')).toBeNull()
    expect(senderSentryUrl('https://evil.example/', 'not a dsn')).toBeNull()
  })
})

describe('scrubSenderMetadata', () => {
  const EMAIL = 'jake@example.com'
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'
  const CODE = '4f9c2a71e8'
  const TEXT = `Mail ${EMAIL}, token ${JWT}, back from https://app.example/callback?code=${CODE}`
  it('scrubs text at any depth, keeps identity keys and values that are not text', () => {
    const out = scrubSenderMetadata(
      { note: TEXT, page: { title: TEXT, tags: [TEXT] }, user: { id: 'u1', email: EMAIL }, userEmail: EMAIL, userName: 'Jake', userId: 'u1', userProvider: 'clerk', count: 3, ok: true },
      scrubText,
    )
    const { user: _user, userEmail: _userEmail, ...rest } = out
    for (const secret of [EMAIL, JWT, CODE]) expect(JSON.stringify(rest), secret).not.toContain(secret)
    expect(out).toMatchObject({ user: { id: 'u1', email: EMAIL }, userEmail: EMAIL, userName: 'Jake', userId: 'u1', userProvider: 'clerk', count: 3, ok: true })
  })

  it('a PostHog replay link comes through the SDK and ingest whole, whatever its ID', () => {
    const uuid7 = () => {
      const b = randomBytes(16)
      b[6] = (b[6]! & 15) | 0x70
      b[8] = (b[8]! & 63) | 0x80
      return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
    }
    let brokenBefore = 0
    for (let i = 0; i < 5_000; i++) {
      const sent = { posthogReplay: `https://us.posthog.com/project/phc_${randomBytes(20).toString('hex')}/replay/${uuid7()}?t=${i}`, sessionId: uuid7() }
      if (scrubText(sent.posthogReplay) !== sent.posthogReplay) brokenBefore++
      const { metadata } = scrubReport({ description: '', metadata: sent } as unknown as MushiReport)
      expect(scrubSenderMetadata(metadata as Record<string, unknown>, scrubText)).toEqual(sent)
    }
    expect(brokenBefore).toBeGreaterThan(0)
  })

  it('a number, and an ID with anything beside it, are scrubbed as before', () => {
    const id = '01a64ca8-1709-7093-8471-a1546dcc0001'
    const out = scrubSenderMetadata({ phone: '090-1234-5678', note: `call 090-1234-5678 about ${id}`, twice: `${id} 090-1234-5678` }, scrubText)
    expect(JSON.stringify(out)).not.toContain('090-1234-5678')
  })

  it('drops what is nested past 8 levels rather than store it unscrubbed', () => {
    let deep: Record<string, unknown> = { leaf: TEXT }
    for (let i = 0; i < 10; i++) deep = { d: deep }
    expect(JSON.stringify(scrubSenderMetadata({ deep }, scrubText))).not.toContain(EMAIL)
  })
})

describe('scrubText', () => {
  it('scrubs addresses quoted in text, not only bare patterns', () => {
    expect(scrubText('Back from https://app.example/callback?code=4f9c2a71e8&state=x')).toBe('Back from https://app.example/callback?code=[Scrubbed]&state=x')
    expect(scrubText('Mail jake@example.com')).not.toContain('jake@example.com')
  })
})
