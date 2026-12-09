/**
 * FILE: reporter-view-preview-contract.test.ts
 * PURPOSE: The console's "Reporter view" (GET /v1/admin/reports/:id/reporter-view) shows the pill
 *          the reporter's widget shows (2026-12-09 live walk: a report live in production
 *          previewed as "Fixed — coming in the next update", the widget's fallback for a server
 *          that sends no fix_rollout). The preview must build its status input with the same two
 *          rules as the reporter's inbox (reporter-inbox.ts): reporterFacingStatus and fixRollout.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixRollout, reporterFacingStatus } from '../../supabase/functions/_shared/reporter-fix-notice.ts'

const ROUTES = join(__dirname, '../../supabase/functions/api/routes')
const admin = readFileSync(join(ROUTES, 'reporter-admin.ts'), 'utf8')
const inbox = readFileSync(join(ROUTES, 'reporter-inbox.ts'), 'utf8')
const preview = admin.slice(admin.indexOf("'/v1/admin/reports/:id/reporter-view'"))

describe('Reporter view preview matches the widget', () => {
  it('uses the reporter-facing status and the fix rollout, like the inbox', () => {
    expect(inbox).toMatch(/status: reporterFacingStatus\(effective\)/)
    expect(inbox).toMatch(/fix_rollout: rollouts\.get/)
    expect(preview).toMatch(/status: reporterFacingStatus\(\{ status: String\(r\.status\), custom_metadata: r\.custom_metadata, verified_at:/)
    expect(preview).toMatch(/fix_rollout: shippedRes\.error \? null : fixRollout\(/)
    // The two inputs those rules read are selected.
    expect(preview).toMatch(/custom_metadata, verified_at/)
    expect(preview).toMatch(/from\('fix_attempts'\)\.select\('shipped_at, live_at'\)\.eq\('report_id', reportId\)/)
  })

  it('a fix seen in production previews as live, not as "coming in the next update"', () => {
    const now = new Date('2026-12-09T08:00:00Z')
    expect(fixRollout([{ shipped_at: '2026-12-07T10:00:00Z', live_at: '2026-12-07T11:00:00Z' }], now)).toBe('live')
    expect(fixRollout([], now)).toBeNull()
    // An automatic confirmation the reporter has not answered still reads fixed to them.
    expect(reporterFacingStatus({ status: 'verified', verified_at: null, custom_metadata: { resolution: { kind: 'acceptance' } } })).toBe('fixed')
  })
})
