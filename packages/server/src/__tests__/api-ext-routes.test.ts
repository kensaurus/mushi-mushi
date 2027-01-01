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
// Whole-line comments out: an apostrophe in one (`// Screens' folder`) pairs with the next path's quote.
const api = fn('api/index.ts').replace(/^[ \t]*\/\/.*$/gm, '')
const ext = fn('api-ext/index.ts')
const loop = fn('api-loop/index.ts')
const more = fn('api-more/index.ts')
const repo = fn('api-repo/index.ts')
const work = fn('api-work/index.ts')

const MOVED: Array<{ file: string; register: string; count: number }> = [
  { file: 'modernization-health-super', register: 'registerModernizationHealthSuperRoutes', count: 9 },
  { file: 'qa-coverage', register: 'registerQaCoverageRoutes', count: 9 },
  { file: 'fullstack-audit', register: 'registerFullstackAuditRoutes', count: 2 },
  { file: 'pipeline', register: 'registerPipelineRoutes', count: 3 },
  { file: 'landing-visits', register: 'registerLandingVisitRoutes', count: 2 },
  { file: 'health-checks', register: 'registerHealthCheckRoutes', count: 1 },
  { file: 'kensaurus-ops', register: 'registerKensaurusOpsRoutes', count: 2 },
  // Moved from api-loop for its size budget (2026-12-04).
  { file: 'sentry-import', register: 'registerSentryImportRoutes', count: 1 },
  // ADR 0076: GET/PUT …/sentry/policy (one path) and POST /v1/admin/sentry/verdict-backfill.
  { file: 'sentry-policy', register: 'registerSentryPolicyRoutes', count: 2 },
  // Release 11, api upload budget: recipe change jobs, portfolio changes, org releases and
  // connector actions (the GET and POST share one path).
  { file: 'recipe-changes', register: 'registerRecipeChangeRoutes', count: 7 },
  // Release 15, api upload budget: Analytics reads and browser notifications.
  { file: 'events-admin', register: 'registerEventsAdminRoutes', count: 5 },
  { file: 'push', register: 'registerPushRoutes', count: 4 },
  // 2026-12-24, from api-more (its upload budget): the Signals tab's strip per screen.
  { file: 'signal-heat', register: 'registerSignalHeatRoutes', count: 1 },
  // 2026-12-24, back from api-loop (its upload budget): the Journey optimizer.
  { file: 'journeys', register: 'registerJourneyRoutes', count: 3 },
  // 2026-12-24, from api-more (its upload budget): the app switcher's per-app counts.
  { file: 'needs-you-counts', register: 'registerNeedsYouCountsRoutes', count: 2 },
]

