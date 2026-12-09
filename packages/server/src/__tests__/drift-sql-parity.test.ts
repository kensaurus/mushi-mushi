/**
 * The admin drawer's Keep/Remove rewrite must stay the same text Fix it saves.
 * driftSqlForChoices is the console copy of setDriftChoices.
 */
import { describe, expect, it } from 'vitest'
import { driftSqlForChoices } from '../../../../apps/admin/src/lib/securityCheckView.ts'
import { setDriftChoices } from '../../supabase/functions/_shared/security-check/drift.ts'

const DRAFT = [
  '-- These objects exist live.',
  '',
  '-- object: public.grant_admin | keep',
  '-- drop| drop function if exists public.grant_admin(uid uuid);',
  'create or replace function public.grant_admin(uid uuid) returns void language sql as $$ select 1 $$;',
  '',
  '-- object: public.execute_sql | keep',
  '-- drop| drop function if exists public.execute_sql(sql text);',
  'create or replace function public.execute_sql(sql text) returns jsonb language sql as $$ select null $$;',
].join('\n')

describe('drift SQL choices', () => {
  it('the drawer rewrite matches setDriftChoices, including a flip back to keep', () => {
    const cases = [new Set<string>(), new Set(['public.execute_sql']), new Set(['public.grant_admin', 'public.execute_sql'])]
    for (const remove of cases) {
      expect(driftSqlForChoices(DRAFT, remove)).toBe(setDriftChoices(DRAFT, remove))
    }
    const removed = setDriftChoices(DRAFT, new Set(['public.execute_sql']))
    expect(driftSqlForChoices(removed, new Set())).toBe(DRAFT)
    expect(driftSqlForChoices(removed, new Set())).toBe(setDriftChoices(removed, new Set()))
  })
})
