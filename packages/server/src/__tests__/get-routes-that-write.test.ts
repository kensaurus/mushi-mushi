/**
 * A GET should only read. Some do a little more: they stamp a key as used, close a run that stopped
 * answering, or refresh what the page shows. Each of those is listed here with its reason. A GET
 * route that can reach a write, an AI call or one of our functions and is on no list fails, and so
 * does an entry that nothing reaches any more.
 *
 * "Who may change the app" means the reader gets what is stored and starts nothing
 * (readers-start-nothing.test.ts, app-access.ts, viewer-gate.ts viewerOnly).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { getRouteEffects, writingRpcs, type GetRoute } from './__stubs__/route-effects.ts'

/** Bookkeeping any route may do, by the one function that does it. */
const ANYWHERE: Record<string, string> = {
  'update project_api_keys by noteRevokedKeyUse': 'when a revoked key was last tried',
  'rpc record_api_key_origin by recordSdkOrigin': 'when and from where a key was last used',
  'upsert project_sdk_observations by upsertProjectSdkObservation': 'which SDK version an app runs',
  'rpc upsert_setup_funnel_event by writeFunnelEvent': 'a setup step reached',
  'insert product_events by writeProductEvent': 'our own product events',
  'upsert end_users by resolveSelfEndUser': 'the person behind our own product events',
  'upsert end_users by verifyEndUserToken': 'an app user, first seen with a signed token',
  'update end_users by markJwtVerified': 'an app user, seen with a signed token',
  'upsert jwks_cache by getJwks': "the app's public signing keys, kept for a while",
  'update byok_keys by reactivateKey': 'a paused AI key whose pause is over',
  'update byok_keys by markKeyUsed': 'when an AI key was last used',
  'insert byok_audit_log by markKeyUsed': 'when an AI key was last used',
  'update project_settings by markKeyUsed': 'when an AI key was last used (older keys)',
  'update project_settings by failOverRejectedKey': 'an AI key its provider refused',
  'upsert ci_commit_trees by keepTrees': 'which file tree a commit has, as GitHub said it',
  'insert llm_invocations by writeInvocation': 'the log of AI calls',
  'upsert wallet_debit_dead_letters by recordLostRevenue': 'an AI call that could not be charged',
  'rpc scoped_rate_limit_claim by overSdkReadBudget': 'a rate limit',
  'rpc scoped_rate_limit_claim by claimIpRateLimit': 'a rate limit',
  'rpc scoped_rate_limit_claim by claimIngestBudget': 'a rate limit',
  'rpc scoped_rate_limit_claim by claimDigestBuild': 'a rate limit',
  'rpc scoped_rate_limit_claim by authorizeEndUserPrivacyAccess': 'a rate limit',
}

