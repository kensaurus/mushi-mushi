// SPDX-License-Identifier: MIT
/**
 * Runs only with MUSHI_UX_BROWSER_TESTS=1 (launches Chromium).
 * Proves `mushi-ux capture` signs in with a test account through a password
 * form, captures the signed-in pages, writes nothing to the app while it
 * captures, and keeps the account out of the page facts and every error.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CaptureRequest } from './capture-request.js'
import { runCaptureRequest } from './capture-signed-in.js'
import { EXPLORE_DEFAULTS } from './explore-plan.js'
import { SignInError } from './sign-in.js'

const EMAIL = 'visitor@test.example'
const PASSWORD = 'right-Password-123'

const html = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${body}</main></body></html>`

const LOGIN = html(
  'Sign in',
  `<h1>Sign in</h1><form id="f"><label>Email <input type="email" name="email"></label>
<label>Password <input type="password" name="password"></label><button type="submit">Log in</button><p id="err"></p></form>
<script>document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault()
  const fd = new FormData(e.target)
  const r = await fetch('/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }) })
  if (r.ok) location.href = '/'
  else document.getElementById('err').textContent = 'Wrong email or password'
})</script>`,
)

let server: Server
let base: string
const writes: string[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const signedIn = /session=ok/.test(req.headers.cookie ?? '')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writes.push(`${req.method} ${url.pathname}`)
      if (url.pathname === '/auth/v1/token') {
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => {
          const b = JSON.parse(body || '{}') as { email?: string; password?: string }
          if (b.email === EMAIL && b.password === PASSWORD) {
            res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'session=ok; Path=/' })
            res.end('{}')
          } else {
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end('{"error":"invalid_grant"}')
          }
        })
        return
      }
      res.writeHead(204)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    if (url.pathname === '/login' || !signedIn) {
      res.end(url.pathname === '/login' ? LOGIN : html('Welcome', '<h1>Welcome</h1><a href="/login">Log in</a>'))
      return
    }
    if (url.pathname === '/reports') {
      res.end(html('Reports', `<h1>Reports</h1><p>Signed in as ${EMAIL}</p><script>fetch('/api/track', { method: 'POST', body: '{}' }).catch(() => {})</script>`))
      return
    }
    res.end(html('Dashboard', `<h1>Dashboard</h1><p>Hello ${EMAIL}</p><a href="/reports">Reports</a>`))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://localhost:${(server.address() as AddressInfo).port}/`
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
})

const request = (password: string): CaptureRequest => ({
  url: base,
  viewport: { width: 1280, height: 800 },
  pages: [
    { key: '/', path: '/', label: 'Dashboard' },
    { key: '/reports', path: '/reports', label: 'Reports' },
  ],
  account: { email: EMAIL, password },
  // A plain pages capture: the explore fields at what parseCaptureRequest gives a request without them.
  mode: 'pages',
  budget: { ...EXPLORE_DEFAULTS },
  sourceDir: null,
  visitorRoutes: [],
  persona: null,
  allowRead: [],
  dontClick: [],
})

/**
 * Each test starts a real browser twice (the sign-in, then the read-only capture). On a
 * loaded CI host one run took 52 s of the default 60 s, so these get 120 s each.
 */
const SIGNED_IN_TEST_MS = 120_000

describe('mushi-ux capture, signed in', () => {
  it('signs in, captures the signed-in pages, writes nothing while capturing, and keeps the email out of the facts', async () => {
    const out = mkdtempSync(join(tmpdir(), 'mushi-capture-'))
    try {
      writes.length = 0
      const r = await runCaptureRequest(request(PASSWORD), out, () => {})
      expect(r).toMatchObject({ taken: 2, total: 2, failed: [] })
      // The one write is the sign-in itself; the page's own POST on /reports never left the browser.
      expect(writes).toEqual(['POST /auth/v1/token'])
      const folders = readdirSync(join(out, 'pages')).sort()
      expect(folders.length).toBe(2)
      const facts = folders.map((f) => readFileSync(join(out, 'pages', f, 'facts.json'), 'utf8'))
      expect(facts.join('\n')).toContain('Reports')
      expect(facts.join('\n')).not.toContain(EMAIL)
      expect(facts.join('\n')).toContain('{{email}}')
      const build = JSON.parse(readFileSync(join(out, 'build.json'), 'utf8')) as { envUrl?: string }
      expect(build.envUrl).toBe(base)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }, SIGNED_IN_TEST_MS)

  it('stops with a plain reason, never the password, when the account is wrong', async () => {
    const out = mkdtempSync(join(tmpdir(), 'mushi-capture-'))
    const wrong = 'wrong-Password-987'
    try {
      const err = await runCaptureRequest(request(wrong), out, () => {}).then(
        () => null,
        (e: unknown) => e,
      )
      expect(err).toBeInstanceOf(SignInError)
      expect((err as Error).message).toMatch(/password field was still there/)
      expect((err as Error).message).not.toContain(wrong)
      expect((err as Error).message).not.toContain(EMAIL)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }, SIGNED_IN_TEST_MS)
})