// 2026-11-27: api-ext reached the deployment size limit (HTTP 413), so the
// loop's groups run in api-loop. api forwards them there, not to api-ext.
const LOOP: Array<{ file: string; register: string; count: number }> = [
  // 2026-12-07: api-more's upload budget (MB-106 batch): lessons and clusters (+ /v1/sync/lessons).
  { file: 'lessons', register: 'registerLessonsRoutes', count: 12 },
  // 2026-12-08: api-ext over its upload budget after ADR 0131/0132 (the org's accounts and domains,
  // and Home's "Where flow breaks" grid).
  { file: 'accounts-register', register: 'registerAccountsRegisterRoutes', count: 4 },
  { file: 'experience-heat', register: 'registerExperienceHeatRoutes', count: 1 },
  { file: 'fresh-eyes', register: 'registerFreshEyesRoutes', count: 6 },
  // 2026-12-02: + PUT/DELETE …/ux-scorecard-marks (one path), your verdict on a finding (R5).
  // 2026-12-07 (r14): + POST …/ux-scorecard/:runId/pictures, the Screens page hashing older pictures.
  { file: 'ux-scorecard', register: 'registerUxScorecardRoutes', count: 8 },
  { file: 'ux-timeline', register: 'registerUxTimelineRoutes', count: 6 },
  // Release 15, api upload budget.
  { file: 'ux-cloud', register: 'registerUxCloudRoutes', count: 1 },
  { file: 'ux-captures', register: 'registerUxCaptureRoutes', count: 1 },
  // Report 7e8b054a: a dropped folder reviewed by the server (read, start, stop).
  { file: 'ux-upload-review', register: 'registerUxUploadReviewRoutes', count: 3 },
  { file: 'personas', register: 'registerPersonaRoutes', count: 3 },
  { file: 'security-proof', register: 'registerSecurityProofRoutes', count: 5 },
  // 2026-11-30: api and api-ext over their upload budgets again, so rarely
  // called groups from both moved here (scripts/deploy-edge-function.test.mjs).
  { file: 'site-watch', register: 'registerSiteWatchRoutes', count: 2 },
  { file: 'store-ops', register: 'registerStoreOpsRoutes', count: 2 },
  { file: 'store-review-intake', register: 'registerStoreReviewIntakeRoutes', count: 3 },
  { file: 'connectors', register: 'registerConnectorRoutes', count: 4 },
  { file: 'vulnerabilities', register: 'registerVulnerabilityRoutes', count: 4 },
  // ADR 0095: the security check for Supabase apps (read, scan, verify, settings).
  { file: 'repo-housekeeping', register: 'registerRepoHousekeepingRoutes', count: 6 },
  { file: 'reporter-admin', register: 'registerReporterAdminRoutes', count: 8 },
  // 2026-12-02: the native config checks (ADR 0086) took api and api-ext past their budgets.
  { file: 'rewards', register: 'registerRewardsRoutes', count: 33 },
  { file: 'releases', register: 'registerReleasesRoutes', count: 7 },
  // 2026-12-02: Prompt Lab governance (ADR 0089) carries the golden sets and the eval core.
  { file: 'prompt-lab-governance', register: 'registerPromptGovernanceRoutes', count: 5 },
  // ADR 0093: link a Slack user to your Mushi account (GET/POST …/link, GET …/links, DELETE …/links/:id).
  { file: 'slack-link', register: 'registerSlackLinkRoutes', count: 3 },
  // ADR 0093: GET/PATCH /v1/org/:id/security and the three SSO domain paths (api size budget).
  { file: 'identity', register: 'registerIdentityRoutes', count: 4 },
  // 2026-12-02: the safety stops (ADR 0092) took api past its budget.
  { file: 'safety', register: 'registerSafetyRoutes', count: 9 },
  // 2026-12-02: the break-even card (ADR 0098).
  { file: 'break-even', register: 'registerBreakEvenRoutes', count: 6 },
  // 2026-12-04: the console's "Who fixes your bugs, and who pays" (/credits).
  { file: 'who-fixes', register: 'registerWhoFixesRoutes', count: 1 },
  // 2026-12-04: Screens "Check signed-in pages" (ADR 0110).
  { file: 'ux-capture-signed-in', register: 'registerUxCaptureSignedInRoutes', count: 1 },
  // ADR 0137: Screens' coverage map (an explore run's upload, the console's read); api-more was over its budget.
  { file: 'ux-capture-coverage', register: 'registerUxCaptureCoverageRoutes', count: 2 },
  // 2026-12-07 (MB-007, r15): Fix together and Start over (ADR 0111) and Ask for changes, from api-more,
  // so api-more keeps more than 20 KB of upload headroom.
  { file: 'fix-together', register: 'registerFixTogetherRoutes', count: 2 },
  { file: 'fix-ask', register: 'registerFixAskRoutes', count: 2 },
  // Release 16: who writes an app's fixes (GET and PUT, one path) and Who pays (#1417), beside the
  // dialogs that use them, so api-more keeps more than 20 KB of upload headroom.
  { file: 'fix-agent', register: 'registerFixAgentRoutes', count: 1 },
  // 2026-12-22: App videos, beside the release kit they share a bucket with; later that day their voices to compare.
  { file: 'project-videos', register: 'registerProjectVideoRoutes', count: 6 },
]

/**
 * 2026-12-04 r2: api, api-ext and api-loop were each within 60 KB of their upload budgets, with
 * more Security page work coming; the Security page's three groups moved to a fourth function.
 */
