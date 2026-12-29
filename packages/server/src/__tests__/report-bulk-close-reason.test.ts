/**
 * FILE: report-bulk-close-reason.test.ts
 * PURPOSE: A bulk close carries its reason to the row, the reporter and undo.
 *
 * Regression (2026-10-09): ten HHTP reports closed together as "couldn't
 * reproduce" were stored with no reason and every reporter got a bare
 * "closed". The reports route imports Deno-only code, so its wiring is read
 * from source, as report-list-truth.test.ts does.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BULK_CLOSED_REASONS, bulkClosedReason, closeVia } from '../../supabase/functions/_shared/report-close-reasons.ts'

const REPORTS = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/reports.ts'), 'utf8')
const routeBody = (marker: string, length: number) => {
  const at = REPORTS.indexOf(marker)
  expect(at, marker).toBeGreaterThan(-1)
  return REPORTS.slice(at, at + length)
}

describe('bulkClosedReason', () => {
  it('keeps the reason a dismiss gives', () => {
    expect(bulkClosedReason('dismissed', 'not_reproducible')).toEqual({ ok: true, value: 'not_reproducible' })
    expect(bulkClosedReason('dismissed', 'spam')).toEqual({ ok: true, value: 'spam' })
  })

  it('leaves the reason alone for a dismiss without one', () => {
    for (const r of [undefined, null, '']) expect(bulkClosedReason('dismissed', r)).toEqual({ ok: true, value: undefined })
  })

  it('clears an old reason when reports are reopened or fixed', () => {
    expect(bulkClosedReason('classified', 'spam')).toEqual({ ok: true, value: null })
    expect(bulkClosedReason('fixed', undefined)).toEqual({ ok: true, value: null })
  })

  it('does not touch the reason when the status is not changing', () => {
    expect(bulkClosedReason(undefined, 'spam')).toEqual({ ok: true, value: undefined })
  })

  it('rejects duplicate, the reasons Mushi sets itself and unknown reasons', () => {
    expect(BULK_CLOSED_REASONS.has('duplicate')).toBe(false)
    for (const r of ['duplicate', 'expired_no_progress', 'deferred_over_cap', 'nope', 42]) expect(bulkClosedReason('dismissed', r).ok).toBe(false)
  })

  // ADR 0104: a batch of test reports closes as "Test or false alarm".
  it('accepts a test or false alarm', () => {
    expect(bulkClosedReason('dismissed', 'false_alarm')).toEqual({ ok: true, value: 'false_alarm' })
  })
})

describe('bulk route wiring', () => {
  // The whole bulk route, up to the undo route that follows it. A fixed 9000-character window
  // stopped short once the route kept a dismiss's note too (2026-12-05).
  const bulkAt = REPORTS.indexOf("app.post('/v1/admin/reports/bulk', jwtAuth")
  const undoAt = REPORTS.indexOf("app.post('/v1/admin/reports/bulk/:mutationId/undo'")
  expect(bulkAt).toBeGreaterThan(-1)
  expect(undoAt).toBeGreaterThan(bulkAt)
  const bulk = REPORTS.slice(bulkAt, undoAt)

  it('validates, stores and announces the reason', () => {
    expect(bulk).toContain('bulkClosedReason(updates.status, body.reason)')
    expect(bulk).toContain("closedReason: (updates.closed_reason as string | null | undefined) ?? null")
  })

  it('records the prior reason so undo can put it back', () => {
    // reporter_kind, source and custom_metadata: the close notice each end user's report records (close-notice.ts).
    expect(bulk).toContain('.select(BULK_COLUMNS)')
    expect(REPORTS).toContain("const BULK_COLUMNS = 'id, project_id, reporter_token_hash, reporter_kind, source, custom_metadata, status, severity, category, closed_reason' as const")
    expect(bulk).toContain('closed_reason: (prev as { closed_reason?: string | null } | undefined)?.closed_reason ?? null')
    const undo = routeBody("app.post('/v1/admin/reports/bulk/:mutationId/undo'", 5000)
    expect(undo).toContain('if (prev.closed_reason !== undefined) patch.closed_reason = prev.closed_reason;')
  })
})

describe('single-report reopen', () => {
  // A report reopened by hand left reopened_at null, so the console's
  // regression chain never showed it (2026-10-09).
  it('choosing Reopened stamps reopened_at on the server, after the client whitelist', () => {
    const patch = REPORTS.slice(REPORTS.indexOf("app.patch('/v1/admin/reports/:id'"))
    const whitelist = patch.indexOf('allowedFields[key]')
    const stamp = patch.indexOf("if (updates.status === 'reopened') {")
    expect(whitelist).toBeGreaterThan(0)
    expect(stamp).toBeGreaterThan(whitelist)
    expect(patch.slice(stamp, stamp + 120)).toContain('updates.reopened_at = new Date().toISOString()')
    expect(routeBody("app.post('/v1/admin/reports/bulk'", 12000)).toContain("if (updates.status === 'reopened') updates.reopened_at = new Date().toISOString();")
  })
})

// Re-check 2026-12-01 night (R7): "dismissed 131 (28%)" mixed a person's dismissals
// with bulk clears and expiries. Each dismiss now records how it happened.
describe('how a dismiss happened (reports.closed_via)', () => {
  it('a person unless the caller says bulk or agent', () => {
    expect(closeVia(undefined)).toBe('person')
    expect(closeVia('bulk')).toBe('bulk')
    expect(closeVia('agent')).toBe('agent')
    expect(closeVia('expiry')).toBe('person')
  })

  // r9 (lead 2026-12-06): an agent's browser read navigator.webdriver false and its closes counted
  // as a person's. A declared or headless console close is an agent's, never a person's.
  it('a close from a console that declares automation or runs headless is an agent close', () => {
    const plain = { declared: false, reported: { webdriver: false, headless: false }, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0' }
    expect(closeVia(undefined, plain)).toBe('person')
    expect(closeVia(undefined, { ...plain, userAgent: 'Mozilla/5.0 HeadlessChrome/131.0' })).toBe('agent')
    expect(closeVia(undefined, { ...plain, reported: { webdriver: false, headless: true } })).toBe('agent')
    expect(closeVia(undefined, { ...plain, declared: true })).toBe('agent')
    expect(closeVia('bulk', { ...plain, declared: true })).toBe('bulk')
  })

  it('the PATCH route records it on a dismiss, the bulk route always says bulk', () => {
    expect(REPORTS).toContain("updates.closed_via = closeVia(body.via, c.get('authMethod') === 'jwt' ? consoleSignalsOf(body, c.req.header('User-Agent')) : null);")
    expect(routeBody("app.post('/v1/admin/reports/bulk'", 12000)).toContain("if (updates.status === 'dismissed') updates.closed_via = 'bulk';")
  })
})
