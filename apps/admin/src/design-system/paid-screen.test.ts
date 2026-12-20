/**
 * Paid screens hold to one rule (docs/DESIGN-SYSTEM.md, "Paid screens", 2026-12-17). The owner said
 * the apps' billing pages "look like scam pages"; this is the cheap, source-level part of the fix.
 *
 * In the billing components and the Billing page:
 * - no looping or attention motion (`animate-*`) and no all-caps labels (`uppercase`);
 * - plans are named by their display names; "Pro" is a retired name (the `pro` id is Studio);
 * - no compliance claim beyond the public pricing page: SOC 2 is "evidence collection, not a
 *   certification", so no AICPA mapping, "auditor-ready" or "pre-mapped" promise;
 * - no unsourced popularity claim ("Most popular", "Best value").
 * Comments are ignored; only code and copy are read.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')
const BILLING = join(SRC, 'components', 'billing')

const PAID_FILES = [
  ...readdirSync(BILLING)
    .filter((n) => /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n))
    .map((n) => join(BILLING, n)),
  join(SRC, 'pages', 'BillingPage.tsx'),
]

/** Source with block comments, JSX comments and line comments blanked (line numbers kept). */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\w])\/\/[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length))
}

const RULES: Array<{ name: string; pattern: RegExp }> = [
  { name: 'looping or attention motion (animate-*)', pattern: /\banimate-[a-z]/ },
  { name: 'all-caps label (uppercase)', pattern: /\buppercase\b/ },
  { name: 'retired plan name "Pro"', pattern: /\bPro\b/ },
  { name: 'compliance overclaim', pattern: /AICPA|auditor-ready|pre-mapped/i },
  // Nothing sources a popularity claim (paid-trust 2026-12-17).
  { name: 'unsourced popularity claim', pattern: /most popular|best value|bestseller/i },
  // Billing screen review 2026-12-18: words a buyer should not have to decode, and Mushi Mushi's own
  // AI cost shown as if it were the customer's bill.
  { name: 'internal cost or jargon on a paid screen', pattern: /\bCOGS\b|truth layer|Predictability controls|\bBilled reports\b/i },
]

function paidScreenFindings(source: string): Array<{ line: number; rule: string }> {
  const out: Array<{ line: number; rule: string }> = []
  withoutComments(source)
    .split('\n')
    .forEach((text, i) => {
      for (const r of RULES) if (r.pattern.test(text)) out.push({ line: i + 1, rule: r.name })
    })
  return out
}

describe('paid screens', () => {
  it('reads the billing components and the Billing page', () => {
    expect(PAID_FILES.length).toBeGreaterThan(10)
  })

  it('have no pressure motion, all-caps labels, retired plan names or compliance overclaims', () => {
    const findings = PAID_FILES.flatMap((file) =>
      paidScreenFindings(readFileSync(file, 'utf8')).map(
        (f) => `${relative(SRC, file).split(sep).join('/')}:${f.line} ${f.rule}`,
      ),
    )
    expect(findings).toEqual([])
  })

  it('catches each rule and ignores comments', () => {
    expect(paidScreenFindings('<Btn className="motion-safe:animate-pulse" />')).toHaveLength(1)
    expect(paidScreenFindings("label: 'Switch to Pro'")).toHaveLength(1)
    expect(paidScreenFindings("bullets: ['Pre-mapped to AICPA TSC.']")).toHaveLength(1)
    expect(paidScreenFindings('<p className="uppercase">x</p>')).toHaveLength(1)
    expect(paidScreenFindings('<Badge>Most popular</Badge>')).toHaveLength(1)
    expect(paidScreenFindings("label: 'LLM COGS · month'")).toHaveLength(1)
    expect(paidScreenFindings('export function BillingPredictabilityControls() {')).toEqual([])
    expect(paidScreenFindings('// shown as Pro instead of Studio')).toEqual([])
    expect(paidScreenFindings('{/* the old Pro tier */}')).toEqual([])
    expect(paidScreenFindings("const url = 'https://example.com/Pro'")).toHaveLength(1)
  })
})
