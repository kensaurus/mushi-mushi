/**
 * A fix's branch capture on the worker (ADR 0112): its merge-base and its
 * head are installed, served and captured inside the sandbox; only the
 * upload, here, gets the Mushi key; the account goes on stdin; a failure
 * names the step and the side.
 */

import { uxFolder } from '../commands/ux.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { branchOutcome, copyCapturedPages, installCommand, runBranchCaptureClaim, sidePageKey, sideRequest, sideScript, BRANCH_SERVE_PORT } from './branch-capture.js'
import { parseCaptureTarget, type BranchCaptureTarget } from './capture-protocol.js'
import type { Sandbox } from './sandbox.js'
import { runProc } from '../commands/work.js'

const HEAD = 'a'.repeat(40)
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
/** The git command, without the options host git always gets (`-c key=value`: no hooks, no fsmonitor). */
const plain = (args: readonly string[]): readonly string[] => (args[0] === '-c' ? plain(args.slice(2)) : args)
const proc = (code: number | null, stdout = '', stderr = '') => ({ code, stdout, stderr, timedOut: false })

describe('the pure parts', () => {
  it('keys each side, installs from the lockfile, and asks the capture for the real paths', () => {
    expect(sidePageKey('base', '/')).toBe('/__base__')
    expect(sidePageKey('head', '/settings')).toBe('/__head__/settings')
    expect(installCommand(['pnpm-lock.yaml', 'package.json'])).toBe('corepack pnpm install --frozen-lockfile')
    expect(installCommand(['package-lock.json'])).toBe('npm ci --no-audit --no-fund')
    expect(installCommand(['package.json'])).toBe('npm install --no-audit --no-fund')
    const req = JSON.parse(sideRequest({ ...target, account: { email: 't@x.dev', password: 'pw', name: 'T' } }, 'head', BRANCH_SERVE_PORT, 'ab'.repeat(32), 'c'.repeat(40)))
    expect(req.url).toBe(`http://127.0.0.1:${BRANCH_SERVE_PORT}/`)
    expect(req.pages).toEqual([
      { key: '/__head__', path: '/', label: 'After: Start page' },
      { key: '/__head__/settings', path: '/settings', label: 'After: /settings' },
    ])
    expect(req.account.email).toBe('t@x.dev')
    expect(req.linkKey).toBe('ab'.repeat(32))
    expect(req).toMatchObject({ loads: 2, commit: 'c'.repeat(40) })
    expect(req.minutes).toBeLessThan(20)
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
  /** A repo whose `fix` branch is one commit ahead of main, and a HOME of its own for the worker's copy of it. */
  let root = ''
  const home = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] }
  const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim()
  function repo(): { clone: string; base: string; head: string } {
    root = mkdtempSync(join(tmpdir(), 'mushi-branch-claim-'))
    process.env['HOME'] = process.env['USERPROFILE'] = root
    const clone = join(root, 'clone')
    sh(root, 'init', '-q', '--bare', '-b', 'main', join(root, 'origin.git'))
    sh(root, 'clone', '-q', join(root, 'origin.git'), clone)
    const commit = (text: string, branch: string) => {
      writeFileSync(join(clone, 'package-lock.json'), text)
      sh(clone, 'add', '-A')
      sh(clone, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', branch)
      sh(clone, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`)
      return sh(clone, 'rev-parse', 'HEAD')
    }
    return { clone, base: commit('{}', 'main'), head: commit('{ }', 'fix') }
  }
  afterEach(() => {
    for (const [k, v] of Object.entries(home)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    rmSync(root, { recursive: true, force: true })
  })

  it('captures the merge-base and the head in the sandbox, then uploads here with the key and a second look', async () => {
    const r = repo()
    const calls: Array<{ where: 'host' | 'box'; cmd: string; args: readonly string[]; given: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv; input?: string }> = []
    const run = async (cmd: string, given: readonly string[], o: Parameters<typeof runProc>[2] = {}) => {
      calls.push({ where: 'host', cmd, args: plain(given), given, cwd: o.cwd, env: o.env, input: o.input })
      return cmd === 'git' ? runProc(cmd, given, o) : proc(0, 'Run 20261204-120000-abcd: 4 screenshot(s)\n')
    }
    const lockfiles: string[] = []
    const box = vi.fn(() => async (cmd: string, args: readonly string[], o: { input?: string; env?: NodeJS.ProcessEnv; cwd?: string } = {}) => {
      calls.push({ where: 'box', cmd, args, given: args, input: o.input, env: o.env })
      if (args[1]!.startsWith('npm')) lockfiles.push(readFileSync(join(o.cwd!, 'package-lock.json'), 'utf8'))
      return proc(0)
    })
    const sandbox = { state: 'bwrap', repo: box, screens: box } as unknown as Sandbox
    const out = await runBranchCaptureClaim({ ...target, headSha: r.head }, {
      projectId: 'p1', repoDir: r.clone, apiKey: 'mk_worker', endpoint: 'https://api.test', signal: new AbortController().signal, log: () => {}, sandbox, run: run as never,
      env: { PATH: '/usr/bin', MUSHI_UX_BIN: '/opt/ux/cli.js' }, browsersDir: null,
    })
    expect(out).toMatchObject({ result: 'ran', detail: 'Run 20261204-120000-abcd: 4 screenshot(s)' })
    // The base first, then the fix.
    expect(lockfiles).toEqual(['{}', '{ }'])
    const boxed = calls.filter((c) => c.where === 'box')
    expect(boxed.map((c) => c.args[1]!.split('\n')[0])).toEqual(['npm ci --no-audit --no-fund', 'set -u', 'npm ci --no-audit --no-fund', 'set -u'])
    // The sandbox never gets a Mushi key; the capture's request (base, then head) goes on stdin.
    expect(JSON.stringify(boxed.map((c) => c.env ?? {}))).not.toContain('mk_worker')
    expect(boxed.filter((c) => c.input).map((c) => JSON.parse(c.input!).pages[0].key)).toEqual(['/__base__', '/__head__'])
    // Both sides share one random key, so their links compare. It goes on stdin only and is not sent on.
    const keys = boxed.filter((c) => c.input).map((c) => JSON.parse(c.input!).linkKey as string)
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(keys[1]).toBe(keys[0])
    expect(JSON.stringify(calls.map((c) => [c.args, c.env]))).not.toContain(keys[0])
    const upload = calls.find((c) => c.args.includes('upload'))!
    expect(upload.where).toBe('host')
    expect(upload.args).toEqual(expect.arrayContaining(['--confirm-changed', '--commit', r.head, '--platform', 'web']))
    expect(upload.env?.MUSHI_API_KEY).toBe('mk_worker')
    expect(upload.cwd).toBe(uxFolder())
    // Host git: the repo's hooks off, only a fetch may ask for a credential, and never started in a checkout an app ran in
    // (the checkout itself is made before anything runs there). Reading the machine's settings is the one plain call.
    const git = calls.filter((c) => c.where === 'host' && c.cmd === 'git' && c.args.join(' ') !== 'config --null --list')
    expect(git.filter((c) => !c.given[1]!.startsWith('core.hooksPath='))).toEqual([])
    expect(git.filter((c) => c.args[0] !== 'fetch' && c.env?.GIT_CONFIG_KEY_0 !== 'credential.helper')).toEqual([])
    expect(git.filter((c) => c.cwd?.includes(`branch-${target.runId}`)).map((c) => c.args[4])).toEqual(['read-tree', 'read-tree'])
    // Both checkouts and their git folders are gone afterwards.
    expect(existsSync(join(root, '.cache', 'mushi', 'work', `branch-${target.runId}`))).toBe(false)
  }, 30_000)

  it('stops at an app that never answers, names the side, and uploads nothing', async () => {
    const r = repo()
    const other: string[] = []
    const run = async (cmd: string, args: readonly string[], o: Parameters<typeof runProc>[2] = {}) => (cmd === 'git' ? runProc(cmd, args, o) : (other.push(args[1]!), proc(0)))
    const box = () => async (_c: string, args: readonly string[]) => (args[1]!.startsWith('set -u') ? proc(3, 'The app did not answer on port 43117 within 3 minutes.') : proc(0))
    const out = await runBranchCaptureClaim({ ...target, headSha: r.head }, {
      projectId: 'p1', repoDir: r.clone, apiKey: 'k', endpoint: 'e', signal: new AbortController().signal, log: () => {},
      sandbox: { state: 'bwrap', repo: box, screens: box } as unknown as Sandbox, run: run as never, env: { MUSHI_UX_BIN: '/opt/ux/cli.js' }, browsersDir: null,
    })
    expect(out.result).toBe('failed')
    expect(out.detail).toContain('(the base)')
    expect(other).toEqual(['install-browser'])
  }, 30_000)

  it('installs the browser on this computer before the sandbox, and a failed install starts nothing', async () => {
    const r = repo()
    const order: string[] = []
    const run = async (cmd: string, args: readonly string[], o: Parameters<typeof runProc>[2] = {}) => {
      if (cmd === 'git') return runProc(cmd, args, o)
      order.push(args[1]!)
      return { ...proc(1), stderr: 'The browser this Playwright needs could not be installed: ENOSPC: no space left on device. Install it by hand' }
    }
    const box = () => async () => (order.push('box'), proc(0))
    const out = await runBranchCaptureClaim({ ...target, headSha: r.head }, {
      projectId: 'p1', repoDir: r.clone, apiKey: 'k', endpoint: 'e', signal: new AbortController().signal, log: () => {},
      sandbox: { state: 'bwrap', repo: box, screens: box } as unknown as Sandbox, run: run as never, env: { MUSHI_UX_BIN: '/opt/ux/cli.js' }, browsersDir: null,
    })
    expect(order).toEqual(['install-browser'])
    expect(out).toMatchObject({ result: 'failed', failureKind: 'infra', detail: expect.stringContaining('ENOSPC') })
  }, 30_000)
})

// The branch is code an agent wrote. Marker files in a temp folder show what ran and what was read.
describe.skipIf(process.platform === 'win32')('what a fix branch can do to this computer', () => {
  function setup(commit: (dir: string, sh: (cwd: string, ...a: string[]) => string, root: string) => void) {
    const root = mkdtempSync(join(tmpdir(), 'mushi-branch-real-'))
    const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim()
    const origin = join(root, 'origin.git')
    sh(root, 'init', '-q', '--bare', '-b', 'main', origin)
    sh(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
    const clone = join(root, 'clone')
    sh(root, 'clone', '-q', origin, clone)
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    writeFileSync(join(clone, 'package.json'), '{}')
    sh(clone, 'add', '-A')
    sh(clone, 'commit', '-q', '-m', 'first')
    sh(clone, 'push', '-q', 'origin', 'HEAD:main')
    sh(clone, 'checkout', '-q', '-b', 'fix')
    commit(clone, sh, root)
    sh(clone, 'add', '-A')
    sh(clone, 'commit', '-q', '-m', 'the fix')
    sh(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/fix')
    const head = sh(clone, 'rev-parse', 'HEAD')
    sh(clone, 'checkout', '-q', 'main')
    return { root, clone, head, sh }
  }
  /** Runs the claim with real git; `side` plays the app's own code and the capture, with the worktree as its folder. */
  async function claim(s: { clone: string; head: string; root: string }, side: (wt: string) => void) {
    const uploads: string[] = []
    const run = async (cmd: string, args: readonly string[], o: Parameters<typeof runProc>[2] = {}) => {
      if (cmd === 'git') return runProc(cmd, args, o)
      if (args[1] === 'install-browser') return proc(0)
      // What the upload would send.
      const pages = join(args[args.indexOf('upload') + 1] as string, 'pages')
      for (const p of readdirSync(pages).sort()) for (const f of readdirSync(join(pages, p)).sort()) uploads.push(`${p}/${f}: ${readFileSync(join(pages, p, f), 'utf8')}`)
      return proc(0, 'Run 20261204-120000-abcd: 2 screenshot(s)')
    }
    const box = () => async (_cmd: string, args: readonly string[], o: { cwd?: string } = {}) => {
      if (args[1]!.startsWith('set -u')) side(o.cwd!)
      return proc(0)
    }
    const saved = process.env['HOME']
    process.env['HOME'] = s.root
    try {
      const out = await runBranchCaptureClaim({ ...target, headSha: s.head }, {
        projectId: 'p1', repoDir: s.clone, apiKey: 'k', endpoint: 'e', signal: new AbortController().signal, log: () => {},
        sandbox: { state: 'bwrap', repo: box, screens: box } as unknown as Sandbox, run: run as never, env: { MUSHI_UX_BIN: '/opt/ux/cli.js' }, browsersDir: null,
      })
      return { out, uploads }
    } finally {
      process.env['HOME'] = saved
    }
  }
  const page = (wt: string, name: string, files: Record<string, string>) => {
    for (const [f, v] of Object.entries(files)) {
      const path = join(wt, '.mushi-branch-capture', 'out', 'pages', name, f)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, v)
    }
  }
  const sideName = (wt: string) => (wt.endsWith('base') ? 'base' : 'head')

  it("checks the branch out without running the repo's hooks, and sends both sides' pages", async () => {
    // A hook manager's hook in the clone runs a script of the checkout it is in; the branch brings that script.
    const s = setup((dir, _sh, root) => {
      writeFileSync(join(dir, 'after-checkout.sh'), `echo ran >> '${join(root, 'hook-ran')}'\n`)
      writeFileSync(join(dir, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\n[ ! -f after-checkout.sh ] || sh ./after-checkout.sh\n', { mode: 0o755 })
    })
    const marker = join(s.root, 'hook-ran')
    try {
      // The fixture's hook works: a plain checkout of the branch runs its script.
      s.sh(s.clone, 'checkout', '-q', 'fix')
      expect(existsSync(marker)).toBe(true)
      s.sh(s.clone, 'checkout', '-q', 'main')
      rmSync(marker)
      const { out, uploads } = await claim(s, (wt) => page(wt, `${sideName(wt)}-home`, { 'settled.png': 'png', 'facts.json': '{}', 'notes.md': 'left out' }))
      expect(out).toMatchObject({ result: 'ran' })
      expect(existsSync(marker)).toBe(false)
      expect(uploads).toEqual(['base-home/facts.json: {}', 'base-home/settled.png: png', 'head-home/facts.json: {}', 'head-home/settled.png: png'])
    } finally {
      rmSync(s.root, { recursive: true, force: true })
    }
  }, 60_000)

  it.each([
    ['a file', (wt: string, outside: string) => symlinkSync(join(outside, 'marker.txt'), join(wt, '.mushi-branch-capture/out/pages/home/not-checked.txt'))],
    ['a page folder', (wt: string, outside: string) => symlinkSync(outside, join(wt, '.mushi-branch-capture/out/pages/linked'))],
    ['the pages folder', (wt: string, outside: string) => {
      rmSync(join(wt, '.mushi-branch-capture/out/pages'), { recursive: true })
      symlinkSync(outside, join(wt, '.mushi-branch-capture/out/pages'))
    }],
    ['the whole output folder', (wt: string, outside: string) => {
      rmSync(join(wt, '.mushi-branch-capture'), { recursive: true })
      symlinkSync(outside, join(wt, '.mushi-branch-capture'))
    }],
  ] as const)('sends nothing when %s is a link', async (_what, link) => {
    const s = setup((dir) => writeFileSync(join(dir, 'b.txt'), 'b'))
    const outside = join(s.root, 'outside')
    mkdirSync(join(outside, 'out', 'pages', 'x'), { recursive: true })
    writeFileSync(join(outside, 'marker.txt'), 'marker')
    try {
      const { out, uploads } = await claim(s, (wt) => {
        page(wt, 'home', { 'settled.png': 'png' })
        link(wt, outside)
      })
      expect(out).toMatchObject({ result: 'failed', detail: expect.stringMatching(/which a capture never makes, so nothing was sent/) })
      expect(uploads).toEqual([])
    } finally {
      rmSync(s.root, { recursive: true, force: true })
    }
  }, 60_000)

  it('makes its output folder fresh when the branch holds a link at that name', async () => {
    const s = setup((dir, _sh, root) => symlinkSync(join(root, 'outside'), join(dir, '.mushi-branch-capture')))
    const outside = join(s.root, 'outside')
    mkdirSync(outside)
    try {
      const { out } = await claim(s, (wt) => page(wt, `${sideName(wt)}-home`, { 'settled.png': 'png' }))
      expect(out).toMatchObject({ result: 'ran' })
      expect(readdirSync(outside)).toEqual([])
    } finally {
      rmSync(s.root, { recursive: true, force: true })
    }
  }, 60_000)

  it('takes no picture over the size the uploader takes, and nothing from a side with no pages', () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-branch-copy-'))
    try {
      copyCapturedPages(root, join(root, 'to'))
      expect(existsSync(join(root, 'to'))).toBe(false)
      page(root, 'home', { 'settled.png': 'x'.repeat(8 * 1024 * 1024 + 1) })
      expect(() => copyCapturedPages(root, join(root, 'to'))).toThrow(/not a plain file of at most 8192 KB/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
