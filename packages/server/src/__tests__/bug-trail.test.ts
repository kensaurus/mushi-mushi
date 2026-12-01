/**
 * FILE: packages/server/src/__tests__/bug-trail.test.ts
 * PURPOSE: Where dismissed bugs and signals went (api/routes/bug-trail.ts;
 *          re-check 2026-12-01 night, R7 and R8). The SQL lives in migration
 *          20261202110000; this pins the route's shape and its wiring.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../../supabase')
const route = readFileSync(resolve(ROOT, 'functions/api/routes/bug-trail.ts'), 'utf8')
const migration = readFileSync(resolve(ROOT, 'migrations/20261202110000_bugs_trail_and_live.sql'), 'utf8')

describe('bug trail', () => {
  it('serves the three dismissed figures and the signals trail from api-loop, forwarded by api', () => {
    expect(readFileSync(resolve(ROOT, 'functions/api-loop/index.ts'), 'utf8')).toContain('registerBugTrailRoutes(app)')
    expect(readFileSync(resolve(ROOT, 'functions/api/index.ts'), 'utf8')).toContain("forwardToApiLoop(['/v1/admin/bug-trail/dismissals', '/v1/admin/bug-trail/signals'])")
    expect(route).toContain("db.rpc('report_dismissal_breakdown'")
    expect(route).toContain("db.rpc('signal_trail'")
  })

  it('the SQL functions are service-role only, and the split adds up (person + bulk + set aside = dismissed)', () => {
    for (const fn of ['report_dismissal_breakdown(uuid[])', 'signal_trail(uuid[], timestamptz)']) {
      expect(migration).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM anon, authenticated;`)
      expect(migration).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`)
    }
    // Every dismissed row falls in exactly one CASE branch.
    expect(migration).toMatch(/ELSE 'person'\s+END AS kind/)
  })

  it('the trigger stamps how and when, and clears both when a report leaves dismissed', () => {
    expect(migration).toContain("WHEN NEW.closed_reason = 'expired_no_progress' THEN 'expiry'")
    expect(migration).toContain('BEFORE UPDATE OF status ON public.reports')
    expect(migration).toMatch(/ELSIF NEW\.status IS DISTINCT FROM 'dismissed' AND OLD\.status = 'dismissed' THEN\s+NEW\.closed_at := NULL;\s+NEW\.closed_via := NULL;/)
  })
})
