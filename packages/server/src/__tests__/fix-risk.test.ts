/**
 * The one answer to "how risky is this fix, and does a person read it?" (fix-risk.ts, report-risk.ts;
 * owner, 2026-12-17). High-risk fixes always wait for a person, a low-risk hold goes back to the agent,
 * and a risk nobody knows is never low.
 */
import { describe, expect, it } from 'vitest'
import { fixRiskOf, personReads, storedPathRisk } from '../../supabase/functions/_shared/fix-risk.ts'
import { namedFiles } from '../../supabase/functions/_shared/named-files.ts'
import { reportTier, worstTier } from '../../supabase/functions/_shared/report-risk.ts'

describe('fixRiskOf', () => {
  it('the stricter of the files and the review wins', () => {
    // 2026-12-16: the review called a checkout change low risk.
    expect(fixRiskOf({ path: 'high', review: 'low' })).toBe('high')
    expect(fixRiskOf({ path: 'low', review: 'high' })).toBe('high')
    expect(fixRiskOf({ path: 'medium', review: 'low' })).toBe('low')
    expect(fixRiskOf({ path: 'low', review: 'med' })).toBe('medium')
  })
  it("with no file list the review's own risk stands; with no review it is unknown, never low", () => {
    expect(fixRiskOf({ path: null, review: 'low' })).toBe('low')
    expect(fixRiskOf({ path: null, review: 'med' })).toBe('medium')
    for (const path of ['low', 'medium', null] as const) for (const review of [null, undefined, '', 'LOW?']) expect(fixRiskOf({ path, review })).toBe('unknown')
  })
  it('reads the stored contract, and nothing else, as a path risk', () => {
    expect(storedPathRisk({ version: 1, risk: 'high' })).toBe('high')
    for (const bad of [null, undefined, {}, { risk: 'none' }, 'high']) expect(storedPathRisk(bad)).toBeNull()
  })
})

it('personReads: high and unknown always, low never, medium on a hold', () => {
  for (const v of ['hold', 'fix_first']) {
    expect(personReads(v, 'high')).toBe(true)
    expect(personReads(v, 'unknown')).toBe(true)
    expect(personReads(v, 'low')).toBe(false)
  }
  expect(personReads('hold', 'medium')).toBe(true)
  expect(personReads('fix_first', 'medium')).toBe(false)
  expect(personReads('merge', 'high')).toBe(false)
})

describe('reportTier: the risk of a fix before it is written', () => {
  it('reads the files a report names, with or without a line number', () => {
    expect(namedFiles('`apps/web/app/auth/page.tsx:30` at 1c0b44b, (src/a.ts), see https://x.io/a.html and e.g. v1.2')).toEqual(['apps/web/app/auth/page.tsx', 'src/a.ts'])
    expect(namedFiles('It looks odd on my phone.')).toEqual([])
  })
  it('ordinary files are low; any high-risk one is high; none named is unknown', () => {
    expect(reportTier({ description: 'In src/components/Card.tsx:12 the title wraps.' })).toBe('low')
    expect(reportTier({ summary: 'Title wraps', root_cause: 'src/Card.tsx', suggested_fix: 'Add an index in supabase/migrations/1_x.sql' })).toBe('high')
    expect(reportTier({ component: 'package.json' })).toBe('high')
    expect(reportTier({ description: 'The title wraps.' })).toBe('unknown')
    expect(reportTier(null)).toBe('unknown')
  })
  it('a security finding is high whatever it names', () => {
    expect(reportTier({ source: 'security_check', description: 'src/components/Card.tsx' })).toBe('high')
  })
  it('several reports in one fix take the strictest tier', () => {
    expect(worstTier(['low', 'low'])).toBe('low')
    expect(worstTier(['low', 'unknown'])).toBe('unknown')
    expect(worstTier(['unknown', 'high'])).toBe('high')
    expect(worstTier([])).toBe('unknown')
  })
})
