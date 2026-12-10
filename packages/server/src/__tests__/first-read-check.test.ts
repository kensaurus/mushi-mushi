/**
 * FILE: packages/server/src/__tests__/first-read-check.test.ts
 * PURPOSE: The forced check of a first read (P1-B.3, owner review 2026-12-09) is Mushi Mushi's
 *          cost: it never counts toward an app's diagnoses, spend cap, Billing, usage alerts or
 *          Stripe meter. Pins:
 *          - which Stage 2 runs are such a check (the caller's reason and the stored first read);
 *          - their usage row is a shadow row with its reason, never overage;
 *          - every count leaves that row out (countOrgUsage, Billing's per-app count, the meter RPC);
 *          - classify-report skips the quota gate only for it, and writes the row through the helper;
 *          - fast-filter sends the reason only for a forced check, and gates it only on the app's own key.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { diagnosisUsageMetadata, FIRST_READ_CHECK_REASON, isFirstReadCheckRun } from '../../supabase/functions/_shared/first-read-check.ts'
import { countOrgUsage } from '../../supabase/functions/_shared/org-billing.ts'

const FN = join(__dirname, '../../supabase/functions')
const read = (p: string) => readFileSync(join(FN, p), 'utf8')
const firstRead = (code: string) => ({ eb_primary: code, experience: { source: 'stage1' } })

describe('which Stage 2 runs are a first-read check', () => {
  it('the reason plus a stored first read of mis, reg or dup', () => {
    for (const code of ['mis', 'reg', 'dup']) expect(isFirstReadCheckRun({ reason: FIRST_READ_CHECK_REASON }, firstRead(code))).toBe(true)
  })

  it('anything else is a customer diagnosis', () => {
    expect(isFirstReadCheckRun({}, firstRead('mis'))).toBe(false)
    expect(isFirstReadCheckRun(null, firstRead('mis'))).toBe(false)
    expect(isFirstReadCheckRun({ reason: 'other' }, firstRead('mis'))).toBe(false)
    expect(isFirstReadCheckRun({ reason: FIRST_READ_CHECK_REASON }, firstRead('exp'))).toBe(false)
    expect(isFirstReadCheckRun({ reason: FIRST_READ_CHECK_REASON }, { eb_primary: null })).toBe(false)
    for (const source of ['person', 'reporter', 'stage2', 'signal_rule', 'check_rule']) {
      expect(isFirstReadCheckRun({ reason: FIRST_READ_CHECK_REASON }, { eb_primary: 'mis', experience: { source } })).toBe(false)
    }
  })
})

describe('its usage row', () => {
  const base = { report_id: 'r1', model: 'm', latency_ms: 1, overage: true }

  it('is a shadow row (the string the readers compare), names its reason, and is never overage', () => {
    expect(diagnosisUsageMetadata(base, true)).toEqual({ ...base, overage: false, shadow: 'true', reason: 'first_read_check' })
  })

  it('leaves a customer diagnosis as it was', () => {
    expect(diagnosisUsageMetadata(base, false)).toBe(base)
  })
})

/** A usage_events read with the filters countOrgUsage uses; `col->>key` reads JSON as text. */
function fakeUsageDb(rows: Array<Record<string, unknown>>) {
  const value = (row: Record<string, unknown>, col: string) => {
    const [c, key] = col.split('->>')
    if (!key) return row[c!]
    const v = (row[c!] as Record<string, unknown> | null)?.[key]
    return v == null ? null : String(v)
  }
  const query = (filters: Array<(r: Record<string, unknown>) => boolean>) => {
    const add = (f: (r: Record<string, unknown>) => boolean) => query([...filters, f])
    return {
      select: () => query(filters),
      in: (c: string, vs: unknown[]) => add((r) => vs.includes(value(r, c))),
      eq: (c: string, v: unknown) => add((r) => value(r, c) === v),
      gte: (c: string, v: string) => add((r) => String(value(r, c)) >= v),
      lt: (c: string, v: string) => add((r) => String(value(r, c)) < v),
      then: (resolve: (x: { count: number; error: null }) => unknown) => resolve({ count: rows.filter((r) => filters.every((f) => f(r))).length, error: null }),
    }
  }
  return { from: () => query([]) }
}

describe('every count leaves the check out', () => {
  const at = '2026-12-09T10:00:00Z'
  const row = (metadata: Record<string, unknown>) => ({ project_id: 'p1', event_name: 'diagnoses', occurred_at: at, metadata })
  const rows = [
    row(diagnosisUsageMetadata({ report_id: 'a', overage: false }, false)),
    row(diagnosisUsageMetadata({ report_id: 'b', overage: false }, false)),
    row(diagnosisUsageMetadata({ report_id: 'c', overage: false }, true)),
  ]

  it('the quota, spend cap and usage alerts (countOrgUsage, shadow excluded): 2, not 3', async () => {
    const db = fakeUsageDb(rows) as never
    const window = { startIso: '2026-12-01T00:00:00Z', endIso: '2027-01-01T00:00:00Z' }
    expect((await countOrgUsage(db, ['p1'], 'diagnoses', window, { excludeShadow: true })).count).toBe(2)
    expect((await countOrgUsage(db, ['p1'], 'diagnoses', window)).count).toBe(3)
  })

  it('quota.ts and usage-alerts count with excludeShadow; Billing skips shadow rows', () => {
    expect(read('_shared/quota.ts')).toMatch(/countOrgUsage\(\s*db,\s*billing\.projectIds,\s*'diagnoses',[\s\S]{0,160}\{ excludeShadow: true \}/)
    expect(read('usage-alerts/index.ts')).toMatch(/'diagnoses',[\s\S]{0,160}\{ excludeShadow: true \}/)
    expect(read('_shared/billing-usage-counts.ts')).toContain("count('diagnoses').eq('metadata->>shadow', 'true')")
    expect(read('api/routes/billing.ts')).toContain("if (!meta || meta['shadow'] !== 'true') cur.diagnoses")
  })

  it('the Stripe meter RPC skips shadow rows', () => {
    const sql = readFileSync(join(__dirname, '../../supabase/migrations/20260621095656_exclude_shadow_diagnoses_from_meter.sql'), 'utf8')
    expect(sql).toMatch(/COALESCE\(metadata->>'shadow',\s*'false'\)\s*!=\s*'true'/)
  })
})

describe('the wiring', () => {
  it('classify-report runs a check past a denied quota, and writes its row through the helper', () => {
    const src = read('classify-report/index.ts')
    expect(src).toContain('const firstReadCheck = isFirstReadCheckRun(parsedBody.data')
    expect(src).toMatch(/if \(!diagnosisVerdict\.allowed && firstReadCheck\) \{[\s\S]{0,300}\} else if \(!diagnosisVerdict\.allowed\) \{/)
    expect(src).toMatch(/metadata: diagnosisUsageMetadata\(\{[\s\S]{0,200}\}, firstReadCheck\)/)
  })

  it('fast-filter sends the reason only for a forced check, gated only when the app pays with its own key', () => {
    const src = read('fast-filter/index.ts')
    expect(src).toContain('...(firstReadCheck ? { reason: FIRST_READ_CHECK_REASON } : {})')
    const helper = src.slice(src.indexOf('async function firstReadCheckAllowed'), src.indexOf('Deno.serve('))
    expect(helper).toMatch(/if \(!\(await projectHasOwnLlmKey\(db, projectId\)\)\) return true/)
    expect(helper).toContain('checkDiagnosisQuota(db, projectId)')
    expect(helper).toMatch(/catch \{\s*return false/)
  })
})
