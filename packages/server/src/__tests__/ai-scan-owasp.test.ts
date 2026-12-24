/**
 * OWASP Top 10 for LLM Applications, 2026 edition (release 8): every AI-scan
 * rule and probe cites a 2026 id with its edition, and findings stored with a
 * bare 2025 id read as the 2026 id (ai-scan/owasp.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OWASP_LLM_2025_TO_2026, owaspIds2026 } from '../../supabase/functions/_shared/ai-scan/owasp.ts'
import { AI_RULES } from '../../supabase/functions/_shared/ai-scan/core.ts'
import { PROBE_RULES } from '../../supabase/functions/_shared/ai-scan/probes.ts'

describe('the 2025 to 2026 map', () => {
  it('moves every entry where the 2026 edition put it', () => {
    expect(OWASP_LLM_2025_TO_2026).toEqual({
      LLM01: 'LLM01', // Prompt Injection
      LLM02: 'LLM02', // Sensitive Information Disclosure
      LLM03: 'LLM04', // Supply Chain
      LLM04: 'LLM05', // Data and Model Poisoning
      LLM05: 'LLM10', // Improper Output Handling
      LLM06: 'LLM03', // Excessive Agency
      LLM07: 'LLM08', // System Prompt Leakage -> Hidden Context Exposure
      LLM08: 'LLM09', // Vector and Embedding Weaknesses
      LLM09: 'LLM07', // Misinformation
      LLM10: 'LLM06', // Unbounded Consumption
    })
    // A permutation: no two 2025 entries land on one 2026 id.
    expect(new Set(Object.values(OWASP_LLM_2025_TO_2026)).size).toBe(10)
  })
})

describe('owaspIds2026', () => {
  it('reads a stored bare or :2025 id as its 2026 id, and keeps 2026 and agentic ids', () => {
    expect(owaspIds2026(['LLM06', 'ASI02'])).toEqual(['LLM03:2026', 'ASI02'])
    expect(owaspIds2026(['LLM07:2025'])).toEqual(['LLM08:2026'])
    expect(owaspIds2026(['LLM05'])).toEqual(['LLM10:2026'])
    expect(owaspIds2026(['LLM03:2026', 'LLM06'])).toEqual(['LLM03:2026'])
    expect(owaspIds2026([7, null, 'ASI09'] as unknown[])).toEqual(['ASI09'])
    expect(owaspIds2026(undefined)).toEqual([])
  })
})

describe('every rule cites the 2026 edition', () => {
  const ids = [...Object.values(AI_RULES), ...Object.values(PROBE_RULES)].flatMap((r) => [...(r as { owasp: readonly string[] }).owasp])
  it('no bare LLM id is left in the AI-scan rules or the probe rules', () => {
    expect(ids.length).toBeGreaterThan(20)
    for (const id of ids) expect(id, id).toMatch(/^(LLM\d{2}:2026|ASI\d{2})$/)
  })

  it('the CLI twin of the rules says the same', () => {
    const fn = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/ai-scan/core.ts'), 'utf8')
    const cli = readFileSync(resolve(__dirname, '../../../cli/src/ai-scan/core.ts'), 'utf8')
    expect(cli).toBe(fn)
  })

  it('excessive agency is LLM03:2026 now (it was LLM06 in 2025)', () => {
    expect((PROBE_RULES as Record<string, { owasp: readonly string[] }>)[Object.keys(PROBE_RULES).find((k) => (PROBE_RULES as Record<string, { owasp: readonly string[] }>)[k]!.owasp.includes('ASI02'))!]!.owasp).toContain('LLM03:2026')
  })
})

describe('the Endpoint probes table on the docs page Security', () => {
  it('names, row by row, the ids each probe cites', () => {
    const page = readFileSync(resolve(__dirname, '../../../../apps/docs/content/admin/security.mdx'), 'utf8')
    const rows = page.split('## Endpoint probes')[1]!.split('\n## ')[0]!.split('\n').filter((l) => l.startsWith('| ')).slice(2)
    const cited = rows.map((l) => l.split(' | ')[1]!.trim().split(', '))
    expect(cited).toEqual(Object.values(PROBE_RULES).map((r) => [...r.owasp]))
  })
})
