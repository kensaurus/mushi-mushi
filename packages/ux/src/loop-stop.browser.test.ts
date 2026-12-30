// SPDX-License-Identifier: MIT
/**
 * A stop (Ctrl+C, or Stop in the studio) at the three moments that wait longest: a page that never
 * loads, the second look at an edit, and the final review. Each ends the run at once, and an edit
 * nobody reviewed is not kept. Runs with MUSHI_UX_BROWSER_TESTS=1.
 */
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAdapter } from './agents.js'
import type * as Checker from './checker.js'
import type * as Judge from './judge.js'
import { startLoop, type LoopEvent } from './loop.js'

const asked = vi.hoisted(() => ({ stop: () => {}, reviews: 0 }))
vi.mock('./checker.js', async (real) => ({
  ...(await real<typeof Checker>()),
  checkStep: async () => {
    asked.stop()
    return { verdict: 'unsure', model: 'm', summary: '', error: 'Claude Code did not run.' }
  },
}))
vi.mock('./judge.js', async (real) => ({
  ...(await real<typeof Judge>()),
  judgeSurface: async () => {
    asked.reviews++
    asked.stop()
    return null
  },
}))

const SERVER = `
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
let seen = 0
createServer((req, res) => {
  const path = (req.url || '/').split('?')[0]
  if (path === '/hangs' || (path === '/hangs-later' && seen++)) return
  try {
    const body = readFileSync(path === '/style.css' ? 'site/style.css' : 'site/index.html', 'utf8')
    res.writeHead(200, { 'content-type': path === '/style.css' ? 'text/css' : 'text/html' })
    res.end(body)
  } catch { res.writeHead(404).end() }
}).listen(Number(process.env.PORT))
`
const repo = mkdtempSync(join(tmpdir(), 'mushi-ux-stop-'))
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
mkdirSync(join(repo, 'site'))
writeFileSync(join(repo, 'server.mjs'), SERVER)
writeFileSync(join(repo, 'site', 'style.css'), '.muted { color: #c8c8c8 }\n')
writeFileSync(join(repo, 'site', 'index.html'), '<!doctype html><html lang="en"><head><title>Bakery</title><link rel="stylesheet" href="/style.css"></head><body><main><h1>Bakery</h1><p class="muted">Fresh bread on the corner of the street, every day.</p></main></body></html>')
git('init', '-q', '-b', 'main')
git('add', '-A')
git('commit', '-q', '-m', 'init')
afterAll(() => rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

const agentAdapter: AgentAdapter = {
  name: 'claude-code',
  verified: true,
  async run({ cwd }) {
    const file = join(cwd, 'site', 'index.html')
    writeFileSync(file, readFileSync(file, 'utf8').replace(' class="muted"', ''))
    return { exitCode: 0, timedOut: false, durationMs: 1, tail: '', stdout: '' }
  },
}
const start = (more: object) => {
  const abort = new AbortController()
  let at = 0
  asked.stop = () => {
    at = Date.now()
    abort.abort()
  }
  const events = new EventEmitter()
  const run = startLoop({ repoRoot: repo, devCommand: 'node server.mjs', installCommand: null, agent: 'claude-code', iterations: 1, agentAdapter, signal: abort.signal, events, ...more })
  return { ...run, events, took: () => Date.now() - at, state: () => JSON.parse(readFileSync(join(run.dir, 'state.json'), 'utf8')) }
}
beforeEach(() => {
  asked.reviews = 0
})

describe.runIf(process.env.MUSHI_UX_BROWSER_TESTS === '1')('a stop', () => {
  it.each([
    ['the first load', '/hangs', 'Mapping'],
    ['the browser', '/hangs-later', 'found page'],
  ])('ends %s of a page that never loads', { timeout: 120_000 }, async (_name, path, line) => {
    const run = start({ startPaths: ['/', path] })
    run.events.on('event', (e: LoopEvent) => e.type === 'log' && e.message.startsWith(line) && setTimeout(asked.stop, 4000))
    await expect(run.done).rejects.toThrow()
    expect(run.took()).toBeLessThan(8000)
    expect(run.state().stopped).toBe(true)
  })

  it('takes back an edit whose second look it interrupted', { timeout: 120_000 }, async () => {
    const run = start({ checker: { model: 'm', transport: 'claude-code' } })
    await expect(run.done).rejects.toThrow('Stopped.')
    const s = run.state()
    expect(s.surfaces[0].status).not.toBe('accepted')
    expect(git('log', '--oneline', `main..${s.branch}`).trim()).toBe('')
  })

  it('asks for no further review and does not call the run finished', { timeout: 120_000 }, async () => {
    const run = start({ judgeModel: 'm' })
    await expect(run.done).rejects.toThrow('Stopped.')
    expect(asked.reviews).toBe(1)
    expect(run.state()).toMatchObject({ stopped: true, phase: 'failed' })
  })
})
