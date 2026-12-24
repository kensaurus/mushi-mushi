/**
 * Pure helpers in lib/pwa.ts — platform detection, push-support reasoning,
 * VAPID key decoding, and the push-service labels. The async subscribe flow
 * touches real browser APIs and is covered by the dogfood suite.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./supabase', () => ({
  apiFetch: vi.fn(),
  apiFetchMutate: vi.fn(),
  supabase: {},
}))

import { apiFetch } from './supabase'
import { detectPushSupport, isIos, isStandalone, getWorkingPushSubscription, pushServiceLabel, sameKey, summarise, urlBase64ToUint8Array } from './pwa'

describe('isIos', () => {
  it('detects iPhone / iPad user agents', () => {
    expect(isIos('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)', 5)).toBe(true)
    expect(isIos('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', 5)).toBe(true)
  })
  it('treats a touch-capable "Macintosh" as iPadOS', () => {
    expect(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5)).toBe(true)
    expect(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 0)).toBe(false)
  })
  it('is false for Android and desktop', () => {
    expect(isIos('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/128', 5)).toBe(false)
    expect(isIos('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128', 0)).toBe(false)
  })
})

describe('isStandalone', () => {
  const win = (standaloneMedia: boolean, navStandalone?: boolean) => ({
    matchMedia: (q: string) => ({ matches: standaloneMedia && q.includes('standalone') }),
    navigator: { standalone: navStandalone },
  })
  it('honours display-mode: standalone', () => {
    expect(isStandalone(win(true))).toBe(true)
    expect(isStandalone(win(false))).toBe(false)
  })
  it('falls back to navigator.standalone (iOS Safari)', () => {
    expect(isStandalone(win(false, true))).toBe(true)
    expect(isStandalone(win(false, false))).toBe(false)
  })
})

describe('detectPushSupport', () => {
  const base = { isSecureContext: true, hasServiceWorker: true, hasPushManager: true, hasNotification: true, ios: false, standalone: false }
  it('supports a modern secure browser', () => {
    expect(detectPushSupport(base)).toEqual({ supported: true })
  })
  it('explains iOS in Safari (not installed) before the missing PushManager', () => {
    expect(detectPushSupport({ ...base, ios: true, standalone: false, hasPushManager: false })).toEqual({ supported: false, reason: 'ios_not_standalone' })
  })
  it('supports iOS once installed to the Home Screen', () => {
    expect(detectPushSupport({ ...base, ios: true, standalone: true })).toEqual({ supported: true })
  })
  it('reports the first blocking reason in order', () => {
    expect(detectPushSupport({ ...base, isSecureContext: false })).toEqual({ supported: false, reason: 'insecure' })
    expect(detectPushSupport({ ...base, hasServiceWorker: false })).toEqual({ supported: false, reason: 'no_service_worker' })
    expect(detectPushSupport({ ...base, hasPushManager: false })).toEqual({ supported: false, reason: 'no_push' })
    expect(detectPushSupport({ ...base, hasNotification: false })).toEqual({ supported: false, reason: 'no_notification' })
  })
})

describe('urlBase64ToUint8Array', () => {
  it('decodes a base64url VAPID public key into 65 raw bytes', () => {
    const raw = new Uint8Array(65)
    raw[0] = 0x04
    for (let i = 1; i < 65; i++) raw[i] = (i * 7) & 0xff
    const b64url = Buffer.from(raw).toString('base64url')
    const out = urlBase64ToUint8Array(b64url)
    expect(out.length).toBe(65)
    expect(Array.from(out)).toEqual(Array.from(raw))
    expect(out.buffer).toBeInstanceOf(ArrayBuffer)
  })
  it('tolerates padding and whitespace', () => {
    expect(Array.from(urlBase64ToUint8Array(' AQID '))).toEqual([1, 2, 3])
    expect(Array.from(urlBase64ToUint8Array('AQID=='))).toEqual([1, 2, 3])
  })
})

describe('sameKey', () => {
  const key = new Uint8Array([4, 1, 2, 3])
  it('keeps a subscription made with this key, or by a browser that does not say', () => {
    expect(sameKey(new Uint8Array([4, 1, 2, 3]).buffer, key)).toBe(true)
    expect(sameKey(null, key)).toBe(true)
  })
  it('sees that the server has new keys', () => {
    expect(sameKey(new Uint8Array([4, 1, 2, 9]).buffer, key)).toBe(false)
    expect(sameKey(new Uint8Array([4]).buffer, key)).toBe(false)
  })
})

describe('getWorkingPushSubscription', () => {
  afterEach(() => vi.unstubAllGlobals())
  const key = Buffer.from([4, 1, 2, 3])
  const device = { endpoint: 'https://fcm.googleapis.com/x', options: { applicationServerKey: new Uint8Array(key).buffer } }
  const answers = (value: unknown) => {
    vi.stubGlobal('navigator', { serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => device } }) } })
    vi.mocked(apiFetch).mockResolvedValue(value as never)
  }

  it('is the subscription while the server has the same key, and also when the server does not answer', async () => {
    answers({ ok: true, data: { publicKey: key.toString('base64url') } })
    expect(await getWorkingPushSubscription()).toBe(device)
    answers({ ok: false, error: { code: 'NETWORK' } })
    expect(await getWorkingPushSubscription()).toBe(device)
  })

  it('is none when the server has another key or none, so the switch is offered again', async () => {
    answers({ ok: true, data: { publicKey: Buffer.from([4, 9, 9, 9]).toString('base64url') } })
    expect(await getWorkingPushSubscription()).toBeNull()
    answers({ ok: false, error: { code: 'SERVER_MISCONFIGURED' } })
    expect(await getWorkingPushSubscription()).toBeNull()
  })
})

describe('pushServiceLabel / summarise', () => {
  it('names the four push services', () => {
    expect(pushServiceLabel('fcm.googleapis.com')).toMatch(/Google/)
    expect(pushServiceLabel('web.push.apple.com')).toBe('Apple')
    expect(pushServiceLabel('updates.push.services.mozilla.com')).toMatch(/Mozilla/)
    expect(pushServiceLabel('db5p.notify.windows.com')).toMatch(/Microsoft/)
    expect(pushServiceLabel('other.example')).toBe('other.example')
  })
  it('does not label a look-alike host as a real push service', () => {
    // A bare endsWith('push.apple.com') matches all of these. The suffixes
    // carry a leading dot and require a label boundary, mirroring the
    // server-side SSRF allow-list in _shared/web-push.ts.
    expect(pushServiceLabel('evilpush.apple.com')).toBe('evilpush.apple.com')
    expect(pushServiceLabel('push.apple.com.attacker.test')).toBe('push.apple.com.attacker.test')
    expect(pushServiceLabel('notpush.services.mozilla.com')).toBe('notpush.services.mozilla.com')
    expect(pushServiceLabel('xnotify.windows.com')).toBe('xnotify.windows.com')
    // The bare suffix with no subdomain is not a real endpoint host either.
    expect(pushServiceLabel('push.apple.com')).toBe('push.apple.com')
    // Casing must not be a bypass.
    expect(pushServiceLabel('WEB.PUSH.APPLE.COM')).toBe('Apple')
  })
  it('summarises an endpoint down to its host', () => {
    expect(summarise('https://web.push.apple.com/QWERTY')).toEqual({ endpoint: 'https://web.push.apple.com/QWERTY', host: 'web.push.apple.com' })
    expect(summarise('not a url').host).toBe('not a url')
  })
})