const MORE: Array<{ file: string; register: string; count: number }> = [
  // 2026-12-05: an organization's AI keys without an app (GET list, DELETE one); moved from api-loop at its budget.
  { file: 'org-byok-keys', register: 'registerOrgByokKeyRoutes', count: 2 },
  // ADR 0095 + 2026-12-04 POST …/decide (accept, fix later or reopen many findings at once).
  { file: 'security-check', register: 'registerSecurityCheckRoutes', count: 5 },
  // ADR 0101: the AI and agents scan (read, scan, settings, token report, the CLI push).
  { file: 'ai-scan', register: 'registerAiScanRoutes', count: 6 },
  // ADR 0107: endpoint probes (read, set up or remove, prove, run, "runs no tools"); ADR 0114: the QA mailbox's latest code.
  { file: 'ai-probes', register: 'registerAiProbeRoutes', count: 6 },
  // 2026-12-04 r2, api's upload budget: content quality (lessons moved on to api-loop, 2026-12-07).
  { file: 'content-quality', register: 'registerContentQualityRoutes', count: 8 },
  // ADR 0102: the quality gate and rollback (read, check again, approve, revert, roll back, policy, lift a freeze),
  // + ADR 0112 score a fix's screens and the scoring settings, + 2026-12-05 GET /v1/admin/quality/fixes (Ready to ship),
  // + ADR 0117 POST /v1/admin/quality/held-reverts (Keep the fix on a revert Mushi held for a person).
  { file: 'quality-gate', register: 'registerQualityGateRoutes', count: 11 },
  // ADR 0129: bug guards (coverage, a report's guards, retire one, the guard policy).
  { file: 'bug-guards', register: 'registerBugGuardRoutes', count: 4 },
  // ADR 0109: reading a Cursor key's usage meter on or off.
  { file: 'byok-usage-meter', register: 'registerByokUsageMeterRoutes', count: 1 },
  // ADR 0115: use the Supabase token saved for another app (list the candidates, reuse one).
  { file: 'supabase-token-reuse', register: 'registerSupabaseTokenReuseRoutes', count: 1 },
  // The Ops hub, from api-ext on 2026-12-05 (ADR 0120 took api-ext past its budget); + …/test-incident.
  { file: 'ops', register: 'registerOpsRoutes', count: 11 },
  // 2026-12-05 api-ext at its budget -> api-more: the design CI push, portfolio resources, recipe drift.
  { file: 'recipe-ingest', register: 'registerRecipeIngestRoutes', count: 5 },
  // 2026-12-05 api over its budget with release 5 -> api-more: MCP usage and org keys, the in-app assistant.
  { file: 'mcp-admin', register: 'registerMcpAdminRoutes', count: 8 },
  { file: 'sdk-assistant', register: 'registerSdkAssistantRoutes', count: 3 },
  // 2026-12-05 (g17): Screens' "Score the rest", api and api-loop at their upload budgets.
  { file: 'ux-scorecard-budget', register: 'registerUxScorecardBudgetRoutes', count: 1 },
  // The Costs page's AI stage table, under the /v1/admin/costs/* forward.
  { file: 'ai-stages', register: 'registerAiStageRoutes', count: 1 },
  { file: 'radar', register: 'registerRadarRoutes', count: 4 },
  { file: 'migration-progress', register: 'registerMigrationProgressRoutes', count: 3 },
  // Release 7.2 (2026-12-06): api within 11 KB of its budget; binding a Telegram chat and an
  // organization's app groups, both rarely called.
  { file: 'telegram-admin', register: 'registerTelegramAdminRoutes', count: 4 },
  { file: 'project-groups', register: 'registerProjectGroupRoutes', count: 3 },
  // r9: the app switcher's per-app Needs-you counts (one batch, the sidebar's rule).
  // r9: the tester program, moved from api at its upload budget.
  { file: 'community', register: 'registerCommunityRoutes', count: 5 },
  // 2026-12-24, from api-loop (its upload budget): the Ops alert rules sweep (ADR 0120).
  { file: 'ops-sweep', register: 'registerOpsSweepRoutes', count: 1 },
  // Release 8 (2026-12-06): api under 20 KB of its budget again; the A2A Tasks surface (SSE flows through the proxy).
  { file: 'a2a-tasks', register: 'registerA2ATaskRoutes', count: 4 },
  // Which Cursor accounts take turns stays here beside settings-research's key guards.
  { file: 'cursor-turns', register: 'registerCursorTurnsRoutes', count: 1 },
  // 2026-12-09, api and api-loop at their upload budgets:
  // the bug page's acceptance check (D20: read and make on one path, approve, the triage setting).
  { file: 'acceptance-checks', register: 'registerAcceptanceCheckRoutes', count: 3 },
]

