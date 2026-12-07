/**
 * Where each route checks the legal hold (legal review L1). The route modules
 * import Deno-only code, so the order is read from their source; the erasure
 * itself runs in erase-subject-route.test.ts and the database side in
 * legal-hold-migration.runtime.test.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { holdReviewDateOk } from '../../supabase/functions/_shared/legal-hold.ts'

const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase/functions', f), 'utf8')

describe('legal hold in the routes', () => {
  it('deleting an app: the hold is checked after the typed slug and before the audit row, the diagram page and any file', () => {
    const src = read('api/routes/projects-crud.ts')
    const route = src.slice(src.indexOf("app.delete('/v1/admin/projects/:id'"))
    const at = (s: string) => route.indexOf(s)
    expect(at('legalHoldFor(db, projectId)')).toBeGreaterThan(at("code: 'SLUG_MISMATCH'"))
    expect(at('legalHoldFor(db, projectId)')).toBeLessThan(at("action: 'project.deleted'"))
    expect(at('legalHoldFor(db, projectId)')).toBeLessThan(at('removeProjectPublicPage('))
    expect(at('legalHoldFor(db, projectId)')).toBeLessThan(at('deleteProjectScreenshots('))
  })

  it("the person's own delete: holds are read before erase_end_user, and its refusal is the same answer", () => {
    const src = read('api/routes/rewards.ts')
    const route = src.slice(src.indexOf("app.delete('/v1/sdk/me'"))
    expect(route.indexOf('heldProjectsOfOrg(db, organizationId)')).toBeGreaterThan(-1)
    expect(route.indexOf('heldProjectsOfOrg(db, organizationId)')).toBeLessThan(route.indexOf("rpc('erase_end_user'"))
    expect(route).toMatch(/if \(isLegalHoldError\(error\)\) return holdAnswer\(/)
    // A hold that cannot be read counts as one.
    expect(route).toMatch(/heldProjects === null \|\| heldProjects\.length > 0/)
  })

  it('placing a hold needs a reason and a review date at most 6 months away', () => {
    const src = read('api/routes/admin-ops.ts')
    const route = src.slice(src.indexOf("app.put('/v1/admin/compliance/retention/:projectId'"))
    expect(route).toMatch(/'legal_hold_review_at',/)
    expect(route.match(/holdReviewDateOk\(/g)).toHaveLength(2)
    expect(route.indexOf("code: 'NOT_ON_HOLD'")).toBeLessThan(route.indexOf('requireAudit('))
    const now = new Date('2026-08-31T10:00:00Z')
    for (const ok of ['2026-08-31', '2027-02-28']) expect(holdReviewDateOk(ok, now), ok).toBe(true)
    for (const bad of ['2026-08-30', '2027-03-01', '', null, '2026-13-01']) expect(holdReviewDateOk(bad, now), String(bad)).toBe(false)
    expect(route.indexOf("Say why this app is on legal hold.")).toBeLessThan(route.indexOf('requireAudit('))
  })
})