const MAY_CHANGE = 'only for who may change the app: '
/** Everything else, by route: what it can do and why that is right. */
const BY_ROUTE: Record<string, [why: string, ...effects: string[]]> = {
  // For who may change the app; a reader gets what is stored.
  '/v1/admin/projects/:id/home': [`${MAY_CHANGE}a fresh screenshot of the site; the last setup check is kept for everyone`, 'upsert THUMBNAIL_TABLE', 'update THUMBNAIL_TABLE', 'storage upload', 'storage remove', 'upsert setup_gap_results'],
  '/v1/admin/reports/:id': [`${MAY_CHANGE}the report is marked as seen, and similar code is looked up`, 'update reports', 'AI createEmbedding'],
  '/v1/admin/reports/:id/fix-context': [`${MAY_CHANGE}similar code is looked up`, 'AI createEmbedding'],
  '/v1/admin/projects/:id/codebase/digest': [`${MAY_CHANGE}a digest nobody made yet`, 'AI createEmbedding', 'upsert repo_digest_cache', 'delete repo_digest_cache'],
  '/v1/admin/projects/:id/codebase/summary': [`${MAY_CHANGE}a summary nobody made yet`, 'AI generateText', 'AI messages.create', 'upsert project_codebase_summaries'],
  '/v1/admin/projects/:id/codebase/tour': [`${MAY_CHANGE}a tour nobody made yet`, 'AI generateText', 'AI messages.create', 'upsert project_codebase_tours'],
  '/v1/admin/projects/:id/codebase/domains': [`${MAY_CHANGE}a map nobody made yet`, 'AI generateText', 'AI messages.create', 'upsert project_codebase_domains'],
  '/v1/admin/ci/cost-fixes/:id': [`${MAY_CHANGE}a job that got stuck runs again, and an open pull request is looked up`, 'calls ci-cost-fix-worker', 'update ci_cost_fix_jobs'],
  '/v1/admin/ci/cost-fix-bundles/:id': [`${MAY_CHANGE}as one fix`, 'calls ci-cost-fix-worker', 'update ci_cost_fix_jobs'],
  '/v1/admin/projects/:pid/sdk-upgrade/in-flight': [`${MAY_CHANGE}a waiting upgrade starts`, 'update sdk_upgrade_jobs'],
  '/v1/admin/projects/:pid/sdk-upgrade/:id/stream': [`${MAY_CHANGE}a waiting upgrade starts`, 'update sdk_upgrade_jobs'],
  '/v1/admin/fixes/:id/timeline': [`${MAY_CHANGE}a review found on GitHub is kept, and the fix goes back into the merge queue`, 'upsert fix_attention_events', 'update fix_merge_queue'],
  '/v1/admin/projects/:id/releases/:rid/kit': [`${MAY_CHANGE}the first look makes the kit`, 'insert release_kits'],
  '/v1/admin/mcp/test-connection': [`${MAY_CHANGE}a key made for the test and deleted after it`, 'insert project_api_keys', 'calls mcp', 'delete project_api_keys'],
  '/v1/admin/linear-oauth/authorize': ['only for owners and admins, asked again when the sign-in comes back: its one-time code', 'insert linear_oauth_states'],
  // Tidying the app's own rows. No cost, and the same whoever looks.
  '/v1/admin/projects/:pid/fresh-eyes': ['a run that stopped answering is closed', 'update ux_runs', 'rpc release_llm_run_reservation'],
  '/v1/admin/projects/:pid/ux-captures/automation': ['a run that stopped answering is closed', 'update work_claims', 'update ux_runs', 'rpc release_llm_run_reservation'],
  '/v1/admin/projects/:pid/ux-captures/signed-in': ['a run that stopped answering is closed', 'update work_claims', 'update ux_runs', 'rpc release_llm_run_reservation'],
  '/v1/admin/projects/:id/repo-cleanup': ['a clean-up that was cut off is closed, and that is on the record', 'update connector_actions', 'update repo_housekeeping_items', 'insert org_audit_events'],
  '/v1/admin/projects/:id/journeys': ["a site scan's next step is stored, old scans go", 'update site_structure_scans', 'delete site_structure_scans'],
  '/v1/admin/ci/overview': ['CI runs are fetched, once for everyone looking', 'rpc ci_claim_live_sync', 'upsert ci_runners', 'update ci_runners', 'upsert ci_jobs', 'update ci_jobs'],
  '/v1/admin/projects/:pid/ux-runs/:runId/pull-request': ['a pull request merged on GitHub is kept as merged', 'update ux_runs'],
  '/v1/admin/merge-queue': ['a pull request closed on GitHub leaves the queue', 'update fix_merge_queue'],
  '/v1/admin/modernization': ['a finding whose fix shipped is closed', 'update modernization_findings'],
  '/v1/admin/projects/:id/quality-policy': ['a release freeze ends once its revert is merged', 'update release_rollbacks'],
  '/v1/admin/orgs/:orgId/portfolio': ["an app's icon and store name", 'update projects', 'insert audit_logs'],
  '/v1/admin/projects/:id/cursor-payers': ['the list of models, kept for a while', 'upsert model_router_catalog', 'delete model_router_catalog'],
  '/v1/admin/projects/:id/fix-roles': ['the list of models, kept for a while', 'upsert model_router_catalog', 'delete model_router_catalog'],
  '/v1/admin/health-checks': ['the last setup check', 'upsert setup_gap_results'],
  '/v1/admin/setup-gaps': ['the last setup check', 'upsert setup_gap_results'],
  // One person's own sign-in, invitation or link.
  '/v1/mcp-oauth/authorize': ["the start of an editor's sign-in", 'insert mcp_oauth_requests', 'insert mcp_oauth_clients', 'update mcp_oauth_clients'],
  '/v1/mcp-oauth/request': ["an editor's sign-in that ran out of time", 'update mcp_oauth_requests'],
  '/v1/invitations/preview': ['when an invitation was first opened', 'update invitations'],
  '/v1/admin/me/person-proof': ['a note to yourself about a new way to sign in', 'rpc note_person_factor_alert', 'rpc mark_person_factor_alerted'],
  '/v1/public/production-check/:id': ['a check that ran out of time', 'update production_checks'],
  // A signed way back from another service.
  '/v1/webhooks/slack/oauth-callback': ['Slack sends the person back; their role is read again', 'upsert project_settings'],
  '/v1/webhooks/github/app-installation': ['GitHub sends the person back after an install', 'update project_repos', 'upsert project_settings'],
  '/v1/admin/audit/export': ['an export is itself on the record', 'insert audit_logs'],
  // Can be reached, does not happen on this route.
  '/v1/admin/projects/:id/held-fixes/sample': ['stores a review only when it asked GitHub, and this one never asks', 'upsert fix_attention_events'],
  '/v1/admin/projects/:id/store/reviews': ["reads the store connections; the intake's other parts belong to its POST", 'upsert processing_queue', 'update processing_queue', 'calls fast-filter'],
}
/** Handed over whole to a function that only reads with it. */
const NOT_FOLLOWED = ['defaultRecipeDeps']

