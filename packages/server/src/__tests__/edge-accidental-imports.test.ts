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
import { posix, resolve } from 'node:path'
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

// 2026-12-24: inventory.ts and fullstack-audit.ts took loadLatestGateRuns from recipe-compose.ts, so
// api-ext uploaded the recipe composer and the design plane, which none of its routes use.
describe('the newest run of each gate apart from the recipe composer', () => {
  /** Every file `entry` uploads: its relative imports, followed to the end. */
  const uploads = (entry: string) => {
    const seen = new Set<string>()
    const next = [entry]
    while (next.length) {
      const f = next.pop()!
      if (seen.has(f)) continue
      seen.add(f)
      for (const spec of imports(read(f)).filter((s) => s.startsWith('.'))) next.push(posix.join(posix.dirname(f), spec))
    }
    return seen
  }

  it('latest-gate-runs.ts imports only the concurrency limit and the database type', () => {
    expect(imports(read('_shared/latest-gate-runs.ts')).sort()).toEqual(['./concurrency.ts', './db.ts'])
  })

  it('api-ext uploads neither the composer nor the design plane', () => {
    const files = uploads('api-ext/index.ts')
    expect(files).toContain('_shared/latest-gate-runs.ts')
    for (const f of ['api/routes/recipe-compose.ts', '_shared/design-plane.ts', '_shared/design-actions.ts', '_shared/fix-recipe-context.ts']) expect(files, f).not.toContain(f)
  })

  it('the modules that held these names pass them on, so their readers are unchanged', async () => {
    ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
    const small = await import('../../supabase/functions/_shared/latest-gate-runs.ts')
    const compose = await import('../../supabase/functions/api/routes/recipe-compose.ts')
    const plane = await import('../../supabase/functions/_shared/design-plane.ts')
    const actions = await import('../../supabase/functions/_shared/design-actions.ts')
    expect(compose.loadLatestGateRuns).toBe(small.loadLatestGateRuns)
    expect(compose.GATE_RUN_READ_CONCURRENCY).toBe(4)
    expect([plane.DESIGN_GATE, actions.DESIGN_SCAN_PHASE]).toEqual(['design_drift', 'scan'])
  })
})
