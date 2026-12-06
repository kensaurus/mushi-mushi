/**
 * The Policies item of the Mushi check (ADR 0122, release flag rls_blast_radius):
 * a pull request that changes database permissions names the policies on other
 * tables that read what changed, from the app's last Security scan. Static only.
 */
import { describe, expect, it } from 'vitest'
import {
  blastRadiusItem,
  dependentPolicies,
  policyRefsOf,
  privilegeChanges,
  POLICY_SCAN_MAX_AGE_DAYS,
} from '../../supabase/functions/_shared/rls-blast-radius.ts'
import { checkRunOutput, evaluatePrCheck } from '../../supabase/functions/_shared/pr-check.ts'
import { QUALITY_POLICY_DEFAULTS } from '../../supabase/functions/_shared/quality-gate.ts'
import type { PrCheckFile } from '../../supabase/functions/_shared/pr-check-rules.ts'

const sql = (filename: string, lines: string[]): PrCheckFile => ({
  filename,
  patch: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n'),
  head: lines.join('\n'),
})
const NOW = new Date('2026-12-06T00:00:00Z')

// The shape of the 2026-12-03 incident: a column revoke on one table, read by another table's policy.
const RELATIONS = [{ name: 'profiles' }, { name: 'lesson_sessions' }, { name: 'notes' }]
const POLICIES = [
  {
    table: 'lesson_sessions',
    name: 'learners read their sessions',
    qual: '(EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = lesson_sessions.user_id) AND (p.email IS NOT NULL) AND (p.id = auth.uid()))))',
    with_check: null,
  },
  { table: 'profiles', name: 'own profile', qual: '(id = auth.uid())', with_check: null },
  { table: 'notes', name: 'by column', qual: '(owner_id IN ( SELECT profiles.id FROM public.profiles))', with_check: null },
  { table: 'notes', name: 'members', qual: 'is_member(org_id)', with_check: '(public.is_member(org_id) AND (owner_id = auth.uid()))' },
]
const REFS = policyRefsOf(POLICIES, RELATIONS)
const scan = { refs: REFS, scannedAt: '2026-12-05T12:00:00Z' }

describe('policyRefsOf', () => {
  it('keeps the other tables and functions a policy reads, never its own table or a builtin', () => {
    expect(REFS).toEqual([
      { table: 'lesson_sessions', name: 'learners read their sessions', refs: ['profiles'] },
      { table: 'notes', name: 'by column', refs: ['profiles'] },
      { table: 'notes', name: 'members', refs: ['is_member()'] },
    ])
  })
})

describe('privilegeChanges', () => {
  it('reads revokes, grants, policies, row level security, functions, views, dropped columns and tables', () => {
    const changes = privilegeChanges([
      sql('supabase/migrations/20261203_x.sql', [
        '-- revoke select on public.ignored from anon;',
        'revoke select (email) on public.profiles from authenticated;',
        'grant select on table a, public.b to anon;',
        'grant usage on schema public to anon;',
        'grant execute on function public.is_member(uuid, text) to authenticated;',
        'create policy "x y" on public.notes for select using (true);',
        'alter table only lesson_sessions enable row level security;',
        'alter table profiles drop column if exists nickname;',
        'create or replace function public.helper()',
        'returns int language sql security definer as $$ select 1 $$;',
        'create or replace view public.v with (security_invoker = on) as select 1;',
        'drop table if exists old_things;',
        'grant select on all tables in schema public to authenticated;',
      ]),
      sql('src/app.ts', ['revoke select on secrets from anon;']),
    ])
    expect(changes.map((c) => [c.kind, c.object, c.columns])).toEqual([
      ['revoke', 'profiles', ['email']],
      ['grant', 'a', []],
      ['grant', 'b', []],
      ['grant', 'is_member()', []],
      ['policy', 'notes', []],
      ['rls', 'lesson_sessions', []],
      ['column', 'profiles', ['nickname']],
      ['function', 'helper()', []],
      ['view', 'v', []],
      ['table', 'old_things', []],
      ['grant', '*', []],
    ])
  })
})