// 2026-12-09: api-ext and api-more over their upload budgets, api-loop about 35 KB from its own.
// The groups that read or change an app's connected repo run in api-repo.
const REPO: Array<{ file: string; register: string; count: number }> = [
  // From api-more: the Codebase Atlas (api-ext before 2026-12-05).
  { file: 'codebase-understand', register: 'registerCodebaseUnderstandRoutes', count: 15 },
  // From api-more: the codebase diagram and its public page (api-loop before 2026-12-05), and the digest.
  { file: 'repo-diagram', register: 'registerRepoDiagramRoutes', count: 5 },
  { file: 'repo-digest', register: 'registerRepoDigestRoutes', count: 1 },
  // From api-ext: SDK upgrade PRs (start, in flight, lockfile helper, read, stream, merge, sync).
  { file: 'sdk-upgrade', register: 'registerSdkUpgradeRoutes', count: 7 },
  // 2026-12-24: one read for the Firecrawl table on /credits.
  { file: 'firecrawl-apps', register: 'registerFirecrawlAppsRoutes', count: 1 },
  // 2026-12-10, from api-loop (its upload budget, after the deploy timeline and the r3 batch): UX runs.
  { file: 'ux-runs', register: 'registerUxRunsRoutes', count: 6 },
  // 2026-12-14, from api (303 bytes under its budget before the money-path security fixes): plugins and the marketplace.
  { file: 'plugins-marketplace', register: 'registerPluginsMarketplaceRoutes', count: 8 },
  // 2026-12-14, from api (254 bytes under its upload budget): the AI key routes and Research,
  // split out of settings-research.ts.
  { file: 'byok-keys', register: 'registerByokKeysRoutes', count: 15 },
  { file: 'research', register: 'registerResearchRoutes', count: 5 },
  // 2026-12-16, from api-more (at its upload budget): Promise health, the owner's targets and the attention
  // budget (owner's console audit), whose debt reads held fixes through the quality gate's path rules.
  { file: 'promise-health', register: 'registerPromiseHealthRoutes', count: 7 },
  // 2026-12-16, from api-ext (at its upload budget once the attention gate joined dispatch.ts): the operator digest.
  { file: 'digest', register: 'registerDigestRoutes', count: 3 },
  // 2026-12-16, from api-ext (its upload budget, when the read-only audit steps took it past): skill runs.
  { file: 'skill-runs', register: 'registerSkillRunRoutes', count: 3 },
  // 2026-12-17, from api-loop (2.5 kB under its upload budget in batch 3): fine-tuning and its webhook.
  { file: 'fine-tuning', register: 'registerFineTuningRoutes', count: 9 },
  // 2026-12-17 (ADR 0146): the tester redemption switch, beside the setting guard.
  { file: 'redemption-switch', register: 'registerRedemptionSwitchRoutes', count: 1 },
  // 2026-12-17, from api (over its upload budget after batch 2): filing a report and adding evidence.
  { file: 'report-file', register: 'registerReportFileRoutes', count: 2 },
  // 2026-12-17, batch 5 upload budgets: from api and from api-ext.
  { file: 'evolution', register: 'registerEvolutionRoutes', count: 3 },
  { file: 'db-advisors', register: 'registerDbAdvisorsRoutes', count: 1 },
  // 2026-12-17, from api-more (before the route guard joins it): the growth funnel, the public JSON schemas and
  // an app's backend views.
  { file: 'growth', register: 'registerGrowthRoutes', count: 1 },
  { file: 'schemas', register: 'registerSchemaRoutes', count: 2 },
  { file: 'backend', register: 'registerBackendRoutes', count: 4 },
  // 2026-12-18, from api (batch 7 upload budget): the portfolio page's reads, GET only.
  { file: 'portfolio', register: 'registerPortfolioRoutes', count: 2 },
  // 2026-12-17, from api-loop (1.4 KB under its upload budget): export and erase for a data request (G-14).
  { file: 'dsar-actions', register: 'registerDsarActionRoutes', count: 2 },
  // 2026-12-22, from api-loop (its upload budget): the OpenAPI document.
  { file: 'openapi', register: 'registerOpenApiRoute', count: 2 },
  // 2026-12-22, from api-ext (over its upload budget): the tester marketplace, the free Production Check and
  // the org's bill imports; from api-more (at its budget): open pull requests.
  { file: 'tester-marketplace', register: 'registerTesterMarketplaceRoutes', count: 29 },
  { file: 'production-check', register: 'registerProductionCheckRoutes', count: 2 },
  { file: 'spend-ledger', register: 'registerSpendLedgerRoutes', count: 3 },
  { file: 'pull-requests', register: 'registerPullRequestRoutes', count: 2 },
  // 2026-12-23, from api (7 KB under its upload budget): the App Recipe and the design plane.
  { file: 'recipe', register: 'registerRecipeRoutes', count: 14 },
  // 2026-12-24, from api-loop (its upload budget): Who pays on the fix dialogs.
  { file: 'cursor-payers', register: 'registerCursorPayerRoutes', count: 1 },
  // 2026-12-25, from api (its upload budget): one gate finding, explained.
  { file: 'finding-explain', register: 'registerFindingExplainRoutes', count: 1 },
]

