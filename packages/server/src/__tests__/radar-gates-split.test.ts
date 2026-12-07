/**
 * FILE: radar-gates-split.test.ts
 * PURPOSE: The radar's gate names live in _shared/radar/gates.ts, apart from its runner (run.ts).
 *          api uploads portfolio.ts, which reads radar results by gate name; importing the names
 *          from run.ts made api upload the whole runner, about 316 KB of its budget (2026-12-07,
 *          api 21.6 KB from its 20 KB floor). Nothing api registers may import run.ts again.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as gates from '../../supabase/functions/_shared/radar/gates.ts'

const FN = resolve(__dirname, '../../supabase/functions')
const read = (f: string) => readFileSync(resolve(FN, f), 'utf8')

describe('radar gate names apart from the runner', () => {
  it('keeps the stored gate names unchanged', () => {
    expect([gates.RADAR_GATE, gates.RADAR_CI_GATE, gates.RADAR_VULN_GATE]).toEqual(['portfolio_radar', 'portfolio_radar_ci', 'portfolio_radar_vulns'])
  })

  it('gates.ts imports nothing, so it can never drag a module back into api', () => {
    expect(read('_shared/radar/gates.ts')).not.toMatch(/^\s*(import|export \{[^}]*\} from|export \* from)/m)
  })

  it('run.ts re-exports the same names, so its readers are unchanged', () => {
    const run = read('_shared/radar/run.ts')
    expect(run).toContain("from './gates.ts'")
    expect(run).toMatch(/export \{ RADAR_CI_GATE, RADAR_GATE, RADAR_VULN_GATE \}/)
    expect(run).not.toMatch(/export const RADAR_(CI_|VULN_)?GATE =/)
  })

  it('portfolio.ts, which api uploads, reads the names from gates.ts and never imports the runner', () => {
    const portfolio = read('api/routes/portfolio.ts')
    expect(portfolio).toContain("from '../../_shared/radar/gates.ts'")
    expect(portfolio).not.toContain('radar/run.ts')
  })
})
