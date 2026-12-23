// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { parseCaptureRequest } from './capture-request.js'

const SECRET = 'hunter2-Very-Secret'
const EMAIL = 'visitor+abc@test.example'

const base = () => ({
  url: 'https://app.example.com/admin/',
  viewport: { width: 1440, height: 900 },
  pages: [
    { key: '/', path: '/', label: 'Home' },
    { key: '/reports', path: '/reports', label: 'Reports' },
  ],
  account: { email: EMAIL, password: SECRET, name: 'Visitor 1' },
})

const errorOf = (raw: unknown): string => {
  try {
    parseCaptureRequest(raw)
  } catch (err) {
    return (err as Error).message
  }
  throw new Error('expected the request to be refused')
}

describe('parseCaptureRequest', () => {
  it('takes each page once unless a comparison asks for two loads', () => {
    expect(parseCaptureRequest(base())).toMatchObject({ loads: 1, minutes: null, commit: null })
    expect(parseCaptureRequest({ ...base(), loads: 2, minutes: 14, commit: 'b'.repeat(40) })).toMatchObject({ loads: 2, minutes: 14, commit: 'b'.repeat(40) })
    expect(parseCaptureRequest({ ...base(), commit: '--upload-pack=x' }).commit).toBeNull()
    expect(errorOf({ ...base(), loads: 3 })).toContain('loads must be 1 or 2')
  })

  it('accepts a full request and keeps the account', () => {
    const r = parseCaptureRequest(base())
    expect(r.url).toBe('https://app.example.com/admin/')
    expect(r.viewport).toEqual({ width: 1440, height: 900 })
    expect(r.pages.map((p) => p.path)).toEqual(['/', '/reports'])
    expect(r.account).toEqual({ email: EMAIL, password: SECRET, name: 'Visitor 1' })
  })

  it('takes a request without an account (a signed-out capture)', () => {
    expect(parseCaptureRequest({ ...base(), account: null }).account).toBeNull()
    const { account: _drop, ...noAccount } = base()
    expect(parseCaptureRequest(noAccount).account).toBeNull()
  })

  it('allows http only for localhost', () => {
    expect(parseCaptureRequest({ ...base(), url: 'http://localhost:5173/' }).url).toBe('http://localhost:5173/')
    expect(errorOf({ ...base(), url: 'http://app.example.com/' })).toMatch(/https:\/\//)
    expect(errorOf({ ...base(), url: 'ftp://app.example.com/' })).toMatch(/https:\/\//)
    expect(errorOf({ ...base(), url: 'not a url' })).toMatch(/address/)
  })

  it('refuses an address that carries credentials', () => {
    expect(errorOf({ ...base(), url: `https://u:${SECRET}@app.example.com/` })).not.toContain(SECRET)
  })

  it('refuses more than 25 pages, and none', () => {
    const many = Array.from({ length: 26 }, (_, i) => ({ key: `/p${i}`, path: `/p${i}`, label: `P${i}` }))
    expect(errorOf({ ...base(), pages: many })).toMatch(/at most 25/)
    expect(errorOf({ ...base(), pages: [] })).toMatch(/no page/)
  })

  it('refuses a path that does not start with one "/"', () => {
    expect(errorOf({ ...base(), pages: [{ key: 'x', path: 'reports', label: 'R' }] })).toMatch(/one "\/"/)
    expect(errorOf({ ...base(), pages: [{ key: 'x', path: '//evil.example/x', label: 'R' }] })).toMatch(/one "\/"/)
  })

  it('takes each page key once', () => {
    const r = parseCaptureRequest({ ...base(), pages: [...base().pages, { key: '/', path: '/', label: 'Again' }] })
    expect(r.pages).toHaveLength(2)
  })

  it('refuses a viewport outside 320-3840', () => {
    expect(errorOf({ ...base(), viewport: { width: 200, height: 900 } })).toMatch(/viewport/)
    expect(errorOf({ ...base(), viewport: { width: 1440.5, height: 900 } })).toMatch(/viewport/)
  })

  it('never repeats the password or the email in an error', () => {
    const bad = [
      { ...base(), account: { email: EMAIL, password: '' } },
      { ...base(), account: { email: 'no-at-sign', password: SECRET } },
      { ...base(), account: { email: EMAIL, password: SECRET.repeat(100) } },
      { ...base(), account: [EMAIL, SECRET] },
    ]
    for (const raw of bad) {
      const msg = errorOf(raw)
      expect(msg).toMatch(/test account/)
      expect(msg).not.toContain(SECRET)
      expect(msg).not.toContain(EMAIL)
    }
  })
})