// 2026-12-25, from api-more (its upload budget): local workers, under the /v1/worker/* and /v1/admin/work/* forwards;
// and upkeep (ADR 0161), whose modules a claim loads.
const WORK: Array<{ file: string; register: string; count: number }> = [
  { file: 'work', register: 'registerWorkRoutes', count: 16 },
  { file: 'work-status', register: 'registerWorkStatusRoutes', count: 6 },
  { file: 'work-collapse', register: 'registerCodeAuditCollapseRoutes', count: 2 },
  { file: 'upkeep', register: 'registerUpkeepRoutes', count: 9 },
]

describe('route groups that run in api-work', () => {
  const patternsOf = (name: string) =>
    [...[...api.matchAll(new RegExp(`${name}\\(\\[([\\s\\S]*?)\\]\\)`, 'g'))].map((m) => m[1]).join(' ').matchAll(/'([^']+)'/g)].map((m) => m[1])
  const covers = (patterns: string[], p: string) => patterns.some((f) => f === p || (f.endsWith('/*') && p.startsWith(f.slice(0, -1))))
  const workPatterns = patternsOf('forwardToApiWork')
  const otherPatterns = ['Ext', 'Loop', 'More', 'Repo'].flatMap((name) => patternsOf(`forwardToApi${name}`))
  const pathsOf = (file: string) => [...new Set([...fn(`api/routes/${file}.ts`).matchAll(/app\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].map((m) => m[1]))]
  for (const g of WORK) {
    it(`api forwards every ${g.file} path to api-work, and only api-work registers the group`, () => {
      const paths = pathsOf(g.file)
      expect(paths).toHaveLength(g.count)
      for (const p of paths) expect(covers(workPatterns, p), p).toBe(true)
      // A leftover forward to another overflow function would catch the path first.
      for (const p of paths) expect(covers(otherPatterns, p), p).toBe(false)
      for (const index of [api, ext, loop, more, repo]) expect(index).not.toContain(`${g.register}(app)`)
    })
  }

  it('registers the workers (their status and backlog routes with them) and upkeep', () => {
    expect(work).toContain('registerWorkRoutes(app)')
    expect(work).toContain('registerUpkeepRoutes(app)')
    expect(fn('api/routes/work.ts')).toContain('registerWorkStatusRoutes(app, deps)')
    expect(fn('api/routes/work.ts')).toContain('registerCodeAuditCollapseRoutes(app as never, deps)')
  })

  // For one release, a worker behind the previous `api` reaches its routes through api-more (deploys and a
  // rollback of api alone). Upkeep needs none: no release served it elsewhere.
  it('api-more passes every worker path on to api-work', () => {
    const at = more.indexOf("proxyToFunction(c.req.raw, 'api-work', c.req.path.replace(/^\\/api-more(?=\\/)/, '')")
    expect(at).toBeGreaterThan(0)
    const passed = [...more.slice(more.lastIndexOf('for (const path of [', at), at).matchAll(/'(\/v1\/[^']+)'/g)].map((m) => m[1])
    for (const p of ['work', 'work-status', 'work-collapse', 'work-heartbeat'].flatMap(pathsOf)) expect(covers(passed, p), p).toBe(true)
  })

  it('Home reads the worker flags without loading the worker routes', () => {
    expect(fn('api/routes/project-home.ts')).toContain("from './work-flag-reads.ts'")
    expect(fn('api/routes/work-flag-reads.ts')).not.toMatch(/from '\.\/work|upkeep/)
  })

  it('api-work is declared like its siblings (no gateway JWT check; each route runs its own auth)', () => {
    const config = readFileSync(resolve(__dirname, '../../supabase/config.toml'), 'utf8')
    expect(config).toMatch(/\[functions\.api-work\]\s*\nverify_jwt = false/)
  })
})

describe('route groups that run in api-more', () => {
  const patternsOf = (name: string) =>
    [...[...api.matchAll(new RegExp(`${name}\\(\\[([\\s\\S]*?)\\]\\)`, 'g'))].map((m) => m[1]).join(' ').matchAll(/'([^']+)'/g)].map((m) => m[1])
  const covers = (patterns: string[], p: string) => patterns.some((f) => f === p || (f.endsWith('/*') && p.startsWith(f.slice(0, -1))))
  const morePatterns = patternsOf('forwardToApiMore')
  const otherPatterns = [...patternsOf('forwardToApiExt'), ...patternsOf('forwardToApiLoop'), ...patternsOf('forwardToApiRepo')]
  for (const g of MORE) {
    it(`api forwards every ${g.file} path to api-more, and only api-more registers the group`, () => {
      const src = fn(`api/routes/${g.file}.ts`)
      const paths = [...new Set([...src.matchAll(/(?:app|parent)\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].map((m) => m[1]))]
      expect(paths).toHaveLength(g.count)
      for (const p of paths) expect(covers(morePatterns, p), p).toBe(true)
      // A leftover api-ext or api-loop forward would catch the path first and 404 there.
      for (const p of paths) expect(covers(otherPatterns, p), p).toBe(false)
      expect(api).not.toContain(`${g.register}(app)`)
      expect(ext).not.toContain(`${g.register}(app)`)
      expect(loop).not.toContain(`${g.register}(app)`)
      expect(repo).not.toContain(`${g.register}(app)`)
      expect(more).toContain(`${g.register}(app)`)
    })
  }

  it('api forwards the whole /v1/admin/costs prefix to api-more, and only api-more registers it (2026-12-05)', () => {
    const src = fn('api/routes/costs.ts')
    expect(src).toContain("parent.route('/v1/admin/costs', r)")
    expect([...src.matchAll(/\br\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].map((m) => m[1]).sort()).toEqual(['/', '/price-override', '/reconciliation', '/stats', '/summary'])
    expect(api).toContain("forwardToApiMore(['/v1/admin/costs', '/v1/admin/costs/*'])")
    expect(otherPatterns.some((p) => p.startsWith('/v1/admin/costs'))).toBe(false)
    expect(api).not.toContain('registerCostsRoutes(app)')
    expect(ext).not.toContain('registerCostsRoutes(app)')
    expect(loop).not.toContain('registerCostsRoutes(app)')
    expect(more).toContain('registerCostsRoutes(app)')
  })

  it('the forward to api-more signs the caller IP like the other forwards', () => {
    expect(api).toMatch(/function forwardTo\(fn: 'api-ext' \| 'api-loop' \| 'api-more' \| 'api-repo' \| 'api-work'/)
    expect(api).toMatch(/function forwardToApiMore\(paths: string\[\]\): void \{\s*forwardTo\('api-more', paths\);/)
    expect(api).toContain("clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,")
  })

  it('api-more is declared like its siblings (no gateway JWT check; each route runs its own auth)', () => {
    const config = readFileSync(resolve(__dirname, '../../supabase/config.toml'), 'utf8')
    expect(config).toMatch(/\[functions\.api-more\]\s*\nverify_jwt = false/)
  })
})

describe('route groups that run in api-repo', () => {
  const patternsOf = (name: string) =>
    [...[...api.matchAll(new RegExp(`${name}\\(\\[([\\s\\S]*?)\\]\\)`, 'g'))].map((m) => m[1]).join(' ').matchAll(/'([^']+)'/g)].map((m) => m[1])
  const covers = (patterns: string[], p: string) => patterns.some((f) => f === p || (f.endsWith('/*') && p.startsWith(f.slice(0, -1))))
  const repoPatterns = patternsOf('forwardToApiRepo')
  const otherPatterns = [...patternsOf('forwardToApiExt'), ...patternsOf('forwardToApiLoop'), ...patternsOf('forwardToApiMore')]
  for (const g of REPO) {
    it(`api forwards every ${g.file} path to api-repo, and only api-repo registers the group`, () => {
      const src = fn(`api/routes/${g.file}.ts`)
      const paths = [...new Set([...src.matchAll(/(?:app|parent)\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].map((m) => m[1]))]
      expect(paths).toHaveLength(g.count)
      for (const p of paths) expect(covers(repoPatterns, p), p).toBe(true)
      // A leftover forward to another overflow function would catch the path first.
      for (const p of paths) expect(covers(otherPatterns, p), p).toBe(false)
      expect(api).not.toContain(`${g.register}(app)`)
      expect(ext).not.toContain(`${g.register}(app)`)
      expect(loop).not.toContain(`${g.register}(app)`)
      expect(more).not.toContain(`${g.register}(app)`)
      expect(repo).toContain(`${g.register}(app)`)
    })
  }

  // For one release, callers still on the previous `api` reach the moved groups through the function
  // that served them before (deploys and a rollback of api alone). A path missing here 404s then.
  it('api-more, api-ext and api-loop pass every moved path on to api-repo', () => {
    for (const [from, files] of [[more, ['codebase-understand', 'repo-diagram', 'repo-digest', 'promise-health', 'pull-requests']], [ext, ['sdk-upgrade', 'digest', 'skill-runs', 'tester-marketplace', 'production-check', 'spend-ledger']], [loop, ['ux-runs', 'dsar-actions', 'openapi', 'cursor-payers']]] as const) {
      expect(from).toContain("proxyToFunction(c.req.raw, 'api-repo'")
      const passed = [...from.matchAll(/'(\/(?:v1\/[^']+|openapi\.json))'/g)].map((m) => m[1])
      for (const f of files) {
        const src = fn(`api/routes/${f}.ts`)
        for (const [, p] of src.matchAll(/(?:app|parent)\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
          expect(covers(passed, p), `${f}: ${p}`).toBe(true)
        }
      }
    }
  })

  it('the function that served a group before passes it on to api-ext (2026-12-24)', () => {
    for (const [from, name, file] of [[more, 'api-more', 'signal-heat'], [more, 'api-more', 'needs-you-counts'], [loop, 'api-loop', 'journeys']] as const) {
      const at = from.indexOf("proxyToFunction(c.req.raw, 'api-ext'")
      expect(at, name).toBeGreaterThan(0)
      expect(from.slice(at)).toContain(`c.req.path.replace(/^\\/${name}(?=\\/)/, '')`)
      const passed = [...from.slice(0, at).matchAll(/'(\/v1\/[^']+)'/g)].map((m) => m[1])
      for (const [, p] of fn(`api/routes/${file}.ts`).matchAll(/app\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)) expect(passed, `${name}: ${p}`).toContain(p)
    }
  })

  it('api-loop passes the Ops sweep on to api-more for as long as pg_cron posts it there', () => {
    const cron = fn('../migrations/20261205600000_ops_alert_rules.sql')
    expect(cron).toContain("cron_http_post('api-loop/v1/internal/ops/sweep'")
    expect(loop).toContain("for (const path of ['/v1/internal/ops/sweep']) {")
    expect(loop).toContain("proxyToFunction(c.req.raw, 'api-more', c.req.path.replace(/^\\/api-loop(?=\\/)/, '')")
    expect(loop).not.toContain('registerOpsSweepRoutes')
  })

  it('the forward to api-repo signs the caller IP like the other forwards', () => {
    expect(api).toMatch(/function forwardToApiRepo\(paths: string\[\], methods\?: ForwardMethod\[\]\): void \{\s*forwardTo\('api-repo', paths, methods\);/)
  })

  it('forwards the legacy :provider key slots only for their own methods (2026-12-14)', () => {
    // An all-method forward of /v1/admin/byok/:provider, registered where settings-research's routes were,
    // would catch GET /v1/admin/byok/spend-down and PATCH /v1/admin/byok/ai-provider before api-ext's forwards.
    const src = fn('api/routes/byok-keys.ts')
    const methodsOf = (path: string) =>
      [...src.matchAll(/app\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)]
        .filter((m) => m[2] === path)
        .map((m) => m[1].toUpperCase())
        .sort()
    expect(methodsOf('/v1/admin/byok/:provider')).toEqual(['DELETE', 'PUT'])
    expect(methodsOf('/v1/admin/byok/:provider/test')).toEqual(['POST'])
    expect(api).toContain("forwardToApiRepo(['/v1/admin/byok/:provider'], ['PUT', 'DELETE']);")
    expect(api).toContain("forwardToApiRepo(['/v1/admin/byok/:provider/test'], ['POST']);")
    expect(api).toMatch(/if \(methods\) app\.on\(methods, path, forward\);\s*else app\.all\(path, forward\);/)
    // The forward sits before api-ext's, which is why its methods matter.
    expect(api.indexOf("forwardToApiRepo(['/v1/admin/byok/:provider']")).toBeLessThan(api.indexOf("'/v1/admin/byok/spend-down'"))
  })

  it('api-repo is declared like its siblings (no gateway JWT check; each route runs its own auth)', () => {
    const config = readFileSync(resolve(__dirname, '../../supabase/config.toml'), 'utf8')
    expect(config).toMatch(/\[functions\.api-repo\]\s*\nverify_jwt = false/)
  })
})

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
      expect(repo).not.toContain(`${g.register}(app)`)
      expect(loop).toContain(`${g.register}(app)`)
    })
  }

  it('the store and connector forwards are exact paths, so the org routes beside them reach their own function', () => {
    // A /store/* or /orgs/:orgId/* wildcard would swallow these.
    for (const p of loopPatterns.filter((f) => f.includes('/store') || f.includes('/orgs/'))) expect(p.endsWith('*'), p).toBe(false)
    expect(fn('api/routes/recipe-changes.ts')).toContain("'/v1/admin/orgs/:orgId/connector-actions'")
    // Release 11: recipe-changes.ts (connector actions included) is served by api-ext.
    expect(forwardedToExt('/v1/admin/orgs/:orgId/connector-actions')).toBe(true)
    // The approve, reject and execute routes are registered in a loop (a template path).
    expect(fn('api/routes/recipe-changes.ts')).toContain("for (const verb of ['approve', 'reject', 'execute'] as const)")
    for (const verb of ['approve', 'reject', 'execute']) {
      expect(forwardedToExt(`/v1/admin/orgs/:orgId/connector-actions/:actionId/${verb}`), verb).toBe(true)
    }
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

  it('api forwards the whole /v1/admin/skills prefix to api-work, and api-ext passes it on', () => {
    expect(fn('api/routes/skills.ts')).toContain("parent.route('/v1/admin/skills'")
    expect(api).toContain("forwardToApiWork(['/v1/admin/skills', '/v1/admin/skills/*'])")
    expect(api).not.toContain('registerSkillsRoutes(app)')
    expect(work).toContain('registerSkillsRoutes(app)')
    expect(ext).not.toContain('registerSkillsRoutes(app)')
    expect(ext).toContain("for (const path of ['/v1/admin/skills', '/v1/admin/skills/*',")
  })

  it('api forwards the portfolio funnel to api-work, and api-ext passes it on', () => {
    expect(fn('api/routes/portfolio-funnel.ts').match(/app\.(get|put)\('\/v1\/admin\/orgs\/:orgId\/funnel'/g)).toHaveLength(2)
    expect(api).toContain("forwardToApiWork(['/v1/admin/orgs/:orgId/funnel'])")
    expect(work).toContain('registerPortfolioFunnelRoutes(app)')
    expect(ext).not.toContain('registerPortfolioFunnelRoutes')
    expect(ext).toMatch(/for \(const path of \[[^\]]*'\/v1\/admin\/orgs\/:orgId\/funnel'\]\)/)
  })

  // 2026-11-11 audit: a forward is a second edge invocation. The runner push
  // and the worker heartbeat (each about one a minute per machine) are served
  // by `api` itself from small modules; api-ext (runner) and api-work (worker)
  // keep them for direct callers.
  it('api serves the runner push and the worker heartbeat itself, before any forward catches them', () => {
    expect(api).toContain('registerRunnerIngestRoute(app);')
    expect(api).toContain('registerWorkerHeartbeatRoute(app);')
    expect(api).not.toContain("'/v1/ingest/runner'")
    // Hono runs handlers in registration order: the heartbeat must come before the /v1/worker/* forward.
    expect(api.indexOf('registerWorkerHeartbeatRoute(app);')).toBeLessThan(api.indexOf("forwardToApiWork(['/v1/worker/*'"))
    expect(api).not.toContain('registerCiRoutes(app)')
    expect(api).not.toContain('registerWorkRoutes(app)')
    expect(ext).toContain('registerCiRoutes(app)')
    expect(ext).not.toContain('registerWorkRoutes(app)')
    expect(loop).not.toContain('registerWorkRoutes(app)')
    expect(more).not.toContain('registerWorkRoutes(app)')
    expect(work).toContain('registerWorkRoutes(app)')
    expect(fn('api/routes/ci.ts')).toContain('registerRunnerIngestRoute(app, deps)')
    expect(fn('api/routes/work.ts')).toContain('registerWorkerHeartbeatRoute(app, deps)')
  })
})
