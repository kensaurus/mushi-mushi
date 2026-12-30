// SPDX-License-Identifier: MIT
/**
 * Runs only with MUSHI_UX_BROWSER_TESTS=1. What goes wrong in a real run, with
 * a scripted agent: a page that deals new letters on every load, an edit that
 * crashes the dev server, one that empties the page, uncommitted work in the
 * person's checkout, and a plan that runs out of usage half way.
 */

import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import type { AgentAdapter } from './agents.js'
import { startLoop, type LoopEvent } from './loop.js'

const SERVER = `import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
writeFileSync('generated.d.ts', '// by the dev server')
const routes = { '/': 'site/index.html', '/about': 'site/about.html', '/contact': 'site/contact.html', '/style.css': 'site/style.css' }
createServer((req, res) => {
  const file = routes[(req.url || '/').split('?')[0]]
  if (!file) { res.writeHead(404); return res.end('not found') }
  const body = readFileSync(file, 'utf8')
  if (body.includes('CRASH')) { console.error('Error: unexpected token CRASH'); process.exit(1) }
  res.writeHead(200, { 'content-type': file.endsWith('.css') ? 'text/css' : 'text/html' })
  res.end(body)
}).listen(Number(process.env.PORT), '127.0.0.1')
`
const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/style.css"></head>
<body><nav><a href="/">Home</a> <a href="/about">About</a> <a href="/contact">Contact</a></nav><main><h1>${title}</h1>${body}</main></body></html>
`
const LETTERS = `<p>Tap the letter you hear, then the next one.</p><div class="board"></div><script>
for (let i = 0; i < 6; i++) { const b = document.createElement('button'); b.textContent = String.fromCharCode(65 + Math.floor(Math.random() * 26)); document.querySelector('.board').append(b) }
</script>`

const repo = mkdtempSync(join(tmpdir(), 'mushi-ux-mishaps-'))
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
mkdirSync(join(repo, 'site'))
writeFileSync(join(repo, 'server.mjs'), SERVER)
writeFileSync(join(repo, 'site', 'style.css'), 'body { font-family: sans-serif; margin: 24px; } .muted { color: #c8c8c8 } .board button { width: 90px; height: 90px; font-size: 48px }\n')
writeFileSync(join(repo, 'site', 'index.html'), page('Home', LETTERS))
writeFileSync(join(repo, 'site', 'about.html'), page('About', '<p class="muted">About this small bakery on the corner of the street.</p>'))
writeFileSync(join(repo, 'site', 'contact.html'), page('Contact', '<h2>Visit</h2><ul><li>Call us or drop in.</li></ul><p class="muted">Any weekday before noon.</p>'))
git('init', '-q', '-b', 'main')
git('add', '-A')
git('commit', '-q', '-m', 'init')
writeFileSync(join(repo, 'site', 'contact.html'), 'work in progress')

afterAll(() => rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

const ok = { exitCode: 0, timedOut: false, durationMs: 1, tail: '', stdout: '' }
const prompts: string[] = []
const scripted = (outOfUsage: boolean): AgentAdapter => ({
  name: 'claude-code',
  verified: true,
  async run({ cwd }) {
    const prompt = readFileSync(join(cwd, '.mushi-ux', 'PROMPT.md'), 'utf8')
    prompts.push(prompt)
    const edit = (name: string, change: (s: string) => string) => writeFileSync(join(cwd, 'site', name), change(readFileSync(join(cwd, 'site', name), 'utf8')))
    if (prompt.startsWith('# UX pass — About')) {
      const n = Number(prompt.match(/Attempt (\d)/)![1])
      if (n === 1) edit('about.html', (s) => s.replace('<main>', '<main>CRASH'))
      if (n === 2) edit('about.html', (s) => s.replace(/<body>[\s\S]*<\/body>/, '<body><h1>About</h1></body>'))
      if (n === 3) edit('about.html', (s) => s.replace(' class="muted"', ''))
    }
    if (prompt.startsWith('# UX pass — Contact')) {
      if (outOfUsage) return { ...ok, exitCode: 1, stdout: '{"type":"result","is_error":true,"result":"You\'ve hit your session limit"}' }
      edit('contact.html', (s) => s.replace(' class="muted"', ''))
    }
    return ok
  },
})

it('gets through a crash, a blank page and a random one, and carries on when the plan has usage again', { timeout: 240_000 }, async () => {
  const lines: string[] = []
  const events = new EventEmitter()
  events.on('event', (e: LoopEvent) => e.type === 'log' && lines.push(e.message))
  const common = { repoRoot: repo, devCommand: 'node server.mjs', installCommand: null, agent: 'claude-code' as const, iterations: 3, events }
  const first = startLoop({ ...common, agentAdapter: scripted(true) })
  await expect(first.done).rejects.toThrow(/stopped on "Contact"\. It said: “You've hit your session limit”[\s\S]*no usage left[\s\S]*Resume/)
  expect(lines.join('\n')).toContain('Not part of this run: 1 file(s) you changed but did not commit (site/contact.html)')

  const state = await startLoop({ ...common, resumeRunId: first.runId, agentAdapter: scripted(false) }).done
  const by = (l: string) => state.surfaces.find((s) => s.surface.label === l)!

  const about = by('About')
  expect(about.iterations.map((i) => i.outcome)).toEqual(['capture_failed', 'rejected', 'accepted'])
  expect(about.iterations[0]!.reason).toContain('unexpected token CRASH')
  expect(prompts.find((p) => p.startsWith('# UX pass — About') && p.includes('Attempt 2.'))).toContain('Your edit broke the page')
  expect(about.iterations[1]!.reason).toContain('most of the page is gone')

  // The letters moved between every load; no edit touched them.
  expect(by('Home').restless?.desktop?.length).toBeGreaterThan(0)
  expect(by('Home').status).toBe('skipped')
  expect(by('Contact').status).toBe('accepted')

  // Only the agent's files are in the commits, never what the dev server wrote.
  const files = git('log', '--name-only', '--format=', `main..${state.branch}`).trim().split(/\s+/)
  expect(files.sort()).toEqual(['site/about.html', 'site/contact.html'])
  expect(readFileSync(join(repo, 'site', 'contact.html'), 'utf8')).toBe('work in progress')
})
