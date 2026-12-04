/**
 * A fix's branch capture on the worker (ADR 0112): its merge-base and its
 * head are installed, served and captured inside the sandbox; only the
 * upload, here, gets the Mushi key; the account goes on stdin; a failure
 * names the step and the side.
 */

import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { branchOutcome, installCommand, runBranchCaptureClaim, sidePageKey, sideRequest, sideScript, BRANCH_SERVE_PORT } from './branch-capture.js'
import { parseCaptureTarget, type BranchCaptureTarget } from './capture-protocol.js'
import type { Sandbox } from './sandbox.js'

const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const target: BranchCaptureTarget = {
  runId: '20261204-120000-abcd',
  platform: 'branch',
  repo: 'acme/app',
  headSha: HEAD,
  baseRef: 'main',
  pages: [{ key: '/', path: '/', label: 'Start page' }, { key: '/settings', path: '/settings', label: '/settings' }],
  viewport: { width: 1280, height: 800 },
  serveCommand: 'npm run dev -- --port {port}',
  account: null,
}
const proc = (code: number | null, stdout = '', stderr = '') => ({ code, stdout, stderr, timedOut: false })

describe('the pure parts', () => {
  it('keys each side, installs from the lockfile, and asks the capture for the real paths', () => {
    expect(sidePageKey('base', '/')).toBe('/__base__')
    expect(sidePageKey('head', '/settings')).toBe('/__head__/settings')
    expect(installCommand(['pnpm-lock.yaml', 'package.json'])).toBe('corepack pnpm install --frozen-lockfile')
    expect(installCommand(['package-lock.json'])).toBe('npm ci --no-audit --no-fund')
    expect(installCommand(['package.json'])).toBe('npm install --no-audit --no-fund')
    const req = JSON.parse(sideRequest({ ...target, account: { email: 't@x.dev', password: 'pw', name: 'T' } }, 'head', BRANCH_SERVE_PORT))
    expect(req.url).toBe(`http://127.0.0.1:${BRANCH_SERVE_PORT}/`)
    expect(req.pages).toEqual([
      { key: '/__head__', path: '/', label: 'After: Start page' },
      { key: '/__head__/settings', path: '/settings', label: 'After: /settings' },
    ])
    expect(req.account.email).toBe('t@x.dev')
  })

  it('serves with the port filled in and stdin closed, waits for it, captures, and always stops the app', () => {
    const s = sideScript({ serveCommand: 'npm run dev -- --port {port}', port: 43117, captureArgv: ['/usr/bin/node', "/x/it's/cli.js", 'capture', '--request-stdin'] })
    expect(s).toContain('( npm run dev -- --port 43117 ) </dev/null >')
    expect(s).toContain("trap 'kill $SERVER")
    expect(s).toContain("http://127.0.0.1:43117/")
    expect(s).toContain(`'/usr/bin/node' '/x/it'\\''s/cli.js' 'capture' '--request-stdin'`)
    expect(s.indexOf('node -e')).toBeLessThan(s.indexOf("'capture'"))
  })

  it('names the step and the side when one fails', () => {
    expect(branchOutcome('serve', proc(3, 'The app did not answer'), { side: 'base' }).detail).toContain('did not start with its serve command (the base)')
    expect(branchOutcome('install', proc(1, '', 'ERR_PNPM'), { side: 'head' })).toMatchObject({ result: 'failed', failureKind: 'code' })
    expect(branchOutcome('git', proc(128, '', 'not found')).failureKind).toBe('infra')
    expect(branchOutcome('upload', null, { aborted: true }).result).toBe('stopped')
  })
})

describe('the claim target', () => {
  it('reads a branch claim and refuses a bad commit, repo, base or serve command', () => {
    const raw = { ...target, account: null }
    expect(parseCaptureTarget(raw)).toMatchObject({ ok: true, value: { platform: 'branch', headSha: HEAD, serveCommand: 'npm run dev -- --port {port}' } })
    expect(parseCaptureTarget({ ...raw, headSha: 'main' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...raw, repo: 'acme/app;rm' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...raw, baseRef: '--upload-pack=x' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...raw, baseRef: 'a/../b' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...raw, serveCommand: 'npm run dev\nrm -rf /' }).ok).toBe(false)
    expect(parseCaptureTarget({ ...raw, pages: Array.from({ length: 9 }, (_, i) => ({ key: `/p${i}`, path: `/p${i}`, label: 'p' })) }).ok).toBe(false)
  })
})

