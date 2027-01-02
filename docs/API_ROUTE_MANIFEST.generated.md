# API route manifest (generated)

> Auto-generated from the api functions (`api`, `api-ext`, `api-loop`, `api-more`, `api-repo`, `api-work`):
> `packages/server/supabase/functions/api/routes/*.ts` and each function's `index.ts`.
> Do not edit by hand — run `pnpm gen:route-manifest`. What the code cannot say is declared in
> `scripts/route-declarations.mjs`. Machine-readable: `docs/api-route-manifest.generated.json`.
> Generated: 2027-01-02 · **1170** routes, 30 middleware, 541 forwarders.

External base: `{SUPABASE_URL}/functions/v1/api`

Deny by default: the build fails when a route has no auth or no ownership declaration, and each
function answers 404 to a route missing from its key list (`_shared/route-guard.ts`).

What the ownership column means. It is read from the code, not proven by it:
- `checked`: the route's code (or its router's middleware, or a local helper it calls) calls a
  shared check that the caller may reach the project or row (`api/shared.ts`,
  `_shared/project-access.ts`), or reads the caller's own membership row. It names the check; it
  does not prove the route uses it on every path.
- `account`: only rows the caller owns (user id = the caller), and the route names no project.
- `key`: the API key's own project, or the host bound to the key.
- `operator`: the Mushi Mushi operator only.
- `token` / `signature`: a one-time or signed token, or a provider's signature, names the row.
- `none`: no tenant data. `delegated`: runs other routes, or another function, with the
  caller's own credentials. `service`: the platform calls it.

The runtime proof is the two-tenant sweep (packages/server/src/__tests__/two-tenant-sweep): every route is called
with another team's ids, and no answer may carry that team's data or ids, nor change its rows.

| Auth | Count |
| --- | ---: |
| `adminOrApiKey` | 361 |
| `apiKeyAuth` | 62 |
| `cliToken` | 4 |
| `docsTokenOrJwt` | 3 |
| `jwtAuth` | 631 |
| `jwtOrApiKey` | 1 |
| `public` | 66 |
| `requireAuth` | 27 |
| `requireAuthOrApiKey` | 14 |
| `unknown` | 1 |

| Auth kind | Routes |
| --- | ---: |
| `adminOrApiKey` | 376 |
| `apiKey` | 63 |
| `jwt` | 665 |
| `public` | 57 |
| `service` | 9 |

| Ownership | Routes |
| --- | ---: |
| `account` | 51 |
| `checked` | 974 |
| `delegated` | 2 |
| `key` | 54 |
| `none` | 37 |
| `operator` | 21 |
| `service` | 5 |
| `signature` | 10 |
| `token` | 16 |

| Stability | Routes |
| --- | ---: |
| `internal` | 1057 |
| `public` | 113 |

## Routes by path

