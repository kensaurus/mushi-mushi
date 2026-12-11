/**
 * Review r9 NEW 2 (2026-12-11): /users "Total signups" fell 29 → 26 in a day under the words
 * "every account ever created, all time". super_admin_metrics counted every auth.users row,
 * including the 24-hour synthetic fresh-eyes accounts the retention sweep deletes (3 of 27 on
 * 2026-12-11). 20261216220000 leaves them out of the total and both signup windows.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const NAME = '20261216220000_super_admin_metrics_open_accounts.sql'
const sql = readFileSync(resolve(__dirname, '../../supabase/migrations', NAME), 'utf8')

describe(NAME, () => {
  it('counts users only when they are not synthetic test accounts', () => {
    const counts = sql.slice(sql.indexOf('user_counts as ('), sql.indexOf('churn as ('))
    expect(counts).toMatch(/from auth\.users u/)
    expect(counts).toMatch(/not exists \(select 1 from public\.synthetic_accounts s where s\.user_id = u\.id\)/)
    expect(counts).toMatch(/raw_app_meta_data->>'synthetic'/)
    // The three user numbers come from the one filtered set.
    for (const col of ['total_users', 'signups_last_7d', 'signups_last_30d']) expect(counts).toContain(`as ${col}`)
  })

  it('keeps the view service-role only', () => {
    expect(sql).toMatch(/revoke all on public\.super_admin_metrics from anon, authenticated, public;/)
    expect(sql).toMatch(/grant select on public\.super_admin_metrics to service_role;/)
  })

  it('ships a byte-identical copy for the Helm chart', () => {
    const helm = readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations', NAME), 'utf8')
    expect(helm).toBe(sql)
  })
})
