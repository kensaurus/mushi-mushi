/**
 * FILE: org-integration-settings-columns.test.ts
 * PURPOSE: organization_integration_settings has no Slack column and no
 *          per-app Sentry or Linear switches. A select naming one fails the
 *          whole read with PostgREST 400: setup-signals asked for
 *          `slack_bot_token_ref` there, ~50-86 failed reads an hour until
 *          2026-11-29, and every org GitHub and Sentry default was lost with
 *          them. Two guards:
 *            - ORG_INTEGRATION_SETTINGS_COLUMNS equals the columns the
 *              migrations create;
 *            - every literal select on the table, and the org card routes,
 *              name only those columns.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ORG_INTEGRATION_SETTINGS_COLUMNS,
  orgFieldsOf,
} from '../../supabase/functions/_shared/integration-settings.ts'

const ROOT = resolve(__dirname, '../../supabase')
const TABLE = 'organization_integration_settings'

/** Columns the migrations create: the CREATE TABLE body plus every ADD COLUMN. */
function migrationColumns(): Set<string> {
  const cols = new Set<string>()
  const dir = join(ROOT, 'migrations')
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, f), 'utf8').replace(/--[^\n]*/g, '')
    const create = sql.match(new RegExp(`create table if not exists (?:public\\.)?${TABLE}\\s*\\(([\\s\\S]*?)\\n\\);`, 'i'))
    if (create) {
      for (const line of create[1].split('\n')) {
        const m = line.trim().match(/^([a-z_][a-z0-9_]*)\s+(uuid|text|boolean|integer|timestamptz|jsonb)\b/i)
        if (m) cols.add(m[1].toLowerCase())
      }
    }
    const alterRe = new RegExp(`alter table (?:public\\.)?${TABLE}([\\s\\S]*?);`, 'gi')
    for (const alter of sql.matchAll(alterRe)) {
      for (const add of alter[1].matchAll(/add column (?:if not exists )?([a-z_][a-z0-9_]*)/gi)) cols.add(add[1].toLowerCase())
      for (const drop of alter[1].matchAll(/drop column (?:if exists )?([a-z_][a-z0-9_]*)/gi)) cols.delete(drop[1].toLowerCase())
    }
  }
  return cols
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

describe('organization_integration_settings columns', () => {
  it('the shared column list is exactly what the migrations create', () => {
    expect([...migrationColumns()].sort()).toEqual([...ORG_INTEGRATION_SETTINGS_COLUMNS].sort())
  })

  it('every literal select on the table names only real columns', () => {
    const selectRe = new RegExp(`from\\('${TABLE}'\\)\\s*\\.select\\('([^']*)'`, 'g')
    const seen: string[] = []
    const bad: string[] = []
    for (const file of sourceFiles(join(ROOT, 'functions'))) {
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(selectRe)) {
        for (const col of m[1].split(',').map((c) => c.trim()).filter(Boolean)) {
          seen.push(col)
          if (!ORG_INTEGRATION_SETTINGS_COLUMNS.has(col)) bad.push(`${file.slice(ROOT.length)}: ${col}`)
        }
      }
    }
    expect(seen.length).toBeGreaterThan(5) // the scan found the selects at all
    expect(bad).toEqual([])
  })

  it('setup-signals reads no Slack column from the org table', () => {
    const src = readFileSync(join(ROOT, 'functions/_shared/setup-signals.ts'), 'utf8')
    expect(src).toMatch(new RegExp(`from\\('${TABLE}'\\)\\s*\\.select\\('organization_id, github_repo_url, github_installation_token_ref, sentry_org_slug, sentry_auth_token_ref'\\)`))
  })

  it('the org card routes keep only fields the org table has', () => {
    expect(orgFieldsOf(['sentry_org_slug', 'sentry_seer_enabled', 'sentry_auto_import', 'sentry_auth_token_ref'])).toEqual([
      'sentry_org_slug',
      'sentry_auth_token_ref',
    ])
    expect(orgFieldsOf(['linear_api_key_ref', 'linear_webhook_secret_ref', 'linear_actor_token_ref'])).toEqual(['linear_api_key_ref'])
    const routes = readFileSync(join(ROOT, 'functions/api/routes/integrations.ts'), 'utf8')
    const org = routes.slice(routes.indexOf("'/v1/admin/org/integrations/platform/:kind'"))
    expect(org).toMatch(/const fields = orgFieldsOf\(PLATFORM_KIND_FIELDS\[kind\] \?\? \[\]\);/)
    expect(org).toMatch(/const allowed = kindFields \? orgFieldsOf\(kindFields\) : undefined;/)
  })
})