| Method | Path | Auth | Kind | Ownership | Via | Stability | Functions | Source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/.well-known/agent-card` | `public` | public | none | A2A agent card (0.3 alias); the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| GET | `/.well-known/agent-card.json` | `public` | public | none | A2A agent card; the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| GET | `/.well-known/mcp/server-card.json` | `public` | public | none | MCP server card; the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| GET | `/health` | `public` | public | none | Liveness probe; the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| GET | `/health/ready` | `public` | public | none | Readiness probe: whether the database answers; the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| GET | `/openapi.json` | `public` | public | none | The public OpenAPI contract; the same document for every caller, no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/openapi.ts` |
| POST | `/v1/a2a/tasks` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, fixActorAccess | public | api-more | `packages/server/supabase/functions/api/routes/a2a-tasks.ts` |
| POST | `/v1/a2a/tasks/:id{[^/:]+:cancel}` | `adminOrApiKey` | adminOrApiKey | checked | fixActorAccess | internal | api-more | `packages/server/supabase/functions/api/routes/a2a-tasks.ts` |
| GET | `/v1/a2a/tasks/:id{[^/:]+:subscribe}` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, stillHasAccess | public | api-more | `packages/server/supabase/functions/api/routes/a2a-tasks.ts` |
| GET | `/v1/a2a/tasks/:id{[^/:]+}` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | public | api-more | `packages/server/supabase/functions/api/routes/a2a-tasks.ts` |
| GET | `/v1/admin/activation` | `adminOrApiKey` | adminOrApiKey | checked | allowed, buildPreflightSummary, buildSetupResponse, callerCanAccessProject, deriveActivationPhase, enumerateAccessibleProjectIds, ingest, loadActivationSteps, loadIntegrationSignals, loadProjectSetupSignals, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/activation.ts` |
| GET | `/v1/admin/activity` | `jwtAuth` | jwt | checked | openBugsQuery, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/dashboard.ts` |
| GET | `/v1/admin/anomalies` | `requireAuth` | jwt | checked | checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| PATCH | `/v1/admin/anomalies/:id` | `requireAuth` | jwt | checked | callerCanAccessProject, checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| POST | `/v1/admin/anomalies/detect` | `requireAuth` | jwt | checked | assertTargetProjectAccess, checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| GET | `/v1/admin/anomalies/stats` | `requireAuth` | jwt | checked | checkProjectAccessIfNamed, enumerateAccessibleProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| GET | `/v1/admin/anti-gaming/devices` | `jwtAuth` | jwt | checked | antiGamingApps, enumerateAccessibleProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/anti-gaming/devices/:id/flag` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/anti-gaming/devices/:id/trust` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/anti-gaming/devices/:id/unflag` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/anti-gaming/events` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/anti-gaming/stats` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/approvals` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, listApprovals | internal | api | `packages/server/supabase/functions/api/routes/approvals.ts` |
| GET | `/v1/admin/approvals/:id` | `adminOrApiKey` | adminOrApiKey | checked | allowed, approvalForCaller, callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/approvals.ts` |
| POST | `/v1/admin/approvals/:id/approve` | `jwtAuth` | jwt | checked | allowed, approvalForCaller, approveAs, callerCanAccessProject, canManageProjectSdkConfig, runApproved, runFixDispatch, runFixMerge, setupRefusal | internal | api | `packages/server/supabase/functions/api/routes/approvals.ts` |
| POST | `/v1/admin/approvals/:id/decline` | `jwtAuth` | jwt | checked | allowed, approvalForCaller, callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/approvals.ts` |
| POST | `/v1/admin/approvals/:id/undo` | `jwtAuth` | jwt | checked | allowed, approvalForCaller, callerCanAccessProject, canManageProjectSdkConfig, setupRefusal | internal | api | `packages/server/supabase/functions/api/routes/approvals.ts` |
| POST | `/v1/admin/ask-mushi/feedback` | `jwtAuth` | jwt | none | Scores a Langfuse trace helpful or not; writes no tenant row | internal | api-ext | `packages/server/supabase/functions/api/routes/ask-mushi.ts` |
| GET | `/v1/admin/ask-mushi/mentions` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/ask-mushi.ts` |
| POST | `/v1/admin/ask-mushi/messages` | `jwtAuth` | jwt | checked | beginSetupTurn, enumerateAccessibleProjectIds, firstOfChosenTeam, handleAskMushiMessage, handleAskMushiMessageBody, loadAskMushiContextData, ownedProjectIds, runAskMushiLlmTurn, setupStateBlock, strictestPrivacyProject, withAnthropicOrOpenAi, withPlatformRoute | internal | api-ext | `packages/server/supabase/functions/api/routes/ask-mushi.ts` |
| POST | `/v1/admin/ask-mushi/messages/stream` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, firstOfChosenTeam, loadAskMushiContextData, ownedProjectIds, setupStateBlock, strictestPrivacyProject, withPlatformRoute | internal | api-ext | `packages/server/supabase/functions/api/routes/ask-mushi.ts` |
| GET | `/v1/admin/ask-mushi/threads` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-ext | `packages/server/supabase/functions/api/routes/ask-mushi.ts` |
| DELETE | `/v1/admin/ask-mushi/threads/:id` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-ext | `packages/server/supabase/functions/api/routes/ask-mushi.ts` |
| GET | `/v1/admin/ask-mushi/threads/:id` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-ext | `packages/server/supabase/functions/api/routes/ask-mushi.ts` |
| GET | `/v1/admin/audit` | `jwtAuth` | jwt | checked | auditAdminProjectIds, auditReportNames | internal | api | `packages/server/supabase/functions/api/routes/sso-audit.ts` |
| GET | `/v1/admin/audit/export` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/audit-trail.ts` |
| GET | `/v1/admin/audit/integrity` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/audit-trail.ts` |
| GET | `/v1/admin/audit/mcp-calls` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/audit-trail.ts` |
| GET | `/v1/admin/audit/stats` | `jwtAuth` | jwt | checked | auditAdminProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/sso-audit.ts` |
| GET | `/v1/admin/auth/manifest` | `public` | public | none | How an agent signs in (RFC 8414-style metadata); the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| POST | `/v1/admin/auth/register` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-keys.ts` |
| POST | `/v1/admin/auth/token` | `public` | public | token | Exchanges a refresh token for a session (A2A token endpoint); per-IP rate limited | public | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| GET | `/v1/admin/billing` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, countOrgUsage, diagnosesStopped, historyLoss, llmCostByProjectSince, memberTeams | internal | api | `packages/server/supabase/functions/api/routes/billing.ts` |
| PUT | `/v1/admin/billing/alert-email` | `adminOrApiKey` | adminOrApiKey | checked | assertTargetProjectAccess, callerReachableProjectIds, requireProjectAdmin, requireTeamAdmin | internal | api | `packages/server/supabase/functions/api/routes/billing.ts` |
| POST | `/v1/admin/billing/change-plan` | `jwtAuth` | jwt | checked | assertTargetProjectAccess, ownedProjectIds, requireProjectAdmin, requireTeamAdmin, resolveChange | internal | api-ext | `packages/server/supabase/functions/api/routes/billing-change-plan.ts` |
| POST | `/v1/admin/billing/change-plan/preview` | `jwtAuth` | jwt | checked | assertTargetProjectAccess, historyLoss, ownedProjectIds, requireProjectAdmin, requireTeamAdmin, resolveChange | internal | api-ext | `packages/server/supabase/functions/api/routes/billing-change-plan.ts` |
| POST | `/v1/admin/billing/checkout` | `jwtAuth` | jwt | checked | assertTargetProjectAccess, ownedProjectIds, requireProjectAdmin, requireTeamAdmin | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/billing/invoices` | `jwtAuth` | jwt | checked | memberTeams, ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/billing/portal` | `jwtAuth` | jwt | checked | assertTargetProjectAccess, ownedProjectIds, requireProjectAdmin, requireTeamAdmin | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| PUT | `/v1/admin/billing/spend-cap` | `adminOrApiKey` | adminOrApiKey | checked | assertTargetProjectAccess, callerReachableProjectIds, requireProjectAdmin, requireTeamAdmin | internal | api | `packages/server/supabase/functions/api/routes/billing.ts` |
| GET | `/v1/admin/billing/stats` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, diagnosesStopped, memberTeams, resolveProjectBilling | internal | api | `packages/server/supabase/functions/api/routes/billing.ts` |
| POST | `/v1/admin/bootstrap` | `public` | service | service | the platform calls it; no tenant caller | internal | api | `packages/server/supabase/functions/api/routes/bootstrap.ts` |
| GET | `/v1/admin/bug-trail/dismissals` | `jwtAuth` | jwt | checked | allowed, callerProjectIds, trailProjectIds, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/bug-trail.ts` |
| GET | `/v1/admin/bug-trail/signals` | `jwtAuth` | jwt | checked | allowed, callerProjectIds, readSignalHistory, trailProjectIds, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/bug-trail.ts` |
| GET | `/v1/admin/byok` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| DELETE | `/v1/admin/byok/:provider` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| PUT | `/v1/admin/byok/:provider` | `jwtAuth` | jwt | checked | resolveOwnedProject, validateOpenAiBaseUrl | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| POST | `/v1/admin/byok/:provider/test` | `jwtAuth` | jwt | checked | resolveOwnedProject, validateOpenAiBaseUrl | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/byok/ai-privacy` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PUT | `/v1/admin/byok/ai-privacy` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| GET | `/v1/admin/byok/ai-provider` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-review-followups.ts` |
| PATCH | `/v1/admin/byok/ai-provider` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-review-followups.ts` |
| GET | `/v1/admin/byok/anthropic/models` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/anthropic-models.ts` |
| DELETE | `/v1/admin/byok/browserbase` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| GET | `/v1/admin/byok/browserbase` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PUT | `/v1/admin/byok/browserbase` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| POST | `/v1/admin/byok/browserbase/test` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| GET | `/v1/admin/byok/credit-bought` | `jwtAuth` | jwt | checked | loadCreditBought, resolveOwnedProject, scopedOwnedProjectIds | internal | api-repo | `packages/server/supabase/functions/api/routes/credit-bought.ts` |
| GET | `/v1/admin/byok/credits` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| GET | `/v1/admin/byok/cursor/models` | `jwtAuth` | jwt | checked | cursorKeyById, resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-review-followups.ts` |
| DELETE | `/v1/admin/byok/firecrawl` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| GET | `/v1/admin/byok/firecrawl` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PUT | `/v1/admin/byok/firecrawl` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| POST | `/v1/admin/byok/firecrawl/test` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| GET | `/v1/admin/byok/health` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| GET | `/v1/admin/byok/keys` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| POST | `/v1/admin/byok/keys` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject, validateOpenAiBaseUrl | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| DELETE | `/v1/admin/byok/keys/:keyId` | `adminOrApiKey` | adminOrApiKey | checked | otherCopiesOfKey, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PATCH | `/v1/admin/byok/keys/:keyId` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PUT | `/v1/admin/byok/keys/:keyId/expiry` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PATCH | `/v1/admin/byok/keys/:keyId/scope` | `adminOrApiKey` | adminOrApiKey | checked | rescopeKey, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| POST | `/v1/admin/byok/keys/:keyId/scope` | `adminOrApiKey` | adminOrApiKey | checked | rescopeKey, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PATCH | `/v1/admin/byok/keys/:keyId/spend-down` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-spend-down.ts` |
| POST | `/v1/admin/byok/keys/:keyId/test` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject, validateOpenAiBaseUrl | internal | api-repo | `packages/server/supabase/functions/api/routes/byok-keys.ts` |
| PUT | `/v1/admin/byok/keys/:keyId/usage-meter` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-more | `packages/server/supabase/functions/api/routes/byok-usage-meter.ts` |
| GET | `/v1/admin/byok/review-followups` | `jwtAuth` | jwt | checked | followupScopeProjectIds, orgCursorKeys, resolveOwnedProject, reviewFollowupStatsFor | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-review-followups.ts` |
| PATCH | `/v1/admin/byok/review-followups` | `jwtAuth` | jwt | checked | cursorKeyById, resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-review-followups.ts` |
| GET | `/v1/admin/byok/spend-down` | `adminOrApiKey` | adminOrApiKey | checked | allowed, keyDispatchesToday, resolveOwnedProject, reviewFollowupStats, roleIn, stopLossResets, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-spend-down.ts` |
| POST | `/v1/admin/byok/spend-down/projects/:projectId/resume` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/byok-spend-down.ts` |
| GET | `/v1/admin/chart-events` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/health.ts` |
| GET | `/v1/admin/ci/bill` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, getBill, loadCostFacts, projectIds, scopeOwners | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-bill.ts` |
| POST | `/v1/admin/ci/bill` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectIds, pushBill, scopeOwners | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-bill.ts` |
| GET | `/v1/admin/ci/compare` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, ciCompare, loadCiCompareInput, projectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/ci.ts` |
| GET | `/v1/admin/ci/cost-fix-bundles/:id` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getBundle | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-cost-fix-bundle.ts` |
| GET | `/v1/admin/ci/cost-fix-rollout` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, callerProjectIds, previewRollout, writable, writableProjects | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-cost-fix-bundle.ts` |
| POST | `/v1/admin/ci/cost-fix-rollout` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, openBundles, projectIds, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-cost-fix-bundle.ts` |
| GET | `/v1/admin/ci/cost-fixes` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, listCostFixes | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-cost-fix.ts` |
| POST | `/v1/admin/ci/cost-fixes` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, openCostFix | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-cost-fix.ts` |
| GET | `/v1/admin/ci/cost-fixes/:id` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getCostFix | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-cost-fix.ts` |
| GET | `/v1/admin/ci/cost-settings` | `jwtAuth` | jwt | checked | callerOrgs, callerProjectIds, callerReachableProjectIds, getCostSettings, projectIds, resolveCostOrg, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci.ts` |
| PUT | `/v1/admin/ci/cost-settings` | `jwtAuth` | jwt | checked | callerOrgs, callerProjectIds, callerReachableProjectIds, projectIds, putCostSettings, resolveCostOrg, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci.ts` |
| POST | `/v1/admin/ci/jobs/:id/cancel` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, claim, loadRow, runAction | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-job-debug.ts` |
| GET | `/v1/admin/ci/jobs/:id/debug` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, claim, debugJob, loadRow | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-job-debug.ts` |
| POST | `/v1/admin/ci/jobs/:id/explain` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, claim, explainJob, loadRow, withAnthropicOrOpenAi | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-job-debug.ts` |
| POST | `/v1/admin/ci/jobs/:id/rerun` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, claim, loadRow, runAction | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-job-debug.ts` |
| GET | `/v1/admin/ci/overview` | `adminOrApiKey` | adminOrApiKey | checked | buildCiOverview, callerProjectIds, ciOverview, liveSyncProjects, loadCiOverviewRows, projectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/ci.ts` |
| GET | `/v1/admin/ci/placement` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getPlacement, loadPolicy, projectAccess, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| POST | `/v1/admin/ci/placement/preview` | `adminOrApiKey` | adminOrApiKey | checked | allowed, buildPlacementPreview, callerCanAccessProject, loadCiCompareInput, loadPolicy, previewFor, previewRoute, projectAccess, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| POST | `/v1/admin/ci/placement/requests` | `adminOrApiKey` | adminOrApiKey | checked | allowed, buildPlacementPreview, callerCanAccessProject, loadCiCompareInput, loadPolicy, previewFor, projectAccess, requestRoute, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| POST | `/v1/admin/ci/placement/requests/:id/approve` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| POST | `/v1/admin/ci/placement/requests/:id/execute` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| POST | `/v1/admin/ci/placement/requests/:id/reject` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| POST | `/v1/admin/ci/placement/requests/:id/revert` | `adminOrApiKey` | adminOrApiKey | checked | allowed, buildPlacementPreview, callerCanAccessProject, loadCiCompareInput, loadPolicy, previewFor, projectAccess, revertRoute, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| GET | `/v1/admin/ci/policy` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerProjectIds, getPolicy, loadPolicy, policyWire, projectAccess, resolvePolicyOrg, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| PUT | `/v1/admin/ci/policy` | `jwtAuth` | jwt | checked | loadPolicy, policyWire, putPolicy, writable | internal | api-ext | `packages/server/supabase/functions/api/routes/ci-placement.ts` |
| GET | `/v1/admin/clusters` | `jwtAuth` | jwt | checked | intersectOrgAndProjectScope | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| GET | `/v1/admin/clusters/:id` | `jwtAuth` | jwt | checked | assertClusterRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| POST | `/v1/admin/clusters/:id/promote` | `jwtAuth` | jwt | checked | assertClusterRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| GET | `/v1/admin/code-health` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/code-health.ts` |
| GET | `/v1/admin/code-health/stats` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/code-health.ts` |
| POST | `/v1/admin/codebase/upload` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api | `packages/server/supabase/functions/api/routes/codebase.ts` |
| GET | `/v1/admin/compliance/dsars` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/compliance/dsars` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| PATCH | `/v1/admin/compliance/dsars/:id` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/compliance/dsars/:id/erase` | `jwtAuth` | jwt | checked | canManageProjectSdkConfig, deps, handleDsarErase, loadRequest | internal | api-repo | `packages/server/supabase/functions/api/routes/dsar-actions.ts` |
| POST | `/v1/admin/compliance/dsars/:id/export` | `jwtAuth` | jwt | checked | canManageProjectSdkConfig, deps, handleDsarExport, loadRequest | internal | api-repo | `packages/server/supabase/functions/api/routes/dsar-actions.ts` |
| GET | `/v1/admin/compliance/evidence` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/compliance/evidence/refresh` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/compliance/retention` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, manageableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| PUT | `/v1/admin/compliance/retention/:projectId` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, requireDataGovernanceRole | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/compliance/stats` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/connections` | `jwtAuth` | jwt | checked | callerCanAccessProjects, enumerateAccessibleProjectIds, loadIntegrationHealth | internal | api-loop | `packages/server/supabase/functions/api/routes/connections.ts` |
| POST | `/v1/admin/console-knowledge/rebuild` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api | `packages/server/supabase/functions/api/routes/console-knowledge.ts` |
| GET | `/v1/admin/console-knowledge/status` | `jwtAuth` | jwt | none | Size and age of the console's own help corpus; the same for everyone | internal | api | `packages/server/supabase/functions/api/routes/console-knowledge.ts` |
| GET | `/v1/admin/content-quality` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| GET | `/v1/admin/content-quality/:id` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, loadAccessibleIssue | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| POST | `/v1/admin/content-quality/:id/regen` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, loadAccessibleIssue | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| POST | `/v1/admin/content-quality/:id/resolve` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, loadAccessibleIssue | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| GET | `/v1/admin/content-quality/stats` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| GET | `/v1/admin/costs` | `requireAuth` | jwt | checked | requireProjectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/costs.ts` |
| POST | `/v1/admin/costs/price-override` | `requireAuth` | jwt | checked | requireProjectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/costs.ts` |
| GET | `/v1/admin/costs/reconciliation` | `requireAuth` | jwt | checked | memberTeams, requireProjectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/costs.ts` |
| GET | `/v1/admin/costs/stages` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/ai-stages.ts` |
| GET | `/v1/admin/costs/stats` | `requireAuth` | jwt | checked | requireProjectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/costs.ts` |
| GET | `/v1/admin/costs/summary` | `requireAuth` | jwt | checked | requireProjectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/costs.ts` |
| GET | `/v1/admin/dashboard` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, loadDashboardCharts, loadIntegrationHealth, loadRecentFixTruths, projectIds, readSubstantiveDisagreements, stats, triageBacklogCount, ungradedReportCount | internal | api | `packages/server/supabase/functions/api/routes/dashboard.ts` |
| GET | `/v1/admin/dashboard/stats` | `jwtAuth` | jwt | checked | callerProjectIds, decide, loadIntegrationHealth, loadRecentFixTruths, projectIds, resolveOwnedProject, triageBacklogCount | internal | api | `packages/server/supabase/functions/api/routes/dashboard.ts` |
| GET | `/v1/admin/doctor` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, countAppLlmKeys, instanceChecks, ownedProjectIds, projectIds, runDoctorChecks | internal | api-ext | `packages/server/supabase/functions/api/routes/doctor.ts` |
| GET | `/v1/admin/drift` | `requireAuth` | jwt | checked | checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| PATCH | `/v1/admin/drift/:id` | `requireAuth` | jwt | checked | callerCanAccess, checkProjectAccessIfNamed, ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| POST | `/v1/admin/drift/:id/create-lesson` | `requireAuth` | jwt | checked | callerCanAccess, checkProjectAccessIfNamed, ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| POST | `/v1/admin/drift/scan` | `requireAuth` | jwt | checked | callerCanAccess, checkProjectAccessIfNamed, ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| GET | `/v1/admin/drift/snapshots` | `requireAuth` | jwt | checked | checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| GET | `/v1/admin/drift/snapshots/:id` | `requireAuth` | jwt | checked | callerCanAccess, checkProjectAccessIfNamed, ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| GET | `/v1/admin/drift/stats` | `requireAuth` | jwt | checked | checkProjectAccessIfNamed, enumerateAccessibleProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| GET | `/v1/admin/entitlements` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| GET | `/v1/admin/events/funnel` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/events-admin.ts` |
| GET | `/v1/admin/events/paths` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/events-admin.ts` |
| GET | `/v1/admin/events/people` | `jwtAuth` | jwt | checked | resolveOwnedProject, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/events-admin.ts` |
| GET | `/v1/admin/events/retention` | `jwtAuth` | jwt | checked | resolveOwnedProject, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/events-admin.ts` |
| GET | `/v1/admin/events/summary` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/events-admin.ts` |
| GET | `/v1/admin/explore/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| GET | `/v1/admin/feature-board` | `adminOrApiKey` | adminOrApiKey | checked | requireProjectAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/feature-board.ts` |
| GET | `/v1/admin/feature-board/:id` | `adminOrApiKey` | adminOrApiKey | checked | requireProjectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/feature-board.ts` |
| GET | `/v1/admin/feature-board/:id/comments` | `adminOrApiKey` | adminOrApiKey | checked | requireProjectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/feature-board.ts` |
| POST | `/v1/admin/feature-board/:id/comments` | `requireAuth` | jwt | checked | requireProjectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/feature-board.ts` |
| POST | `/v1/admin/feature-board/:id/ship` | `requireAuth` | jwt | checked | callerCanAccessProject, requireProjectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/feature-board.ts` |
| POST | `/v1/admin/feature-board/:id/vote` | `requireAuth` | jwt | checked | requireProjectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/feature-board.ts` |
| GET | `/v1/admin/feature-board/stats` | `adminOrApiKey` | adminOrApiKey | checked | requireProjectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/feature-board.ts` |
| GET | `/v1/admin/feedback/stats` | `jwtAuth` | jwt | checked | ownedProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/findings/:findingId` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/finding-explain.ts` |
| GET | `/v1/admin/fine-tuning` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/admin/fine-tuning` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| DELETE | `/v1/admin/fine-tuning/:id` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/admin/fine-tuning/:id/export` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/admin/fine-tuning/:id/poll` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/admin/fine-tuning/:id/promote` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/admin/fine-tuning/:id/reject` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/admin/fine-tuning/:id/submit` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/admin/fine-tuning/:id/validate` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| GET | `/v1/admin/firecrawl/apps` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api-repo | `packages/server/supabase/functions/api/routes/firecrawl-apps.ts` |
| GET | `/v1/admin/fixes` | `jwtAuth` | jwt | checked | accessibleProjectIds, callerProjectIds, loadReportFixTruths | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| POST | `/v1/admin/fixes` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/fixes/:id` | `jwtAuth` | jwt | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| PATCH | `/v1/admin/fixes/:id` | `adminOrApiKey` | adminOrApiKey | checked | applyNoPrVerdict, callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| POST | `/v1/admin/fixes/:id/attention` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/fix-attention.ts` |
| POST | `/v1/admin/fixes/:id/ci/rerun` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, rerunFixCi | internal | api-ext | `packages/server/supabase/functions/api/routes/ci.ts` |
| GET | `/v1/admin/fixes/:id/diff` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/fix-attention.ts` |
| GET | `/v1/admin/fixes/:id/expectation` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/fix-attention.ts` |
| POST | `/v1/admin/fixes/:id/local-followup` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, ciJobsForHeads, codeWorkRefusal, safetyCheck, writableFix | internal | api-ext | `packages/server/supabase/functions/api/routes/local-followups.ts` |
| POST | `/v1/admin/fixes/:id/local-followup/done` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, writableFix | internal | api-ext | `packages/server/supabase/functions/api/routes/local-followups.ts` |
| POST | `/v1/admin/fixes/:id/merge` | `adminOrApiKey` | adminOrApiKey | checked | runFixMerge | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/fixes/:id/quality` | `jwtAuth` | jwt | checked | allowed, fixFor, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| POST | `/v1/admin/fixes/:id/quality/approve` | `jwtAuth` | jwt | checked | allowed, fixFor, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| POST | `/v1/admin/fixes/:id/quality/recheck` | `jwtAuth` | jwt | checked | allowed, fixFor, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| POST | `/v1/admin/fixes/:id/quality/score-screens` | `jwtAuth` | jwt | checked | allowed, fixFor, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| POST | `/v1/admin/fixes/:id/refresh-ci` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| POST | `/v1/admin/fixes/:id/revert` | `jwtAuth` | jwt | checked | allowed, fixFor, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| POST | `/v1/admin/fixes/:id/review` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, claimTenantRateLimit | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/fixes/:id/timeline` | `adminOrApiKey` | adminOrApiKey | checked | auditReaderOf, callerReachableProjectIds, viewerOnly | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/fixes/:id/verification` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, fixAccess, getVerification | public | api-ext | `packages/server/supabase/functions/api/routes/verify.ts` |
| POST | `/v1/admin/fixes/:id/verify` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, fixAccess, rerunVerification | internal | api-ext | `packages/server/supabase/functions/api/routes/verify.ts` |
| POST | `/v1/admin/fixes/dispatch` | `adminOrApiKey` | adminOrApiKey | checked | agentDispatchWait, allowed, checkAutofixBudget, fixActorAccess, runFixDispatch, safety, safetyCheck | public | api | `packages/server/supabase/functions/api/routes/fix-dispatch.ts` |
| GET | `/v1/admin/fixes/dispatch/:id` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | public | api | `packages/server/supabase/functions/api/routes/fix-dispatch.ts` |
| GET | `/v1/admin/fixes/dispatch/:id/stream` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, stillHasAccess | public | api | `packages/server/supabase/functions/api/routes/fix-dispatch.ts` |
| GET | `/v1/admin/fixes/dispatches` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/fix-dispatch.ts` |
| POST | `/v1/admin/fixes/dispatches/:id/cancel` | `jwtAuth` | jwt | checked | fixActorAccess | public | api | `packages/server/supabase/functions/api/routes/fix-dispatch.ts` |
| GET | `/v1/admin/fixes/queue` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/fixes/stats` | `jwtAuth` | jwt | checked | callerProjectIds, loadRecentFixTruths, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/fixes/summary` | `jwtAuth` | jwt | checked | loadRecentFixTruths, scopedOwnedProjectIds, stats | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| POST | `/v1/admin/fresh-eyes/test-account` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| GET | `/v1/admin/fullstack-audit/stats` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/fullstack-audit.ts` |
| POST | `/v1/admin/graph-backend/snapshot` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| GET | `/v1/admin/graph-backend/status` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| GET | `/v1/admin/graph/blast-radius/:nodeId` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/graph/edges` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/graph/node/:nodeId` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/graph/nodes` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/graph/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/graph/traverse` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/groups` | `jwtAuth` | jwt | checked | callerCanAccessProjects, callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| POST | `/v1/admin/groups/:id/merge` | `jwtAuth` | jwt | checked | callerCanAccessProject, callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/growth/daily` | `adminOrApiKey` | adminOrApiKey | operator | The company growth scorecard; refused to project-bound keys and to keys or requests that name a project | internal | api-ext | `packages/server/supabase/functions/api/routes/landing-visits.ts` |
| GET | `/v1/admin/growth/funnel` | `adminOrApiKey` | adminOrApiKey | operator | Operator-only company funnel (requireOperator) | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/health-checks` | `adminOrApiKey` | adminOrApiKey | checked | allowed, doctorRows, enumerateAccessibleProjectIds, projectIds, scopedIds, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/health-checks.ts` |
| GET | `/v1/admin/health/cron` | `jwtAuth` | jwt | operator | Scheduled jobs' health; run rows and messages go to the operator only (isOperatorUser), others get per-job status | internal | api | `packages/server/supabase/functions/api/routes/health.ts` |
| POST | `/v1/admin/health/cron/:job/trigger` | `jwtAuth` | jwt | checked | recoverStranded, requireProjectAdmin, resolveOwnedProject, runAnyJob | internal | api | `packages/server/supabase/functions/api/routes/health.ts` |
| GET | `/v1/admin/health/history` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| POST | `/v1/admin/health/integration/:kind` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| GET | `/v1/admin/health/llm` | `jwtAuth` | jwt | checked | callerProjectIds, loadLlmWindowStats | internal | api | `packages/server/supabase/functions/api/routes/health.ts` |
| GET | `/v1/admin/health/stats` | `jwtAuth` | jwt | checked | callerProjectIds, loadLlmWindowStats, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/health.ts` |
| GET | `/v1/admin/inbox/stats` | `jwtAuth` | jwt | checked | callerProjectIds, loadIntegrationHealth, loadRecentFixTruths, projectIds, resolveOwnedProject, triageBacklogCount, ungradedReportCount | internal | api | `packages/server/supabase/functions/api/routes/dashboard.ts` |
| GET | `/v1/admin/integrations` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| POST | `/v1/admin/integrations` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| DELETE | `/v1/admin/integrations/:type` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/integrations/claude-code-agent/setup` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/integrations/cursor/models` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/integrations/health` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/health.ts` |
| GET | `/v1/admin/integrations/inbound-deliveries` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/integrations/platform` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| PUT | `/v1/admin/integrations/platform/:kind` | `adminOrApiKey` | adminOrApiKey | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| POST | `/v1/admin/integrations/platform/:kind/apply` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| DELETE | `/v1/admin/integrations/platform/:kind/key` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| POST | `/v1/admin/integrations/platform/sentry/webhook-secret/setup` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/integrations/slack/channels` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject, userCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| GET | `/v1/admin/integrations/slack/install` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject, userCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| GET | `/v1/admin/integrations/stats` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| POST | `/v1/admin/integrations/sync/:reportId` | `jwtAuth` | jwt | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/intelligence` | `jwtAuth` | jwt | checked | scopedOwnedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| POST | `/v1/admin/intelligence` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| GET | `/v1/admin/intelligence/:id/html` | `jwtAuth` | jwt | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| GET | `/v1/admin/intelligence/jobs` | `jwtAuth` | jwt | checked | scopedOwnedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| POST | `/v1/admin/intelligence/jobs/:id/cancel` | `jwtAuth` | jwt | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| GET | `/v1/admin/intelligence/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| GET | `/v1/admin/inventory/:projectId` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | public | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/agents.md` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/diff` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/discovery` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/findings` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | public | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/gates/run` | `adminOrApiKey` | adminOrApiKey | checked | allowed, applyRateLimit, assertProjectScope, assertProjectWriteScope, consume, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/map-from-live` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/map-runs` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/proposals` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/proposals/:id` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| PATCH | `/v1/admin/inventory/:projectId/proposals/:id` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/proposals/:id/accept` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/proposals/:id/discard` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/propose` | `adminOrApiKey` | adminOrApiKey | checked | allowed, applyRateLimit, assertProjectScope, assertProjectWriteScope, consume, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/reconcile` | `adminOrApiKey` | adminOrApiKey | checked | allowed, applyRateLimit, assertProjectScope, assertProjectWriteScope, consume, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/settings` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| PATCH | `/v1/admin/inventory/:projectId/settings` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/status-history` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| PATCH | `/v1/admin/inventory/:projectId/stories/:qaStoryId/approval` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/stories/:storyNodeId/generate-test` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/stories/pending-review` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/synthetic/:actionNodeId/history` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| POST | `/v1/admin/inventory/:projectId/test-gen/from-report/:reportId` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertProjectScope, assertProjectWriteScope, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/:projectId/user-stories` | `adminOrApiKey` | adminOrApiKey | checked | assertProjectScope | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/inventory/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/inventory.ts` |
| GET | `/v1/admin/judge-scores` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/judge.ts` |
| GET | `/v1/admin/judge/distribution` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/judge.ts` |
| GET | `/v1/admin/judge/evaluations` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/judge.ts` |
| GET | `/v1/admin/judge/prompts` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/judge.ts` |
| POST | `/v1/admin/judge/run` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/judge.ts` |
| GET | `/v1/admin/judge/stats` | `jwtAuth` | jwt | checked | callerProjectIds, readSubstantiveDisagreements, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/judge.ts` |
| GET | `/v1/admin/kensaurus/ops` | `jwtAuth` | jwt | operator | Operator-only ops dashboard (deps.requireOperator) | internal | api-ext | `packages/server/supabase/functions/api/routes/kensaurus-ops.ts` |
| POST | `/v1/admin/kensaurus/ops` | `jwtAuth` | jwt | operator | Operator-only ops change (deps.requireOperator) | internal | api-ext | `packages/server/supabase/functions/api/routes/kensaurus-ops.ts` |
| GET | `/v1/admin/kensaurus/revenue` | `jwtAuth` | jwt | operator | Operator-only payments and revenue (deps.requireOperator) | internal | api-ext | `packages/server/supabase/functions/api/routes/kensaurus-ops.ts` |
| GET | `/v1/admin/lessons` | `adminOrApiKey` | adminOrApiKey | checked | intersectOrgAndProjectScope | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| GET | `/v1/admin/lessons/:id` | `jwtAuth` | jwt | checked | assertLessonRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| PATCH | `/v1/admin/lessons/:id` | `jwtAuth` | jwt | checked | assertLessonRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| POST | `/v1/admin/lessons/:id/approve` | `jwtAuth` | jwt | checked | assertLessonRowAccess, assertTargetProjectAccess, projectConfigDenied | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| GET | `/v1/admin/lessons/:id/reports` | `jwtAuth` | jwt | checked | assertLessonRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| POST | `/v1/admin/lessons/approve-many` | `jwtAuth` | jwt | checked | assertTargetProjectAccess, projectConfigDenied | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| POST | `/v1/admin/lessons/query` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| POST | `/v1/admin/lessons/reject-many` | `jwtAuth` | jwt | checked | assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| GET | `/v1/admin/lessons/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| GET | `/v1/admin/linear-oauth/authorize` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| DELETE | `/v1/admin/linear-oauth/disconnect` | `adminOrApiKey` | adminOrApiKey | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/marketplace/stats` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| GET | `/v1/admin/mcp/account-keys` | `jwtAuth` | jwt | checked | accessibleProjectIds | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| DELETE | `/v1/admin/mcp/account-keys/:keyId` | `jwtAuth` | jwt | checked | accessibleProjectIds | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| GET | `/v1/admin/mcp/account-overview` | `adminOrApiKey` | adminOrApiKey | checked | connectedRepoUrls, enumerateAccessibleProjectIds, ownedProjectIds, projectIds | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| GET | `/v1/admin/mcp/connections` | `jwtAuth` | jwt | checked | accessibleProjectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/mcp-connections.ts` |
| DELETE | `/v1/admin/mcp/connections/:clientId` | `jwtAuth` | jwt | checked | oauthKeyProjectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/mcp-connections.ts` |
| GET | `/v1/admin/mcp/logs/:projectId` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| POST | `/v1/admin/mcp/mint-org-key` | `jwtAuth` | jwt | checked | ownedProjectIds, viewerOnly | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| GET | `/v1/admin/mcp/projects` | `adminOrApiKey` | adminOrApiKey | checked | enumerateAccessibleProjectIds | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| GET | `/v1/admin/mcp/stats` | `jwtAuth` | jwt | checked | connectedRepoUrls, projectIds, resolveOwnedProject | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| GET | `/v1/admin/mcp/test-connection` | `jwtAuth` | jwt | checked | resolveOwnedProject, viewerOnly | internal | api-more | `packages/server/supabase/functions/api/routes/mcp-admin.ts` |
| GET | `/v1/admin/me/close` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/account-close.ts` |
| POST | `/v1/admin/me/close` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/account-close.ts` |
| GET | `/v1/admin/me/decisions` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-more | `packages/server/supabase/functions/api/routes/person-proof.ts` |
| POST | `/v1/admin/me/decisions/:id/confirm` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-more | `packages/server/supabase/functions/api/routes/person-proof.ts` |
| GET | `/v1/admin/me/export` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/account-close.ts` |
| GET | `/v1/admin/me/lifecycle-emails` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/lifecycle-emails.ts` |
| PUT | `/v1/admin/me/lifecycle-emails` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/lifecycle-emails.ts` |
| GET | `/v1/admin/me/person-proof` | `jwtAuth` | jwt | account | The caller's own passkeys and authenticator apps | internal | api-more | `packages/server/supabase/functions/api/routes/person-proof.ts` |
| POST | `/v1/admin/me/person-proof/batch` | `jwtAuth` | jwt | account | Claims a proof for the caller's own session (claimPersonProof) | internal | api-more | `packages/server/supabase/functions/api/routes/person-proof.ts` |
| POST | `/v1/admin/me/person-proof/confirm` | `jwtAuth` | jwt | account | Confirms one of the caller's own factors by its emailed token | internal | api-more | `packages/server/supabase/functions/api/routes/person-proof.ts` |
| GET | `/v1/admin/merge-queue` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, projectIds, releaseSettings, upkeepOffers, userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/merge-queue.ts` |
| POST | `/v1/admin/merge-queue` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/merge-queue.ts` |
| DELETE | `/v1/admin/merge-queue/:id` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/merge-queue.ts` |
| POST | `/v1/admin/merge-queue/:id/restore` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/merge-queue.ts` |
| GET | `/v1/admin/metric-series` | `requireAuth` | jwt | checked | checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| POST | `/v1/admin/metric-series` | `requireAuth` | jwt | checked | assertTargetProjectAccess, checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| POST | `/v1/admin/migrations/docs-token` | `jwtAuth` | jwt | account | Mints the caller's own short-lived docs-sync token (console session only); it opens only the caller's progress routes | internal | api-more | `packages/server/supabase/functions/api/routes/migration-progress.ts` |
| GET | `/v1/admin/migrations/progress` | `docsTokenOrJwt` | jwt | checked | accessibleProjectIds, callerCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/migration-progress.ts` |
| DELETE | `/v1/admin/migrations/progress/:guide_slug` | `docsTokenOrJwt` | jwt | account | Deletes the caller's own migration-guide progress (user_id = the caller), optionally for one project id | internal | api-more | `packages/server/supabase/functions/api/routes/migration-progress.ts` |
| PUT | `/v1/admin/migrations/progress/:guide_slug` | `docsTokenOrJwt` | jwt | checked | callerCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/migration-progress.ts` |
| GET | `/v1/admin/modernization` | `jwtAuth` | jwt | checked | reconcileFixedFindings, scopedOwnedProjectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| POST | `/v1/admin/modernization/:id/dismiss` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| POST | `/v1/admin/modernization/:id/dispatch` | `jwtAuth` | jwt | checked | callerCanAccessProject, reconcileFixedFindings | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| GET | `/v1/admin/needs-you` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, loadFixQueues, writableApps | internal | api-ext | `packages/server/supabase/functions/api/routes/needs-you-counts.ts` |
| GET | `/v1/admin/needs-you/counts` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, loadFixQueues, writableApps | internal | api-ext | `packages/server/supabase/functions/api/routes/needs-you-counts.ts` |
| GET | `/v1/admin/notifications` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/notifications/:id/read` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/notifications/read-all` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/notifications/stats` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/onboarding/stats` | `jwtAuth` | jwt | checked | callerProjectIds, loadProjectSetupSignals, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/onboarding-setup.ts` |
| GET | `/v1/admin/onboarding/time-to-first-diagnosis` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/onboarding-setup.ts` |
| GET | `/v1/admin/ontology` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| POST | `/v1/admin/ontology` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/ops/coverage` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| GET | `/v1/admin/ops/events` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| POST | `/v1/admin/ops/events/:id/ack` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| GET | `/v1/admin/ops/slack-settings` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| PUT | `/v1/admin/ops/slack-settings` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| POST | `/v1/admin/ops/slack-settings/test` | `jwtAuth` | jwt | checked | allowed, testSettings | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| POST | `/v1/admin/ops/slack-settings/test-incident` | `jwtAuth` | jwt | checked | allowed, testIncident | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| GET | `/v1/admin/org/:id/mcp-log-retention` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/audit-trail.ts` |
| PUT | `/v1/admin/org/:id/mcp-log-retention` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/audit-trail.ts` |
| GET | `/v1/admin/org/integrations/platform/:kind` | `jwtAuth` | jwt | checked | resolveAccessibleOrg | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| PUT | `/v1/admin/org/integrations/platform/:kind` | `jwtAuth` | jwt | checked | resolveAccessibleOrg | internal | api | `packages/server/supabase/functions/api/routes/integrations.ts` |
| GET | `/v1/admin/orgs/:orgId/accounts` | `adminOrApiKey` | adminOrApiKey | checked | accountRegisterRules, loadRegister, portfolioAccess, projectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/accounts-register.ts` |
| POST | `/v1/admin/orgs/:orgId/accounts` | `adminOrApiKey` | adminOrApiKey | checked | forWrite, portfolioAccess, projectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/accounts-register.ts` |
| DELETE | `/v1/admin/orgs/:orgId/accounts/:id` | `adminOrApiKey` | adminOrApiKey | checked | forWrite, portfolioAccess, projectIds, withAccount | internal | api-loop | `packages/server/supabase/functions/api/routes/accounts-register.ts` |
| PATCH | `/v1/admin/orgs/:orgId/accounts/:id` | `adminOrApiKey` | adminOrApiKey | checked | forWrite, portfolioAccess, projectIds, withAccount | internal | api-loop | `packages/server/supabase/functions/api/routes/accounts-register.ts` |
| GET | `/v1/admin/orgs/:orgId/accounts/export` | `adminOrApiKey` | adminOrApiKey | checked | accountRegisterRules, loadRegister, portfolioAccess, projectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/accounts-register.ts` |
| GET | `/v1/admin/orgs/:orgId/break-even` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | public | api-loop | `packages/server/supabase/functions/api/routes/break-even.ts` |
| PUT | `/v1/admin/orgs/:orgId/break-even/apps/:projectId` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/break-even.ts` |
| POST | `/v1/admin/orgs/:orgId/break-even/lines` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/break-even.ts` |
| PUT | `/v1/admin/orgs/:orgId/break-even/overrides` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/break-even.ts` |
| GET | `/v1/admin/orgs/:orgId/break-even/sources` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/break-even.ts` |
| PUT | `/v1/admin/orgs/:orgId/break-even/team` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/break-even.ts` |
| GET | `/v1/admin/orgs/:orgId/ci-upkeep` | `jwtAuth` | jwt | checked | allowed, appLines, callerCanAccessProjects, findsOf, portfolioAccess, projectIds, standingsOfLooks | internal | api-work | `packages/server/supabase/functions/api/routes/ci-upkeep.ts` |
| GET | `/v1/admin/orgs/:orgId/connector-actions` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| POST | `/v1/admin/orgs/:orgId/connector-actions` | `adminOrApiKey` | adminOrApiKey | checked | memberTeams, portfolioAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| POST | `/v1/admin/orgs/:orgId/connector-actions/:actionId/approve` | `jwtAuth` | jwt | checked | humanAdmin, portfolioAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| POST | `/v1/admin/orgs/:orgId/connector-actions/:actionId/execute` | `jwtAuth` | jwt | checked | humanAdmin, portfolioAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| POST | `/v1/admin/orgs/:orgId/connector-actions/:actionId/reject` | `jwtAuth` | jwt | checked | humanAdmin, portfolioAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| GET | `/v1/admin/orgs/:orgId/connectors` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/connectors.ts` |
| POST | `/v1/admin/orgs/:orgId/connectors` | `jwtAuth` | jwt | checked | allowed, portfolioAccess, replaceBindings | internal | api-loop | `packages/server/supabase/functions/api/routes/connectors.ts` |
| DELETE | `/v1/admin/orgs/:orgId/connectors/:id` | `jwtAuth` | jwt | checked | portfolioAccess, projectIds, withInstance | internal | api-loop | `packages/server/supabase/functions/api/routes/connectors.ts` |
| PATCH | `/v1/admin/orgs/:orgId/connectors/:id` | `jwtAuth` | jwt | checked | allowed, portfolioAccess, projectIds, replaceBindings, withInstance | internal | api-loop | `packages/server/supabase/functions/api/routes/connectors.ts` |
| POST | `/v1/admin/orgs/:orgId/connectors/:id/probe` | `jwtAuth` | jwt | checked | portfolioAccess, projectIds, withInstance | internal | api-loop | `packages/server/supabase/functions/api/routes/connectors.ts` |
| GET | `/v1/admin/orgs/:orgId/digest` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/digest.ts` |
| POST | `/v1/admin/orgs/:orgId/digest/send` | `jwtAuth` | jwt | checked | portfolioAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/digest.ts` |
| PUT | `/v1/admin/orgs/:orgId/digest/settings` | `jwtAuth` | jwt | checked | portfolioAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/digest.ts` |
| PATCH | `/v1/admin/orgs/:orgId/domains/:id` | `adminOrApiKey` | adminOrApiKey | checked | forWrite, portfolioAccess, projectIds, withAccount | internal | api-loop | `packages/server/supabase/functions/api/routes/accounts-register.ts` |
| GET | `/v1/admin/orgs/:orgId/funnel` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess, projectsWithoutEvents | internal | api-work | `packages/server/supabase/functions/api/routes/portfolio-funnel.ts` |
| PUT | `/v1/admin/orgs/:orgId/funnel` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-work | `packages/server/supabase/functions/api/routes/portfolio-funnel.ts` |
| GET | `/v1/admin/orgs/:orgId/monetization` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/connectors.ts` |
| GET | `/v1/admin/orgs/:orgId/portfolio` | `adminOrApiKey` | adminOrApiKey | checked | buildPortfolio, filterToGroup, groupRepeatedFindings, llmCostByProjectSince, loadDeclaredKinds, loadLatestReleases, loadLatestRuns, loadLatestRunsByApp, loadOpenReports, loadPresence, loadSdk, loadSpend, newestPerApp, openBugsAndUpdatesQuery, portfolioAccess, projectIds, refreshAppIcons, refreshIcons, repeatedFailureIds, scopeToGroup, sdkSkew, startRecipePageReads | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| POST | `/v1/admin/orgs/:orgId/portfolio/changes` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| GET | `/v1/admin/orgs/:orgId/portfolio/findings` | `adminOrApiKey` | adminOrApiKey | checked | buildPortfolioFindings, filterToGroup, groupRepeatedFindings, loadLatestRuns, loadLatestRunsByApp, loadPresence, loadSdk, portfolioAccess, projectIds, scopeToGroup, sdkSkew | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/orgs/:orgId/portfolio/resources` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/recipe-ingest.ts` |
| GET | `/v1/admin/orgs/:orgId/project-groups` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/project-groups.ts` |
| POST | `/v1/admin/orgs/:orgId/project-groups` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/project-groups.ts` |
| DELETE | `/v1/admin/orgs/:orgId/project-groups/:gid` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/project-groups.ts` |
| PATCH | `/v1/admin/orgs/:orgId/project-groups/:gid` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/project-groups.ts` |
| PUT | `/v1/admin/orgs/:orgId/project-groups/:gid/projects` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/project-groups.ts` |
| GET | `/v1/admin/orgs/:orgId/radar` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/radar.ts` |
| GET | `/v1/admin/orgs/:orgId/releases` | `adminOrApiKey` | adminOrApiKey | checked | loadStoreLines, portfolioAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| GET | `/v1/admin/orgs/:orgId/spend` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/spend-ledger.ts` |
| POST | `/v1/admin/orgs/:orgId/spend/imports` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/spend-ledger.ts` |
| DELETE | `/v1/admin/orgs/:orgId/spend/imports/:importId` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/spend-ledger.ts` |
| GET | `/v1/admin/pdca` | `requireAuth` | jwt | checked | checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| POST | `/v1/admin/pdca` | `requireAuth` | jwt | checked | assertTargetProjectAccess, checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| DELETE | `/v1/admin/pdca/:id` | `requireAuth` | jwt | checked | accessibleProjectIds, allowed, assertCallerProjectScope, assertRunAccess, checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| GET | `/v1/admin/pdca/:id` | `requireAuth` | jwt | checked | accessibleProjectIds, allowed, assertCallerProjectScope, assertRunAccess, checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| POST | `/v1/admin/pdca/:id/trigger` | `requireAuth` | jwt | checked | accessibleProjectIds, allowed, assertCallerProjectScope, assertRunAccess, checkProjectAccessIfNamed | internal | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| POST | `/v1/admin/pdca/improve-qa-stories` | `adminOrApiKey` | adminOrApiKey | checked | allowed, assertTargetProjectAccess, checkProjectAccessIfNamed, claimTenantRateLimitStrict, improveQaStories, userCanAccessProject | public | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| GET | `/v1/admin/pdca/stats` | `requireAuth` | jwt | checked | callerProjectIds, checkProjectAccessIfNamed, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| GET | `/v1/admin/pipeline` | `jwtAuth` | jwt | checked | allowed, ciJobsForHeads, enumerateAccessibleProjectIds, projectIds, readActionFacts, readDispatchers, readExpired, readHeldReverts, readIntake, readLocalInfra, readNewestDeploys, readNoLiveSite, readOpenReverts, readPipeline, readRegisteredLanes, scopedProjectIds, summarizeIntake, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/pipeline.ts` |
| POST | `/v1/admin/pipeline/actions` | `jwtAuth` | jwt | checked | allowed, ciJobsForHeads, expireAction, requeueClaims, revertAction, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/pipeline.ts` |
| GET | `/v1/admin/pipeline/fix/:id` | `jwtAuth` | jwt | checked | ciJobsForHeads, projectIds, readActionFacts, readDispatchers, readExpired, readHeldReverts, readIntake, readLocalInfra, readNewestDeploys, readNoLiveSite, readOpenReverts, readPipeline, readRegisteredLanes, summarizeIntake, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/pipeline.ts` |
| GET | `/v1/admin/plugins` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| POST | `/v1/admin/plugins` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| DELETE | `/v1/admin/plugins/:slug` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| PATCH | `/v1/admin/plugins/:slug` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| POST | `/v1/admin/plugins/:slug/rotate-secret` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| POST | `/v1/admin/plugins/:slug/test-event` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| GET | `/v1/admin/plugins/dispatch-log` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| GET | `/v1/admin/portfolio` | `jwtAuth` | jwt | checked | projectsWithoutVisits | internal | api | `packages/server/supabase/functions/api/routes/dashboard.ts` |
| POST | `/v1/admin/pr-checks/:id/override` | `jwtAuth` | jwt | checked | allowed, checkFor, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/pr-checks.ts` |
| POST | `/v1/admin/pr-checks/:id/recheck` | `jwtAuth` | jwt | checked | allowed, checkFor, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/pr-checks.ts` |
| GET | `/v1/admin/privacy-status` | `adminOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, enumerateAccessibleProjectIds | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, fetchLatestReportsBatch, fetchProjectSdkObservations, loadProjectCounts, loadRecentFixTruths, projectCapabilities | internal | api | `packages/server/supabase/functions/api/routes/projects-crud.ts` |
| POST | `/v1/admin/projects` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/projects-crud.ts` |
| DELETE | `/v1/admin/projects/:id` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/projects-crud.ts` |
| PATCH | `/v1/admin/projects/:id` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/projects-crud.ts` |
| GET | `/v1/admin/projects/:id/acceptance-checks/settings` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/acceptance-checks.ts` |
| PUT | `/v1/admin/projects/:id/acceptance-checks/settings` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/acceptance-checks.ts` |
| GET | `/v1/admin/projects/:id/ai-probes` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, getProbes | public | api-more | `packages/server/supabase/functions/api/routes/ai-probes.ts` |
| POST | `/v1/admin/projects/:id/ai-probes/no-tools` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, getProbes, setNoTools | internal | api-more | `packages/server/supabase/functions/api/routes/ai-probes.ts` |
| POST | `/v1/admin/projects/:id/ai-probes/qa-mailbox/code` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, qaCode | internal | api-more | `packages/server/supabase/functions/api/routes/ai-probes.ts` |
| POST | `/v1/admin/projects/:id/ai-probes/run` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, startRun | public | api-more | `packages/server/supabase/functions/api/routes/ai-probes.ts` |
| DELETE | `/v1/admin/projects/:id/ai-probes/target` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, deleteTarget | internal | api-more | `packages/server/supabase/functions/api/routes/ai-probes.ts` |
| PUT | `/v1/admin/projects/:id/ai-probes/target` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, getProbes, putTarget | internal | api-more | `packages/server/supabase/functions/api/routes/ai-probes.ts` |
| POST | `/v1/admin/projects/:id/ai-probes/verify` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, verify | internal | api-more | `packages/server/supabase/functions/api/routes/ai-probes.ts` |
| GET | `/v1/admin/projects/:id/ai-scan` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, getScan | public | api-more | `packages/server/supabase/functions/api/routes/ai-scan.ts` |
| POST | `/v1/admin/projects/:id/ai-scan/file` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/ai-scan.ts` |
| POST | `/v1/admin/projects/:id/ai-scan/scan` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, startScan | public | api-more | `packages/server/supabase/functions/api/routes/ai-scan.ts` |
| PUT | `/v1/admin/projects/:id/ai-scan/settings` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, putSettings | internal | api-more | `packages/server/supabase/functions/api/routes/ai-scan.ts` |
| GET | `/v1/admin/projects/:id/ai-scan/tokens` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, getTokens | public | api-more | `packages/server/supabase/functions/api/routes/ai-scan.ts` |
| GET | `/v1/admin/projects/:id/assistant` | `jwtAuth` | jwt | checked | projectConfigDenied | internal | api-more | `packages/server/supabase/functions/api/routes/sdk-assistant.ts` |
| PUT | `/v1/admin/projects/:id/assistant` | `jwtAuth` | jwt | checked | projectConfigDenied | internal | api-more | `packages/server/supabase/functions/api/routes/sdk-assistant.ts` |
| GET | `/v1/admin/projects/:id/assistant/logs` | `jwtAuth` | jwt | checked | projectConfigDenied | internal | api-more | `packages/server/supabase/functions/api/routes/sdk-assistant.ts` |
| PUT | `/v1/admin/projects/:id/attention-budget` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| POST | `/v1/admin/projects/:id/audit` | `adminOrApiKey` | adminOrApiKey | checked | allowed, consume, refreshStaleInventoryGates, resolveOwnedProject | internal | api-ext | `packages/server/supabase/functions/api/routes/fullstack-audit.ts` |
| POST | `/v1/admin/projects/:id/audit-pipelines` | `jwtAuth` | jwt | checked | callerCanAccessProject, skillScope | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/audit-pipelines/:runId/not-filed` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/autofix` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, kindWaitsForPerson | internal | api | `packages/server/supabase/functions/api/routes/autofix.ts` |
| POST | `/v1/admin/projects/:id/autofix/toggle` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/autofix.ts` |
| GET | `/v1/admin/projects/:id/backend-spans` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/backend/functions` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/backend/logs` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/backend/schema` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/ci-upkeep` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf, findsOf, projectIds, standingsOfLooks | internal | api-work | `packages/server/supabase/functions/api/routes/ci-upkeep.ts` |
| POST | `/v1/admin/projects/:id/ci-upkeep/answers` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/ci-upkeep.ts` |
| POST | `/v1/admin/projects/:id/ci-upkeep/look` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf, projectIds, standingsOfLooks | internal | api-work | `packages/server/supabase/functions/api/routes/ci-upkeep.ts` |
| POST | `/v1/admin/projects/:id/ci-upkeep/rules/:rule/on` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/ci-upkeep.ts` |
| PUT | `/v1/admin/projects/:id/ci-upkeep/settings` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/ci-upkeep.ts` |
| POST | `/v1/admin/projects/:id/codebase/analyze` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/codebase/analyze/:jobId` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/chat` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject, withAnthropicOrOpenAi | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/chat/stream` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject, withAnthropicOrOpenAi | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/codebase/chat/threads` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| DELETE | `/v1/admin/projects/:id/codebase/chat/threads/:threadId` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| PATCH | `/v1/admin/projects/:id/codebase/chat/threads/:threadId` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/codebase/chat/threads/:threadId/messages` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/codebase/diagram` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-diagram.ts` |
| POST | `/v1/admin/projects/:id/codebase/diagram` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, withAnthropicOrOpenAi | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-diagram.ts` |
| GET | `/v1/admin/projects/:id/codebase/diagram/overlay` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-diagram.ts` |
| DELETE | `/v1/admin/projects/:id/codebase/diagram/publish` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-diagram.ts` |
| POST | `/v1/admin/projects/:id/codebase/diagram/publish` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-diagram.ts` |
| GET | `/v1/admin/projects/:id/codebase/diagram/publish-preview` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-diagram.ts` |
| GET | `/v1/admin/projects/:id/codebase/digest` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, viewerOnly | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-digest.ts` |
| GET | `/v1/admin/projects/:id/codebase/domains` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject, onlyReads, withAnthropicOrOpenAi | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/enable` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| GET | `/v1/admin/projects/:id/codebase/explore` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| GET | `/v1/admin/projects/:id/codebase/heat` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| GET | `/v1/admin/projects/:id/codebase/impact` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/codebase/knowledge/graph` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/rotate-secret` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| POST | `/v1/admin/projects/:id/codebase/search` | `adminOrApiKey` | adminOrApiKey | checked | appAccess | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| GET | `/v1/admin/projects/:id/codebase/settings` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| PATCH | `/v1/admin/projects/:id/codebase/settings` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/codebase/stats` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| GET | `/v1/admin/projects/:id/codebase/summary` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject, handleSummary, onlyReads, withAnthropicOrOpenAi | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/summary` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject, handleSummary, onlyReads, withAnthropicOrOpenAi | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/sweep` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-codebase.ts` |
| GET | `/v1/admin/projects/:id/codebase/tour` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject, onlyReads, withAnthropicOrOpenAi | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/codebase/wiki/sources` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/wiki/sources` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| POST | `/v1/admin/projects/:id/codebase/wiki/sources/:sourceId/retry` | `adminOrApiKey` | adminOrApiKey | checked | allowed, appAccess, assertProjectAccess, callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/codebase-understand.ts` |
| GET | `/v1/admin/projects/:id/count-visits` | `jwtAuth` | jwt | checked | canManageProjectSdkConfig, userCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/count-visits.ts` |
| PUT | `/v1/admin/projects/:id/count-visits` | `jwtAuth` | jwt | checked | projectConfigDenied | internal | api | `packages/server/supabase/functions/api/routes/count-visits.ts` |
| GET | `/v1/admin/projects/:id/cursor-payers` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/cursor-payers.ts` |
| GET | `/v1/admin/projects/:id/cursor-turns` | `jwtAuth` | jwt | checked | callerCanAccessProject, keyDenied, resolveOwnedProject | internal | api-more | `packages/server/supabase/functions/api/routes/cursor-turns.ts` |
| PUT | `/v1/admin/projects/:id/cursor-turns` | `jwtAuth` | jwt | checked | callerCanAccessProject, keyDenied, resolveOwnedProject | internal | api-more | `packages/server/supabase/functions/api/routes/cursor-turns.ts` |
| GET | `/v1/admin/projects/:id/db-advisors` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/design` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, composeDesignPlane, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| POST | `/v1/admin/projects/:id/design/changes` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/design/deviance` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| POST | `/v1/admin/projects/:id/design/deviance/run` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/design/directions` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| POST | `/v1/admin/projects/:id/design/dispatch-findings` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/design/excerpt` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, composeDesignPlane, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/design/settings` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| PUT | `/v1/admin/projects/:id/design/settings` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/design/tokens` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/detectors` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| GET | `/v1/admin/projects/:id/evolution-history` | `adminOrApiKey` | adminOrApiKey | checked | accessibleProjectIds | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/experience/heat` | `jwtAuth` | jwt | checked | diagnosed, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/experience-heat.ts` |
| GET | `/v1/admin/projects/:id/fix-agent` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | public | api-loop | `packages/server/supabase/functions/api/routes/fix-agent.ts` |
| PUT | `/v1/admin/projects/:id/fix-agent` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | public | api-loop | `packages/server/supabase/functions/api/routes/fix-agent.ts` |
| GET | `/v1/admin/projects/:id/fix-roles` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fix-roles.ts` |
| PUT | `/v1/admin/projects/:id/fix-roles` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/fix-roles.ts` |
| GET | `/v1/admin/projects/:id/fixes/:fixId/ask-options` | `jwtAuth` | jwt | checked | allowed, askOptions, callerCanAccessProject, open | internal | api-loop | `packages/server/supabase/functions/api/routes/fix-ask.ts` |
| POST | `/v1/admin/projects/:id/fixes/ask` | `jwtAuth` | jwt | checked | allowed, askForChanges, callerCanAccessProject, fixHeld, open | internal | api-loop | `packages/server/supabase/functions/api/routes/fix-ask.ts` |
| POST | `/v1/admin/projects/:id/fixes/dry-run` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-integrations.ts` |
| POST | `/v1/admin/projects/:id/fixes/redo` | `jwtAuth` | jwt | checked | agentDispatchWait, allowed, callerCanAccessProject, chooseWay, cursorKeyById, fixHeld, fixRedo, mayQueueOnAppLanes, safety, safetyCheck, startFixes, stopAgent | internal | api-loop | `packages/server/supabase/functions/api/routes/fix-together.ts` |
| POST | `/v1/admin/projects/:id/fixes/together` | `jwtAuth` | jwt | checked | agentDispatchWait, allowed, callerCanAccessProject, chooseWay, fixHeld, fixTogether, mayQueueOnAppLanes, safety, startFixes | internal | api-loop | `packages/server/supabase/functions/api/routes/fix-together.ts` |
| POST | `/v1/admin/projects/:id/github/connect` | `jwtAuth` | jwt | checked | allowed, requireEditor, requireOrgRole, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/github-connect.ts` |
| POST | `/v1/admin/projects/:id/github/repo` | `jwtAuth` | jwt | checked | allowed, requireEditor, requireOrgRole, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/github-connect.ts` |
| POST | `/v1/admin/projects/:id/github/repos` | `jwtAuth` | jwt | checked | allowed, requireEditor, requireOrgRole, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/github-connect.ts` |
| GET | `/v1/admin/projects/:id/github/stack` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/github-connect.ts` |
| GET | `/v1/admin/projects/:id/guards` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/bug-guards.ts` |
| POST | `/v1/admin/projects/:id/guards/:guardId/retire` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/bug-guards.ts` |
| PUT | `/v1/admin/projects/:id/guards/policy` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/bug-guards.ts` |
| GET | `/v1/admin/projects/:id/held-fixes` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/held-fixes.ts` |
| POST | `/v1/admin/projects/:id/held-fixes/:attemptId/decide` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/held-fixes.ts` |
| POST | `/v1/admin/projects/:id/held-fixes/decide-batch` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/held-fixes.ts` |
| GET | `/v1/admin/projects/:id/held-fixes/sample` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/held-fixes.ts` |
| POST | `/v1/admin/projects/:id/held-fixes/sample` | `jwtAuth` | jwt | checked | access, allowed, startSample, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/held-fixes.ts` |
| POST | `/v1/admin/projects/:id/held-fixes/sample/:runId/accept` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/held-fixes.ts` |
| GET | `/v1/admin/projects/:id/home` | `jwtAuth` | jwt | checked | accessibleProjectIds, allowed, fetchLatestStampedSdkReports, fetchProjectSdkObservations, fixingBugsQuery, loadActivationSteps, memberTeams, openAndFixingBugsQuery, openBugsAndUpdatesQuery, projectCapabilities, projectFor, projectRole, readHome, readHomeNeeds, readProjectHome, readWorkerFlags, userCanAccessProject, viewerOnly | internal | api-ext | `packages/server/supabase/functions/api/routes/project-home.ts` |
| POST | `/v1/admin/projects/:id/home/live-site` | `jwtAuth` | jwt | checked | allowed, memberTeams, projectFor, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/project-home.ts` |
| POST | `/v1/admin/projects/:id/home/thumbnail` | `jwtAuth` | jwt | checked | allowed, memberTeams, projectFor, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/project-home.ts` |
| DELETE | `/v1/admin/projects/:id/identity-secret` | `jwtAuth` | jwt | checked | projectConfigDenied | internal | api | `packages/server/supabase/functions/api/routes/identity-secret.ts` |
| GET | `/v1/admin/projects/:id/identity-secret` | `jwtAuth` | jwt | checked | projectConfigDenied | internal | api | `packages/server/supabase/functions/api/routes/identity-secret.ts` |
| POST | `/v1/admin/projects/:id/identity-secret` | `jwtAuth` | jwt | checked | projectConfigDenied | internal | api | `packages/server/supabase/functions/api/routes/identity-secret.ts` |
| GET | `/v1/admin/projects/:id/ingest-setup` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, ingest, ingestSetup | internal | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/admin/projects/:id/journeys` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/journeys.ts` |
| PUT | `/v1/admin/projects/:id/journeys/recording` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/journeys.ts` |
| POST | `/v1/admin/projects/:id/journeys/scan` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/journeys.ts` |
| POST | `/v1/admin/projects/:id/keys` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-keys.ts` |
| DELETE | `/v1/admin/projects/:id/keys/:keyId` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-keys.ts` |
| PATCH | `/v1/admin/projects/:id/keys/:keyId/scopes` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-keys.ts` |
| POST | `/v1/admin/projects/:id/keys/rotate` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-keys.ts` |
| GET | `/v1/admin/projects/:id/local-followups` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, ciJobsForHeads, codeWorkRefusal, safetyCheck | internal | api-ext | `packages/server/supabase/functions/api/routes/local-followups.ts` |
| DELETE | `/v1/admin/projects/:id/membership` | `jwtAuth` | jwt | checked | the caller's project_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| PUT | `/v1/admin/projects/:id/north-star-baseline` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| POST | `/v1/admin/projects/:id/ops-key` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, mintOpsKey | public | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| POST | `/v1/admin/projects/:id/patch-runs` | `jwtAuth` | jwt | checked | allowed, open, safety | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| POST | `/v1/admin/projects/:id/patch-runs/read` | `jwtAuth` | jwt | checked | allowed, open | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/pq-readiness` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/pq-readiness.ts` |
| POST | `/v1/admin/projects/:id/pq-readiness/run` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/pq-readiness.ts` |
| GET | `/v1/admin/projects/:id/pr-checks` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/pr-checks.ts` |
| GET | `/v1/admin/projects/:id/pr-checks/:checkId/screens` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/pr-checks.ts` |
| POST | `/v1/admin/projects/:id/pr-checks/run` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/pr-checks.ts` |
| GET | `/v1/admin/projects/:id/preflight` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, loadIntegrationSignals | internal | api | `packages/server/supabase/functions/api/routes/project-integrations.ts` |
| GET | `/v1/admin/projects/:id/privacy-status` | `adminOrApiKey` | adminOrApiKey | checked | accessibleProjectIds | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/promise-health` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| GET | `/v1/admin/projects/:id/promise-owner` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| PUT | `/v1/admin/projects/:id/promise-targets` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| GET | `/v1/admin/projects/:id/quality-policy` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| PUT | `/v1/admin/projects/:id/quality-policy` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| GET | `/v1/admin/projects/:id/radar` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/radar.ts` |
| POST | `/v1/admin/projects/:id/radar/run` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/radar.ts` |
| GET | `/v1/admin/projects/:id/recipe` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| POST | `/v1/admin/projects/:id/recipe/changes` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| GET | `/v1/admin/projects/:id/recipe/changes/:jobId` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| GET | `/v1/admin/projects/:id/recipe/changes/:jobId/stream` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| GET | `/v1/admin/projects/:id/recipe/drift` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, loadLatestDesignScans | internal | api-more | `packages/server/supabase/functions/api/routes/recipe-ingest.ts` |
| GET | `/v1/admin/projects/:id/recipe/elements/:element` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/recipe/history` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| POST | `/v1/admin/projects/:id/recipe/refresh` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/admin/projects/:id/recipe/sources` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, readRecipeSources | internal | api-ext | `packages/server/supabase/functions/api/routes/recipe-changes.ts` |
| POST | `/v1/admin/projects/:id/release-freezes/:freezeId/lift` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| PUT | `/v1/admin/projects/:id/release-settings` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/merge-queue.ts` |
| PUT | `/v1/admin/projects/:id/releases/:rid/commit` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess, putReleaseCommit | internal | api-loop | `packages/server/supabase/functions/api/routes/security-proof.ts` |
| GET | `/v1/admin/projects/:id/releases/:rid/kit` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| PUT | `/v1/admin/projects/:id/releases/:rid/kit` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| DELETE | `/v1/admin/projects/:id/releases/:rid/kit/assets/:aid` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| POST | `/v1/admin/projects/:id/releases/:rid/kit/assets/:aid/finalize` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| POST | `/v1/admin/projects/:id/releases/:rid/kit/export` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| POST | `/v1/admin/projects/:id/releases/:rid/kit/refresh` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| POST | `/v1/admin/projects/:id/releases/:rid/kit/store-upload` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| POST | `/v1/admin/projects/:id/releases/:rid/kit/store-upload/:actionId/execute` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| POST | `/v1/admin/projects/:id/releases/:rid/kit/uploads` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withKit | internal | api-loop | `packages/server/supabase/functions/api/routes/release-kits.ts` |
| GET | `/v1/admin/projects/:id/repo-cleanup` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, previewRoute | internal | api-loop | `packages/server/supabase/functions/api/routes/repo-housekeeping.ts` |
| POST | `/v1/admin/projects/:id/repo-cleanup/requests` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, requestRoute, store | internal | api-loop | `packages/server/supabase/functions/api/routes/repo-housekeeping.ts` |
| POST | `/v1/admin/projects/:id/repo-cleanup/requests/:actionId/approve` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-loop | `packages/server/supabase/functions/api/routes/repo-housekeeping.ts` |
| POST | `/v1/admin/projects/:id/repo-cleanup/requests/:actionId/execute` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-loop | `packages/server/supabase/functions/api/routes/repo-housekeeping.ts` |
| POST | `/v1/admin/projects/:id/repo-cleanup/requests/:actionId/reject` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-loop | `packages/server/supabase/functions/api/routes/repo-housekeeping.ts` |
| POST | `/v1/admin/projects/:id/repo-cleanup/restore` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, restoreRoute, store | internal | api-loop | `packages/server/supabase/functions/api/routes/repo-housekeeping.ts` |
| GET | `/v1/admin/projects/:id/reporter-settings` | `jwtAuth` | jwt | checked | canAccessReportProject | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| PUT | `/v1/admin/projects/:id/reporter-settings` | `jwtAuth` | jwt | checked | canManageProjectSdkConfig | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| POST | `/v1/admin/projects/:id/reports` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, checkIngestQuota, ingest | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/reports/:reportId/acceptance-check` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/acceptance-checks.ts` |
| POST | `/v1/admin/projects/:id/reports/:reportId/acceptance-check` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/acceptance-checks.ts` |
| POST | `/v1/admin/projects/:id/reports/:reportId/acceptance-check/approve` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/acceptance-checks.ts` |
| PUT | `/v1/admin/projects/:id/reports/:reportId/evidence` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/admin/projects/:id/reports/:reportId/guards` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/bug-guards.ts` |
| POST | `/v1/admin/projects/:id/runner-key` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, mintRunnerKey | public | api-ext | `packages/server/supabase/functions/api/routes/ci.ts` |
| PUT | `/v1/admin/projects/:id/screens-scoring` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| GET | `/v1/admin/projects/:id/sdk-config` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, canManageProjectSdkConfig, normalizeSdkConfig, sdkConfigAccess | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| PUT | `/v1/admin/projects/:id/sdk-config` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, canManageProjectSdkConfig, claimTenantRateLimit, coerceSdkConfigUpdate, normalizeSdkConfig, sdkConfigAccess, sdkConfigUpdateErrors | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| GET | `/v1/admin/projects/:id/sdk-diagnostics` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-ci-secrets.ts` |
| GET | `/v1/admin/projects/:id/sdk-health` | `jwtAuth` | jwt | checked | access, allowed, cspAllowsConnect, readCsp, readSdkHealth, sdkHealthProblems, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/sdk-health.ts` |
| POST | `/v1/admin/projects/:id/sdk-health/tasks` | `jwtAuth` | jwt | checked | access, allowed, cspAllowsConnect, readCsp, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/sdk-health.ts` |
| GET | `/v1/admin/projects/:id/sdk-live` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-integrations.ts` |
| GET | `/v1/admin/projects/:id/search-ranks` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/search-rank.ts` |
| PUT | `/v1/admin/projects/:id/search-ranks` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/search-rank.ts` |
| POST | `/v1/admin/projects/:id/search-ranks/run` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/search-rank.ts` |
| GET | `/v1/admin/projects/:id/security-check` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getCheck, projectAccess | public | api-more | `packages/server/supabase/functions/api/routes/security-check.ts` |
| POST | `/v1/admin/projects/:id/security-check/decide` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, decide, projectAccess | internal | api-more | `packages/server/supabase/functions/api/routes/security-check.ts` |
| POST | `/v1/admin/projects/:id/security-check/scan` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess, startCheck | public | api-more | `packages/server/supabase/functions/api/routes/security-check.ts` |
| PUT | `/v1/admin/projects/:id/security-check/settings` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, projectAccess, putSettings | internal | api-more | `packages/server/supabase/functions/api/routes/security-check.ts` |
| POST | `/v1/admin/projects/:id/security-check/verify` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess, startCheck | public | api-more | `packages/server/supabase/functions/api/routes/security-check.ts` |
| GET | `/v1/admin/projects/:id/security-line` | `jwtAuth` | jwt | checked | loadSecurityFindings, userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/security-line.ts` |
| GET | `/v1/admin/projects/:id/security-proof` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getProof, projectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/security-proof.ts` |
| GET | `/v1/admin/projects/:id/security-workflow` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getWorkflow, projectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/security-proof.ts` |
| POST | `/v1/admin/projects/:id/security-workflow/pr` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, openWorkflowPr, projectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/security-proof.ts` |
| POST | `/v1/admin/projects/:id/sentry/import` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, importSentryIssues | internal | api-ext | `packages/server/supabase/functions/api/routes/sentry-import.ts` |
| GET | `/v1/admin/projects/:id/sentry/policy` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | public | api-ext | `packages/server/supabase/functions/api/routes/sentry-policy.ts` |
| PUT | `/v1/admin/projects/:id/sentry/policy` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | public | api-ext | `packages/server/supabase/functions/api/routes/sentry-policy.ts` |
| GET | `/v1/admin/projects/:id/setting-marks` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| GET | `/v1/admin/projects/:id/setup` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectOr404 | internal | api | `packages/server/supabase/functions/api/routes/setup.ts` |
| POST | `/v1/admin/projects/:id/setup` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectOr404, proposeSetup | internal | api | `packages/server/supabase/functions/api/routes/setup.ts` |
| POST | `/v1/admin/projects/:id/setup-funnel/diagnosis-viewed` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-integrations.ts` |
| GET | `/v1/admin/projects/:id/site-audit` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/site-audit.ts` |
| PUT | `/v1/admin/projects/:id/site-audit` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/site-audit.ts` |
| POST | `/v1/admin/projects/:id/site-audit/run` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/site-audit.ts` |
| DELETE | `/v1/admin/projects/:id/site-watch` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/site-watch.ts` |
| GET | `/v1/admin/projects/:id/site-watch` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/site-watch.ts` |
| PUT | `/v1/admin/projects/:id/site-watch` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/site-watch.ts` |
| POST | `/v1/admin/projects/:id/site-watch/run` | `jwtAuth` | jwt | checked | access, allowed, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/site-watch.ts` |
| POST | `/v1/admin/projects/:id/skill-runs` | `jwtAuth` | jwt | checked | allowed, userCanAccessProject, writable | internal | api-repo | `packages/server/supabase/functions/api/routes/skill-runs.ts` |
| POST | `/v1/admin/projects/:id/skill-runs/:runId/stop` | `jwtAuth` | jwt | checked | allowed, userCanAccessProject, writable | internal | api-repo | `packages/server/supabase/functions/api/routes/skill-runs.ts` |
| GET | `/v1/admin/projects/:id/store` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, loadStoreLines | internal | api-loop | `packages/server/supabase/functions/api/routes/store-ops.ts` |
| POST | `/v1/admin/projects/:id/store/review` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/store-ops.ts` |
| GET | `/v1/admin/projects/:id/store/reviews` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/store-review-intake.ts` |
| POST | `/v1/admin/projects/:id/store/reviews/pull` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/store-review-intake.ts` |
| PUT | `/v1/admin/projects/:id/store/reviews/settings` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/store-review-intake.ts` |
| GET | `/v1/admin/projects/:id/supabase-token/reuse` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-more | `packages/server/supabase/functions/api/routes/supabase-token-reuse.ts` |
| POST | `/v1/admin/projects/:id/supabase-token/reuse` | `jwtAuth` | jwt | checked | allowed, reuse | internal | api-more | `packages/server/supabase/functions/api/routes/supabase-token-reuse.ts` |
| POST | `/v1/admin/projects/:id/sync-ci-secrets` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/project-ci-secrets.ts` |
| POST | `/v1/admin/projects/:id/test-report` | `jwtAuth` | jwt | checked | callerCanAccessProject, checkIngestQuota, ingestReport | internal | api | `packages/server/supabase/functions/api/routes/project-integrations.ts` |
| GET | `/v1/admin/projects/:id/upkeep` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| POST | `/v1/admin/projects/:id/upkeep/close` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| POST | `/v1/admin/projects/:id/upkeep/items` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| POST | `/v1/admin/projects/:id/upkeep/jobs/:jobId/give-back` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| POST | `/v1/admin/projects/:id/upkeep/jobs/:jobId/prove` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| POST | `/v1/admin/projects/:id/upkeep/jobs/:jobId/send` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| POST | `/v1/admin/projects/:id/upkeep/next` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| POST | `/v1/admin/projects/:id/upkeep/put-back` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| PUT | `/v1/admin/projects/:id/upkeep/settings` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerOf | internal | api-work | `packages/server/supabase/functions/api/routes/upkeep.ts` |
| GET | `/v1/admin/projects/:id/verify-settings` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, getSettings, projectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/verify.ts` |
| PUT | `/v1/admin/projects/:id/verify-settings` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, projectAccess, putSettings | internal | api-ext | `packages/server/supabase/functions/api/routes/verify.ts` |
| GET | `/v1/admin/projects/:id/verify-workflow` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getWorkflow, projectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/verify.ts` |
| POST | `/v1/admin/projects/:id/verify-workflow/pr` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, openWorkflowPr, projectAccess | internal | api-ext | `packages/server/supabase/functions/api/routes/verify.ts` |
| GET | `/v1/admin/projects/:id/videos` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| POST | `/v1/admin/projects/:id/videos` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| DELETE | `/v1/admin/projects/:id/videos/:vid` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| POST | `/v1/admin/projects/:id/videos/:vid/finalize` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| GET | `/v1/admin/projects/:id/videos/voices` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| PUT | `/v1/admin/projects/:id/videos/voices` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| POST | `/v1/admin/projects/:id/videos/voices/pick` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| GET | `/v1/admin/projects/:id/videos/voices/picks` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withProject | public | api-loop | `packages/server/supabase/functions/api/routes/project-videos.ts` |
| GET | `/v1/admin/projects/:id/vulnerabilities` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, getVulns, projectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/vulnerabilities.ts` |
| PATCH | `/v1/admin/projects/:id/vulnerabilities/groups` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, projectAccess, setGroupStatus | internal | api-loop | `packages/server/supabase/functions/api/routes/vulnerabilities.ts` |
| POST | `/v1/admin/projects/:id/vulnerabilities/scan` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, projectAccess, scanNow | internal | api-loop | `packages/server/supabase/functions/api/routes/vulnerabilities.ts` |
| PUT | `/v1/admin/projects/:id/vulnerabilities/settings` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, projectAccess, putSettings | internal | api-loop | `packages/server/supabase/functions/api/routes/vulnerabilities.ts` |
| POST | `/v1/admin/projects/:pid/content-quality/dismiss` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| GET | `/v1/admin/projects/:pid/fresh-eyes` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| POST | `/v1/admin/projects/:pid/fresh-eyes` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, parseFreshEyesRequest | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| GET | `/v1/admin/projects/:pid/fresh-eyes/:runId` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| PUT | `/v1/admin/projects/:pid/fresh-eyes/:runId` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| POST | `/v1/admin/projects/:pid/fresh-eyes/:runId/cancel` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| POST | `/v1/admin/projects/:pid/fresh-eyes/:runId/findings` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, checkIngestQuota | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| POST | `/v1/admin/projects/:pid/fresh-eyes/:runId/uploads` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/fresh-eyes.ts` |
| POST | `/v1/admin/projects/:pid/gate-findings/:id/dismiss` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/gate-finding-dismiss.ts` |
| GET | `/v1/admin/projects/:pid/github/share-candidates` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerCanAccessProjects, enumerateAccessibleProjectIds, managedSources | internal | api-loop | `packages/server/supabase/functions/api/routes/github-share.ts` |
| POST | `/v1/admin/projects/:pid/github/share-from` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, callerCanAccessProjects, claimTenantRateLimit, enumerateAccessibleProjectIds, managedSources | internal | api-loop | `packages/server/supabase/functions/api/routes/github-share.ts` |
| GET | `/v1/admin/projects/:pid/integrations` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| POST | `/v1/admin/projects/:pid/integrations/discord/test` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| POST | `/v1/admin/projects/:pid/integrations/probe/:kind` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| POST | `/v1/admin/projects/:pid/integrations/slack/test` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| POST | `/v1/admin/projects/:pid/integrations/teams/test` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| GET | `/v1/admin/projects/:pid/personas` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/personas.ts` |
| POST | `/v1/admin/projects/:pid/personas` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/personas.ts` |
| DELETE | `/v1/admin/projects/:pid/personas/:id` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/personas.ts` |
| PATCH | `/v1/admin/projects/:pid/personas/:id` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/personas.ts` |
| GET | `/v1/admin/projects/:pid/platform-rollup` | `jwtAuth` | jwt | checked | ownedProjectIds, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| GET | `/v1/admin/projects/:pid/pull-requests` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/pull-requests.ts` |
| POST | `/v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge` | `jwtAuth` | jwt | checked | callerCanAccessProject, gatedMergePullRequest | internal | api-repo | `packages/server/supabase/functions/api/routes/pull-requests.ts` |
| GET | `/v1/admin/projects/:pid/qa-coverage` | `jwtOrApiKey` | adminOrApiKey | checked | ownedProjectIds, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| GET | `/v1/admin/projects/:pid/qa-coverage-summary` | `jwtAuth` | jwt | checked | ownedProjectIds, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| GET | `/v1/admin/projects/:pid/qa-coverage/stats` | `jwtAuth` | jwt | checked | ownedProjectIds, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| POST | `/v1/admin/projects/:pid/qa-stories` | `jwtAuth` | jwt | checked | ownedProjectIds, qaViewerDenied, resolveProject, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| DELETE | `/v1/admin/projects/:pid/qa-stories/:sid` | `jwtAuth` | jwt | checked | ownedProjectIds, qaViewerDenied, resolveProject, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| GET | `/v1/admin/projects/:pid/qa-stories/:sid` | `jwtAuth` | jwt | checked | ownedProjectIds, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| PATCH | `/v1/admin/projects/:pid/qa-stories/:sid` | `jwtAuth` | jwt | checked | ownedProjectIds, qaViewerDenied, resolveProject, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| POST | `/v1/admin/projects/:pid/qa-stories/:sid/run` | `adminOrApiKey` | adminOrApiKey | checked | ownedProjectIds, qaViewerDenied, resolveProject, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| GET | `/v1/admin/projects/:pid/qa-stories/:sid/runs` | `adminOrApiKey` | adminOrApiKey | checked | ownedProjectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| GET | `/v1/admin/projects/:pid/qa-stories/:sid/runs/:rid/evidence` | `jwtAuth` | jwt | checked | ownedProjectIds, resolveProject | internal | api-ext | `packages/server/supabase/functions/api/routes/qa-coverage.ts` |
| GET | `/v1/admin/projects/:pid/safety` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, project | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| PUT | `/v1/admin/projects/:pid/safety/ring` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, project | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| PATCH | `/v1/admin/projects/:pid/safety/settings` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, project | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| POST | `/v1/admin/projects/:pid/safety/stops/:id/reset` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, project | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| PUT | `/v1/admin/projects/:pid/safety/switches` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, project | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| PUT | `/v1/admin/projects/:pid/safety/widget` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, project | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| POST | `/v1/admin/projects/:pid/sdk-upgrade` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, evaluateSdkUpgradePostGate, reuse | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| DELETE | `/v1/admin/projects/:pid/sdk-upgrade/:id` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| GET | `/v1/admin/projects/:pid/sdk-upgrade/:id` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| POST | `/v1/admin/projects/:pid/sdk-upgrade/:id/merge` | `jwtAuth` | jwt | checked | callerCanAccessProject, gatedMergePullRequest | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| GET | `/v1/admin/projects/:pid/sdk-upgrade/:id/stream` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, stillHasAccess, viewerOnly | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| POST | `/v1/admin/projects/:pid/sdk-upgrade/:id/sync` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| GET | `/v1/admin/projects/:pid/sdk-upgrade/in-flight` | `jwtAuth` | jwt | checked | callerCanAccessProject, viewerOnly | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| GET | `/v1/admin/projects/:pid/sdk-upgrade/lockfile-helper` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| POST | `/v1/admin/projects/:pid/sdk-upgrade/lockfile-helper` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/sdk-upgrade.ts` |
| PUT | `/v1/admin/projects/:pid/test-accounts` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/personas.ts` |
| GET | `/v1/admin/projects/:pid/timeline` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-timeline.ts` |
| POST | `/v1/admin/projects/:pid/timeline/baselines` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, claimTenantRateLimit | public | api-loop | `packages/server/supabase/functions/api/routes/ux-timeline.ts` |
| PATCH | `/v1/admin/projects/:pid/timeline/baselines/:id` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-timeline.ts` |
| GET | `/v1/admin/projects/:pid/timeline/run-plan` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-timeline.ts` |
| PATCH | `/v1/admin/projects/:pid/timeline/settings` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-timeline.ts` |
| GET | `/v1/admin/projects/:pid/timeline/surfaces/:key` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-timeline.ts` |
| GET | `/v1/admin/projects/:pid/ux-captures/automation` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-setup.ts` |
| POST | `/v1/admin/projects/:pid/ux-captures/automation/pr` | `jwtAuth` | jwt | checked | callerCanAccessProject, claimTenantRateLimit | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-setup.ts` |
| POST | `/v1/admin/projects/:pid/ux-captures/automation/run` | `jwtAuth` | jwt | checked | callerCanAccessProject, claimTenantRateLimit, queueWorkerCapture | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-setup.ts` |
| POST | `/v1/admin/projects/:pid/ux-captures/automation/setup` | `jwtAuth` | jwt | checked | callerCanAccessProject, claimTenantRateLimit | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-setup.ts` |
| GET | `/v1/admin/projects/:pid/ux-captures/coverage` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-coverage.ts` |
| GET | `/v1/admin/projects/:pid/ux-captures/signed-in` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-signed-in.ts` |
| POST | `/v1/admin/projects/:pid/ux-captures/signed-in` | `jwtAuth` | jwt | checked | callerCanAccessProject, claimTenantRateLimit, queueWebCapture | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-signed-in.ts` |
| GET | `/v1/admin/projects/:pid/ux-runs` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/ux-runs.ts` |
| GET | `/v1/admin/projects/:pid/ux-runs/:runId` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/ux-runs.ts` |
| PUT | `/v1/admin/projects/:pid/ux-runs/:runId` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/ux-runs.ts` |
| POST | `/v1/admin/projects/:pid/ux-runs/:runId/merge` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, gatedMergePullRequest, prContext | internal | api-repo | `packages/server/supabase/functions/api/routes/ux-runs.ts` |
| GET | `/v1/admin/projects/:pid/ux-runs/:runId/pull-request` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, prContext | internal | api-repo | `packages/server/supabase/functions/api/routes/ux-runs.ts` |
| POST | `/v1/admin/projects/:pid/ux-runs/:runId/surfaces/:key/report` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/ux-runs.ts` |
| POST | `/v1/admin/projects/:pid/ux-runs/:runId/uploads` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/ux-runs.ts` |
| GET | `/v1/admin/projects/:pid/ux-runs/cloud` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-cloud.ts` |
| POST | `/v1/admin/projects/:pid/ux-runs/cloud` | `jwtAuth` | jwt | checked | callerCanAccessProject, claimTenantRateLimit | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-cloud.ts` |
| GET | `/v1/admin/projects/:pid/ux-scorecard` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| PATCH | `/v1/admin/projects/:pid/ux-scorecard` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| DELETE | `/v1/admin/projects/:pid/ux-scorecard-marks` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, markAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| PUT | `/v1/admin/projects/:pid/ux-scorecard-marks` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, markAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| PUT | `/v1/admin/projects/:pid/ux-scorecard/:runId` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, writeAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| POST | `/v1/admin/projects/:pid/ux-scorecard/:runId/file` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, checkIngestQuota, writeAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| POST | `/v1/admin/projects/:pid/ux-scorecard/:runId/group` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, mergeGrouping, withAnthropicOrOpenAi, writeAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| POST | `/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/ux-scorecard-budget.ts` |
| POST | `/v1/admin/projects/:pid/ux-scorecard/:runId/pictures` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, writeAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| POST | `/v1/admin/projects/:pid/ux-scorecard/:runId/score` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, withAnthropicOrOpenAi, writeAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| POST | `/v1/admin/projects/:pid/ux-scorecard/:runId/uploads` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerCanAccessProject, writeAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-scorecard.ts` |
| GET | `/v1/admin/projects/:pid/ux-site-check` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-site-check.ts` |
| POST | `/v1/admin/projects/:pid/ux-site-check` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, cancel, claimTenantRateLimit, startSiteCheck, versionTxt | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-site-check.ts` |
| POST | `/v1/admin/projects/:pid/ux-site-check/:runId/advance` | `jwtAuth` | jwt | checked | advance, allowed, callerCanAccessProject, loadRun | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-site-check.ts` |
| POST | `/v1/admin/projects/:pid/ux-site-check/:runId/cancel` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, cancel, loadRun | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-site-check.ts` |
| POST | `/v1/admin/projects/:pid/ux-site-check/after-deploy` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-site-check.ts` |
| GET | `/v1/admin/projects/:pid/ux-upload-review/:runId` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, loadRun | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-upload-review.ts` |
| POST | `/v1/admin/projects/:pid/ux-upload-review/:runId/start` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, loadRun, start | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-upload-review.ts` |
| POST | `/v1/admin/projects/:pid/ux-upload-review/:runId/stop` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, loadRun, stop | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-upload-review.ts` |
| GET | `/v1/admin/projects/:projectId/support-tickets/linkable` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/projects/stats` | `jwtAuth` | jwt | checked | countReportsPerProject, enumerateAccessibleProjectIds, projectIds | internal | api | `packages/server/supabase/functions/api/routes/projects-crud.ts` |
| GET | `/v1/admin/prompt-lab` | `jwtAuth` | jwt | checked | callerProjectIds, promptLabVisibilityFilter | internal | api | `packages/server/supabase/functions/api/routes/prompt-lab.ts` |
| GET | `/v1/admin/prompt-lab/drift` | `jwtAuth` | jwt | checked | callerProjectIds, callerReachableProjectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/prompt-lab-governance.ts` |
| GET | `/v1/admin/prompt-lab/governance` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/prompt-lab-governance.ts` |
| POST | `/v1/admin/prompt-lab/prompts` | `jwtAuth` | jwt | checked | callerProjectIds, callerReachableProjectIds, projectConfigDenied | internal | api | `packages/server/supabase/functions/api/routes/prompt-lab.ts` |
| DELETE | `/v1/admin/prompt-lab/prompts/:id` | `jwtAuth` | jwt | checked | callerReachableProjectIds, projectConfigDenied | internal | api | `packages/server/supabase/functions/api/routes/prompt-lab.ts` |
| PATCH | `/v1/admin/prompt-lab/prompts/:id` | `jwtAuth` | jwt | checked | callerReachableProjectIds, projectConfigDenied | internal | api | `packages/server/supabase/functions/api/routes/prompt-lab.ts` |
| POST | `/v1/admin/prompt-lab/prompts/:id/approve` | `jwtAuth` | jwt | checked | callerReachableProjectIds, projectConfigDenied | internal | api-loop | `packages/server/supabase/functions/api/routes/prompt-lab-governance.ts` |
| POST | `/v1/admin/prompt-lab/prompts/:id/eval` | `jwtAuth` | jwt | checked | callerReachableProjectIds, projectConfigDenied, withAnthropicOrOpenAi | internal | api-loop | `packages/server/supabase/functions/api/routes/prompt-lab-governance.ts` |
| POST | `/v1/admin/prompt-lab/proposals/:id/dismiss` | `jwtAuth` | jwt | checked | callerReachableProjectIds, projectConfigDenied | internal | api-loop | `packages/server/supabase/functions/api/routes/prompt-lab-governance.ts` |
| GET | `/v1/admin/prompt-lab/stats` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/prompt-lab.ts` |
| GET | `/v1/admin/published-apps/:projectId` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| PUT | `/v1/admin/published-apps/:projectId` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| GET | `/v1/admin/published-apps/:projectId/bounties` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| PUT | `/v1/admin/published-apps/:projectId/bounties` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| GET | `/v1/admin/published-apps/:projectId/marketplace-settings` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| PUT | `/v1/admin/published-apps/:projectId/marketplace-settings` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| POST | `/v1/admin/published-apps/:projectId/pause` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| POST | `/v1/admin/published-apps/:projectId/publish` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| GET | `/v1/admin/published-apps/:projectId/stats` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| GET | `/v1/admin/published-apps/:projectId/targeting` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| PUT | `/v1/admin/published-apps/:projectId/targeting` | `jwtAuth` | jwt | checked | allowed, requirePublishedAppsAccess, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/published-apps.ts` |
| GET | `/v1/admin/quality/fixes` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| POST | `/v1/admin/quality/held-reverts` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| POST | `/v1/admin/query` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, executeNaturalLanguageQuery, viewerAiRefusal, writable | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/query/history` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| DELETE | `/v1/admin/query/history/:id` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| PATCH | `/v1/admin/query/history/:id` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| POST | `/v1/admin/query/raw` | `jwtAuth` | jwt | checked | callerProjectIds, viewerAiRefusal, writable | internal | api | `packages/server/supabase/functions/api/routes/graph-query.ts` |
| GET | `/v1/admin/query/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/query/team` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/queue` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/queue.ts` |
| POST | `/v1/admin/queue/:id/retry` | `jwtAuth` | jwt | checked | callerReachableProjectIds, userCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/queue.ts` |
| POST | `/v1/admin/queue/flush-queued` | `jwtAuth` | jwt | checked | allowed, callerProjectIds, userCanAccessProject, writable, writableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/queue.ts` |
| POST | `/v1/admin/queue/recover` | `jwtAuth` | jwt | checked | allowed, callerProjectIds, recoverStranded, userCanAccessProject, writable, writableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/queue.ts` |
| GET | `/v1/admin/queue/stats` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/queue.ts` |
| GET | `/v1/admin/queue/summary` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/queue.ts` |
| GET | `/v1/admin/queue/throughput` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/queue.ts` |
| GET | `/v1/admin/release-batch` | `jwtAuth` | jwt | checked | ciJobsForHeads, enumerateAccessibleProjectIds, projectIds, readReleaseBatch, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/release-batch.ts` |
| GET | `/v1/admin/releases` | `adminOrApiKey` | adminOrApiKey | checked | intersectOrgAndProjectScope | public | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| DELETE | `/v1/admin/releases/:id` | `adminOrApiKey` | adminOrApiKey | checked | assertReleaseRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| GET | `/v1/admin/releases/:id` | `adminOrApiKey` | adminOrApiKey | checked | assertReleaseRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| PATCH | `/v1/admin/releases/:id` | `adminOrApiKey` | adminOrApiKey | checked | assertReleaseRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| POST | `/v1/admin/releases/:id/publish` | `adminOrApiKey` | adminOrApiKey | checked | assertReleaseRowAccess, assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| GET | `/v1/admin/releases/auto-release` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| GET | `/v1/admin/releases/deploys` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | public | api-loop | `packages/server/supabase/functions/api/routes/release-deploys.ts` |
| POST | `/v1/admin/releases/draft` | `adminOrApiKey` | adminOrApiKey | checked | assertTargetProjectAccess | internal | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| GET | `/v1/admin/releases/stats` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, resolveOwnedProject | internal | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| POST | `/v1/admin/releases/trains/:id/rollback` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api-more | `packages/server/supabase/functions/api/routes/quality-gate.ts` |
| GET | `/v1/admin/repo/activity` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/repo/overview` | `jwtAuth` | jwt | checked | callerCanAccessProject, stats | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/repo/repos` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| POST | `/v1/admin/repo/repos` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| DELETE | `/v1/admin/repo/repos/:repoId` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| PUT | `/v1/admin/repo/repos/:repoId` | `jwtAuth` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/repo/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/report-id/:prefix` | `jwtAuth` | jwt | checked | callerReachableProjectIds | internal | api-ext | `packages/server/supabase/functions/api/routes/report-pipeline.ts` |
| GET | `/v1/admin/reporter-outbox` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| PATCH | `/v1/admin/reporter-outbox/:id` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerReachableProjectIds, outboxRowProject | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| POST | `/v1/admin/reporter-outbox/:id/discard` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerReachableProjectIds, outboxRowProject | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| POST | `/v1/admin/reporter-outbox/:id/release` | `adminOrApiKey` | adminOrApiKey | checked | allowed, callerReachableProjectIds, outboxRowProject | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| GET | `/v1/admin/reporter-updates-mode` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| PUT | `/v1/admin/reporter-updates-mode` | `jwtAuth` | jwt | checked | callerReachableProjectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| GET | `/v1/admin/reports` | `adminOrApiKey` | adminOrApiKey | checked | alreadyFixedReportIds, breakdownsShown, listQuery, loadReportFixTruths, loadSecurityFindings, projectIds, scopedOwnedProjectIds | public | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| DELETE | `/v1/admin/reports/:id` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, deleteReport | internal | api | `packages/server/supabase/functions/api/routes/report-delete.ts` |
| GET | `/v1/admin/reports/:id` | `adminOrApiKey` | adminOrApiKey | checked | auditReaderOf, canAccessReportProject, loadReportFixTruths, reportNotFoundResponse, viewerOnly | public | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| PATCH | `/v1/admin/reports/:id` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| GET | `/v1/admin/reports/:id/blast-radius` | `adminOrApiKey` | adminOrApiKey | checked | canAccessReportProject | internal | api | `packages/server/supabase/functions/api/routes/report-agent-context.ts` |
| POST | `/v1/admin/reports/:id/check-commit` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| GET | `/v1/admin/reports/:id/fix-context` | `adminOrApiKey` | adminOrApiKey | checked | canAccessReportProject, viewerOnly | public | api | `packages/server/supabase/functions/api/routes/report-agent-context.ts` |
| POST | `/v1/admin/reports/:id/known-issues` | `jwtAuth` | jwt | checked | userCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| GET | `/v1/admin/reports/:id/pipeline` | `jwtAuth` | jwt | checked | buildReportTrail, canAccessReportProject, diagnosisLimitReached, limitReachedFor, loadReport | internal | api-ext | `packages/server/supabase/functions/api/routes/report-pipeline.ts` |
| POST | `/v1/admin/reports/:id/pipeline/retry` | `jwtAuth` | jwt | checked | canAccessReportProject, diagnosisLimitReached, limitReachedFor, loadReport, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/report-pipeline.ts` |
| POST | `/v1/admin/reports/:id/promote` | `jwtAuth` | jwt | checked | canAccessReportProject, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/report-pipeline.ts` |
| GET | `/v1/admin/reports/:id/replay-url` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| POST | `/v1/admin/reports/:id/reply` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| GET | `/v1/admin/reports/:id/reporter-view` | `jwtAuth` | jwt | checked | canAccessReportProject | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| POST | `/v1/admin/reports/:id/request-info` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api-loop | `packages/server/supabase/functions/api/routes/reporter-admin.ts` |
| POST | `/v1/admin/reports/:id/sentry/close` | `jwtAuth` | jwt | checked | archiveLinkedSentryIssues, resolveLinkedSentryIssues, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/report-sentry.ts` |
| GET | `/v1/admin/reports/:id/timeline` | `adminOrApiKey` | adminOrApiKey | checked | callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| POST | `/v1/admin/reports/bulk` | `jwtAuth` | jwt | checked | callerCanAccessProject, callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| POST | `/v1/admin/reports/bulk/:mutationId/undo` | `jwtAuth` | jwt | checked | callerCanAccessProject, callerReachableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| GET | `/v1/admin/reports/severity-stats` | `jwtAuth` | jwt | checked | scopedOwnedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| POST | `/v1/admin/reports/similarity` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds, callerReachableProjectIds, strictestPrivacyProject | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| GET | `/v1/admin/reports/stats` | `jwtAuth` | jwt | checked | callerProjectIds, inProjects, projectIds, resolveOwnedProject, unpinnedReportStats | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| POST | `/v1/admin/research/search` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/research.ts` |
| GET | `/v1/admin/research/sessions` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/research.ts` |
| GET | `/v1/admin/research/sessions/:id` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/research.ts` |
| POST | `/v1/admin/research/snippets/:id/attach` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/research.ts` |
| GET | `/v1/admin/research/stats` | `jwtAuth` | jwt | checked | callerProjectIds, resolveOwnedProject | internal | api-repo | `packages/server/supabase/functions/api/routes/research.ts` |
| GET | `/v1/admin/residency` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, manageableProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| PUT | `/v1/admin/residency/:projectId` | `jwtAuth` | jwt | checked | allowed, callerCanAccessProject, requireDataGovernanceRole | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/retention-status` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/rewards/activity` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/bonus-points` | `adminOrApiKey` | adminOrApiKey | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/contributors/:id` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/disputes` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/disputes/:id/resolve` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/identity-providers` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/identity-providers` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| DELETE | `/v1/admin/rewards/identity-providers/:id` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| PATCH | `/v1/admin/rewards/identity-providers/:id` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/leaderboard` | `adminOrApiKey` | adminOrApiKey | checked | requireRewardsOrg, resolveAccessibleOrg, resolveRewardsOrgId | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/overview` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/payouts` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/presets/apply` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| PUT | `/v1/admin/rewards/project-status` | `jwtAuth` | jwt | checked | canManageProjectSdkConfig, requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/quests` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/quests` | `jwtAuth` | jwt | checked | projectIds, refuseOtherTeamsApp, requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| DELETE | `/v1/admin/rewards/quests/:id` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/redemptions` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-repo | `packages/server/supabase/functions/api/routes/redemption-switch.ts` |
| PUT | `/v1/admin/rewards/redemptions` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-repo | `packages/server/supabase/functions/api/routes/redemption-switch.ts` |
| GET | `/v1/admin/rewards/retention-impact` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/rules` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| PUT | `/v1/admin/rewards/rules` | `jwtAuth` | jwt | checked | projectIds, refuseOtherTeamsApp, requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/set-tier` | `adminOrApiKey` | adminOrApiKey | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/simulate` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/stats` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/tiers` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| PUT | `/v1/admin/rewards/tiers` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/admin/rewards/webhooks` | `jwtAuth` | jwt | checked | requireRewardsOrg, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/webhooks` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| DELETE | `/v1/admin/rewards/webhooks/:id` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/admin/rewards/webhooks/test` | `jwtAuth` | jwt | checked | requireRewardsWriter, resolveAccessibleOrg | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| PUT | `/v1/admin/safety/flags/:name` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| PUT | `/v1/admin/safety/platform` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| PUT | `/v1/admin/safety/platform/widget` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-loop | `packages/server/supabase/functions/api/routes/safety.ts` |
| POST | `/v1/admin/sentry/verdict-backfill` | `jwtAuth` | jwt | checked | backfillSentryVerdicts | internal | api-ext | `packages/server/supabase/functions/api/routes/sentry-policy.ts` |
| GET | `/v1/admin/settings` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| PATCH | `/v1/admin/settings` | `jwtAuth` | jwt | checked | coerceSdkConfigUpdate, requireOrgRole, requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| PUT | `/v1/admin/settings/benchmarking` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| GET | `/v1/admin/settings/stats` | `jwtAuth` | jwt | checked | loadIntegrationSignals, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| POST | `/v1/admin/settings/test-slack` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| GET | `/v1/admin/setup` | `jwtAuth` | jwt | checked | buildSetupResponse, enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/onboarding-setup.ts` |
| GET | `/v1/admin/setup-gaps` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, loadAgentCredits, userCanAccessProject | internal | api-ext | `packages/server/supabase/functions/api/routes/setup-gaps.ts` |
| GET | `/v1/admin/signals/heat` | `jwtAuth` | jwt | checked | callerProjectIds, readSignalHeat | internal | api-ext | `packages/server/supabase/functions/api/routes/signal-heat.ts` |
| GET | `/v1/admin/skill-runs` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, skillScope, userCanAccessProject | internal | api-repo | `packages/server/supabase/functions/api/routes/skill-runs.ts` |
| GET | `/v1/admin/skills` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, callerProjectIds, checkProjectAccessIfNamed, enumerateAccessibleProjectIds, listScope, requestScope, skillScope | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| GET | `/v1/admin/skills/:slug` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, callerProjectIds, checkProjectAccessIfNamed, requestScope, skillScope | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| GET | `/v1/admin/skills/cloud-readiness` | `requireAuthOrApiKey` | adminOrApiKey | checked | checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| GET | `/v1/admin/skills/pipelines` | `requireAuthOrApiKey` | adminOrApiKey | checked | checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| POST | `/v1/admin/skills/pipelines` | `requireAuthOrApiKey` | adminOrApiKey | checked | assertTargetProjectAccess, checkProjectAccessIfNamed, claimTenantRateLimit, skillScope | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| DELETE | `/v1/admin/skills/pipelines/:id` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, allowed, assertCallerProjectScope, assertRunAccess, checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| GET | `/v1/admin/skills/pipelines/:id` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, allowed, assertCallerProjectScope, assertRunAccess, checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| POST | `/v1/admin/skills/pipelines/:runId/start` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, allowed, assertCallerProjectScope, assertRunAccess, checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| POST | `/v1/admin/skills/pipelines/:runId/steps/:stepIndex/checkin` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, allowed, assertCallerProjectScope, assertRunAccess, checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| GET | `/v1/admin/skills/sources` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, callerProjectIds, checkProjectAccessIfNamed, shapeSharedSource, sharedSourcesFor, skillScope, writable, writableApps, writableProjectIds | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| POST | `/v1/admin/skills/sources` | `requireAuthOrApiKey` | adminOrApiKey | checked | assertTargetProjectAccess, checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| DELETE | `/v1/admin/skills/sources/:id` | `requireAuthOrApiKey` | adminOrApiKey | checked | assertTargetProjectAccess, checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| POST | `/v1/admin/skills/sources/:id/sync` | `requireAuthOrApiKey` | adminOrApiKey | checked | accessibleProjectIds, checkProjectAccessIfNamed | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| GET | `/v1/admin/skills/stats` | `requireAuthOrApiKey` | adminOrApiKey | checked | checkProjectAccessIfNamed, skillScope | internal | api-work | `packages/server/supabase/functions/api/routes/skills.ts` |
| GET | `/v1/admin/slack/link` | `jwtAuth` | jwt | token | Preview of a Slack account link by its one-time token | internal | api-loop | `packages/server/supabase/functions/api/routes/slack-link.ts` |
| POST | `/v1/admin/slack/link` | `jwtAuth` | jwt | checked | auditOnWorkspaceApps, project_access_role | internal | api-loop | `packages/server/supabase/functions/api/routes/slack-link.ts` |
| GET | `/v1/admin/slack/links` | `jwtAuth` | jwt | account | The caller's own Slack account links (listSlackLinks by user id) | internal | api-loop | `packages/server/supabase/functions/api/routes/slack-link.ts` |
| DELETE | `/v1/admin/slack/links/:id` | `jwtAuth` | jwt | checked | auditOnWorkspaceApps, project_access_role | internal | api-loop | `packages/server/supabase/functions/api/routes/slack-link.ts` |
| GET | `/v1/admin/sso` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/sso-audit.ts` |
| POST | `/v1/admin/sso` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/sso-audit.ts` |
| DELETE | `/v1/admin/sso/:id` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/sso-audit.ts` |
| GET | `/v1/admin/sso/domains` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api-loop | `packages/server/supabase/functions/api/routes/identity.ts` |
| POST | `/v1/admin/sso/domains` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject, ssoTeam | internal | api-loop | `packages/server/supabase/functions/api/routes/identity.ts` |
| DELETE | `/v1/admin/sso/domains/:domain` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject, ssoTeam, syncOrgProviderDomains | internal | api-loop | `packages/server/supabase/functions/api/routes/identity.ts` |
| POST | `/v1/admin/sso/domains/verify` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject, ssoTeam, syncOrgProviderDomains | internal | api-loop | `packages/server/supabase/functions/api/routes/identity.ts` |
| GET | `/v1/admin/sso/stats` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/sso-audit.ts` |
| GET | `/v1/admin/stats` | `adminOrApiKey` | adminOrApiKey | checked | countBy, projectIds, scopedOwnedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/dashboard.ts` |
| GET | `/v1/admin/storage` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| PUT | `/v1/admin/storage/:projectId` | `jwtAuth` | jwt | checked | requireProjectAdmin, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/storage/:projectId/health` | `jwtAuth` | jwt | checked | ownedProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/storage/stats` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds, resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/storage/usage` | `jwtAuth` | jwt | checked | enumerateAccessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/support/info` | `jwtAuth` | jwt | none | The support address and whether operator alerts are configured; no tenant data | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/support/tickets` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/support/tickets/:id` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/admin/support/tickets/:id/cancel` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/support/tickets/summary` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/admin/synthetic` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| POST | `/v1/admin/synthetic` | `jwtAuth` | jwt | checked | resolveOwnedProject | internal | api | `packages/server/supabase/functions/api/routes/intelligence-synthetic.ts` |
| POST | `/v1/admin/telegram/bind-code` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject | public | api-more | `packages/server/supabase/functions/api/routes/telegram-admin.ts` |
| DELETE | `/v1/admin/telegram/bindings/:chatId` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject | public | api-more | `packages/server/supabase/functions/api/routes/telegram-admin.ts` |
| POST | `/v1/admin/telegram/setup` | `jwtAuth` | jwt | checked | requireOrgRole, resolveOwnedProject | public | api-more | `packages/server/supabase/functions/api/routes/telegram-admin.ts` |
| GET | `/v1/admin/telegram/status` | `jwtAuth` | jwt | checked | resolveOwnedProject | public | api-more | `packages/server/supabase/functions/api/routes/telegram-admin.ts` |
| POST | `/v1/admin/tester-redemptions/:id/approve` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/admin/tester-redemptions/:id/deny` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/admin/tester-redemptions/withheld` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/admin/tester-submissions` | `jwtAuth` | jwt | checked | accessibleProjectIds | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/admin/tester-submissions/:id/accept` | `jwtAuth` | jwt | checked | handleReview, requireSubmissionProjectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/admin/tester-submissions/:id/duplicate` | `jwtAuth` | jwt | checked | handleReview, requireSubmissionProjectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/admin/tester-submissions/:id/informative` | `jwtAuth` | jwt | checked | handleReview, requireSubmissionProjectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/admin/tester-submissions/:id/spam` | `jwtAuth` | jwt | checked | handleReview, requireSubmissionProjectAccess | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/admin/two-way-health` | `adminOrApiKey` | adminOrApiKey | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/reports.ts` |
| GET | `/v1/admin/verifications` | `jwtAuth` | jwt | checked | callerProjectIds | internal | api | `packages/server/supabase/functions/api/routes/query-fixes-repo.ts` |
| GET | `/v1/admin/who-fixes` | `jwtAuth` | jwt | checked | allowed, enumerateAccessibleProjectIds, memberTeams, scopedIds, userCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/who-fixes.ts` |
| POST | `/v1/admin/work/claims/:id/stop` | `jwtAuth` | jwt | checked | access, allowed, stopRun | internal | api-work | `packages/server/supabase/functions/api/routes/work-status.ts` |
| GET | `/v1/admin/work/code-audit/backlog` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed | internal | api-work | `packages/server/supabase/functions/api/routes/work-collapse.ts` |
| POST | `/v1/admin/work/code-audit/collapse` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed | internal | api-work | `packages/server/supabase/functions/api/routes/work-collapse.ts` |
| DELETE | `/v1/admin/work/hosts/:id` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| PATCH | `/v1/admin/work/hosts/:id` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| GET | `/v1/admin/work/hosts/:id/accounts` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-work | `packages/server/supabase/functions/api/routes/work-status.ts` |
| PUT | `/v1/admin/work/hosts/:id/accounts` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-work | `packages/server/supabase/functions/api/routes/work-status.ts` |
| POST | `/v1/admin/work/hosts/:id/cursor-account` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-work | `packages/server/supabase/functions/api/routes/work-status.ts` |
| GET | `/v1/admin/work/hosts/:id/cursor-login` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-work | `packages/server/supabase/functions/api/routes/work-status.ts` |
| POST | `/v1/admin/work/hosts/:id/lanes` | `jwtAuth` | jwt | checked | access, accessMany, allowed, callerCanAccessProject, callerCanAccessProjects, callerReachableProjectIds, hostMayRunCode, projectIds, setHostLanesPaused | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/admin/work/hosts/:id/recheck` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-work | `packages/server/supabase/functions/api/routes/work-status.ts` |
| POST | `/v1/admin/work/hosts/:id/unsandboxed` | `jwtAuth` | jwt | checked | access, accessMany, allowed, callerCanAccessProject, callerCanAccessProjects, callerReachableProjectIds, hostMayRunCode, projectIds, setHostUnsandboxed | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/admin/work/key` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, callerReachableProjectIds, claimRateLimit, claimTenantRateLimit, mintWorkerKey, projectIds | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| GET | `/v1/admin/work/lanes` | `adminOrApiKey` | adminOrApiKey | checked | access, accessMany, allowed, callerCanAccessProject, callerCanAccessProjects, callerReachableProjectIds, flagsFor, keyProjectLimit, listLanes, mayQueueOnAppLanes, projectIds | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| PATCH | `/v1/admin/work/lanes/:id` | `jwtAuth` | jwt | checked | access, allowed, callerCanAccessProject, hostMayRunCode, laneWithRole, mayQueueOnAppLanes, patchLane | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| PUT | `/v1/admin/work/lanes/:id/queue` | `jwtAuth` | jwt | checked | access, allowed, laneWithRole, mayQueueOnAppLanes, writableLane | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/admin/work/lanes/:id/queue/move` | `jwtAuth` | jwt | checked | access, allowed, laneWithRole, mayQueueOnAppLanes, writableLane | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/admin/work/lanes/:id/queue/move-all` | `jwtAuth` | jwt | checked | access, allowed, hostMayRunCode, laneWithRole, mayQueueOnAppLanes, moveAllQueue, writableLane | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| GET | `/v1/admin/work/stats` | `adminOrApiKey` | adminOrApiKey | checked | loadAgentCredits, projectIds, readWorkerFlags, stats | internal | api-work | `packages/server/supabase/functions/api/routes/work-status.ts` |
| GET | `/v1/admin/workspace/nav-meta` | `jwtAuth` | jwt | delegated | Runs the sidebar's stats routes in-process with the caller's own headers; each route makes its own checks | internal | api | `packages/server/supabase/functions/api/routes/workspace-nav-meta.ts` |
| GET | `/v1/admin/workspace/projects` | `jwtAuth` | jwt | checked | accessibleProjectIds | internal | api | `packages/server/supabase/functions/api/routes/workspace-nav-meta.ts` |
| GET | `/v1/admin/workspace/shell` | `jwtAuth` | jwt | delegated | Runs up to 10 allow-listed console reads in-process with the caller's own headers; each read's route makes its own checks | internal | api | `packages/server/supabase/functions/api/routes/workspace-nav-meta.ts` |
| GET | `/v1/agent-card` | `public` | public | none | A2A agent card (alias for proxies that strip dotfiles); the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| POST | `/v1/cli/auth/device/approve` | `jwtAuth` | jwt | account | The signed-in person approves a pending CLI sign-in by its user code; the token minted is their own | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| POST | `/v1/cli/auth/device/reject` | `jwtAuth` | jwt | account | The signed-in person rejects a pending CLI sign-in by its user code | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| POST | `/v1/cli/auth/device/start` | `public` | public | none | Starts a CLI device sign-in: mints a device code and user code; per-IP rate limited | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| GET | `/v1/cli/auth/device/status` | `jwtAuth` | jwt | none | A pending CLI sign-in's status by user code: status and times only | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| POST | `/v1/cli/auth/device/token` | `public` | public | token | The CLI polls with its 128-bit device code; only an approved code returns its token; per-IP rate limited | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| POST | `/v1/cli/funnel` | `public` | apiKey | key | Records a CLI setup step against the key's own project | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| GET | `/v1/cli/projects` | `cliToken` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| POST | `/v1/cli/projects` | `cliToken` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| POST | `/v1/cli/projects/:id/keys` | `cliToken` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| DELETE | `/v1/cli/projects/:id/keys/:keyPrefix/revoke` | `cliToken` | jwt | checked | callerCanAccessProject | internal | api | `packages/server/supabase/functions/api/routes/cli-auth.ts` |
| POST | `/v1/content-quality` | `apiKeyAuth` | apiKey | checked | checkIngestQuota | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| POST | `/v1/content-quality/callback` | `public` | public | signature | A project's content-regeneration hook calls it; the callback HMAC is verified with that project's own webhook secret; no secret means refused before anything is read or written | internal | api-more | `packages/server/supabase/functions/api/routes/content-quality.ts` |
| GET | `/v1/design-assets/:projectId` | `public` | public | token | A design asset by a signed, expiring URL (verifyAssetSignature over project, path and expiry); the path must be listed in that project | internal | api-repo | `packages/server/supabase/functions/api/routes/recipe.ts` |
| GET | `/v1/health` | `public` | public | none | Liveness probe (versioned alias); the same document for every caller, no tenant data | public | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| POST | `/v1/ingest/ai-scan` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, callerCanAccessProject, ingest | internal | api-more | `packages/server/supabase/functions/api/routes/ai-scan.ts` |
| POST | `/v1/ingest/metrics` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/ingest/radar` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api-more | `packages/server/supabase/functions/api/routes/radar.ts` |
| POST | `/v1/ingest/recipe` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api-more | `packages/server/supabase/functions/api/routes/recipe-ingest.ts` |
| POST | `/v1/ingest/recipe/csv` | `adminOrApiKey` | adminOrApiKey | checked | portfolioAccess | internal | api-more | `packages/server/supabase/functions/api/routes/recipe-ingest.ts` |
| POST | `/v1/ingest/recipe/events` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-more | `packages/server/supabase/functions/api/routes/recipe-ingest.ts` |
| POST | `/v1/ingest/runner` | `apiKeyAuth` | apiKey | checked | allowed, ingestRunner | public | api, api-ext | `packages/server/supabase/functions/api/routes/ci-runner-ingest.ts` |
| POST | `/v1/ingest/spans` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/intake/voice` | `adminOrApiKey` | adminOrApiKey | checked | ingestVoice, resolveOwnedProject | public | api | `packages/server/supabase/functions/api/routes/intake-voice.ts` |
| GET | `/v1/intake/voice/:id` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | public | api | `packages/server/supabase/functions/api/routes/intake-voice.ts` |
| POST | `/v1/intake/voice/:id/cancel` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | public | api | `packages/server/supabase/functions/api/routes/intake-voice.ts` |
| POST | `/v1/intake/voice/:id/confirm` | `adminOrApiKey` | adminOrApiKey | checked | confirmVoice, resolveOwnedProject | public | api | `packages/server/supabase/functions/api/routes/intake-voice.ts` |
| GET | `/v1/intake/voice/sessions` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | public | api | `packages/server/supabase/functions/api/routes/intake-voice.ts` |
| POST | `/v1/intake/voice/upload-url` | `adminOrApiKey` | adminOrApiKey | checked | resolveOwnedProject | public | api | `packages/server/supabase/functions/api/routes/intake-voice.ts` |
| POST | `/v1/internal/approvals/:id/approve` | `public` | service | checked | allowed, approvalForCaller, approveAs, callerCanAccessProject, canManageProjectSdkConfig, runApproved, runFixDispatch, runFixMerge, setupRefusal | internal | api | `packages/server/supabase/functions/api/routes/approvals.ts` |
| POST | `/v1/internal/attention-verdict` | `public` | service | checked | gateAnswer, gateAnswers | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| POST | `/v1/internal/notices/tick` | `public` | service | checked | runBugNotices, runNeedsYouMails | internal | api-repo | `packages/server/supabase/functions/api/routes/bug-notices.ts` |
| POST | `/v1/internal/ops/sentry` | `public` | service | service | the platform calls it; no tenant caller | internal | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| POST | `/v1/internal/ops/sweep` | `public` | service | service | the platform calls it; no tenant caller | internal | api-more | `packages/server/supabase/functions/api/routes/ops-sweep.ts` |
| POST | `/v1/internal/setting-guard` | `jwtAuth` | jwt | account | Claims a fresh proof of the caller's own sign-in before a setting is loosened; reads and writes nothing of the app, and the function that saves the setting checks access | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| POST | `/v1/internal/setting-marks` | `public` | service | service | the platform calls it; no tenant caller | internal | api-repo | `packages/server/supabase/functions/api/routes/promise-health.ts` |
| POST | `/v1/internal/ux-site-check/tick` | `public` | service | checked | allowed, claimTenantRateLimit, queueWebCapture, recheckAfterDeploys, startSiteCheck, userCanAccessProject, versionTxt | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-site-check.ts` |
| POST | `/v1/invitations/accept` | `jwtAuth` | jwt | checked | the caller's own database session (RLS, auth.uid()) | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| GET | `/v1/invitations/preview` | `public` | public | token | What a team invitation is for; the unguessable invitation token names it, unknown tokens get one uniform 404 | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| GET | `/v1/marketplace/plugins` | `public` | public | none | The plugin marketplace catalog; the same document for every caller, no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| POST | `/v1/marketplace/submissions` | `jwtAuth` | jwt | account | Submits a plugin to the marketplace review queue as the caller | internal | api-repo | `packages/server/supabase/functions/api/routes/plugins-marketplace.ts` |
| POST | `/v1/mcp-oauth/approve` | `jwtAuth` | jwt | checked | accessibleProjectIds, callerCanAccessProject, parseApproveRequest, projectIds, viewerOnly | internal | api | `packages/server/supabase/functions/api/routes/mcp-oauth.ts` |
| GET | `/v1/mcp-oauth/authorize` | `public` | public | none | The OAuth authorization step: checks the client and its redirect URI, then hands over to the console's consent page, where the person signs in; per-IP rate limited | internal | api | `packages/server/supabase/functions/api/routes/mcp-oauth.ts` |
| POST | `/v1/mcp-oauth/deny` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/mcp-oauth.ts` |
| POST | `/v1/mcp-oauth/register` | `public` | public | none | OAuth dynamic client registration for MCP clients (RFC 7591); per-IP rate limited | internal | api | `packages/server/supabase/functions/api/routes/mcp-oauth.ts` |
| GET | `/v1/mcp-oauth/request` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api | `packages/server/supabase/functions/api/routes/mcp-oauth.ts` |
| POST | `/v1/mcp-oauth/token` | `public` | public | token | OAuth token endpoint; a one-time authorization code with PKCE, or a refresh token, names the grant; rate limited | internal | api | `packages/server/supabase/functions/api/routes/mcp-oauth.ts` |
| GET | `/v1/me/tester-status` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/notifications` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/notifications/:id/read` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/openapi.json` | `public` | public | none | The public OpenAPI contract (versioned alias); the same document for every caller, no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/openapi.ts` |
| POST | `/v1/ops/events` | `apiKeyAuth` | apiKey | checked | allowed, ingestEvent | public | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| POST | `/v1/ops/slack/commands` | `public` | public | signature | Slack calls it; the raw body is verified with the signing secret of the team it names (ops.ts verifyFromTeam) before anything is read or written | public | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| POST | `/v1/ops/slack/interactions` | `public` | public | signature | Slack calls it; the raw body is verified with the signing secret of the team it names (ops.ts verifyFromTeam) before anything is read or written | public | api-more | `packages/server/supabase/functions/api/routes/ops.ts` |
| GET | `/v1/org` | `jwtAuth` | jwt | checked | guestTeamsForUser | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| POST | `/v1/org` | `jwtAuth` | jwt | account | Creates a new team owned by the caller | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| PATCH | `/v1/org/:id` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| GET | `/v1/org/:id/byok/keys` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-more | `packages/server/supabase/functions/api/routes/org-byok-keys.ts` |
| DELETE | `/v1/org/:id/byok/keys/:keyId` | `jwtAuth` | jwt | checked | otherCopiesOfKey | internal | api-more | `packages/server/supabase/functions/api/routes/org-byok-keys.ts` |
| POST | `/v1/org/:id/invitations` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| DELETE | `/v1/org/:id/invitations/:invitationId` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| POST | `/v1/org/:id/invitations/:invitationId/resend` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| GET | `/v1/org/:id/members` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| DELETE | `/v1/org/:id/members/:userId` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| PATCH | `/v1/org/:id/members/:userId` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| GET | `/v1/org/:id/members/:userId/access-plan` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| GET | `/v1/org/:id/members/stats` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api | `packages/server/supabase/functions/api/routes/organizations.ts` |
| GET | `/v1/org/:id/security` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-loop | `packages/server/supabase/functions/api/routes/identity.ts` |
| PATCH | `/v1/org/:id/security` | `jwtAuth` | jwt | checked | requireOrgRole | internal | api-loop | `packages/server/supabase/functions/api/routes/identity.ts` |
| GET | `/v1/public/diagrams/:owner/:repo` | `public` | public | none | A codebase diagram its owner published; per-IP rate limited | internal | api-repo | `packages/server/supabase/functions/api/routes/repo-diagram.ts` |
| GET | `/v1/public/email/unsubscribe` | `public` | public | token | Email unsubscribe link; the HMAC-signed token names the account | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/public/email/unsubscribe` | `unknown` | public | token | RFC 8058 one-click unsubscribe; the HMAC-signed token names the account | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/public/marketplace/apps` | `public` | public | none | Apps whose owners published them to the testers' marketplace (visibility = public); the same document for every caller, no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/public/marketplace/apps/:slug` | `public` | public | none | One published marketplace app (visibility = public); the same document for every caller, no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/public/marketplace/leaderboard` | `public` | public | none | Public marketplace leaderboard view; the same document for every caller, no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/public/page-view` | `public` | service | service | the platform calls it; no tenant caller | internal | api, api-ext | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/public/production-check` | `public` | public | none | Whether the free production check can run right now: one yes or no, no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/production-check.ts` |
| POST | `/v1/public/production-check` | `public` | public | none | The free production check of a public URL; limited per visitor hash; reads no tenant data | internal | api-repo | `packages/server/supabase/functions/api/routes/production-check.ts` |
| GET | `/v1/public/production-check/:id` | `public` | public | token | One production check by its random UUID; named fields only (no email, IP hash or source) | internal | api-repo | `packages/server/supabase/functions/api/routes/production-check.ts` |
| GET | `/v1/public/reporter/email/unsubscribe` | `public` | public | none | Redirects a browser to the console's unsubscribe page with the token; reads nothing | internal | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| POST | `/v1/public/reporter/email/unsubscribe` | `public` | public | token | Stops a reporter's emails; the one-time token names the row | internal | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| GET | `/v1/public/reporter/email/verify` | `public` | public | none | Redirects a browser to the console's verify page with the token; reads nothing | internal | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| POST | `/v1/public/reporter/email/verify` | `public` | public | token | Confirms a reporter's email; the one-time token names the row | internal | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| GET | `/v1/public/roadmap/:projectSlug` | `public` | public | none | The roadmap of a marketplace app its owner published (visibility public): feature ideas and vote counts, no reporter identities; any other slug is a 404 | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/public/roadmap/:projectSlug/:id/vote` | `public` | public | none | An anonymous vote on a published app's roadmap, one per visitor hash; the request must belong to that app's project | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/public/scoreboard` | `public` | public | none | Public scoreboard of aggregate counts (public_scoreboard rpc); the same document for every caller, no tenant data | internal | api-ext | `packages/server/supabase/functions/api/routes/public-scoreboard.ts` |
| GET | `/v1/public/tester-leaderboard` | `public` | public | none | Public tester leaderboard (the tester_leaderboard_30d_public view: handles and points); the same document for every caller, no tenant data | internal | api-more | `packages/server/supabase/functions/api/routes/community.ts` |
| GET | `/v1/push/settings` | `jwtAuth` | jwt | account | The caller's own notice settings, by user id | internal | api-ext | `packages/server/supabase/functions/api/routes/push.ts` |
| PUT | `/v1/push/settings` | `jwtAuth` | jwt | account | Changes the caller's own notice settings, by user id | internal | api-ext | `packages/server/supabase/functions/api/routes/push.ts` |
| DELETE | `/v1/push/subscriptions` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | public | api-ext | `packages/server/supabase/functions/api/routes/push.ts` |
| GET | `/v1/push/subscriptions` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | public | api-ext | `packages/server/supabase/functions/api/routes/push.ts` |
| POST | `/v1/push/subscriptions` | `jwtAuth` | jwt | account | Saves a push subscription under the caller's own user id | public | api-ext | `packages/server/supabase/functions/api/routes/push.ts` |
| POST | `/v1/push/test` | `jwtAuth` | jwt | checked | claimTenantRateLimit | public | api-ext | `packages/server/supabase/functions/api/routes/push.ts` |
| GET | `/v1/push/vapid-public-key` | `public` | public | none | The server's public Web Push (VAPID) key; the same document for every caller, no tenant data | public | api-ext | `packages/server/supabase/functions/api/routes/push.ts` |
| GET | `/v1/region/resolve` | `public` | public | none | Which region serves a project id: a region name and its public endpoint, nothing of the project itself | internal | api | `packages/server/supabase/functions/api/routes/discovery.ts` |
| GET | `/v1/reporter/feature-board` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-feature-board.ts` |
| POST | `/v1/reporter/feature-board/:id/vote` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-feature-board.ts` |
| GET | `/v1/reporter/notification-prefs` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| PUT | `/v1/reporter/notification-prefs` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| POST | `/v1/reporter/notifications/read-all` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-inbox.ts` |
| DELETE | `/v1/reporter/push-subscriptions` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| POST | `/v1/reporter/push-subscriptions` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-prefs.ts` |
| GET | `/v1/reporter/reports` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-inbox.ts` |
| GET | `/v1/reporter/reports/:id` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-inbox.ts` |
| GET | `/v1/reporter/reports/:id/comments` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/reporter/reports/:id/read` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-inbox.ts` |
| POST | `/v1/reporter/reports/:id/reopen` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/reporter/reports/:id/reply` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/reporter/updates` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/reporter-inbox.ts` |
| POST | `/v1/reports` | `apiKeyAuth` | apiKey | checked | checkIngestQuota, ingestReport | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/reports/:id/status` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/reports/batch` | `apiKeyAuth` | apiKey | checked | checkIngestQuota, ingestReport | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/reports/by-trace` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/reputation` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/schemas` | `public` | public | none | Index of the published JSON Schemas; the same document for every caller, no tenant data | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| GET | `/v1/schemas/:name` | `public` | public | none | One published JSON Schema; the same document for every caller, no tenant data | internal | api, api-repo | `packages/server/supabase/functions/api/index.ts` |
| POST | `/v1/sdk/activity` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/sdk/assistant` | `apiKeyAuth` | apiKey | checked | withAnthropicOrOpenAi | public | api-more | `packages/server/supabase/functions/api/routes/sdk-assistant.ts` |
| GET | `/v1/sdk/config` | `apiKeyAuth` | apiKey | checked | normalizeSdkConfig | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/sdk/discovery` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/sdk/erase-subject` | `public` | public | token | A host backend erases one user's data; an HS256 erase token signed with that project's identity secret names project and user | internal | api | `packages/server/supabase/functions/api/routes/erase-subject.ts` |
| POST | `/v1/sdk/events` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/events.ts` |
| POST | `/v1/sdk/export-subject` | `public` | public | token | A host backend exports one user's data; an HS256 export token signed with that project's identity secret names project and user | internal | api | `packages/server/supabase/functions/api/routes/erase-subject.ts` |
| GET | `/v1/sdk/hall-of-fame` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/sdk/latest-version` | `public` | public | none | Latest published SDK versions (npm catalog); the same document for every caller, no tenant data | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| DELETE | `/v1/sdk/me` | `apiKeyAuth` | apiKey | checked | holdAnswer, projectIds | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/sdk/me/consent` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/sdk/me/consent` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/sdk/me/credits` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/releases.ts` |
| GET | `/v1/sdk/me/export` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/sdk/me/history` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/sdk/me/payout/onboard` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/sdk/me/payout/status` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/sdk/me/points` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| GET | `/v1/sdk/me/tier` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/rewards.ts` |
| POST | `/v1/sdk/session` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sessions.ts` |
| POST | `/v1/security/results` | `apiKeyAuth` | apiKey | checked | allowed, postResult | public | api-loop | `packages/server/supabase/functions/api/routes/security-proof.ts` |
| GET | `/v1/sourcemaps` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/sourcemaps` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/super-admin/metrics` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| PATCH | `/v1/super-admin/support/tickets/:id` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| GET | `/v1/super-admin/users` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| GET | `/v1/super-admin/users/:id` | `jwtAuth` | jwt | operator | Mushi Mushi operator only (requireSuperAdmin / isOperator / isOperatorUser) | internal | api-ext | `packages/server/supabase/functions/api/routes/modernization-health-super.ts` |
| POST | `/v1/support/contact` | `jwtAuth` | jwt | checked | ownedProjectIds, resolveProjectBilling | internal | api | `packages/server/supabase/functions/api/routes/admin-ops.ts` |
| POST | `/v1/sync/codebase/upload` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/ingest-setup` | `apiKeyAuth` | apiKey | checked | ingest, ingestSetup | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/lessons` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api-loop | `packages/server/supabase/functions/api/routes/lessons.ts` |
| GET | `/v1/sync/lessons/:id` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/reports` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/reports/:id` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| PATCH | `/v1/sync/reports/:id` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | internal | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| POST | `/v1/sync/reports/:id/reply` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/reports/:id/timeline` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/stats` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/two-way-health` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/sync/whoami` | `apiKeyAuth` | apiKey | key | the key's project (c.get('projectId')) | public | api | `packages/server/supabase/functions/api/routes/sync.ts` |
| GET | `/v1/tester/apps` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/tester/apps/:idOrSlug/join` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/tester/apps/:slug` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/tester/apps/:slug/leave` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/tester/cross-app-reports` | `jwtAuth` | jwt | checked | the caller's own database session (RLS, auth.uid()) | internal | api-more | `packages/server/supabase/functions/api/routes/community.ts` |
| POST | `/v1/tester/delete` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/tester/enroll` | `jwtAuth` | jwt | account | Enrolls the caller as a tester (their own tester row) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/tester/export` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| PUT | `/v1/tester/kyc` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/tester/link-reporter` | `jwtAuth` | jwt | checked | the caller's own database session (RLS, auth.uid()) | internal | api-more | `packages/server/supabase/functions/api/routes/community.ts` |
| POST | `/v1/tester/magic-link` | `public` | public | none | Answers that email sign-in is not available (410) | internal | api-more | `packages/server/supabase/functions/api/routes/community.ts` |
| GET | `/v1/tester/me` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| PUT | `/v1/tester/me` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/tester/reputation` | `jwtAuth` | jwt | checked | the caller's own database session (RLS, auth.uid()) | internal | api-more | `packages/server/supabase/functions/api/routes/community.ts` |
| GET | `/v1/tester/submissions` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/tester/submissions` | `jwtAuth` | jwt | checked | checkTesterVelocity, ingestReport | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/tester/wallet` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/tester/wallet/catalog` | `jwtAuth` | jwt | none | The fixed redemption catalog (REDEMPTION_CATALOG); the same for every signed-in tester | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| GET | `/v1/tester/wallet/history` | `jwtAuth` | jwt | account | rows the caller owns (user_id / owner = the caller) | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/tester/wallet/redeem` | `jwtAuth` | jwt | checked | the caller's organization_members row | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/ux/captures` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-captures.ts` |
| POST | `/v1/ux/captures/:runId/coverage` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject | internal | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-coverage.ts` |
| POST | `/v1/ux/captures/build-ready` | `adminOrApiKey` | adminOrApiKey | checked | callerCanAccessProject, queueWorkerCapture | public | api-loop | `packages/server/supabase/functions/api/routes/ux-capture-build.ts` |
| POST | `/v1/webhooks/fine-tuning/openai` | `public` | public | signature | OpenAI calls it; the shared secret header is compared in constant time; no secret configured means refused before anything is read or written | internal | api-repo | `packages/server/supabase/functions/api/routes/fine-tuning.ts` |
| POST | `/v1/webhooks/github` | `public` | public | signature | GitHub calls it; the X-Hub-Signature-256 HMAC is verified before anything is read or written | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| GET | `/v1/webhooks/github/app-authorize` | `public` | public | token | GitHub's App authorization redirect; the signed connect state (openConnectState) names the project | internal | api-ext | `packages/server/supabase/functions/api/routes/github-connect.ts` |
| GET | `/v1/webhooks/github/app-installation` | `public` | public | token | GitHub's App installation redirect; the signed connect state (openConnectState) names the project | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/webhooks/sentry` | `public` | public | signature | Sentry calls it; the Sentry-Hook-Signature is verified (sentry-webhook-verify.ts) before anything is read or written | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/webhooks/sentry/seer` | `public` | public | signature | Sentry Seer calls it; the Sentry-Hook-Signature is verified (sentry-webhook-verify.ts) before anything is read or written | internal | api | `packages/server/supabase/functions/api/routes/public.ts` |
| POST | `/v1/webhooks/slack/commands` | `public` | public | signature | Slack calls it; the Slack v0 HMAC over the raw body is verified (slack-verify.ts) before anything is read or written | public | api | `packages/server/supabase/functions/api/routes/slack-events-core.ts` |
| POST | `/v1/webhooks/slack/events` | `public` | public | signature | Slack calls it; the Slack v0 HMAC over the raw body is verified (slack-verify.ts) before anything is read or written | public | api | `packages/server/supabase/functions/api/routes/slack-events-core.ts` |
| GET | `/v1/webhooks/slack/oauth-callback` | `public` | public | token | Slack's OAuth redirect; the HMAC-signed state names the project, so a forged state binds nothing | internal | api | `packages/server/supabase/functions/api/routes/settings-research.ts` |
| POST | `/v1/webhooks/tremendous` | `public` | public | signature | Tremendous calls it; the Tremendous-Signature HMAC is verified; no secret configured means refused before anything is read or written | internal | api-repo | `packages/server/supabase/functions/api/routes/tester-marketplace.ts` |
| POST | `/v1/worker/claim` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, askCapForLane, autoRequeue, callerCanAccessProject, claim, claimAskId, claimAuditMode, claimConflictMode, claimRateLimit, claimTenantRateLimit, codeWorkRefusal, expireLeases, ownClaim, safety, safetyCheck | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/worker/claims/:id/apk` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, askCapForLane, claim, claimAuditMode, claimConflictMode, claimRateLimit, codeWorkRefusal, expireLeases, ownClaim, safety | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/worker/claims/:id/done` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, askCapForLane, autoRequeue, claim, claimAskId, claimAuditMode, claimConflictMode, claimRateLimit, codeWorkRefusal, expireLeases, ownClaim, safety | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/worker/claims/:id/findings` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, askCapForLane, callerCanAccessProject, claim, claimAuditMode, claimConflictMode, claimRateLimit, codeWorkRefusal, expireLeases, finding, ownClaim, safety | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| GET | `/v1/worker/claims/:id/recheck` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, auditClaimLane, callerCanAccessProject, claim, ownClaim, recheckRead | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/worker/claims/:id/recheck` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, auditClaimLane, callerCanAccessProject, claim, ownClaim, recheckWrite | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/worker/claims/:id/renew` | `adminOrApiKey` | adminOrApiKey | checked | access, allowed, askCapForLane, claim, claimAuditMode, claimConflictMode, claimRateLimit, codeWorkRefusal, expireLeases, ownClaim, safety | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |
| POST | `/v1/worker/heartbeat` | `adminOrApiKey` | adminOrApiKey | checked | accessMany, allowed, callerCanAccessProjects, claimRate, claimRateLimit, claimTenantRateLimit, codeWorkRefusal, heartbeat, projectIds | internal | api, api-work | `packages/server/supabase/functions/api/routes/work-heartbeat.ts` |
| POST | `/v1/worker/revoke` | `adminOrApiKey` | adminOrApiKey | key | A worker revokes its own key and the host bound to it (c.get('apiKeyId')) | internal | api-work | `packages/server/supabase/functions/api/routes/work.ts` |

## Middleware

| Path | Functions | Source |
| --- | --- | --- |
| `/.well-known/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/*` | api, api-ext, api-loop, api-more, api-repo, api-work | `packages/server/supabase/functions/api-ext/index.ts`, `packages/server/supabase/functions/api-loop/index.ts`, `packages/server/supabase/functions/api-more/index.ts`, `packages/server/supabase/functions/api-repo/index.ts`, `packages/server/supabase/functions/api-work/index.ts`, `packages/server/supabase/functions/api/index.ts` |
| `/health` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/*` | api, api-ext, api-loop, api-more, api-repo, api-work | `packages/server/supabase/functions/api-ext/index.ts`, `packages/server/supabase/functions/api-loop/index.ts`, `packages/server/supabase/functions/api-more/index.ts`, `packages/server/supabase/functions/api-repo/index.ts`, `packages/server/supabase/functions/api-work/index.ts`, `packages/server/supabase/functions/api/index.ts`, `packages/server/supabase/functions/api/routes/discovery.ts` |
| `/v1/admin/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/admin/anomalies/*` | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| `/v1/admin/costs/*` | api, api-more | `packages/server/supabase/functions/api/index.ts`, `packages/server/supabase/functions/api/routes/costs.ts` |
| `/v1/admin/drift/*` | api | `packages/server/supabase/functions/api/routes/drift.ts` |
| `/v1/admin/feature-board/*` | api, api-ext | `packages/server/supabase/functions/api/index.ts`, `packages/server/supabase/functions/api/routes/feature-board.ts` |
| `/v1/admin/metric-series/*` | api | `packages/server/supabase/functions/api/routes/anomalies.ts` |
| `/v1/admin/migrations/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/admin/pdca/*` | api | `packages/server/supabase/functions/api/routes/pdca.ts` |
| `/v1/admin/skills/*` | api, api-ext, api-work | `packages/server/supabase/functions/api-ext/index.ts`, `packages/server/supabase/functions/api/index.ts`, `packages/server/supabase/functions/api/routes/skills.ts` |
| `/v1/ingest/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/invitations/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/marketplace/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/me/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/notifications` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/notifications/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/org/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/public/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/region/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/reporter/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/reports` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/reports/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/sdk/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/super-admin/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/support/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/tester/*` | api | `packages/server/supabase/functions/api/index.ts` |
| `/v1/webhooks/*` | api | `packages/server/supabase/functions/api/index.ts` |

## Forwarders

The function named first passes the route on; the target checks it.

| Method | Path | From | To |
| --- | --- | --- | --- |
| ALL | `/openapi.json` | api, api-loop | api-repo |
| ALL | `/v1/a2a/tasks` | api | api-more |
| ALL | `/v1/a2a/tasks/*` | api | api-more |
| ALL | `/v1/admin/ask-mushi` | api | api-ext |
| ALL | `/v1/admin/ask-mushi/*` | api | api-ext |
| ALL | `/v1/admin/billing/change-plan` | api | api-ext |
| ALL | `/v1/admin/billing/change-plan/preview` | api | api-ext |
| ALL | `/v1/admin/bug-trail/dismissals` | api | api-loop |
| ALL | `/v1/admin/bug-trail/signals` | api | api-loop |
| ALL | `/v1/admin/byok` | api | api-repo |
| ALL | `/v1/admin/byok/ai-privacy` | api | api-repo |
| ALL | `/v1/admin/byok/ai-provider` | api | api-ext |
| ALL | `/v1/admin/byok/anthropic/models` | api | api-ext |
| ALL | `/v1/admin/byok/browserbase` | api | api-repo |
| ALL | `/v1/admin/byok/browserbase/test` | api | api-repo |
| ALL | `/v1/admin/byok/credit-bought` | api | api-repo |
| ALL | `/v1/admin/byok/credits` | api | api-repo |
| ALL | `/v1/admin/byok/cursor/models` | api | api-ext |
| ALL | `/v1/admin/byok/firecrawl` | api | api-repo |
| ALL | `/v1/admin/byok/firecrawl/test` | api | api-repo |
| ALL | `/v1/admin/byok/health` | api | api-repo |
| ALL | `/v1/admin/byok/keys` | api | api-repo |
| ALL | `/v1/admin/byok/keys/:keyId` | api | api-repo |
| ALL | `/v1/admin/byok/keys/:keyId/expiry` | api | api-repo |
| ALL | `/v1/admin/byok/keys/:keyId/scope` | api | api-repo |
| ALL | `/v1/admin/byok/keys/:keyId/spend-down` | api | api-ext |
| ALL | `/v1/admin/byok/keys/:keyId/test` | api | api-repo |
| ALL | `/v1/admin/byok/keys/:keyId/usage-meter` | api | api-more |
| ALL | `/v1/admin/byok/review-followups` | api | api-ext |
| ALL | `/v1/admin/byok/spend-down` | api | api-ext |
| ALL | `/v1/admin/byok/spend-down/projects/:projectId/resume` | api | api-ext |
| ALL | `/v1/admin/ci/*` | api | api-ext |
| ALL | `/v1/admin/clusters` | api | api-loop |
| ALL | `/v1/admin/clusters/:id` | api | api-loop |
| ALL | `/v1/admin/clusters/:id/promote` | api | api-loop |
| ALL | `/v1/admin/code-health` | api | api-repo |
| ALL | `/v1/admin/code-health/stats` | api | api-repo |
| ALL | `/v1/admin/compliance/dsars/:id/erase` | api, api-loop | api-repo |
| ALL | `/v1/admin/compliance/dsars/:id/export` | api, api-loop | api-repo |
| ALL | `/v1/admin/connections` | api | api-loop |
| ALL | `/v1/admin/content-quality` | api | api-more |
| ALL | `/v1/admin/content-quality/:id` | api | api-more |
| ALL | `/v1/admin/content-quality/:id/regen` | api | api-more |
| ALL | `/v1/admin/content-quality/:id/resolve` | api | api-more |
| ALL | `/v1/admin/content-quality/stats` | api | api-more |
| ALL | `/v1/admin/costs` | api | api-more |
| ALL | `/v1/admin/doctor` | api | api-ext |
| ALL | `/v1/admin/entitlements` | api | api-ext |
| ALL | `/v1/admin/events/funnel` | api | api-ext |
| ALL | `/v1/admin/events/paths` | api | api-ext |
| ALL | `/v1/admin/events/people` | api | api-ext |
| ALL | `/v1/admin/events/retention` | api | api-ext |
| ALL | `/v1/admin/events/summary` | api | api-ext |
| ALL | `/v1/admin/feature-board` | api | api-ext |
| ALL | `/v1/admin/findings/:findingId` | api | api-repo |
| ALL | `/v1/admin/fine-tuning` | api | api-repo |
| ALL | `/v1/admin/fine-tuning/*` | api | api-repo |
| ALL | `/v1/admin/firecrawl/apps` | api | api-repo |
| ALL | `/v1/admin/fixes/:id/attention` | api | api-more |
| ALL | `/v1/admin/fixes/:id/ci/rerun` | api | api-ext |
| ALL | `/v1/admin/fixes/:id/diff` | api | api-more |
| ALL | `/v1/admin/fixes/:id/expectation` | api | api-more |
| ALL | `/v1/admin/fixes/:id/local-followup` | api | api-ext |
| ALL | `/v1/admin/fixes/:id/local-followup/done` | api | api-ext |
| ALL | `/v1/admin/fixes/:id/quality` | api | api-more |
| ALL | `/v1/admin/fixes/:id/quality/approve` | api | api-more |
| ALL | `/v1/admin/fixes/:id/quality/recheck` | api | api-more |
| ALL | `/v1/admin/fixes/:id/quality/score-screens` | api | api-more |
| ALL | `/v1/admin/fixes/:id/revert` | api | api-more |
| ALL | `/v1/admin/fixes/:id/verification` | api | api-ext |
| ALL | `/v1/admin/fixes/:id/verify` | api | api-ext |
| ALL | `/v1/admin/fresh-eyes/test-account` | api | api-loop |
| ALL | `/v1/admin/fullstack-audit/stats` | api | api-ext |
| ALL | `/v1/admin/growth/daily` | api | api-ext |
| ALL | `/v1/admin/health-checks` | api | api-ext |
| ALL | `/v1/admin/health/history` | api | api-ext |
| ALL | `/v1/admin/health/integration/:kind` | api | api-ext |
| ALL | `/v1/admin/inventory` | api | api-ext |
| ALL | `/v1/admin/inventory/*` | api | api-ext |
| ALL | `/v1/admin/kensaurus/ops` | api | api-ext |
| ALL | `/v1/admin/kensaurus/revenue` | api | api-ext |
| ALL | `/v1/admin/lessons` | api | api-loop |
| ALL | `/v1/admin/lessons/:id` | api | api-loop |
| ALL | `/v1/admin/lessons/:id/approve` | api | api-loop |
| ALL | `/v1/admin/lessons/:id/reports` | api | api-loop |
| ALL | `/v1/admin/lessons/approve-many` | api | api-loop |
| ALL | `/v1/admin/lessons/query` | api | api-loop |
| ALL | `/v1/admin/lessons/reject-many` | api | api-loop |
| ALL | `/v1/admin/lessons/stats` | api | api-loop |
| ALL | `/v1/admin/marketplace/stats` | api | api-repo |
| ALL | `/v1/admin/mcp/account-keys` | api | api-more |
| ALL | `/v1/admin/mcp/account-keys/:keyId` | api | api-more |
| ALL | `/v1/admin/mcp/account-overview` | api | api-more |
| ALL | `/v1/admin/mcp/connections` | api | api-ext |
| ALL | `/v1/admin/mcp/connections/:clientId` | api | api-ext |
| ALL | `/v1/admin/mcp/logs/:projectId` | api | api-more |
| ALL | `/v1/admin/mcp/mint-org-key` | api | api-more |
| ALL | `/v1/admin/mcp/projects` | api | api-more |
| ALL | `/v1/admin/mcp/stats` | api | api-more |
| ALL | `/v1/admin/mcp/test-connection` | api | api-more |
| ALL | `/v1/admin/me/decisions` | api | api-more |
| ALL | `/v1/admin/me/decisions/:id/confirm` | api | api-more |
| ALL | `/v1/admin/me/person-proof` | api | api-more |
| ALL | `/v1/admin/me/person-proof/batch` | api | api-more |
| ALL | `/v1/admin/me/person-proof/confirm` | api | api-more |
| ALL | `/v1/admin/merge-queue` | api | api-repo |
| ALL | `/v1/admin/merge-queue/:id` | api | api-repo |
| ALL | `/v1/admin/merge-queue/:id/restore` | api | api-repo |
| ALL | `/v1/admin/migrations/docs-token` | api | api-more |
| ALL | `/v1/admin/migrations/progress` | api | api-more |
| ALL | `/v1/admin/migrations/progress/:guide_slug` | api | api-more |
| ALL | `/v1/admin/modernization` | api | api-ext |
| ALL | `/v1/admin/modernization/:id/dismiss` | api | api-ext |
| ALL | `/v1/admin/modernization/:id/dispatch` | api | api-ext |
| ALL | `/v1/admin/needs-you` | api, api-more | api-ext |
| ALL | `/v1/admin/needs-you/counts` | api, api-more | api-ext |
| ALL | `/v1/admin/ops/coverage` | api | api-more |
| ALL | `/v1/admin/ops/events` | api | api-more |
| ALL | `/v1/admin/ops/events/:id/ack` | api | api-more |
| ALL | `/v1/admin/ops/slack-settings` | api | api-more |
| ALL | `/v1/admin/ops/slack-settings/test` | api | api-more |
| ALL | `/v1/admin/ops/slack-settings/test-incident` | api | api-more |
| ALL | `/v1/admin/orgs/:orgId/accounts` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/accounts/:id` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/accounts/export` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/break-even` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/break-even/apps/:projectId` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/break-even/lines` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/break-even/overrides` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/break-even/sources` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/break-even/team` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/ci-upkeep` | api | api-work |
| ALL | `/v1/admin/orgs/:orgId/connector-actions` | api | api-ext |
| ALL | `/v1/admin/orgs/:orgId/connector-actions/:actionId/approve` | api | api-ext |
| ALL | `/v1/admin/orgs/:orgId/connector-actions/:actionId/execute` | api | api-ext |
| ALL | `/v1/admin/orgs/:orgId/connector-actions/:actionId/reject` | api | api-ext |
| ALL | `/v1/admin/orgs/:orgId/connectors` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/connectors/:id` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/connectors/:id/probe` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/digest` | api, api-ext | api-repo |
| ALL | `/v1/admin/orgs/:orgId/digest/send` | api, api-ext | api-repo |
| ALL | `/v1/admin/orgs/:orgId/digest/settings` | api, api-ext | api-repo |
| ALL | `/v1/admin/orgs/:orgId/domains/:id` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/funnel` | api, api-ext | api-work |
| ALL | `/v1/admin/orgs/:orgId/monetization` | api | api-loop |
| ALL | `/v1/admin/orgs/:orgId/portfolio/changes` | api | api-ext |
| ALL | `/v1/admin/orgs/:orgId/portfolio/resources` | api | api-more |
| ALL | `/v1/admin/orgs/:orgId/project-groups` | api | api-more |
| ALL | `/v1/admin/orgs/:orgId/project-groups/:gid` | api | api-more |
| ALL | `/v1/admin/orgs/:orgId/project-groups/:gid/projects` | api | api-more |
| ALL | `/v1/admin/orgs/:orgId/radar` | api | api-more |
| ALL | `/v1/admin/orgs/:orgId/releases` | api | api-ext |
| ALL | `/v1/admin/orgs/:orgId/spend` | api, api-ext | api-repo |
| ALL | `/v1/admin/orgs/:orgId/spend/imports` | api, api-ext | api-repo |
| ALL | `/v1/admin/orgs/:orgId/spend/imports/:importId` | api, api-ext | api-repo |
| ALL | `/v1/admin/pipeline` | api | api-ext |
| ALL | `/v1/admin/pipeline/actions` | api | api-ext |
| ALL | `/v1/admin/pipeline/fix/:id` | api | api-ext |
| ALL | `/v1/admin/plugins` | api | api-repo |
| ALL | `/v1/admin/plugins/:slug` | api | api-repo |
| ALL | `/v1/admin/plugins/:slug/rotate-secret` | api | api-repo |
| ALL | `/v1/admin/plugins/:slug/test-event` | api | api-repo |
| ALL | `/v1/admin/plugins/dispatch-log` | api | api-repo |
| ALL | `/v1/admin/pr-checks/:id/override` | api | api-more |
| ALL | `/v1/admin/pr-checks/:id/recheck` | api | api-more |
| ALL | `/v1/admin/projects/:id/acceptance-checks/settings` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-probes` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-probes/no-tools` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-probes/qa-mailbox/code` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-probes/run` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-probes/target` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-probes/verify` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-scan` | api | api-more |
| ALL | `/v1/admin/projects/:id/ai-scan/*` | api | api-more |
| ALL | `/v1/admin/projects/:id/assistant` | api | api-more |
| ALL | `/v1/admin/projects/:id/assistant/logs` | api | api-more |
| ALL | `/v1/admin/projects/:id/attention-budget` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/audit` | api | api-ext |
| ALL | `/v1/admin/projects/:id/ci-upkeep` | api | api-work |
| ALL | `/v1/admin/projects/:id/ci-upkeep/answers` | api | api-work |
| ALL | `/v1/admin/projects/:id/ci-upkeep/look` | api | api-work |
| ALL | `/v1/admin/projects/:id/ci-upkeep/rules/:rule/on` | api | api-work |
| ALL | `/v1/admin/projects/:id/ci-upkeep/settings` | api | api-work |
| ALL | `/v1/admin/projects/:id/codebase/analyze` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/analyze/:jobId` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/chat` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/chat/stream` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/chat/threads` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/chat/threads/:threadId` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/chat/threads/:threadId/messages` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/diagram` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/diagram/overlay` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/diagram/publish` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/diagram/publish-preview` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/digest` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/domains` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/impact` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/knowledge/graph` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/settings` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/summary` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/tour` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/wiki/sources` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/codebase/wiki/sources/:sourceId/retry` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/cursor-payers` | api, api-loop | api-repo |
| ALL | `/v1/admin/projects/:id/cursor-turns` | api | api-more |
| ALL | `/v1/admin/projects/:id/design` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/changes` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/deviance` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/deviance/run` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/directions` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/dispatch-findings` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/excerpt` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/settings` | api | api-repo |
| ALL | `/v1/admin/projects/:id/design/tokens` | api | api-repo |
| ALL | `/v1/admin/projects/:id/detectors` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/experience/heat` | api | api-loop |
| ALL | `/v1/admin/projects/:id/fix-agent` | api | api-loop |
| ALL | `/v1/admin/projects/:id/fix-roles` | api | api-repo |
| ALL | `/v1/admin/projects/:id/fixes/:fixId/ask-options` | api | api-loop |
| ALL | `/v1/admin/projects/:id/fixes/ask` | api | api-loop |
| ALL | `/v1/admin/projects/:id/fixes/redo` | api | api-loop |
| ALL | `/v1/admin/projects/:id/fixes/together` | api | api-loop |
| ALL | `/v1/admin/projects/:id/github/connect` | api | api-ext |
| ALL | `/v1/admin/projects/:id/github/repo` | api | api-ext |
| ALL | `/v1/admin/projects/:id/github/repos` | api | api-ext |
| ALL | `/v1/admin/projects/:id/github/stack` | api | api-ext |
| ALL | `/v1/admin/projects/:id/guards` | api | api-more |
| ALL | `/v1/admin/projects/:id/guards/:guardId/retire` | api | api-more |
| ALL | `/v1/admin/projects/:id/guards/policy` | api | api-more |
| ALL | `/v1/admin/projects/:id/held-fixes` | api | api-more |
| ALL | `/v1/admin/projects/:id/held-fixes/:attemptId/decide` | api | api-more |
| ALL | `/v1/admin/projects/:id/held-fixes/decide-batch` | api | api-more |
| ALL | `/v1/admin/projects/:id/held-fixes/sample` | api | api-more |
| ALL | `/v1/admin/projects/:id/held-fixes/sample/:runId/accept` | api | api-more |
| ALL | `/v1/admin/projects/:id/home` | api | api-ext |
| ALL | `/v1/admin/projects/:id/home/live-site` | api | api-ext |
| ALL | `/v1/admin/projects/:id/home/thumbnail` | api | api-ext |
| ALL | `/v1/admin/projects/:id/journeys` | api, api-loop | api-ext |
| ALL | `/v1/admin/projects/:id/journeys/recording` | api, api-loop | api-ext |
| ALL | `/v1/admin/projects/:id/journeys/scan` | api, api-loop | api-ext |
| ALL | `/v1/admin/projects/:id/local-followups` | api | api-ext |
| ALL | `/v1/admin/projects/:id/north-star-baseline` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/ops-key` | api | api-more |
| ALL | `/v1/admin/projects/:id/pq-readiness` | api | api-more |
| ALL | `/v1/admin/projects/:id/pq-readiness/run` | api | api-more |
| ALL | `/v1/admin/projects/:id/pr-checks` | api | api-more |
| ALL | `/v1/admin/projects/:id/pr-checks/:checkId/screens` | api | api-more |
| ALL | `/v1/admin/projects/:id/pr-checks/run` | api | api-more |
| ALL | `/v1/admin/projects/:id/promise-health` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/promise-owner` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/promise-targets` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/quality-policy` | api | api-more |
| ALL | `/v1/admin/projects/:id/radar` | api | api-more |
| ALL | `/v1/admin/projects/:id/radar/run` | api | api-more |
| ALL | `/v1/admin/projects/:id/recipe` | api | api-repo |
| ALL | `/v1/admin/projects/:id/recipe/changes` | api | api-ext |
| ALL | `/v1/admin/projects/:id/recipe/changes/:jobId` | api | api-ext |
| ALL | `/v1/admin/projects/:id/recipe/changes/:jobId/stream` | api | api-ext |
| ALL | `/v1/admin/projects/:id/recipe/drift` | api | api-more |
| ALL | `/v1/admin/projects/:id/recipe/elements/:element` | api | api-repo |
| ALL | `/v1/admin/projects/:id/recipe/history` | api | api-repo |
| ALL | `/v1/admin/projects/:id/recipe/refresh` | api | api-repo |
| ALL | `/v1/admin/projects/:id/recipe/sources` | api | api-ext |
| ALL | `/v1/admin/projects/:id/release-freezes/:freezeId/lift` | api | api-more |
| ALL | `/v1/admin/projects/:id/release-settings` | api | api-repo |
| ALL | `/v1/admin/projects/:id/releases/:rid/*` | api | api-loop |
| ALL | `/v1/admin/projects/:id/repo-cleanup` | api | api-loop |
| ALL | `/v1/admin/projects/:id/repo-cleanup/*` | api | api-loop |
| ALL | `/v1/admin/projects/:id/reporter-settings` | api | api-loop |
| ALL | `/v1/admin/projects/:id/reports/:reportId/acceptance-check` | api | api-more |
| ALL | `/v1/admin/projects/:id/reports/:reportId/acceptance-check/approve` | api | api-more |
| ALL | `/v1/admin/projects/:id/reports/:reportId/guards` | api | api-more |
| ALL | `/v1/admin/projects/:id/runner-key` | api | api-ext |
| ALL | `/v1/admin/projects/:id/screens-scoring` | api | api-more |
| ALL | `/v1/admin/projects/:id/sdk-health` | api | api-ext |
| ALL | `/v1/admin/projects/:id/sdk-health/tasks` | api | api-ext |
| ALL | `/v1/admin/projects/:id/search-ranks` | api | api-ext |
| ALL | `/v1/admin/projects/:id/search-ranks/run` | api | api-ext |
| ALL | `/v1/admin/projects/:id/security-check` | api | api-more |
| ALL | `/v1/admin/projects/:id/security-check/*` | api | api-more |
| ALL | `/v1/admin/projects/:id/security-line` | api | api-repo |
| ALL | `/v1/admin/projects/:id/security-proof` | api | api-loop |
| ALL | `/v1/admin/projects/:id/security-workflow` | api | api-loop |
| ALL | `/v1/admin/projects/:id/security-workflow/pr` | api | api-loop |
| ALL | `/v1/admin/projects/:id/sentry/import` | api | api-ext |
| ALL | `/v1/admin/projects/:id/sentry/policy` | api | api-ext |
| ALL | `/v1/admin/projects/:id/setting-marks` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:id/site-audit` | api | api-ext |
| ALL | `/v1/admin/projects/:id/site-audit/run` | api | api-ext |
| ALL | `/v1/admin/projects/:id/site-watch` | api | api-loop |
| ALL | `/v1/admin/projects/:id/site-watch/run` | api | api-loop |
| ALL | `/v1/admin/projects/:id/skill-runs` | api, api-ext | api-repo |
| ALL | `/v1/admin/projects/:id/skill-runs/:runId/stop` | api, api-ext | api-repo |
| ALL | `/v1/admin/projects/:id/store` | api | api-loop |
| ALL | `/v1/admin/projects/:id/store/review` | api | api-loop |
| ALL | `/v1/admin/projects/:id/store/reviews` | api | api-loop |
| ALL | `/v1/admin/projects/:id/store/reviews/pull` | api | api-loop |
| ALL | `/v1/admin/projects/:id/store/reviews/settings` | api | api-loop |
| ALL | `/v1/admin/projects/:id/supabase-token/reuse` | api | api-more |
| ALL | `/v1/admin/projects/:id/upkeep` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/close` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/items` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/jobs/:jobId/give-back` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/jobs/:jobId/prove` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/jobs/:jobId/send` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/next` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/put-back` | api | api-work |
| ALL | `/v1/admin/projects/:id/upkeep/settings` | api | api-work |
| ALL | `/v1/admin/projects/:id/verify-settings` | api | api-ext |
| ALL | `/v1/admin/projects/:id/verify-workflow` | api | api-ext |
| ALL | `/v1/admin/projects/:id/verify-workflow/pr` | api | api-ext |
| ALL | `/v1/admin/projects/:id/videos` | api | api-loop |
| ALL | `/v1/admin/projects/:id/videos/:vid` | api | api-loop |
| ALL | `/v1/admin/projects/:id/videos/:vid/finalize` | api | api-loop |
| ALL | `/v1/admin/projects/:id/videos/voices` | api | api-loop |
| ALL | `/v1/admin/projects/:id/videos/voices/pick` | api | api-loop |
| ALL | `/v1/admin/projects/:id/videos/voices/picks` | api | api-loop |
| ALL | `/v1/admin/projects/:id/vulnerabilities` | api | api-loop |
| ALL | `/v1/admin/projects/:id/vulnerabilities/*` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/content-quality/dismiss` | api | api-more |
| ALL | `/v1/admin/projects/:pid/fresh-eyes` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/fresh-eyes/:runId` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/fresh-eyes/:runId/cancel` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/fresh-eyes/:runId/findings` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/fresh-eyes/:runId/uploads` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/github/share-candidates` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/github/share-from` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/personas` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/personas/:id` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/platform-rollup` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/pull-requests` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge` | api, api-more | api-repo |
| ALL | `/v1/admin/projects/:pid/qa-coverage` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/qa-coverage-summary` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/qa-coverage/stats` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/qa-stories` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/qa-stories/:sid` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/qa-stories/:sid/run` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/qa-stories/:sid/runs` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/qa-stories/:sid/runs/:rid/evidence` | api | api-ext |
| ALL | `/v1/admin/projects/:pid/safety` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/safety/ring` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/safety/settings` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/safety/stops/:id/reset` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/safety/switches` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/safety/widget` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/sdk-upgrade` | api, api-ext | api-repo |
| ALL | `/v1/admin/projects/:pid/sdk-upgrade/*` | api, api-ext | api-repo |
| ALL | `/v1/admin/projects/:pid/test-accounts` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/timeline` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/timeline/baselines` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/timeline/baselines/:id` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/timeline/run-plan` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/timeline/settings` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/timeline/surfaces/:key` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-captures/automation` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-captures/automation/pr` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-captures/automation/run` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-captures/automation/setup` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-captures/coverage` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-captures/signed-in` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-runs` | api, api-loop | api-repo |
| ALL | `/v1/admin/projects/:pid/ux-runs/:runId` | api, api-loop | api-repo |
| ALL | `/v1/admin/projects/:pid/ux-runs/:runId/merge` | api, api-loop | api-repo |
| ALL | `/v1/admin/projects/:pid/ux-runs/:runId/pull-request` | api, api-loop | api-repo |
| ALL | `/v1/admin/projects/:pid/ux-runs/:runId/surfaces/:key/report` | api, api-loop | api-repo |
| ALL | `/v1/admin/projects/:pid/ux-runs/:runId/uploads` | api, api-loop | api-repo |
| ALL | `/v1/admin/projects/:pid/ux-runs/cloud` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard-marks` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard/:runId` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard/:runId/file` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard/:runId/group` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget` | api | api-more |
| ALL | `/v1/admin/projects/:pid/ux-scorecard/:runId/pictures` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard/:runId/score` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-scorecard/:runId/uploads` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-site-check` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-site-check/:runId/advance` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-site-check/:runId/cancel` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-site-check/after-deploy` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-upload-review/:runId` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-upload-review/:runId/start` | api | api-loop |
| ALL | `/v1/admin/projects/:pid/ux-upload-review/:runId/stop` | api | api-loop |
| ALL | `/v1/admin/prompt-lab/drift` | api | api-loop |
| ALL | `/v1/admin/prompt-lab/governance` | api | api-loop |
| ALL | `/v1/admin/prompt-lab/prompts/:id/approve` | api | api-loop |
| ALL | `/v1/admin/prompt-lab/prompts/:id/eval` | api | api-loop |
| ALL | `/v1/admin/prompt-lab/proposals/:id/dismiss` | api | api-loop |
| ALL | `/v1/admin/published-apps/:projectId` | api | api-ext |
| ALL | `/v1/admin/published-apps/:projectId/bounties` | api | api-ext |
| ALL | `/v1/admin/published-apps/:projectId/marketplace-settings` | api | api-ext |
| ALL | `/v1/admin/published-apps/:projectId/pause` | api | api-ext |
| ALL | `/v1/admin/published-apps/:projectId/publish` | api | api-ext |
| ALL | `/v1/admin/published-apps/:projectId/stats` | api | api-ext |
| ALL | `/v1/admin/published-apps/:projectId/targeting` | api | api-ext |
| ALL | `/v1/admin/quality/fixes` | api | api-more |
| ALL | `/v1/admin/quality/held-reverts` | api | api-more |
| ALL | `/v1/admin/release-batch` | api | api-ext |
| ALL | `/v1/admin/releases` | api | api-loop |
| ALL | `/v1/admin/releases/:id` | api | api-loop |
| ALL | `/v1/admin/releases/:id/publish` | api | api-loop |
| ALL | `/v1/admin/releases/auto-release` | api | api-loop |
| ALL | `/v1/admin/releases/deploys` | api | api-loop |
| ALL | `/v1/admin/releases/draft` | api | api-loop |
| ALL | `/v1/admin/releases/stats` | api | api-loop |
| ALL | `/v1/admin/releases/trains/:id/rollback` | api | api-more |
| ALL | `/v1/admin/report-id/:prefix` | api | api-ext |
| ALL | `/v1/admin/reporter-outbox` | api | api-loop |
| ALL | `/v1/admin/reporter-outbox/:id` | api | api-loop |
| ALL | `/v1/admin/reporter-outbox/:id/discard` | api | api-loop |
| ALL | `/v1/admin/reporter-outbox/:id/release` | api | api-loop |
| ALL | `/v1/admin/reporter-updates-mode` | api | api-loop |
| ALL | `/v1/admin/reports/:id/pipeline` | api | api-ext |
| ALL | `/v1/admin/reports/:id/pipeline/retry` | api | api-ext |
| ALL | `/v1/admin/reports/:id/promote` | api | api-ext |
| ALL | `/v1/admin/reports/:id/reporter-view` | api | api-loop |
| ALL | `/v1/admin/reports/:id/request-info` | api | api-loop |
| ALL | `/v1/admin/reports/:id/sentry/close` | api | api-ext |
| ALL | `/v1/admin/research/search` | api | api-repo |
| ALL | `/v1/admin/research/sessions` | api | api-repo |
| ALL | `/v1/admin/research/sessions/:id` | api | api-repo |
| ALL | `/v1/admin/research/snippets/:id/attach` | api | api-repo |
| ALL | `/v1/admin/research/stats` | api | api-repo |
| ALL | `/v1/admin/rewards/activity` | api | api-loop |
| ALL | `/v1/admin/rewards/bonus-points` | api | api-loop |
| ALL | `/v1/admin/rewards/contributors/:id` | api | api-loop |
| ALL | `/v1/admin/rewards/disputes` | api | api-loop |
| ALL | `/v1/admin/rewards/disputes/:id/resolve` | api | api-loop |
| ALL | `/v1/admin/rewards/identity-providers` | api | api-loop |
| ALL | `/v1/admin/rewards/identity-providers/:id` | api | api-loop |
| ALL | `/v1/admin/rewards/leaderboard` | api | api-loop |
| ALL | `/v1/admin/rewards/overview` | api | api-loop |
| ALL | `/v1/admin/rewards/payouts` | api | api-loop |
| ALL | `/v1/admin/rewards/presets/apply` | api | api-loop |
| ALL | `/v1/admin/rewards/project-status` | api | api-loop |
| ALL | `/v1/admin/rewards/quests` | api | api-loop |
| ALL | `/v1/admin/rewards/quests/:id` | api | api-loop |
| ALL | `/v1/admin/rewards/redemptions` | api | api-repo |
| ALL | `/v1/admin/rewards/retention-impact` | api | api-loop |
| ALL | `/v1/admin/rewards/rules` | api | api-loop |
| ALL | `/v1/admin/rewards/set-tier` | api | api-loop |
| ALL | `/v1/admin/rewards/simulate` | api | api-loop |
| ALL | `/v1/admin/rewards/stats` | api | api-loop |
| ALL | `/v1/admin/rewards/tiers` | api | api-loop |
| ALL | `/v1/admin/rewards/webhooks` | api | api-loop |
| ALL | `/v1/admin/rewards/webhooks/:id` | api | api-loop |
| ALL | `/v1/admin/rewards/webhooks/test` | api | api-loop |
| ALL | `/v1/admin/safety/flags/:name` | api | api-loop |
| ALL | `/v1/admin/safety/platform` | api | api-loop |
| ALL | `/v1/admin/safety/platform/widget` | api | api-loop |
| ALL | `/v1/admin/sentry/verdict-backfill` | api | api-ext |
| ALL | `/v1/admin/setup-gaps` | api | api-ext |
| ALL | `/v1/admin/signals/heat` | api, api-more | api-ext |
| ALL | `/v1/admin/skill-runs` | api, api-ext | api-repo |
| ALL | `/v1/admin/skills` | api, api-ext | api-work |
| ALL | `/v1/admin/slack/link` | api | api-loop |
| ALL | `/v1/admin/slack/links` | api | api-loop |
| ALL | `/v1/admin/slack/links/:id` | api | api-loop |
| ALL | `/v1/admin/sso/domains` | api | api-loop |
| ALL | `/v1/admin/sso/domains/:domain` | api | api-loop |
| ALL | `/v1/admin/sso/domains/verify` | api | api-loop |
| ALL | `/v1/admin/telegram/bind-code` | api | api-more |
| ALL | `/v1/admin/telegram/bindings/:chatId` | api | api-more |
| ALL | `/v1/admin/telegram/setup` | api | api-more |
| ALL | `/v1/admin/telegram/status` | api | api-more |
| ALL | `/v1/admin/tester-redemptions/*` | api, api-ext | api-repo |
| ALL | `/v1/admin/tester-submissions` | api, api-ext | api-repo |
| ALL | `/v1/admin/tester-submissions/*` | api, api-ext | api-repo |
| ALL | `/v1/admin/who-fixes` | api | api-loop |
| ALL | `/v1/admin/work/*` | api, api-more | api-work |
| ALL | `/v1/content-quality` | api | api-more |
| ALL | `/v1/content-quality/callback` | api | api-more |
| ALL | `/v1/design-assets/:projectId` | api | api-repo |
| ALL | `/v1/ingest/ai-scan` | api | api-more |
| ALL | `/v1/ingest/radar` | api | api-more |
| ALL | `/v1/ingest/recipe` | api | api-more |
| ALL | `/v1/ingest/recipe/csv` | api | api-more |
| ALL | `/v1/ingest/recipe/events` | api | api-more |
| ALL | `/v1/internal/notices/tick` | api | api-repo |
| ALL | `/v1/internal/ops/sentry` | api | api-more |
| ALL | `/v1/internal/ops/sweep` | api, api-loop | api-more |
| ALL | `/v1/marketplace/plugins` | api | api-repo |
| ALL | `/v1/marketplace/submissions` | api | api-repo |
| ALL | `/v1/me/tester-status` | api, api-ext | api-repo |
| ALL | `/v1/openapi.json` | api, api-loop | api-repo |
| ALL | `/v1/ops/events` | api | api-more |
| ALL | `/v1/ops/slack/commands` | api | api-more |
| ALL | `/v1/ops/slack/interactions` | api | api-more |
| ALL | `/v1/org/:id/byok/keys` | api | api-more |
| ALL | `/v1/org/:id/byok/keys/:keyId` | api | api-more |
| ALL | `/v1/org/:id/security` | api | api-loop |
| ALL | `/v1/public/diagrams/:owner/:repo` | api, api-more | api-repo |
| ALL | `/v1/public/marketplace/*` | api, api-ext | api-repo |
| ALL | `/v1/public/production-check` | api, api-ext | api-repo |
| ALL | `/v1/public/production-check/:id` | api, api-ext | api-repo |
| ALL | `/v1/public/roadmap/*` | api, api-ext | api-repo |
| ALL | `/v1/public/scoreboard` | api | api-ext |
| ALL | `/v1/public/tester-leaderboard` | api | api-more |
| ALL | `/v1/push/settings` | api | api-ext |
| ALL | `/v1/push/subscriptions` | api | api-ext |
| ALL | `/v1/push/test` | api | api-ext |
| ALL | `/v1/push/vapid-public-key` | api | api-ext |
| ALL | `/v1/sdk/activity` | api | api-loop |
| ALL | `/v1/sdk/assistant` | api | api-more |
| ALL | `/v1/sdk/hall-of-fame` | api | api-loop |
| ALL | `/v1/sdk/me` | api | api-loop |
| ALL | `/v1/sdk/me/consent` | api | api-loop |
| ALL | `/v1/sdk/me/credits` | api | api-loop |
| ALL | `/v1/sdk/me/export` | api | api-loop |
| ALL | `/v1/sdk/me/history` | api | api-loop |
| ALL | `/v1/sdk/me/payout/onboard` | api | api-loop |
| ALL | `/v1/sdk/me/payout/status` | api | api-loop |
| ALL | `/v1/sdk/me/points` | api | api-loop |
| ALL | `/v1/sdk/me/tier` | api | api-loop |
| ALL | `/v1/security/results` | api | api-loop |
| ALL | `/v1/super-admin/metrics` | api | api-ext |
| ALL | `/v1/super-admin/users` | api | api-ext |
| ALL | `/v1/super-admin/users/:id` | api | api-ext |
| ALL | `/v1/sync/lessons` | api | api-loop |
| ALL | `/v1/tester/apps` | api, api-ext | api-repo |
| ALL | `/v1/tester/apps/*` | api, api-ext | api-repo |
| ALL | `/v1/tester/cross-app-reports` | api | api-more |
| ALL | `/v1/tester/delete` | api, api-ext | api-repo |
| ALL | `/v1/tester/enroll` | api, api-ext | api-repo |
| ALL | `/v1/tester/export` | api, api-ext | api-repo |
| ALL | `/v1/tester/kyc` | api, api-ext | api-repo |
| ALL | `/v1/tester/link-reporter` | api | api-more |
| ALL | `/v1/tester/magic-link` | api | api-more |
| ALL | `/v1/tester/me` | api, api-ext | api-repo |
| ALL | `/v1/tester/reputation` | api | api-more |
| ALL | `/v1/tester/submissions` | api, api-ext | api-repo |
| ALL | `/v1/tester/wallet` | api, api-ext | api-repo |
| ALL | `/v1/tester/wallet/*` | api, api-ext | api-repo |
| ALL | `/v1/ux/captures` | api | api-loop |
| ALL | `/v1/ux/captures/:runId/coverage` | api | api-loop |
| ALL | `/v1/ux/captures/build-ready` | api | api-loop |
| ALL | `/v1/webhooks/fine-tuning/openai` | api | api-repo |
| ALL | `/v1/webhooks/github/app-authorize` | api | api-ext |
| ALL | `/v1/webhooks/tremendous` | api, api-ext | api-repo |
| ALL | `/v1/worker/*` | api, api-more | api-work |