describe('runBranchCaptureClaim', () => {
  it('captures the merge-base and the head in the sandbox, then uploads here with the key and a second look', async () => {
    const calls: Array<{ where: 'host' | 'box'; cmd: string; args: readonly string[]; env?: NodeJS.ProcessEnv; input?: string }> = []
    const run = vi.fn(async (cmd: string, args: readonly string[], o: { env?: NodeJS.ProcessEnv; input?: string; cwd?: string } = {}) => {
      calls.push({ where: 'host', cmd, args, env: o.env, input: o.input })
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'FETCH_HEAD') return proc(0, 'c'.repeat(40) + '\n')
      if (cmd === 'git' && args[0] === 'merge-base') return proc(0, BASE + '\n')
      if (cmd === 'git' && args[0] === 'worktree' && args[1] === 'add') {
        mkdirSync(args[4] as string, { recursive: true })
        writeFileSync(join(args[4] as string, 'package-lock.json'), '{}')
        return proc(0)
      }
      if (cmd === 'git' && args[0] === 'rev-parse') return proc(0, '.git\n')
      if (cmd === 'git' && args[0] === 'symbolic-ref') return proc(1)
      if (args.includes('upload')) return proc(0, 'Run 20261204-120000-abcd: 4 screenshot(s)\n')
      return proc(0)
    })
    const box = vi.fn(() => async (cmd: string, args: readonly string[], o: { input?: string; env?: NodeJS.ProcessEnv } = {}) => {
      calls.push({ where: 'box', cmd, args, input: o.input, env: o.env })
      return proc(0)
    })
    const sandbox = { state: 'bwrap', repo: box, screens: box } as unknown as Sandbox
    const out = await runBranchCaptureClaim(target, {
      projectId: 'p1', repoDir: '/tmp', apiKey: 'mk_worker', endpoint: 'https://api.test', signal: new AbortController().signal, log: () => {}, sandbox, run: run as never,
      env: { PATH: '/usr/bin', MUSHI_UX_BIN: '/opt/ux/cli.js' }, browsersDir: null,
    })
    expect(out).toMatchObject({ result: 'ran', detail: 'Run 20261204-120000-abcd: 4 screenshot(s)' })
    const git = calls.filter((c) => c.where === 'host' && c.cmd === 'git').map((c) => c.args.slice(0, 2).join(' '))
    expect(git.slice(0, 4)).toEqual(['fetch --no-tags', 'rev-parse FETCH_HEAD', 'fetch --no-tags', 'merge-base ' + HEAD])
    const adds = calls.filter((c) => c.cmd === 'git' && c.args[0] === 'worktree' && c.args[1] === 'add').map((c) => c.args[5])
    expect(adds).toEqual([BASE, HEAD])
    const boxed = calls.filter((c) => c.where === 'box')
    expect(boxed.map((c) => c.args[1]!.split('\n')[0])).toEqual(['npm ci --no-audit --no-fund', 'set -u', 'npm ci --no-audit --no-fund', 'set -u'])
    // The sandbox never gets a Mushi key; the capture's request (base, then head) goes on stdin.
    expect(JSON.stringify(boxed.map((c) => c.env ?? {}))).not.toContain('mk_worker')
    expect(boxed.filter((c) => c.input).map((c) => JSON.parse(c.input!).pages[0].key)).toEqual(['/__base__', '/__head__'])
    const upload = calls.find((c) => c.args.includes('upload'))!
    expect(upload.where).toBe('host')
    expect(upload.args).toEqual(expect.arrayContaining(['--confirm-changed', '--commit', HEAD, '--platform', 'web']))
    expect(upload.env?.MUSHI_API_KEY).toBe('mk_worker')
    // Both worktrees are removed afterwards.
    expect(calls.filter((c) => c.args[0] === 'worktree' && c.args[1] === 'remove')).toHaveLength(2)
  })

  it('stops at an app that never answers, names the side, and uploads nothing', async () => {
    const run = vi.fn(async (_cmd: string, args: readonly string[]) => {
      if (args[0] === 'rev-parse' && args[1] === 'FETCH_HEAD') return proc(0, 'c'.repeat(40))
      if (args[0] === 'merge-base') return proc(0, BASE)
      if (args[0] === 'worktree' && args[1] === 'add') {
        mkdirSync(args[4] as string, { recursive: true })
        return proc(0)
      }
      if (args[0] === 'rev-parse') return proc(0, '.git')
      return proc(0)
    })
    const box = () => async (_c: string, args: readonly string[]) => (args[1]!.startsWith('set -u') ? proc(3, 'The app did not answer on port 43117 within 3 minutes.') : proc(0))
    const out = await runBranchCaptureClaim(target, {
      projectId: 'p1', repoDir: '/tmp', apiKey: 'k', endpoint: 'e', signal: new AbortController().signal, log: () => {},
      sandbox: { state: 'bwrap', repo: box, screens: box } as unknown as Sandbox, run: run as never, env: { MUSHI_UX_BIN: '/opt/ux/cli.js' }, browsersDir: null,
    })
    expect(out.result).toBe('failed')
    expect(out.detail).toContain('(the base)')
    expect(run.mock.calls.some((c) => (c[1] as string[]).includes('upload'))).toBe(false)
  })
})
