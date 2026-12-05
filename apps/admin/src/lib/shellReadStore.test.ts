/**
 * FILE: apps/admin/src/lib/shellReadStore.test.ts
 * PURPOSE: Shell reads kept across page loads are per user, short-lived, bounded, cleared on
 *          request, and never break apiFetch when storage misbehaves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearShellReads, readShellRead, writeShellRead } from './shellReadStore'

const T0 = Date.parse('2026-12-05T13:00:00Z')
const OK = { ok: true, data: { plan: 'free' } }

describe('shellReadStore', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('answers within the max-age and drops an older answer', () => {
    writeShellRead('user-a', 'GET:project:o1:p1:/v1/admin/billing', OK, T0)
    expect(readShellRead('user-a', 'GET:project:o1:p1:/v1/admin/billing', 30_000, T0 + 29_000)?.value).toEqual(OK)
    expect(readShellRead('user-a', 'GET:project:o1:p1:/v1/admin/billing', 30_000, T0 + 30_000)).toBeUndefined()
    expect(window.localStorage.length).toBe(0)
  })

  it('never answers one user with another user\'s read', () => {
    writeShellRead('user-a', 'GET:none:no-org:no-project:/v1/org', OK, T0)
    expect(readShellRead('user-b', 'GET:none:no-org:no-project:/v1/org', 30_000, T0 + 1)).toBeUndefined()
  })

  it('clears everything, or only the paths asked for', () => {
    writeShellRead('user-a', 'GET:project:o1:p1:/v1/admin/billing', OK, T0)
    writeShellRead('user-a', 'GET:project:o1:p1:/v1/admin/setup', OK, T0)
    clearShellReads('/v1/admin/billing')
    expect(readShellRead('user-a', 'GET:project:o1:p1:/v1/admin/billing', 30_000, T0 + 1)).toBeUndefined()
    expect(readShellRead('user-a', 'GET:project:o1:p1:/v1/admin/setup', 30_000, T0 + 1)).toBeDefined()
    window.localStorage.setItem('unrelated', 'kept')
    clearShellReads()
    expect(readShellRead('user-a', 'GET:project:o1:p1:/v1/admin/setup', 30_000, T0 + 1)).toBeUndefined()
    expect(window.localStorage.getItem('unrelated')).toBe('kept')
  })

  it('stays small: oldest answers go first, and huge answers are not kept', () => {
    for (let i = 0; i < 45; i++) writeShellRead('user-a', `GET:project:o1:p${i}:/v1/admin/setup`, OK, T0 + i)
    expect(window.localStorage.length).toBe(40)
    expect(readShellRead('user-a', 'GET:project:o1:p0:/v1/admin/setup', 30_000, T0 + 50)).toBeUndefined()
    expect(readShellRead('user-a', 'GET:project:o1:p44:/v1/admin/setup', 30_000, T0 + 50)).toBeDefined()
    writeShellRead('user-a', 'GET:project:o1:big:/v1/admin/setup', { ok: true, data: 'x'.repeat(200_000) }, T0)
    expect(readShellRead('user-a', 'GET:project:o1:big:/v1/admin/setup', 30_000, T0 + 1)).toBeUndefined()
  })

  it('turns itself off when storage throws, instead of breaking the call', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
    expect(() => writeShellRead('user-a', 'k', OK, T0)).not.toThrow()
    expect(readShellRead('user-a', 'k', 30_000, T0)).toBeUndefined()
    expect(() => clearShellReads()).not.toThrow()
  })
})
