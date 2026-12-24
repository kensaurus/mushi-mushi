/**
 * Security › Encryption rows (ADR 0136): Needs you only for something to do, information stays OK,
 * a layer that could not look is Not checked (and never blocks), same-reason rows share one row,
 * a stale run is Not checked, and the fix prompt says each fix once with where.
 */
import { describe, expect, it } from 'vitest'
import { PQ_LAYER_IDS, layerPrompt, layerWord, pqRows, pqSummary, type PqLayer, type PqReadinessResponse } from './pqReadinessView'

const NOW = new Date('2026-12-09T06:00:00Z')
const layer = (ruleId: PqLayer['ruleId'], over: Partial<PqLayer> = {}): PqLayer => ({ ruleId, title: ruleId, state: 'ok', reason: `${ruleId} is fine.`, findings: [], ...over })
const f = (over: Partial<PqLayer['findings'][number]> = {}) => ({ id: 'f1', severity: 'warn', message: 'scripts/migrate.sh:3 turns off certificate checks for the database connection.', filePath: 'scripts/migrate.sh', line: 3, fix: "Mushi Mushi's encryption check found database connections that skip certificate checks.", target: null, ...over })

function data(layers: PqLayer[], checkedAt: string | null = '2026-12-09T05:40:00Z'): PqReadinessResponse {
  return { checkedAt, status: 'warn', layers }
}

describe('pqReadinessView', () => {
  it('maps states to the four words: warn = Needs you, info = OK, could not look = Not checked', () => {
    expect(layerWord(layer('pq_db_tls', { state: 'finding', findings: [f()] }))).toBe('needs_you')
    expect(layerWord(layer('pq_cert_p256_ca', { state: 'finding', findings: [f({ severity: 'info', fix: null })] }))).toBe('ok')
    expect(layerWord(layer('pq_runtime', { state: 'unknown' }))).toBe('not_checked')
    expect(layerWord(layer('pq_runtime', { state: 'error' }))).toBe('not_checked')
  })

  it('a prompt only when there is something to do; each fix once, then where', () => {
    expect(layerPrompt(layer('pq_cert_p256_ca', { state: 'finding', findings: [f({ severity: 'info', fix: null })] }))).toBeNull()
    const p = layerPrompt(layer('pq_db_tls', { state: 'finding', findings: [f(), f({ id: 'f2', message: 'src/db.ts:5 turns off certificate checks for the database connection.' })] }))!
    expect(p.match(/Mushi Mushi's encryption check found/g)).toHaveLength(1)
    expect(p).toContain('Where:\n- scripts/migrate.sh:3')
    expect(p).toContain('- src/db.ts:5')
  })

  it('puts Needs you first and groups layers that could not look for the same reason', () => {
    const why = 'Not checked: connect GitHub to check the repo.'
    const rows = pqRows(data([
      layer('pq_https_kex'),
      layer('pq_db_tls', { state: 'unknown', reason: why }),
      layer('pq_runtime', { state: 'unknown', reason: why }),
      layer('pq_jwt_legacy_secret', { state: 'finding', reason: 'Sign-ins are signed with the legacy shared secret. Move to signing keys (Supabase guide).', findings: [f({ message: 'Sign-in tokens are signed with the legacy shared JWT secret.', filePath: null, line: null })] }),
    ]), { now: NOW })
    expect(rows.map((r) => [r.word, r.label])).toEqual([
      ['needs_you', 'Supabase sign-in keys'],
      ['not_checked', 'Database connections in your code and Server runtime'],
      ['ok', "Your site's key exchange"],
    ])
    expect(rows[1].steps.length).toBeGreaterThan(1)
    expect(pqSummary(rows)).toBe('4 layers: 1 needs you, 2 not checked, 1 OK.')
  })

  it('a run over 7 days old is Not checked; Running replaces every word; no data = no rows', () => {
    const old = pqRows(data([layer('pq_https_kex')], '2026-11-30T00:00:00Z'), { now: NOW })
    expect(old[0]).toMatchObject({ word: 'not_checked', sentence: 'Last checked over 7 days ago. pq_https_kex is fine.' })
    expect(pqRows(data([layer('pq_https_kex'), layer('pq_db_tls', { state: 'finding', findings: [f()] })]), { now: NOW, running: true }).map((r) => [r.word, r.prompt])).toEqual([['running', null], ['running', null]])
    expect(pqRows(null, { now: NOW })).toEqual([])
    expect(pqRows({ available: false } as unknown as PqReadinessResponse, { now: NOW })).toEqual([])
    expect(PQ_LAYER_IDS).toHaveLength(9)
  })
})
