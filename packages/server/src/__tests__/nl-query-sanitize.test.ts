/**
 * sanitizeSql stripped `--.*$` and block comments without regard to string
 * literals, so `LIKE '%--%'` was cut mid-string and a `;` inside a literal was
 * read as a second statement. Comments are now removed by a literal-aware
 * scan that still fails closed, and the tenant ($1) and multi-statement
 * checks only look at code outside comments and literals.
 */
import { describe, expect, it, vi } from 'vitest'
import { clearOpenRouterPrivacyCache } from '../../supabase/functions/_shared/byok.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.hoisted(() => { ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } } })
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[level] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))

// Each model call: the app it runs under. The first one plans the SQL, the second one sums up.
const ranUnder: unknown[] = []
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withAnthropicOrOpenAi: async (_db: unknown, app: unknown) => {
    ranUnder.push(app)
    return { result: ranUnder.length === 1 ? { object: { sql: 'SELECT id FROM reports WHERE project_id = $1', explanation: '' }, usage: {} } : { text: 'one bug', usage: {} } }
  },
}))

const { executeNaturalLanguageQuery, sanitizeSql, SCHEMA_CONTEXT } = await import('../../supabase/functions/_shared/nl-query.ts')

describe('sanitizeSql literals and comments', () => {
  it('keeps -- and ; inside string literals', () => {
    const out = sanitizeSql("SELECT id FROM reports WHERE summary LIKE '%--%' AND title <> 'a;b' AND project_id = $1 LIMIT 5")
    expect(out).toBe("SELECT id FROM reports WHERE summary LIKE '%--%' AND title <> 'a;b' AND project_id = $1 LIMIT 5")
  })

  it('handles doubled quotes inside a literal', () => {
    const out = sanitizeSql("SELECT id FROM reports WHERE title = 'it''s -- fine' AND project_id = $1 LIMIT 1")
    expect(out).toContain("'it''s -- fine'")
  })

  it('still strips real comments and appends LIMIT', () => {
    const out = sanitizeSql('SELECT id FROM reports -- note\nWHERE project_id = $1 /* x */;')
    expect(out).toBe('SELECT id FROM reports \nWHERE project_id = $1\nLIMIT 100')
  })

  it('does not accept $1 or LIMIT hidden in a comment or a literal', () => {
    expect(() => sanitizeSql("SELECT id FROM reports /* $1 */ WHERE severity = 'critical'")).toThrow(/\$1/)
    expect(() => sanitizeSql("SELECT id FROM reports WHERE summary = '$1'")).toThrow(/\$1/)
    expect(sanitizeSql("SELECT id FROM reports WHERE project_id = $1 AND title = 'limit'")).toMatch(/\nLIMIT 100$/)
  })

  it('rejects a real second statement and anything it cannot scan exactly', () => {
    expect(() => sanitizeSql('SELECT id FROM reports WHERE project_id = $1; SELECT 1')).toThrow(/Multi-statement/)
    expect(() => sanitizeSql("SELECT id FROM reports WHERE project_id = $1 AND title = 'open")).toThrow(/Unterminated string/)
    expect(() => sanitizeSql('SELECT id FROM reports WHERE project_id = $1 /* open')).toThrow(/Unterminated block comment/)
    expect(() => sanitizeSql('SELECT $$;$$ FROM reports WHERE project_id = $1')).toThrow(/Dollar-quoted/)
    expect(() => sanitizeSql("SELECT id FROM reports WHERE project_id = $1 AND title = E'\\';' ")).toThrow(/Escape strings/)
  })

  it('runs the schema and keyword checks on the SQL with comments removed', () => {
    // Each passes the raw-text regex; Postgres reads `vault .decrypted_secrets`
    // as a qualified name once the comment is gone.
    expect(() => sanitizeSql('SELECT * FROM vault/**/.decrypted_secrets WHERE project_id = $1')).toThrow(/restricted schema/)
    expect(() => sanitizeSql('SELECT * FROM vault--x\n.decrypted_secrets WHERE project_id = $1')).toThrow(/restricted schema/)
    expect(() => sanitizeSql('SELECT pgsodium/**/.crypto_aead_det_decrypt(id) FROM reports WHERE project_id = $1')).toThrow(/restricted schema/)
    expect(() => sanitizeSql('SELECT id FROM reports WHERE project_id = $1 AND set/**/role IS NULL')).toThrow(/disallowed operations/)
  })
})

describe('what the AI is told about the tables', () => {
  it('sizes a group of similar bugs by its reports, never by the stored number', () => {
    expect(SCHEMA_CONTEXT).not.toContain('report_count')
    expect(SCHEMA_CONTEXT).toMatch(/^- reports: .*\breport_group_id\b/m)
  })
})

describe('a question about the data of several apps', () => {
  it.each([
    ['none is stricter: the first one', [], 'a'],
    ['one is on "Keep nothing": that one', [{ project_id: 'b', openrouter_privacy: 'zero_retention' }], 'b'],
  ])('both model calls run under one app. %s', async (_n, project_settings, app) => {
    clearOpenRouterPrivacyCache()
    ranUnder.length = 0
    await executeNaturalLanguageQuery(makeFakeDb({ project_settings }, { rpc: () => [{ id: 'r1' }] }) as never, ['a', 'b'], 'how many bugs?')
    expect(ranUnder).toEqual([app, app])
  })

  it('nothing is sent when one setting cannot be read', async () => {
    clearOpenRouterPrivacyCache()
    ranUnder.length = 0
    const db = makeFakeDb({ project_settings: [] }, { rpc: () => [], failRead: (table) => (table === 'project_settings' ? 'timeout' : null) })
    await expect(executeNaturalLanguageQuery(db as never, ['a', 'b'], 'how many bugs?')).rejects.toMatchObject({ code: 'LLM_PRIVACY_UNAVAILABLE' })
    expect(ranUnder).toEqual([])
  })
})
