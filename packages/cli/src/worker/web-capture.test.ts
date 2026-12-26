/**
 * FILE: packages/cli/src/worker/web-capture.test.ts
 * PURPOSE: A website's signed-in pages on a local worker (ADR 0110):
 *            - the claim is checked field by field, and its errors never
 *              repeat the test account;
 *            - the account goes to mushi-ux on stdin only, never in argv, and
 *              the capture step gets no Mushi key; the upload gets the worker
 *              key and names the browser size;
 *            - a sign-in that did not work is the app's or account's, a
 *              browser that would not start is this computer's.
 */

import { uxFolder } from '../commands/ux.js'
import { describe, expect, it, vi } from 'vitest'
import type { Proc } from '../commands/work.js'
import { parseCaptureTarget, type WebCaptureTarget } from './capture-protocol.js'
import { parseClaim } from './protocol.js'
import { runWebCaptureClaim, webCaptureDevice, webCaptureEnv, webCaptureOutcome, webCaptureStdin } from './web-capture.js'

const PASSWORD = 'pw-in-the-claim-only'
const target: WebCaptureTarget = {
  runId: '20261204-080000-ab12',
  platform: 'web',
  url: 'https://app.example.com/',
  viewport: { width: 1440, height: 900 },
  pages: [{ key: '/', path: '/', label: 'Start page' }, { key: '/settings', path: '/settings', label: 'Settings' }],
  account: { email: 'visitor-1@test.example', password: PASSWORD, name: 'Visitor' },
}
const proc = (over: Partial<Proc> = {}): Proc => ({ code: 0, stdout: '', stderr: '', timedOut: false, ...over })

describe('the web capture claim', () => {
  it('reads a web target, with or without an account', () => {
    expect(parseCaptureTarget(target)).toEqual({ ok: true, value: target })
    expect(parseCaptureTarget({ ...target, account: null })).toEqual({ ok: true, value: { ...target, account: null } })
    const claim = parseClaim({ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', kind: 'capture', model: null, capture: target })
    expect(claim.ok && claim.value.kind === 'capture' && claim.value.capture.platform).toBe('web')
  })

  it('refuses an address that is not https, a page that is not a plain path, and a malformed account, without repeating it', () => {
    expect(parseCaptureTarget({ ...target, url: 'http://app.example.com/' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, url: 'https://me:secret@app.example.com/' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, pages: [{ key: '/', path: '//evil.example', label: 'x' }] }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, pages: [] }).ok).toBe(false)
    expect(parseCaptureTarget({ ...target, viewport: { width: 100, height: 900 } }).ok).toBe(false)
    const bad = parseCaptureTarget({ ...target, account: { email: 'not-an-email', password: PASSWORD } })
    expect(bad.ok).toBe(false)
    expect(JSON.stringify(bad)).not.toContain(PASSWORD)
  })
})

describe('running it', () => {
  it('sends the account on stdin only, gives the capture step no Mushi key, and uploads with the worker key', async () => {
    const run = vi.fn(async (_cmd: string, argv: readonly string[], _o: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string }) =>
      argv.includes('capture') ? proc({ stdout: 'Captured 2 of 2 page(s) to /tmp/x\n' }) : proc({ stdout: 'Run 20261204-080000-ab12: 2 screenshot(s) of 2 screen(s); 2 scored, typical score 6/10, 1 root cause(s).\n' }),
    )
    const lines: string[] = []
    const env = { PATH: '/bin', MUSHI_UX_BIN: '/opt/ux/cli.js', MUSHI_API_KEY: 'mushi_other', MUSHI_PROJECT_ID: 'other' }
    const r = await runWebCaptureClaim(target, { projectId: 'p1', apiKey: 'mushi_worker', endpoint: 'https://api.example', signal: new AbortController().signal, log: (l) => lines.push(l), run: run as never, env, workDir: '/tmp/wc' })
    expect(r).toEqual({ result: 'ran', detail: 'Run 20261204-080000-ab12: 2 screenshot(s) of 2 screen(s); 2 scored, typical score 6/10, 1 root cause(s).' })
    const [capCall, upCall] = run.mock.calls
    expect(capCall![1]).toEqual(['/opt/ux/cli.js', 'capture', '--request-stdin', '--out', expect.stringContaining('pages-out')])
    expect(capCall![1].join(' ')).not.toContain(PASSWORD)
    expect(JSON.parse(capCall![2].input!).account.password).toBe(PASSWORD)
    expect(Object.keys(capCall![2].env!).filter((k) => k.startsWith('MUSHI_'))).toEqual(['MUSHI_UX_BIN'])
    expect(upCall![1]).toEqual(['/opt/ux/cli.js', 'upload', expect.stringContaining('pages-out'), '--platform', 'web', '--source', 'playwright', '--device', 'Desktop browser 1440x900', '--file'])
    expect(upCall![2].env).toMatchObject({ MUSHI_API_KEY: 'mushi_worker', MUSHI_PROJECT_ID: 'p1', MUSHI_API_ENDPOINT: 'https://api.example' })
    expect(upCall![2].input).toBeUndefined()
    expect([capCall![2].cwd, upCall![2].cwd]).toEqual([uxFolder(), uxFolder()])
    expect(lines.join('\n')).not.toMatch(new RegExp(`${PASSWORD}|visitor-1@`))
  })

  it('stops after a sign-in that did not work, and says why, without uploading', async () => {
    const run = vi.fn(async () => proc({ code: 2, stderr: 'Could not sign in: the password field was still there after signing in' }))
    const r = await runWebCaptureClaim(target, { projectId: 'p1', apiKey: 'k', endpoint: 'https://api.example', signal: new AbortController().signal, log: () => {}, run: run as never, env: { MUSHI_UX_BIN: '/opt/ux/cli.js' }, workDir: '/tmp/wc' })
    expect(r).toMatchObject({ result: 'failed', failureKind: 'code' })
    expect(r.detail).toContain('Could not sign in')
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('the parts', () => {
  it('stdin carries only what mushi-ux capture reads', () => {
    expect(Object.keys(JSON.parse(webCaptureStdin(target)))).toEqual(['url', 'viewport', 'pages', 'account'])
  })

  it('drops every Mushi credential from the capture step', () => {
    expect(webCaptureEnv({ PATH: '/bin', MUSHI_API_KEY: 'k', MUSHI_PROJECT_ID: 'p', MUSHI_UX_BIN: '/x' })).toEqual({ PATH: '/bin', MUSHI_UX_BIN: '/x' })
  })

  it('names the browser size as Check my site does', () => {
    expect(webCaptureDevice({ width: 1440, height: 900 })).toBe('Desktop browser 1440x900')
    expect(webCaptureDevice({ width: 412, height: 915 })).toBe('Phone size')
  })

  it("splits the app's problems from this computer's", () => {
    expect(webCaptureOutcome('capture', proc({ code: null, stderr: 'spawn ENOENT' }))).toMatchObject({ result: 'failed', failureKind: 'infra' })
    expect(webCaptureOutcome('capture', proc({ code: 1, stderr: 'browser crashed' }))).toMatchObject({ result: 'failed', failureKind: 'infra' })
    expect(webCaptureOutcome('upload', proc({ code: 1, stderr: 'over budget' }))).toMatchObject({ result: 'failed', failureKind: 'code' })
    expect(webCaptureOutcome('capture', proc({ timedOut: true }))).toMatchObject({ result: 'timeout', failureKind: 'infra' })
    expect(webCaptureOutcome('capture', null, { aborted: true })).toMatchObject({ result: 'stopped' })
  })
})
