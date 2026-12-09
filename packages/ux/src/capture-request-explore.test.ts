// SPDX-License-Identifier: MIT
/**
 * The explore fields of a capture request (ADR 0137): checked before a
 * browser opens, refused when the mode is unknown, never read as pages.
 */
import { describe, expect, it } from 'vitest'
import { parseCaptureRequest } from './capture-request.js'
import { EXPLORE_DEFAULTS } from './explore-plan.js'

const base = { url: 'https://app.example.com/glot-it/', viewport: { width: 1440, height: 900 }, pages: [{ key: '/', path: '/', label: 'Start page' }], account: null }
const ABS = process.platform === 'win32' ? 'C:\\work\\glot' : '/work/glot'

describe('parseCaptureRequest explore', () => {
  it('reads a plain request as pages, with no explore fields', () => {
    const r = parseCaptureRequest(base)
    expect(r.mode).toBe('pages')
    expect([r.sourceDir, r.persona, r.visitorRoutes, r.allowRead, r.dontClick]).toEqual([null, null, [], [], []])
  })

  it('reads an explore request: budget defaults, persona, lists and the clone', () => {
    const r = parseCaptureRequest({
      ...base,
      mode: 'explore',
      sourceDir: ABS,
      visitorRoutes: ['/me', '/words', '/me', 'no-slash', '//evil'],
      persona: { id: '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f', label: 'Alice (owner)', locale: 'ja-JP' },
      allowRead: ['POST /rest/v1/rpc/get_stats'],
      dontClick: ['[data-danger]', '[data-danger]', '#delete'],
    })
    expect(r.mode).toBe('explore')
    expect(r.budget).toEqual(EXPLORE_DEFAULTS)
    expect(r.sourceDir).toBe(ABS)
    expect(r.visitorRoutes).toEqual(['/me', '/words'])
    expect(r.persona).toEqual({ id: '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f', label: 'Alice (owner)', locale: 'ja-JP' })
    expect(r.allowRead).toEqual(['POST /rest/v1/rpc/get_stats'])
    expect(r.dontClick).toEqual(['[data-danger]', '#delete'])
  })

  it('refuses an unknown mode instead of taking pages under it', () => {
    expect(() => parseCaptureRequest({ ...base, mode: 'crawl' })).toThrow(/mode must be pages or explore/)
  })

  it('keeps the budget inside its limits', () => {
    expect(parseCaptureRequest({ ...base, mode: 'explore', budget: { maxStates: 200, maxDepth: 4, minutes: 18 } }).budget).toEqual({ maxStates: 200, maxDepth: 4, minutes: 18 })
    expect(() => parseCaptureRequest({ ...base, mode: 'explore', budget: { maxStates: 201 } })).toThrow(/maxStates/)
    expect(() => parseCaptureRequest({ ...base, mode: 'explore', budget: { minutes: 19 } })).toThrow(/minutes/)
    expect(() => parseCaptureRequest({ ...base, mode: 'explore', budget: { maxDepth: 0 } })).toThrow(/maxDepth/)
  })

  it('refuses a relative clone path, a write rule, and a persona with no label', () => {
    expect(() => parseCaptureRequest({ ...base, mode: 'explore', sourceDir: 'glot' })).toThrow(/absolute/)
    expect(() => parseCaptureRequest({ ...base, mode: 'explore', allowRead: ['POST /api/items'] })).toThrow(/allowRead rule 1/)
    expect(() => parseCaptureRequest({ ...base, mode: 'explore', persona: { id: null } })).toThrow(/label/)
  })

  it('never repeats the account in an error', () => {
    const secret = 'hunter2-very-secret'
    try {
      parseCaptureRequest({ ...base, mode: 'explore', account: { email: 'a@b.co', password: secret }, budget: { maxStates: 999 } })
    } catch (err) {
      expect(String((err as Error).message)).not.toContain(secret)
    }
  })
})
