/**
 * Anyone can send a report with an app's public key, so its metadata may not
 * carry the notes only the server writes (sender-metadata.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanSenderMetadata, senderSentryUrl } from '../../supabase/functions/_shared/sender-metadata.ts'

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

  it('ingest cleans the metadata before it reads or stores any of it', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/helpers.ts'), 'utf8')
    const at = src.indexOf('report.metadata = cleanSenderMetadata(report.metadata)')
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