const SUPABASE = resolve(__dirname, '../../supabase')
/** `route: effect (way)` for what is on no list. */
function unlisted(routes: GetRoute[]): string[] {
  return routes.flatMap((r) =>
    [...r.effects].filter(([effect, way]) => !((`${effect} by ${way.split(' > ').pop()}`) in ANYWHERE) && !BY_ROUTE[r.path]?.slice(1).includes(effect)).map(([effect, way]) => `${r.path} (${r.at}): ${effect}, through ${way}`),
  )
}

it('every GET route that can do more than read is on a list, with its reason', () => {
  const routes = getRouteEffects(resolve(SUPABASE, 'functions'), writingRpcs(resolve(SUPABASE, 'migrations')), NOT_FOLLOWED)
  expect(routes.length).toBeGreaterThan(500)
  expect(unlisted(routes)).toEqual([])
  // An entry nothing reaches any more would hide the next route that does.
  const reached = new Set(routes.flatMap((r) => [...r.effects].flatMap(([effect, way]) => [`${effect} by ${way.split(' > ').pop()}`, `${r.path} ${effect}`])))
  const listed = [...Object.keys(ANYWHERE), ...Object.entries(BY_ROUTE).flatMap(([path, [, ...effects]]) => effects.map((e) => `${path} ${e}`))]
  expect(listed.filter((x) => !reached.has(x))).toEqual([])
}, 60_000)

it('finds a write in the handler, behind imports and injected functions, and not under a name of its own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'route-effects-'))
  try {
    mkdirSync(join(dir, 'api/routes'), { recursive: true })
    mkdirSync(join(dir, '_shared'))
    writeFileSync(join(dir, '_shared/store.ts'), "export async function keep(db) { await db.from('kept').upsert({}) }\nexport const claim = (db) => db.rpc('take_one')\n")
    writeFileSync(join(dir, '_shared/index.ts'), "export { keep as store } from './store.ts'\n")
    writeFileSync(join(dir, 'api/routes/new.ts'), `
      import { store } from '../../_shared/index.ts'
      import { claim } from '../../_shared/store.ts'
      const defaultDeps = { save: async (db) => store(db), other: (db) => db.from('never').delete() }
      export function register(app, deps = defaultDeps) {
        app.get('/v1/new/direct', auth, async (c) => { await db.from('things').insert({}); return c.json({}) })
        app.get('/v1/new/deps', auth, async (c) => c.json(await deps.save(db)))
        app.get('/v1/new/lazy', auth, async (c) => { const { claim: take } = await import('../../_shared/store.ts'); return take(db) })
        app.get('/v1/new/reads', auth, async (c) => { const claim = await db.from('things').select('id'); return c.json(claim) })
        app.post('/v1/new/direct', auth, async () => db.from('posted').insert({}))
      }`)
    const found = Object.fromEntries(getRouteEffects(dir, new Set(['take_one'])).map((r) => [r.path, [...r.effects.keys()]]))
    expect(found).toEqual({ '/v1/new/direct': ['insert things'], '/v1/new/deps': ['upsert kept'], '/v1/new/lazy': ['rpc take_one'], '/v1/new/reads': [] })
    expect(unlisted(getRouteEffects(dir, new Set(['take_one'])))).toHaveLength(3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
