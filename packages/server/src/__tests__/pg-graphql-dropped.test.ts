/**
 * FILE: pg-graphql-dropped.test.ts
 * PURPOSE: Lint 0027 (Signed-In Users Can See Object in GraphQL Schema) fires
 *          while pg_graphql is installed and authenticated can SELECT a public
 *          table. Members need that SELECT for PostgREST (ADR 0073). This
 *          project never calls /graphql/v1, so the migration drops pg_graphql
 *          instead of revoking those grants.
 *
 * OVERVIEW:
 * - The named migration drops the extension (CASCADE) and keeps graphql_public
 *   so PostgREST configs that still list that schema keep loading.
 * - Helm mirror matches.
 * - App and edge code do not call this project's GraphQL address.
 *
 * DEPENDENCIES: node:fs, vitest
 *
 * USAGE: vitest in packages/server
 */

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const MIGRATION = '20261204010000_drop_pg_graphql.sql'
const SERVER = resolve(__dirname, '../../supabase')
const APP = resolve(__dirname, '../../../..')

function sqlWithoutLineComments(text: string): string {
  return text.replace(/--[^\n]*/g, '')
}

describe('pg_graphql is dropped (advisor 0027)', () => {
  it('a migration drops the extension so signed-in users cannot see objects in the GraphQL schema', () => {
    const sql = readFileSync(resolve(SERVER, 'migrations', MIGRATION), 'utf8')
    const body = sqlWithoutLineComments(sql)
    expect(body).toMatch(/drop\s+extension\s+if\s+exists\s+pg_graphql\s+cascade/i)
    expect(body).toMatch(/create\s+schema\s+if\s+not\s+exists\s+graphql_public/i)
    expect(sql).toMatch(/pg_extension/)
    expect(sql).toMatch(/extname = 'pg_graphql'/)
  })

  it('the Helm copy is identical', () => {
    const app = readFileSync(resolve(SERVER, 'migrations', MIGRATION), 'utf8')
    const helm = readFileSync(resolve(APP, 'deploy/helm/migrations', MIGRATION), 'utf8')
    expect(helm).toBe(app)
  })

  it('no later migration creates pg_graphql again', () => {
    const dir = resolve(SERVER, 'migrations')
    const later = readdirSync(dir)
      .filter((f) => f.endsWith('.sql') && f > MIGRATION)
      .filter((f) => /create\s+extension[\s\S]{0,80}pg_graphql/i.test(readFileSync(resolve(dir, f), 'utf8')))
    expect(later).toEqual([])
  })

  it('this project does not call its own GraphQL address', () => {
    const roots = [
      resolve(APP, 'apps/admin/src'),
      resolve(APP, 'packages/server/supabase/functions'),
      resolve(APP, 'packages/cli/src'),
      resolve(APP, 'packages/mcp/src'),
    ]
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const p = resolve(dir, name.name)
        if (name.isDirectory()) {
          if (name.name === 'node_modules' || name.name === 'dist') continue
          walk(p)
          continue
        }
        if (!/\.(ts|tsx|js|mjs)$/.test(name.name)) continue
        const text = readFileSync(p, 'utf8')
        if (text.includes('/graphql/v1')) hits.push(p.slice(APP.length + 1))
      }
    }
    for (const r of roots) walk(r)
    expect(hits).toEqual([])
  })
})
