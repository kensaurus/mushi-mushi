/**
 * FILE: edge-accidental-imports.test.ts
 * PURPOSE: Two small imports once uploaded large modules with every function that used them
 *          (measured 2026-12-07 on the combined release 16 tree, api-loop 2.9 KB from its limit):
 *            - portfolioAccess came from portfolio.ts, so ten routes in four functions uploaded the
 *              portfolio, the recipe and its composer (about 74 KB in api-ext, 350 KB in api-loop
 *              together with the next one);
 *            - recordRun and RADAR_VULN_GATE came from radar/run.ts, so vulnerabilities uploaded the
 *              whole radar runner.
 *          They now live in api/routes/portfolio-access.ts and _shared/radar/record.ts. These checks
 *          keep the small modules small and keep their readers off the large ones.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FN = resolve(__dirname, '../../supabase/functions')
const read = (f: string) => readFileSync(resolve(FN, f), 'utf8')
const imports = (src: string) => [...src.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1])

describe('portfolioAccess apart from the portfolio route', () => {
  it('portfolio-access.ts imports none of the portfolio, recipe or composer modules', () => {
    for (const spec of imports(read('api/routes/portfolio-access.ts'))) {
      expect(spec, spec).not.toMatch(/\/(portfolio|recipe|recipe-compose|recipe-github|app-icon)\.ts$/)
    }
  })

  it('every route but portfolio.ts takes portfolioAccess from portfolio-access.ts', () => {
    const routes = readdirSync(resolve(FN, 'api/routes')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    const users = routes.filter((f) => f !== 'portfolio.ts' && f !== 'portfolio-access.ts' && /\bportfolioAccess\b/.test(read(`api/routes/${f}`)))
    expect(users.length).toBeGreaterThanOrEqual(10)
    for (const f of users) {
      const src = read(`api/routes/${f}`)
      expect(src, f).toContain("import { portfolioAccess } from './portfolio-access.ts'")
      expect(src, f).not.toMatch(/import \{[^}]*\bportfolioAccess\b[^}]*\} from '\.\/portfolio\.ts'/)
    }
  })

  it('portfolio.ts re-exports it, so its own readers are unchanged', () => {
    expect(read('api/routes/portfolio.ts')).toContain("export { portfolioAccess } from './portfolio-access.ts'")
  })
})

describe('storing a radar run apart from the runner', () => {
  it('record.ts imports only types, the database type and the evidence tiers (which import nothing), never the runner', () => {
    const specs = imports(read('_shared/radar/record.ts'))
    expect(specs.sort()).toEqual(['../db.ts', '../finding-evidence.ts', './types.ts'])
    const values = read('_shared/radar/record.ts').match(/^import \{(?! type).*$/gm)
    expect(values).toEqual(["import { capSuspected } from '../finding-evidence.ts'"])
    expect(imports(read('_shared/finding-evidence.ts'))).toEqual([])
  })

  it('run.ts re-exports recordRun, runStatus and RadarRunSummary, so its readers are unchanged', () => {
    expect(read('_shared/radar/run.ts')).toContain("export { recordRun, runStatus, type RadarRunSummary } from './record.ts'")
  })

  it('vulnerability readers never import the runner', () => {
    for (const f of ['api/routes/vulnerabilities.ts', '_shared/vuln-watch-db.ts', 'vuln-watch/index.ts', 'webhooks-github-indexer/index.ts']) {
      expect(read(f), f).not.toContain('radar/run.ts')
    }
  })
})
