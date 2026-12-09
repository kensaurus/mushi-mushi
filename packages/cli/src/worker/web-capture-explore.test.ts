/**
 * FILE: packages/cli/src/worker/web-capture-explore.test.ts
 * PURPOSE: The 'screens_explore' claim (ADR 0137): a new take, never a new
 *          meaning of 'screens_web'. Its fields are checked here; the request
 *          mushi-ux reads carries the lane's clone so code routes are read on
 *          this computer; a mushi-ux that did not explore is caught before
 *          anything is uploaded.
 */

import { describe, expect, it } from 'vitest'
import { CAPTURE_EXPLORE_TAKE, parseCaptureTarget, parseWebExplore, type WebCaptureTarget } from './capture-protocol.js'
import { exploreNotUnderstood, runWebCaptureClaim, webCaptureStdin } from './web-capture.js'
import type { Proc } from '../commands/work.js'

const web = {
  runId: '20261209-101500-ab12',
  platform: 'web',
  url: 'https://kensaur.us/glot-it/',
  viewport: { width: 1440, height: 900 },
  pages: [{ key: '/', path: '/', label: 'Start page' }],
  account: { email: 'visitor@example.com', password: 'correct-horse-battery', name: 'Alice' },
}
const explore = { budget: { maxStates: 150, maxDepth: 3, minutes: 15 }, visitorRoutes: ['/me', '/words'], persona: { id: '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f', label: 'Alice (owner)', locale: 'ja-JP' }, allowRead: [], dontClick: [] }

describe('the explore claim', () => {
  it('is its own take, and a plain web claim keeps its meaning', () => {
    expect(CAPTURE_EXPLORE_TAKE).toBe('screens_explore')
    const plain = parseCaptureTarget(web)
    expect(plain.ok && (plain.value as WebCaptureTarget).explore).toBeUndefined()
  })

  it('reads mode explore with its budget, persona and routes', () => {
    const r = parseCaptureTarget({ ...web, mode: 'explore', explore })
    expect(r.ok).toBe(true)
    expect(r.ok && (r.value as WebCaptureTarget).explore).toEqual(explore)
  })

  it('refuses a mode it does not know, a budget past its limits, and a write rule', () => {
    expect(parseCaptureTarget({ ...web, mode: 'crawl' })).toEqual({ ok: false, message: 'the web capture claim asks for a mode this worker does not know' })
    expect(parseWebExplore({ ...explore, budget: { maxStates: 500, maxDepth: 3, minutes: 15 } }).ok).toBe(false)
    expect(parseWebExplore({ ...explore, budget: { maxStates: 150, maxDepth: 3, minutes: 30 } }).ok).toBe(false)
    expect(parseWebExplore({ ...explore, allowRead: ['POST /api/delete'] }).ok).toBe(false)
    expect(parseWebExplore({ ...explore, visitorRoutes: ['javascript:alert(1)'] }).ok).toBe(false)
    expect(parseWebExplore({ ...explore, persona: { id: 'x', label: '' } }).ok).toBe(false)
  })

  it('never repeats the account in a refusal', () => {
    const r = parseCaptureTarget({ ...web, mode: 'explore', explore: { ...explore, budget: null } })
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toContain('correct-horse-battery')
  })
})

describe('what mushi-ux reads on stdin', () => {
  it('a plain claim: exactly what it always sent', () => {
    const t = parseCaptureTarget(web)
    expect(JSON.parse(webCaptureStdin((t as { value: WebCaptureTarget }).value, '/repo'))).toEqual({ url: web.url, viewport: web.viewport, pages: web.pages, account: web.account })
  })

  it('an explore claim adds the budget, the persona and this computer\'s clone', () => {
    const t = parseCaptureTarget({ ...web, mode: 'explore', explore })
    const sent = JSON.parse(webCaptureStdin((t as { value: WebCaptureTarget }).value, '/home/k/glot'))
    expect(sent).toMatchObject({ mode: 'explore', budget: explore.budget, sourceDir: '/home/k/glot', visitorRoutes: ['/me', '/words'], persona: explore.persona, allowRead: [], dontClick: [] })
  })

  it('knows when an older mushi-ux took the pages without exploring', () => {
    const t = (parseCaptureTarget({ ...web, mode: 'explore', explore }) as { value: WebCaptureTarget }).value
    expect(exploreNotUnderstood(t, 'Captured 1 of 1 page(s) to /tmp/x')).toBe(true)
    expect(exploreNotUnderstood(t, 'Explored 42 state(s) across 17 route(s); 25 photographed; coverage in coverage.json\nCaptured 25 of 42 page(s) to /tmp/x')).toBe(false)
    expect(exploreNotUnderstood((parseCaptureTarget(web) as { value: WebCaptureTarget }).value, 'Captured 1 of 1 page(s)')).toBe(false)
  })

  it('does not upload when the mushi-ux on this computer did not explore, and never logs the password', async () => {
    const t = (parseCaptureTarget({ ...web, mode: 'explore', explore }) as { value: WebCaptureTarget }).value
    const calls: string[][] = []
    const lines: string[] = []
    const run = (async (_cmd: string, argv: string[]) => {
      calls.push(argv)
      return { code: 0, stdout: 'Captured 1 of 1 page(s) to /tmp/x', stderr: '', timedOut: false } as Proc
    }) as never
    const r = await runWebCaptureClaim(t, { projectId: 'p', apiKey: 'k', endpoint: 'https://e', signal: new AbortController().signal, log: (l) => lines.push(l), run, env: { MUSHI_UX_BIN: '/ux/cli.js' }, workDir: '/tmp/never-made', repoDir: '/home/k/glot' })
    expect(r.result).toBe('failed')
    expect(r.detail).toMatch(/too old to explore/)
    expect(calls).toHaveLength(1)
    expect(lines.join('\n')).not.toContain('correct-horse-battery')
    expect(lines.join('\n')).toContain('as Alice (owner)')
  })
})