describe('blastRadiusItem', () => {
  const revoke = [sql('supabase/migrations/20261203_revoke.sql', ['revoke select (email) on public.profiles from authenticated;'])]

  it('holds a column revoke that another table’s policy reads, and names that table', () => {
    const item = blastRadiusItem(revoke, scan, NOW)
    expect(item.status).toBe('fail')
    expect(item.label).toBe('Policies: 2 other tables read what changed')
    expect(item.detail).toContain('(1 more policy)')
    expect(item.detail).toContain('"learners read their sessions" on lesson_sessions reads profiles')
    expect(item.detail).toContain('profiles (email)')
  })

  it('passes an unrelated revoke, and a change no SQL file makes is not needed', () => {
    expect(blastRadiusItem([sql('supabase/migrations/1.sql', ['revoke all on table audit_trail from anon;'])], scan, NOW).status).toBe('pass')
    expect(blastRadiusItem([sql('src/a.ts', ['export const a = 1'])], null, NOW).status).toBe('not_needed')
  })

  it('a function a policy calls counts, a change to the policy’s own table does not', () => {
    expect(blastRadiusItem([sql('m/1.sql', ['alter function public.is_member(uuid) security invoker;'])], scan, NOW)).toMatchObject({ status: 'fail' })
    expect(blastRadiusItem([sql('m/1.sql', ['drop policy "members" on notes;'])], scan, NOW).status).toBe('pass')
  })

  it('without a Security scan from the last 14 days it is not checked, never a pass', () => {
    expect(blastRadiusItem(revoke, null, NOW).status).toBe('not_checked')
    const old = new Date(Date.parse(scan.scannedAt) + (POLICY_SCAN_MAX_AGE_DAYS + 1) * 24 * 3600_000)
    expect(blastRadiusItem(revoke, scan, old)).toMatchObject({ status: 'not_checked', label: 'Policies: not checked' })
  })

  it('a grant on every table reaches every policy that reads another table', () => {
    expect(dependentPolicies(privilegeChanges([sql('m/1.sql', ['revoke select on all tables in schema public from anon;'])]), REFS)).toEqual([
      { table: 'lesson_sessions', policy: 'learners read their sessions', reads: ['profiles'] },
      { table: 'notes', policy: 'by column', reads: ['profiles'] },
    ])
  })
})

describe('the Policies item in the Mushi check', () => {
  const policy = { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block' as const }
  const files = [sql('supabase/migrations/20261203_revoke.sql', ['revoke select (email) on public.profiles from authenticated;'])]
  const none = { state: 'none' as const, why: 'unused' }

  it('with the flag off there is no Policies item, so nothing changes', () => {
    const r = evaluatePrCheck({ files, filesComplete: true, screens: none, policy })
    expect(r.checks.some((c) => c.id === 'policies')).toBe(false)
  })

  it('with the flag on, a dependent policy holds the pull request; no scan leaves it not checked', () => {
    expect(evaluatePrCheck({ files, filesComplete: true, screens: none, policy }).outcome).toBe('pass')
    const held = evaluatePrCheck({ files, filesComplete: true, screens: none, policy, policyScan: { scan }, now: NOW })
    expect(held.outcome).toBe('hold')
    expect(held.checks.find((c) => c.id === 'policies')).toMatchObject({ status: 'fail' })
    const unread = evaluatePrCheck({ files, filesComplete: true, screens: none, policy, policyScan: { scan: null }, now: NOW })
    expect(unread.outcome).toBe('not_checked')
    // Without a setup link (setup_gap_off_pr off) it stays a blocking Not checked.
    expect(unread.checks.find((c) => c.id === 'policies')!.advisory).toBeUndefined()
    expect(checkRunOutput(unread, { mode: 'block', override: null, detailsUrl: 'https://mushi.example/fixes' }).conclusion).toBe('action_required')
  })

  // Lead 2026-12-06: no Security scan is a setup gap, not a finding (setup_gap_off_pr).
  it('with a setup link, no Security scan is an advisory Not checked that links to the scan; a dependent policy still holds', () => {
    const setupUrl = 'https://mushi.example/security?project=p1'
    const gap = evaluatePrCheck({ files, filesComplete: true, screens: none, policy, policyScan: { scan: null, setupUrl }, now: NOW })
    const item = gap.checks.find((c) => c.id === 'policies')!
    expect(item).toMatchObject({ status: 'not_checked', advisory: true, label: 'Policies: not checked (no Security scan)', evidence: { setup: 'security_scan' } })
    expect(item.detail).toContain(setupUrl)
    expect(gap.outcome).toBe('not_checked')
    expect(checkRunOutput(gap, { mode: 'block', override: null, detailsUrl: 'https://mushi.example/fixes' }).conclusion).toBe('neutral')
    const held = evaluatePrCheck({ files, filesComplete: true, screens: none, policy, policyScan: { scan, setupUrl }, now: NOW })
    expect(held.checks.find((c) => c.id === 'policies')).toMatchObject({ status: 'fail' })
    expect(held.checks.find((c) => c.id === 'policies')!.advisory).toBeUndefined()
  })
})
