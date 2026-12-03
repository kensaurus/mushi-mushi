/**
 * FILE: extensions-out-of-public-migration.test.ts
 * PURPOSE: Guard the extension_in_public remediation migration: every
 *          relocatable extension in public must be movable via SET SCHEMA.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { migrationForExtensionsInPublic } from '../../supabase/functions/_shared/security-check/check.ts'

const MIGRATION = '20261204100000_relocatable_extensions_out_of_public.sql'

const sql = readFileSync(
  resolve(__dirname, `../../supabase/migrations/${MIGRATION}`),
  'utf8',
).replace(/--[^\n]*/g, '')

describe(MIGRATION, () => {
  it('moves only relocatable extensions that live in public', () => {
    expect(sql).toMatch(/n\.nspname = 'public'/)
    expect(sql).toMatch(/e\.extrelocatable/)
    expect(sql).toMatch(/ALTER EXTENSION %I SET SCHEMA extensions/i)
  })

  it('matches the security-check draft migration helper', () => {
    const draft = migrationForExtensionsInPublic(['vector'])
    expect(draft).toMatch(/extrelocatable/)
    expect(draft).toMatch(/alter extension %I set schema extensions/i)
    expect(draft).toContain('vector')
  })
})