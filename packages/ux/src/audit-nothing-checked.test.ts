// SPDX-License-Identifier: MIT
/** An audit that looked at nothing must not end as "0 findings". */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Surface, Viewport } from './types.js'

const fake = vi.hoisted(() => ({ landedOn: '', found: [] as unknown[], skipped: [] as string[], capture: (_vp: string): unknown => null }))
vi.mock('./capture.js', () => ({
  openSession: async () => ({
    warmUp: async () => undefined,
    context: {
      newPage: async () => ({ goto: async () => null, waitForTimeout: async () => undefined, url: () => fake.landedOn, locator: () => ({ count: async () => 0 }), close: async () => undefined }),
    },
    guard: { blocked: [] },
    close: async () => undefined,
  }),
  captureSurface: async (_s: unknown, _u: string, _x: Surface, vp: Viewport) => fake.capture(vp.name),
}))
vi.mock('./discover.js', () => ({
  discover: async (_s: unknown, o: { onProgress: (m: string) => void }) => {
    fake.skipped.forEach(o.onProgress)
    return fake.found
  },
}))
vi.mock('./image.js', () => ({ contentShare: () => 1, cropTop: (b: Buffer) => b }))

import { findingLines, runAudit, type AuditFinding } from './audit.js'

const URL_ = 'http://localhost:3000/'
const home = { key: 'home', kind: 'page', path: '/', label: 'Home' }
const clean = { png: Buffer.from('x'), probes: { axe: [], consoleErrors: [], cls: 0, overflowX: false, smallTargets: 0 } }
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ux-audit-'))
  Object.assign(fake, { landedOn: URL_, found: [home], skipped: [], capture: () => clean })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('stops with the reason when no page opened', async () => {
  Object.assign(fake, { found: [], skipped: ['skipped /: HTTP 500'] })
  await expect(runAudit({ url: URL_, outDir: dir, reviewModel: 'none' })).rejects.toThrow(`No page could be opened under ${URL_}, so nothing was checked. First: skipped /: HTTP 500.`)
})

it('stops when no picture could be taken', async () => {
  fake.capture = () => {
    throw new Error('Timeout 60000ms exceeded')
  }
  await expect(runAudit({ url: URL_, outDir: dir, reviewModel: 'none' })).rejects.toThrow('No picture could be taken of any page, so nothing was checked. First: / on desktop: Timeout 60000ms exceeded')
})

it('names the views it could not check next to the ones it did', async () => {
  fake.capture = (vp) => {
    if (vp === 'mobile') throw new Error('Timeout 60000ms exceeded')
    return clean
  }
  const r = await runAudit({ url: URL_, outDir: dir, reviewModel: 'none' })
  expect(r.notCaptured).toEqual(['/ on phone: Timeout 60000ms exceeded'])
  expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain('- / on phone: Timeout 60000ms exceeded')
})

it('says how to sign in when the app shows its sign-in page', async () => {
  fake.landedOn = 'http://localhost:3000/login'
  await expect(runAudit({ url: URL_, outDir: dir, reviewModel: 'none' })).rejects.toThrow('mushi-ux login --url http://localhost:3000')
})

it('lists the worst findings first and counts the rest', () => {
  const f = (severity: string, path: string) => ({ severity, path, summary: 'Wrong' }) as AuditFinding
  expect(findingLines([f('low', '/a'), f('high', '/b'), f('medium', '/c')], 2)).toEqual(['  high   /b  Wrong', '  medium /c  Wrong', '  and 1 more in the summary'])
})
