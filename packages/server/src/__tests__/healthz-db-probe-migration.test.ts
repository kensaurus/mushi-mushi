/**
 * FILE: healthz-db-probe-migration.test.ts
 * PURPOSE: Ensure the healthz DB probe RPC pins search_path in its CREATE
 *          (Supabase advisor lint function_search_path_mutable).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const migrationPath = resolve(
  __dirname,
  '../../supabase/migrations/20260719000001_healthz_db_probe.sql',
)
const sql = readFileSync(migrationPath, 'utf8')
const body = sql.replace(/^--.*$/gm, '')

describe('20260719000001_healthz_db_probe', () => {
  it('pins search_path on the SECURITY DEFINER probe (function_search_path_mutable)', () => {
    const fn = body.slice(body.indexOf('CREATE OR REPLACE FUNCTION public.get_db_epoch_ms'))
    expect(fn).toMatch(/SECURITY DEFINER[\s\S]*SET search_path = ''/)
    expect(fn).toMatch(/SELECT EXTRACT\(EPOCH FROM clock_timestamp\(\)\)/)
    expect(fn).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_db_epoch_ms\(\) TO service_role/)
  })

  it('the Helm copy matches packages/server', () => {
    const helm = readFileSync(
      resolve(__dirname, '../../../../deploy/helm/migrations/20260719000001_healthz_db_probe.sql'),
      'utf8',
    )
    expect(helm).toBe(sql)
  })
})