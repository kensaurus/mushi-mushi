/**
 * integration_health_daily and project_group_members each gain one
 * project_id foreign key to public.projects. The daily rollup's delete
 * path skips a project that is already gone. The MCP call log is unchanged.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const VERSION = '20261218110100'
const NAME = `${VERSION}_tenant_project_fkeys.sql`
const PREVIOUS = [
  '20261218160000_tenant_project_fkeys.sql',
  '20261219130000_tenant_project_fkeys.sql',
]
const sqlPath = resolve(__dirname, '../../supabase/migrations', NAME)
const helmPath = resolve(__dirname, '../../../../deploy/helm/migrations', NAME)
const sql = readFileSync(sqlPath, 'utf8')

describe(NAME, () => {
  // mushi-report: ec70e4b8-2212-49a6-97a6-00245a252f66
  it('uses migration version 20261218110100 for both copies', () => {
    expect(NAME).toBe('20261218110100_tenant_project_fkeys.sql')
    expect(existsSync(sqlPath)).toBe(true)
    expect(existsSync(helmPath)).toBe(true)
    for (const previous of PREVIOUS) {
      expect(existsSync(resolve(__dirname, '../../supabase/migrations', previous))).toBe(false)
      expect(existsSync(resolve(__dirname, '../../../../deploy/helm/migrations', previous))).toBe(false)
    }
  })

  // mushi-report: ec70e4b8-2212-49a6-97a6-00245a252f66
  it('adds cascading project foreign keys only after an orphan check, then validates them', () => {
    for (const name of ['integration_health_daily_project_id_fkey', 'project_group_members_project_id_fkey']) {
      expect(sql).toMatch(
        new RegExp(
          `add constraint ${name}\\s+foreign key \\(project_id\\) references public\\.projects \\(id\\)\\s+on delete cascade not valid`,
          'i',
        ),
      )
      expect(sql).toMatch(new RegExp(`validate constraint ${name}`, 'i'))
    }
    expect(sql).toMatch(/raise exception 'integration_health_daily has/)
    expect(sql).toMatch(/raise exception 'project_group_members has/)
  })

  // mushi-report: ec70e4b8-2212-49a6-97a6-00245a252f66
  it('skips the daily rollup delete upsert when the project row is already gone', () => {
    expect(sql).toMatch(/function public\.integration_health_daily_apply\(\)/)
    expect(sql).toMatch(/security definer/)
    expect(sql).toMatch(/set search_path = ''/)
    const deleteBranch = sql.slice(
      sql.indexOf("tg_op in ('DELETE', 'UPDATE')"),
      sql.indexOf("tg_op in ('INSERT', 'UPDATE')"),
    )
    expect(deleteBranch).toMatch(/from old_rows o/)
    expect(deleteBranch).toMatch(/exists \(select 1 from public\.projects p where p\.id = o\.project_id\)/)
    const insertBranch = sql.slice(sql.indexOf("tg_op in ('INSERT', 'UPDATE')"))
    expect(insertBranch).toMatch(/from new_rows n/)
    expect(insertBranch).not.toMatch(/public\.projects/)
    expect(sql).not.toContain('mcp_tool_invocations_project_id_fkey')
  })

  it('ships a byte-identical copy for the Helm chart', () => {
    const helm = readFileSync(helmPath, 'utf8')
    expect(helm).toBe(sql)
  })
})
