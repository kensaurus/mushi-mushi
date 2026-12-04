/**
 * FILE: packages/server/src/__tests__/api-ext-routes.test.ts
 * PURPOSE: `api` went over Supabase's 5 MB deploy limit again on 2026-10-22
 *          (#571), so the Codebase Atlas, modernization / super-admin and
 *          agent-skills groups moved to `api-ext`. Every path those route
 *          files register must be forwarded by `api` and registered in
 *          `api-ext`, or the route 404s in production while tests pass.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const fn = (rel: string) => readFileSync(resolve(__dirname, '../../supabase/functions', rel), 'utf8')
const api = fn('api/index.ts')
const ext = fn('api-ext/index.ts')
const loop = fn('api-loop/index.ts')

const MOVED: Array<{ file: string; register: string; count: number }> = [
  { file: 'codebase-understand', register: 'registerCodebaseUnderstandRoutes', count: 15 },
  { file: 'modernization-health-super', register: 'registerModernizationHealthSuperRoutes', count: 9 },
  { file: 'qa-coverage', register: 'registerQaCoverageRoutes', count: 9 },
  { file: 'fullstack-audit', register: 'registerFullstackAuditRoutes', count: 2 },
  { file: 'pipeline', register: 'registerPipelineRoutes', count: 3 },
  { file: 'landing-visits', register: 'registerLandingVisitRoutes', count: 2 },
  { file: 'health-checks', register: 'registerHealthCheckRoutes', count: 1 },
  { file: 'recipe-ingest', register: 'registerRecipeIngestRoutes', count: 5 },
  { file: 'spend-ledger', register: 'registerSpendLedgerRoutes', count: 3 },
  { file: 'ops', register: 'registerOpsRoutes', count: 10 },
  { file: 'accounts-register', register: 'registerAccountsRegisterRoutes', count: 4 },
  { file: 'kensaurus-ops', register: 'registerKensaurusOpsRoutes', count: 1 },
  // Moved from api-loop for its size budget (2026-12-04).
  { file: 'sentry-import', register: 'registerSentryImportRoutes', count: 1 },
  // ADR 0076: GET/PUT …/sentry/policy (one path) and POST /v1/admin/sentry/verdict-backfill.
  { file: 'sentry-policy', register: 'registerSentryPolicyRoutes', count: 2 },
  // ADR 0107: endpoint probes (read, set up or remove, prove, run); api-loop upload budget.
  { file: 'ai-probes', register: 'registerAiProbeRoutes', count: 4 },
]

// 2026-11-27: api-ext reached the deployment size limit (HTTP 413), so the
// loop's groups run in api-loop. api forwards them there, not to api-ext.
const LOOP: Array<{ file: string; register: string; count: number }> = [
  { file: 'ux-runs', register: 'registerUxRunsRoutes', count: 6 },
  { file: 'fresh-eyes', register: 'registerFreshEyesRoutes', count: 6 },
  // 2026-12-02: + PUT/DELETE …/ux-scorecard-marks (one path), your verdict on a finding (R5).
  { file: 'ux-scorecard', register: 'registerUxScorecardRoutes', count: 7 },
  { file: 'ux-timeline', register: 'registerUxTimelineRoutes', count: 6 },
  { file: 'ux-captures', register: 'registerUxCaptureRoutes', count: 1 },
  { file: 'personas', register: 'registerPersonaRoutes', count: 3 },
  { file: 'security-proof', register: 'registerSecurityProofRoutes', count: 5 },
  { file: 'fine-tuning', register: 'registerFineTuningRoutes', count: 9 },
  // 2026-11-30: api and api-ext over their upload budgets again, so rarely
  // called groups from both moved here (scripts/deploy-edge-function.test.mjs).
  { file: 'site-watch', register: 'registerSiteWatchRoutes', count: 2 },
  { file: 'store-ops', register: 'registerStoreOpsRoutes', count: 2 },
  { file: 'store-review-intake', register: 'registerStoreReviewIntakeRoutes', count: 3 },
  { file: 'connectors', register: 'registerConnectorRoutes', count: 4 },
  { file: 'vulnerabilities', register: 'registerVulnerabilityRoutes', count: 4 },
  // ADR 0095: the security check for Supabase apps (read, scan, verify, settings).
  // 2026-12-04: + POST …/decide (accept, fix later or reopen many findings at once).
  { file: 'security-check', register: 'registerSecurityCheckRoutes', count: 5 },
  // ADR 0101: the AI and agents scan (read, scan, settings, token report, the CLI push).
  { file: 'ai-scan', register: 'registerAiScanRoutes', count: 5 },
  { file: 'repo-housekeeping', register: 'registerRepoHousekeepingRoutes', count: 6 },
  // 2026-12-01: api over its budget once the Sentry intake guard (ADR 0076) landed.
  { file: 'repo-diagram', register: 'registerRepoDiagramRoutes', count: 5 },
  { file: 'reporter-admin', register: 'registerReporterAdminRoutes', count: 8 },
  // 2026-12-01: api-ext within ~17 KB of its budget after b5; the Journey optimizer moved from it.
  { file: 'journeys', register: 'registerJourneyRoutes', count: 3 },
  // 2026-12-02: the native config checks (ADR 0086) took api and api-ext past their budgets.
  // work.ts (with work-status and work-collapse) moved from api-ext under the /v1/worker/* and /v1/admin/work/* forwards.
  { file: 'work', register: 'registerWorkRoutes', count: 13 },
  { file: 'rewards', register: 'registerRewardsRoutes', count: 33 },
  { file: 'releases', register: 'registerReleasesRoutes', count: 7 },
  { file: 'openapi', register: 'registerOpenApiRoute', count: 2 },
  // 2026-12-02: Prompt Lab governance (ADR 0089) carries the golden sets and the eval core.
  { file: 'prompt-lab-governance', register: 'registerPromptGovernanceRoutes', count: 5 },
  // 2026-12-02: DSAR export/erase (G-14) added with api ~8 KB under its budget.
  { file: 'dsar-actions', register: 'registerDsarActionRoutes', count: 2 },
  // ADR 0093: link a Slack user to your Mushi account (GET/POST …/link, GET …/links, DELETE …/links/:id).
  { file: 'slack-link', register: 'registerSlackLinkRoutes', count: 3 },
  // ADR 0093: GET/PATCH /v1/org/:id/security and the three SSO domain paths (api size budget).
  { file: 'identity', register: 'registerIdentityRoutes', count: 4 },
  // 2026-12-02: the safety stops (ADR 0092) took api past its budget.
  { file: 'safety', register: 'registerSafetyRoutes', count: 5 },
  // 2026-12-02: the break-even card (ADR 0098).
  { file: 'break-even', register: 'registerBreakEvenRoutes', count: 6 },
  // 2026-12-04: the console's "Who fixes your bugs, and who pays" (/credits).
  { file: 'who-fixes', register: 'registerWhoFixesRoutes', count: 1 },
]

describe('route groups that run in api-loop', () => {
  const loopForwards = [...api.matchAll(/forwardToApiLoop\(\[([\s\S]*?)\]\)/g)].map((m) => m[1]).join(' ')
  const loopPatterns = [...loopForwards.matchAll(/'([^']+)'/g)].map((m) => m[1])
  // A forward ending in /* covers every path under its prefix (Hono wildcard).
  const forwardedToLoop = (p: string) => loopPatterns.some((f) => f === p || (f.endsWith('/*') && p.startsWith(f.slice(0, -1))))
  const extForwards = [...api.matchAll(/forwardToApiExt\(\[([\s\S]*?)\]\)/g)].map((m) => m[1]).join(' ')
  const extPatterns = [...extForwards.matchAll(/'([^']+)'/g)].map((m) => m[1])
  const forwardedToExt = (p: string) => extPatterns.some((f) => f === p || (f.endsWith('/*') && p.startsWith(f.slice(0, -1))))
  for (const g of LOOP) {
    it(`api forwards every ${g.file} path to api-loop, and only api-loop registers the group`, () => {
      const src = fn(`api/routes/${g.file}.ts`)
      const paths = [...new Set([...src.matchAll(/(?:app|parent)\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].map((m) => m[1]))]
      expect(paths).toHaveLength(g.count)
      for (const p of paths) expect(forwardedToLoop(p), p).toBe(true)
      // A leftover api-ext forward would catch the path first and 404 there.
      for (const p of paths) expect(forwardedToExt(p), p).toBe(false)
      expect(api).not.toContain(`${g.register}(app)`)
      expect(ext).not.toContain(`${g.register}(app)`)
      expect(loop).toContain(`${g.register}(app)`)
    })
  }

  it('the store and connector forwards are exact paths, so the routes api keeps beside them still reach api', () => {
    // A /store/* or /orgs/:orgId/* wildcard would swallow these.
    for (const p of loopPatterns.filter((f) => f.includes('/store') || f.includes('/orgs/'))) expect(p.endsWith('*'), p).toBe(false)
    expect(fn('api/routes/recipe-changes.ts')).toContain("'/v1/admin/orgs/:orgId/connector-actions'")
    expect(api).toContain('registerRecipeChangeRoutes(app)')
    expect(forwardedToLoop('/v1/admin/orgs/:orgId/connector-actions')).toBe(false)
  })

  it('api forwards every release-kit path to api-loop through the release prefix', () => {
    expect(loopForwards).toContain("'/v1/admin/projects/:id/releases/:rid/*'")
    expect(ext).not.toContain('registerReleaseKitRoutes(app)')
    expect(loop).toContain('registerReleaseKitRoutes(app)')
  })
})

describe('route groups that run in api-ext', () => {
  for (const g of MOVED) {
    it(`api forwards every ${g.file} path, and api-ext registers the group`, () => {
      const src = fn(`api/routes/${g.file}.ts`)
      const paths = [...new Set([...src.matchAll(/(?:app|parent)\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].map((m) => m[1]))]
      expect(paths).toHaveLength(g.count)
      for (const p of paths) expect(api, p).toContain(`'${p}'`)
      expect(api).not.toContain(`${g.register}(app)`)
      expect(ext).toContain(`${g.register}(app)`)
    })
  }

  it('api forwards the whole /v1/admin/skills prefix, and api-ext registers it', () => {
    expect(fn('api/routes/skills.ts')).toContain("parent.route('/v1/admin/skills'")
    expect(api).toContain("forwardToApiExt(['/v1/admin/skills', '/v1/admin/skills/*'])")
    expect(api).not.toContain('registerSkillsRoutes(app)')
    expect(ext).toContain('registerSkillsRoutes(app)')
  })

  // 2026-11-11 audit: a forward is a second edge invocation. The runner push
  // and the worker heartbeat (each about one a minute per machine) are served
  // by `api` itself from small modules; api-ext (runner) and api-loop (worker)
  // keep them for direct callers.
  it('api serves the runner push and the worker heartbeat itself, before any forward catches them', () => {
    expect(api).toContain('registerRunnerIngestRoute(app);')
    expect(api).toContain('registerWorkerHeartbeatRoute(app);')
    expect(api).not.toContain("'/v1/ingest/runner'")
    // Hono runs handlers in registration order: the heartbeat must come before the /v1/worker/* forward.
    expect(api.indexOf('registerWorkerHeartbeatRoute(app);')).toBeLessThan(api.indexOf("forwardToApiLoop(['/v1/worker/*'"))
    expect(api).not.toContain('registerCiRoutes(app)')
    expect(api).not.toContain('registerWorkRoutes(app)')
    expect(ext).toContain('registerCiRoutes(app)')
    expect(ext).not.toContain('registerWorkRoutes(app)')
    expect(loop).toContain('registerWorkRoutes(app)')
    expect(fn('api/routes/ci.ts')).toContain('registerRunnerIngestRoute(app, deps)')
    expect(fn('api/routes/work.ts')).toContain('registerWorkerHeartbeatRoute(app, deps)')
  })
})
