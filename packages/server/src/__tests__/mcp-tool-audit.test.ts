/**
 * FILE: mcp-tool-audit.test.ts
 * PURPOSE: Unit tests for MCP tool arg fingerprinting (shape-only, no values).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  reportMessage: vi.fn(),
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: vi.fn(() => ({
    from: vi.fn(() => ({
      insert: vi.fn().mockResolvedValue({ error: null }),
    })),
  })),
}))

describe('mcp-tool-audit', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('MUSHI_LOG_FORMAT', 'json')
    vi.stubEnv('MUSHI_LOG_LEVEL', 'silent')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('fingerprints arg shape without embedding values', async () => {
    const { fingerprintToolArgs } = await import('../../supabase/functions/_shared/mcp-tool-audit.ts')
    const a = await fingerprintToolArgs({ reportId: 'secret-uuid', limit: 10 })
    const b = await fingerprintToolArgs({ reportId: 'other-uuid', limit: 20 })
    expect(a).toBe(b)
    expect(a).toMatch(/^[a-f0-9]{16}$/)
  })

  it('keeps why a tool failed: the api code, else the JSON-RPC code, and never the message', async () => {
    const { toolErrorCode } = await import('../../supabase/functions/_shared/mcp-tool-audit.ts')
    const failure = (code: number, data?: unknown) => Object.assign(new Error('Report 1234 of ann@example.com not found'), { code, data })
    expect(toolErrorCode(failure(-32000, { http: 404, code: 'NOT_FOUND' }))).toBe('NOT_FOUND')
    expect(toolErrorCode(failure(-32000, { http: 403, code: 'INSUFFICIENT_SCOPE' }))).toBe('INSUFFICIENT_SCOPE')
    expect(toolErrorCode(failure(-32602))).toBe('-32602')
    expect(toolErrorCode(failure(-32000, { code: 'free text with an id' }))).toBe('-32000')
    expect(toolErrorCode(new TypeError('secret'))).toBe('INTERNAL')
    expect(toolErrorCode(null)).toBe('INTERNAL')
  })

  it('returns null for empty args', async () => {
    const { fingerprintToolArgs } = await import('../../supabase/functions/_shared/mcp-tool-audit.ts')
    expect(await fingerprintToolArgs(undefined)).toBeNull()
    expect(await fingerprintToolArgs({})).toBeNull()
  })

  it('differs when arg keys differ', async () => {
    const { fingerprintToolArgs } = await import('../../supabase/functions/_shared/mcp-tool-audit.ts')
    const a = await fingerprintToolArgs({ reportId: 'x' })
    const b = await fingerprintToolArgs({ fixId: 'x' })
    expect(a).not.toBe(b)
  })
})
