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
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FN = resolve(__dirname, '../../supabase/functions')
const read = (f: string) => readFileSync(resolve(FN, f), 'utf8')
const imports = (src: string) => [...src.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
/** Every file `entry` uploads: its relative imports, followed to the end. An import written in a comment names no file and is skipped, as the deploy does. */
const uploads = (entry: string) => {
  const seen = new Set<string>()
  const next = [entry]
  while (next.length) {
    const f = next.pop()!
    if (seen.has(f) || !existsSync(resolve(FN, f))) continue
    seen.add(f)
    for (const spec of imports(read(f)).filter((s) => s.startsWith('.'))) next.push(posix.join(posix.dirname(f), spec))
  }
  return seen
}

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

// 2026-12-24: `api` took one small function from each of two large modules, so it uploaded the recipe's
// drift rules, the quality gate and the screens comparison, which none of its routes use (80,800 bytes).
describe('sameCommit apart from the recipe drift rules', () => {
  it('same-commit.ts imports nothing, and api does not upload the drift rules', () => {
    expect(imports(read('_shared/same-commit.ts'))).toEqual([])
    const files = uploads('api/index.ts')
    expect(files).toContain('_shared/same-commit.ts')
    expect(files).not.toContain('_shared/recipe-drift.ts')
  })

  it('recipe-drift.ts passes it on, so its readers are unchanged', async () => {
    const small = await import('../../supabase/functions/_shared/same-commit.ts')
    const drift = await import('../../supabase/functions/_shared/recipe-drift.ts')
    expect(drift.sameCommit).toBe(small.sameCommit)
  })
})

describe('the risk rules apart from the quality gate', () => {
  it('quality-gate-risk.ts imports only the path and word lists, and api uploads neither the gate nor the screens comparison', () => {
    expect(imports(read('_shared/quality-gate-risk.ts')).sort()).toEqual(['./ai-scan/paths.ts', './check-config-paths.ts', './diff-secrets.ts', './risk-words.ts'])
    const files = uploads('api/index.ts')
    expect(files).toContain('_shared/quality-gate-risk.ts')
    for (const f of ['_shared/quality-gate.ts', '_shared/screen-pair.ts']) expect(files, f).not.toContain(f)
  })

  it('quality-gate.ts holds no second copy of the rules and passes them on, so its readers are unchanged', async () => {
    expect(read('_shared/quality-gate.ts')).not.toMatch(/HIGH_RISK|AREA_SEVERITY/)
    const risk = await import('../../supabase/functions/_shared/quality-gate-risk.ts')
    const gate = await import('../../supabase/functions/_shared/quality-gate.ts')
    for (const name of ['changeRisk', 'isUiPath', 'pathRisk', 'riskSeverity', 'STARTS_PROGRAMS'] as const) expect(gate[name], name).toBe(risk[name])
  })
})

// 2026-12-24 (BL-322): `api` and `api-ext` took four small functions from agent-adapters.ts, so they uploaded the
// module that starts cloud agents and what it imports (about 105,000 bytes), which none of their routes use.
describe('stopping an agent apart from starting one', () => {
  it('no api function uploads agent-adapters.ts', () => {
    for (const fn of ['api', 'api-ext', 'api-loop', 'api-more', 'api-repo', 'api-work']) expect(uploads(`${fn}/index.ts`), fn).not.toContain('_shared/agent-adapters.ts')
    expect(uploads('api/index.ts')).toContain('_shared/cloud-agent-stop.ts')
    // Skill pipelines, which stop their agents, run in api-work since 2027-01-01.
    expect(uploads('api-work/index.ts')).toContain('_shared/cloud-agent-stop.ts')
  })

  it('agent-adapters.ts passes them on, so its readers are unchanged', async () => {
    ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
    const small = await import('../../supabase/functions/_shared/cloud-agent-stop.ts')
    const adapters = await import('../../supabase/functions/_shared/agent-adapters.ts')
    for (const name of ['ALLOWED_AGENT_OVERRIDES', 'cancelCloudAgentAttempt', 'cursorKeyForRun', 'stopCursorAgentLatestRun', 'validateAgentOverride'] as const) expect(adapters[name], name).toBe(small[name])
  })
})
