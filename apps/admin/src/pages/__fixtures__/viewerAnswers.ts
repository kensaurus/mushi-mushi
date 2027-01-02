/**
 * FILE: apps/admin/src/pages/__fixtures__/viewerAnswers.ts
 * PURPOSE: Made-up answers for pages/viewerButtons.test.tsx, one block per page: enough open work that
 *          each control the page can offer is on it for an owner. The key is the path after /v1/admin/.
 */

import { ciOverviewFixture, FIXTURE_NOW, placementFixture } from '../../components/ci/__fixtures__/ciOverview'
import { EMPTY_COMPLIANCE_STATS } from '../../components/compliance/types'
import { EMPTY_INTEGRATION_STATS } from '../../components/integrations/types'

const P = '1000000f-0000-4000-8000-000000000000'
const AT = '2026-12-20T09:00:00Z'

const finding = (id: string, over: object = {}) => ({
  reportId: id, title: `Finding ${id}`, severity: 'critical', state: 'open', ruleId: 'rls_off_exposed', target: { kind: 'table', name: 'notes' },
  evidence: null, advisors: [], migration: 'alter table public.notes enable row level security;', proof: null, fixPrUrl: null, firstSeenAt: AT, updatedAt: null, ...over,
})
const model = { column: 'org_id', root: 'orgs', parent: null, source: 'detected', tables: 4 }
const aiFinding = (id: string, over: object = {}) => ({
  reportId: id, key: `ai_scan:mcp_unpinned:.mcp.json:a:${id}`, ruleId: 'mcp_unpinned', title: `Server ${id}`, why: 'x', fix: 'x', severity: 'medium', scanner: 'mcp_config',
  file: '.mcp.json', line: 3, owasp: [], state: 'open', proof: null, updatedAt: null, ...over,
})

const SECURITY = {
  [`projects/${P}/security-check`]: {
    available: true, supabaseConnected: true, running: false, sharedDatabase: null,
    lastRun: { id: 'run1', status: 'done', trigger: 'manual', started_at: AT, finished_at: AT, summary: { status: 'done', checked: ['tables'], notChecked: [], findings: [], tenancy: { status: 'model', files: false, reason: null, candidates: [], summary: { model, marks: [], facts: { keptOnDelete: 0, notJudged: [] } } } } },
    findings: [finding('r1'), finding('r2'), finding('r3', { state: 'later', later: { until: '2099-01-01', reason: null, at: AT } }), finding('r4', { state: 'accepted', accepted: { reason: 'x', at: AT } })],
    settings: { liveTests: true, publicKeySet: false, testLoginsSet: false, rulesOff: [], severityOverrides: [], accepted: [], updatedAt: null },
  },
  [`projects/${P}/ai-scan`]: {
    available: true, githubConnected: true, running: false,
    lastRun: {
      id: 'run2', origin: 'cli', trigger: 'push', commitSha: 'abcdef1234', startedAt: AT, finishedAt: AT,
      summary: {
        origin: 'cli', commitSha: 'abcdef1234', scanned: { agent_files: 1, mcp_config: 1, llm_calls: 1 }, complete: { agent_files: true, mcp_config: true, llm_calls: true }, modelCallFiles: 1, more: 0, toolsToApprove: ['read_file'], notChecked: [], sentence: 'x',
        findings: [{ key: 'k9', ruleId: 'x', severity: 'low', title: 'A guess', message: 'x', file: 'a.ts', line: 1, guess: true, owasp: [], reportId: null, state: 'listed', accepted: null }],
      },
    },
    findings: [aiFinding('a1'), aiFinding('a2'), aiFinding('a3', { state: 'dismissed' })],
    settings: { rulesOff: [], accepted: [], pinnedTools: 0, updatedAt: null },
  },
  [`projects/${P}/ai-probes`]: {
    available: true, running: false, lastProblem: null, budget: { perHour: 30, runSize: 15, sentLastHour: 0, nextAt: null }, testLoginSaved: false,
    target: { endpointUrl: 'https://api.shop.test/chat', host: 'api.shop.test', bodyTemplate: '{}', responsePath: null, authMode: 'none', marker: null, proof: 'dns', verifiedAt: AT, lastCheckedAt: AT, lastCheckError: null, consentAt: AT, challenge: null },
    lastRun: {
      id: 'run3', trigger: 'manual', startedAt: AT, finishedAt: AT,
      summary: {
        status: 'done', endpoint: 'https://api.shop.test/chat', sent: 2, refused: 0, sentence: 'x', rules: [], closed: [], waiting: [],
        results: [
          { id: 'tool_call', rule: 'probe_tool_call', strategy: 'plain', outcome: 'needs_you', reason: 'No tool call in the reply', excerpt: null },
          { id: 'leak_marker', rule: 'probe_prompt_leak', strategy: 'plain', outcome: 'not_run', reason: 'No marker', excerpt: null },
        ],
      },
    },
  },
  [`projects/${P}/pq-readiness`]: { available: true, checkedAt: AT, layers: [] },
}

const scored = (key: string) => ({ key, label: key, overall: 3, issues: [], history: [], sameAs: null, scores: {}, why: {} })
const shotRun = { local_run_id: '20261220-090000-ab12', status: 'done', started_at: AT, platform: 'web', start_url: 'https://shop.test/', env_url: null, saved: 3, counts: { typical: 3, pages: 3 } }
const cause = (patternKey: string, title: string, mark: object | null = null) => ({
  patternKey, title, mark, dimension: 'hierarchy', severity: 'medium', kind: 'shared', problem: 'x', fix: 'x', confidence: 0.9, evidenceSeen: true, screens: 1, screenList: [{ key: '/a', label: '/a' }],
  pages: [{ key: '/a', label: '/a', issueTitle: 'x', evidence: 'x' }],
})
const SCREENS = {
  [`projects/${P}/ux-scorecard`]: {
    run: shotRun, rows: [scored('/a'), scored('/b')], causes: [cause('open', 'The button is hard to find'), cause('settled', 'The heading is cut', { verdict: 'confirmed', reason: null, note: null, at: AT, reportId: null })], reports: [], viewport: '1440x900', fixesSince: null, moved: null,
    runs: [shotRun, { ...shotRun, local_run_id: '20261219-090000-cd34', status: 'running', upload: { stalled: true, scored: 1, total: 3, by: 'server' } }],
    unscored: [{ key: '/c', label: 'C', status: 'blocked', note: null, budgetLeft: true, facts: {}, shots: ['x'], shotHash: null }],
    checking: { runId: '20261220-100000-ef56', kind: 'upload', status: 'running', startedAt: AT, total: 3, captured: 3, scored: 1, step: 'score' },
  },
}

const uxRun = {
  id: 'r1', local_run_id: '20261006-011207-qafu', mode: 'local', status: 'done', agent: 'claude-code', model: null, judge_model: null, branch: 'mushi-ux/x', counts: { reverted: 1 },
  started_at: AT, finished_at: AT, updated_at: AT, pr_url: 'https://github.com/o/web/pull/42', pr_number: 42, pr_state: null, pr_merged_at: null,
}
const UX_RUNS = {
  [`projects/${P}/ux-runs`]: { runs: [uxRun] },
  [`projects/${P}/ux-runs/${uxRun.local_run_id}`]: { run: uxRun, iterations: [], surfaces: [{ id: 's1', surface_key: 'home', label: 'Home', path: '/', status: 'reverted', note: null, plan: null, thumb_urls: null, probe_before: null, probe_after: null, report_id: null }] },
  [`projects/${P}/ux-runs/${uxRun.local_run_id}/pull-request`]: {
    url: uxRun.pr_url, number: 42, title: 'Tidy', state: 'open', mergeable: true, mergeableState: 'clean', baseRef: 'main', headRef: 'x', mergedAt: null,
    checks: { required: ['ci'], items: [{ name: 'ci', status: 'completed', conclusion: 'success', url: null, required: true }], passing: true, pending: 0, failing: 0 },
  },
}

const RESEARCH = {
  'research/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, sessions: 1, snippets: 1, attached: 0, unattachedSnippets: 1, firecrawlConfigured: true, firecrawlReady: true, topPriority: 'healthy', lastSessionAt: AT, daysSinceLastSearch: 1 },
}

const VOICE = {
  settings: { voice_intake_enabled: true, benchmarking_optin: false },
  '/v1/intake/voice/sessions': { sessions: [{ id: 'v1', status: 'awaiting_confirm', action: 'create_report', transcript: 'The button is dead', summary: 'Dead button', message: null, confirm_token: 't', expires_at: '2099-01-01T00:00:00Z', created_at: AT, source: 'web' }] },
}

const digestJob = { id: 'j1', project_id: P, status: 'running', trigger: 'manual', report_id: null, error: null, created_at: AT, started_at: AT, finished_at: null }
const upgrade = { id: 'm1', project_id: P, repo_id: null, dep_name: 'react', current_version: '19.0.0', suggested_version: '19.1.0', manifest_path: 'package.json', summary: 'Newer', severity: 'minor', changelog_url: null, related_report_id: null, status: 'pending', detected_at: AT }
const INSIGHTS = {
  'intelligence/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, featureUnlocked: true, planName: 'Pro', topPriority: 'no_reports', topPriorityLabel: 'No digest yet' },
  'intelligence/jobs': { jobs: [digestJob] },
  modernization: { findings: [upgrade] },
}

const skill = { id: 'sk1', slug: 'workflow-fix-and-ship', category: 'workflow', title: 'Fix and ship', description: 'Fixes one bug', chain_slugs: [], updated_at: AT }
const step = { id: 'st1', run_id: 'run1', step_index: 0, skill_slug: skill.slug, status: 'running', agent_ref: null, pr_url: null }
const pipeline = { id: 'run1', report_id: null, root_skill_slug: skill.slug, chain_slugs: [], mode: 'handoff', status: 'running', context_packet: null, created_at: AT, finished_at: null, steps: [step] }
const source = { id: 'src1', project_id: P, repo_slug: 'acme/skills', ref: 'main', enabled: true, shared: false, catalog_count: 1, families_count: 1, chains_count: 0, last_synced_at: AT, last_synced_sha: null, last_synced_version: null, last_sync_error: null, last_sync_stats: null }
const SKILLS = {
  skills: { data: [skill], grouped: { workflow: [skill] }, total: 1 },
  [`skills/${skill.slug}`]: skill,
  'skills/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', catalogTotal: 1, activeRuns: 1, failedRuns: 0, awaitingCheckin: 0, topPriority: 'healthy', topPriorityLabel: null, topPriorityTo: null },
  'skills/pipelines': { data: [pipeline], total: 1 },
  'skills/pipelines/run1': pipeline,
  'skills/sources': [source],
}

/** An answer the server shapes by role is a function of it. */
const mayManage = (role: string) => role === 'owner' || role === 'admin'
const SSO = {
  sso: { configs: [{ id: 'c1', provider_type: 'saml', provider_name: 'Okta', metadata_url: null, entity_id: null, acs_url: null, is_active: true, sso_provider_id: 'x', registration_status: 'registered', registration_error: null, registered_at: AT, domains: ['acme.test'] }] },
  'sso/stats': { hasAnyProject: true, topPriority: 'healthy' },
  'sso/domains': (role: string) => ({ canManage: mayManage(role), domains: [{ domain: 'acme.test', status: 'pending', recordName: '_x', recordValue: null, lastCheckError: null }] }),
}

const COMPLIANCE = {
  'compliance/stats': { ...EMPTY_COMPLIANCE_STATS, hasAnyProject: true, projectId: P, projectName: 'Shop', planDisplayName: 'Enterprise', soc2Entitlement: true },
  'compliance/evidence': { evidence: [] },
  'compliance/retention': (role: string) => ({ policies: [{ project_id: P, reports_retention_days: 90, audit_retention_days: 90, llm_traces_retention_days: 90, byok_audit_retention_days: 90, legal_hold: true, legal_hold_reason: 'x', updated_at: AT, can_manage: mayManage(role) }] }),
  'compliance/dsars': { requests: [{ id: 'd1', project_id: P, request_type: 'deletion', subject_email: 'a@b.test', subject_id: 'u1', status: 'pending', fulfilled_at: null, rejection_reason: null, evidence_url: null, notes: null, created_at: AT }] },
  residency: (role: string) => ({ currentRegion: 'us', projects: [{ id: P, name: 'Shop', slug: 'shop', data_residency_region: 'us', created_at: AT, can_manage: mayManage(role) }] }),
}

const aiKey = (id: string, provider_slug: string, over: object = {}) => ({
  id, provider_slug, label: `${provider_slug} key`, priority: 1, status: 'active', key_hint: '…1234', base_url: null, test_status: 'ok', last_tested_at: AT, last_used_at: AT, cooldown_until: null, created_at: AT, expires_at: null, scope: 'project', ...over,
})
const SETTINGS = {
  settings: {
    slack_channel_id: 'C0123ABCDEF', slack_bot_token_ref_set: true, slack_webhook_url_set: true, sentry_dsn: 'https://public@o0.ingest.sentry.io/1', sentry_webhook_secret_set: true, sentry_consume_user_feedback: true,
    crawler_base_url: 'https://shop.test', supabase_project_ref: 'abcdefghijklmnopqrst', fix_branch_template: 'bugfix/MUSHI-{reportId}-{category}', stage1_confidence_threshold: 0.7, dedup_threshold: 0.7,
    monthly_llm_budget_usd: 20, auto_release_enabled: true, agent_pr_review_enabled: true, known_issues_search_enabled: true, voice_intake_enabled: true, telegram_bot_token_ref: '…x4f2', github_user_token_ref: '…y1y1',
  },
  'settings/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', slackConfigured: true, slackCanPost: true, discordConfigured: true, teamsConfigured: true, sdkConfigEnabled: true, byokKeysConfigured: 2, topPriority: 'healthy' },
  [`projects/${P}/autofix`]: (role: string) => ({ autofix_enabled: true, autofix_mode: 'on_request', can_toggle: mayManage(role) }),
  [`projects/${P}/fix-agent`]: (role: string) => ({ agent: 'claude_code', can_change: mayManage(role), cursor_key: true }),
  [`projects/${P}/acceptance-checks/settings`]: (role: string) => ({ mode: 'review', ready: true, canChange: mayManage(role) }),
  'slack/links': { links: [] },
  'telegram/status': { configured: true, webhook_registered: true, bindings: [{ chat_id: '12', bound_at: AT }] },
  'byok/keys': (role: string) => ({
    keys: [aiKey('k1', 'cursor', { usageMeter: true }), aiKey('k2', 'anthropic'), aiKey('k3', 'openai', { status: 'disabled' }), aiKey('k4', 'firecrawl', { test_status: 'pending', last_tested_at: null })],
    legacyKeys: [], sharing: { organizationName: 'Acme', appCount: 1, canManage: mayManage(role) }, universal: null,
  }),
  'byok/firecrawl': { configured: true, keyHint: '…1234', allowedDomains: ['shop.test'], maxPagesPerCall: 5, zeroDataRetention: false },
  'byok/browserbase': { configured: false, keyHint: null, addedAt: null, lastUsedAt: null, testStatus: null, testedAt: null, sessionCount: 0 },
  'byok/ai-privacy': { openRouterPrivacy: 'no_training' },
}

const draft = { id: 'd1', status: 'draft', llm_model: 'm', observation_count: 4, created_at: AT, decided_at: null }
const INVENTORY = {
  [`inventory/${P}`]: {
    snapshot: {
      id: 'inv1', raw_yaml: 'schema_version: 2', validation_errors: [],
      parsed: { app: { id: 'shop' }, user_stories: [{ id: 'buy', title: 'Buy without an account' }], pages: [{ id: 'checkout', path: '/checkout', user_story: 'buy', elements: [{ id: 'pay', type: 'button', action: 'Pay', status: 'verified' }] }] },
    },
    summary: { total: 1, verified: 0, regressed: 1, stub: 0 },
  },
  [`inventory/${P}/user-stories`]: { tree: [{ id: 's1', label: 'buy', actions: [{ id: 'n1', label: 'shop/checkout/pay#button', status: 'regressed' }] }] },
  [`inventory/${P}/findings`]: { runs: [{ id: 'gr1', gate: 'api_contract', status: 'fail' }], findings: [{ id: 'g1', gate_run_id: 'gr1', severity: 'error', message: 'The answer has no order number', file_path: 'src/pay.ts', line: 4, node_id: 'n1' }] },
  [`inventory/${P}/discovery`]: { routes: ['/a', '/b', '/c'].map((route) => ({ route, latest_title: null, latest_dom_summary: null, observation_count: 5, observed_testids: [], observed_apis: [], distinct_users: 2, last_seen_at: AT })), total_events: 15, ready_to_propose: true },
  [`inventory/${P}/proposals`]: { proposals: [draft] },
  [`inventory/${P}/proposals/d1`]: { ...draft, proposed_yaml: 'schema_version: 2', proposed_parsed: { app: { name: 'Shop' }, user_stories: [], pages: [] }, rationale_by_story: {} },
  [`inventory/${P}/map-runs`]: { runs: [{ id: 'm1', status: 'completed', base_url: 'https://shop.test', proposal_id: 'd1' }], quota: { runsToday: 0, pagesToday: 0, maxRuns: 8, maxPages: 150 } },
  [`inventory/${P}/settings`]: { crawler_base_url: 'https://shop.test', crawler_auth: null, synthetic_monitor_enabled: false, synthetic_monitor_allow_mutations: false, synthetic_monitor_target_url: null, synthetic_monitor_cadence_minutes: 15 },
  [`projects/${P}/site-watch`]: { watch: { base_url: 'https://shop.test', page_limit: 25, status: 'active', estimated_credits_per_month: 900 }, openPages: [], suggestedUrl: null, firecrawlReady: true },
}

const UPDATES = {
  notifications: { notifications: [{ id: 'n1', project_id: P, report_id: 'r1', reporter_token_hash: 'rk1_x', notification_type: 'fixed', message: 'Live', payload: null, read_at: null, created_at: AT }] },
  'notifications/stats': {
    hasAnyProject: true, projectId: P, projectName: 'Shop', total: 1, unread: 1, last24h: 1, lastNotificationAt: AT, daysSinceLastNotification: 0, byType: { fixed: 1 }, notificationsEnabled: false,
    fixFailedCount: 0, funnel: null, topPriority: 'disabled', topPriorityLabel: 'x', topPriorityTo: '/notifications?tab=setup',
  },
  [`projects/${P}/reporter-settings`]: {
    email_enabled: true, push_enabled: false, templates: {}, default_copy: {}, providers: { email: 'configured', push: 'configured' }, subscribers: { email: 2, push: 0 }, deliveries_7d: [],
  },
  'reporter-updates-mode': { mode: 'auto' },
  'reporter-outbox': { messages: [{ id: 'message-1', report_id: 'r1', report_title: 'Pay does nothing', notification_type: 'fixed', text: 'Live now', body_override: null, created_at: AT }] },
  'reports/r1/reporter-view': {
    has_reporter: true, status_input: { status: 'fixed', awaiting_reporter: false, fixed_in_version: null, closed_reason: null, group_bucket: 'none', user_category: null },
    title: 'Pay does nothing', timeline: [], pending: [], unread_by_reporter: 0, followers: 0, reporter_replied_unseen: false,
  },
}

/** The CI day of the fixture, moved to today: the page leaves out what finished long ago. */
const ciSeen = JSON.parse(JSON.stringify(ciOverviewFixture()), (_key, v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(Date.parse(v) + Date.now() - FIXTURE_NOW).toISOString() : v)) as ReturnType<typeof ciOverviewFixture>
const ciAt = (id: string) => ciSeen.jobs.find((j) => j.id === id)!
const moveRequest = (id: string, status: string) => ({
  id, project_id: P, action: 'set_variable', payload: { repo: 'o/web', variable: 'LINUX_RUNNER', expected: { exists: false, value: null }, next: { exists: true, value: 'own' } }, payload_sha256: 'f'.repeat(64),
  reason: null, status, requested_by: 'u1', requested_at: AT, approved_by: null, approved_at: null, expires_at: null, executed_at: null, result: null, error: null,
})
const CI = {
  'ci/overview': {
    ...ciSeen, jobs: ciSeen.jobs.map((j) => ({ ...j, projectId: P })),
    advice: [{ id: 'a:b:.github/workflows/ci.yml', severity: 'high', title: 'Old pushes keep running', detail: 'x', evidence: 'x', fix: 'x', repo: ciAt('j6').repo, autofix: { kind: 'add_concurrency', projectId: P, repo: ciAt('j6').repo, workflowPath: '.github/workflows/ci.yml' } }],
  },
  ...Object.fromEntries(ciSeen.jobs.map((j) => [`ci/jobs/${j.id}/debug`, {
    job: { id: j.id, projectId: P, repo: j.repo, runId: 1, runAttempt: 1, jobId: 1, jobName: j.jobName, workflowName: null, prNumber: 1, headBranch: 'b', status: 'completed', conclusion: 'failure', ciKind: 'failed', infra: false, infraDetail: null, htmlUrl: null, runUrl: 'https://github.com/o/web/actions/runs/1', completedAt: AT, durationSeconds: 60 },
    steps: [], failedStep: 'test', log: { status: 'ok', excerpt: 'x', linesDropped: 0 }, annotations: [], explanation: null, actions: { rerun: true, cancel: true, explain: true, ciRepair: { fixId: 'f1', reportId: 'r1' } },
  }])),
  'ci/placement': (role: string) => ({ ...placementFixture({ canDecide: mayManage(role), canRequest: role !== 'viewer' }), requests: [moveRequest('m1', 'pending_approval'), moveRequest('m2', 'executed')] }),
}

const MCP = {
  'mcp/stats': {
    hasAnyProject: true, projectId: P, projectName: 'Shop', activeKeyCount: 1, mcpReadKeyCount: 0, mcpWriteKeyCount: 0, connectedKeyCount: 0, neverConnectedCount: 0, reportOnlyKeyCount: 1,
    lastSeenAt: null, daysSinceLastSeen: null, lastSeenEndpointHost: null, expectedEndpointHost: 'api.shop.test', endpointMismatch: false, toolCount: 70, coreToolCount: 12, resourceCount: 3, promptCount: 3,
    repoConnected: false, topPriority: 'report_only_keys', topPriorityLabel: null, topPriorityTo: null,
  },
  'mcp/account-keys': { keys: [] },
  'mcp/connections': { connections: [{ client_id: 'c1', name: 'My editor', host: null, all_projects: true, projects: [], can_write: false, last_used_at: null, keys: [{ id: 'k' }] }] },
}

const CODEBASE_STATS = {
  codebase_index_enabled: true, repo_url: 'https://github.com/o/web', default_branch: 'main', installation_id: null, indexing_enabled: true, path_globs: null, indexed_files: 3, file_cap: 5000,
  at_file_cap: false, last_indexed_at: AT, last_index_attempt_at: AT, last_index_error: null, has_webhook_secret: true,
}
/** One app with a bug widget key and an editor key, on an older SDK, as each role reads it. */
const PROJECTS = {
  projects: (role: string) => ({
    admin_host: 'api.shop.test',
    projects: [{
      id: P, name: 'Shop', slug: 'shop', created_at: AT, organization_id: 'org1', organization_role: role, can_manage: mayManage(role), can_delete: mayManage(role),
      api_keys: [['k1', 'report:write'], ['k2', 'mcp:read'], ['k3', 'mcp:write']].map(([id, scope]) => ({ id, key_prefix: `mushi_${id}`, created_at: AT, is_active: true, revoked: false, scopes: [scope], last_seen_at: id === 'k1' ? AT : null })),
      active_key_count: 3, member_count: 2, members: [], report_count: 4, last_report_at: AT, pdca_bottleneck: null, pdca_bottleneck_label: null, primary_repo: { repo_url: 'https://github.com/o/web' },
      sdk_package: '@mushi-mushi/web', sdk_version: '1.0.0', sdk_latest_version: '1.40.0', sdk_status: 'outdated', store_names: { app_store: 'Shop: buy it' }, store_name_suggestions: ['Shop It'],
    }],
  }),
  [`projects/${P}/sdk-config`]: (role: string) => ({ enabled: true, canEdit: mayManage(role), widget: { position: 'top-left', theme: 'dark', trigger: 'auto', triggerText: 'Tell us' }, capture: { console: true, network: false, performance: false, screenshot: 'off', elementSelector: false } }),
  // A step a member may ask for (the upgrade) and two that make keys or tasks for the app.
  [`projects/${P}/sdk-health`]: {
    problems: [['csp_blocks_api', 'csp_task', 'File a CSP task'], ['ci_secrets_missing', 'sync_ci_secrets', 'Write the secrets'], ['outdated', 'upgrade_pr', 'Open the upgrade']].map(([id, kind, label]) => ({ id, severity: 'warn', title: id, detail: 'x', fix: { kind, label } })),
    notes: [], installed: true, lastSeenAt: AT, repoUrl: 'https://github.com/o/web', siteUrl: null, checkedAt: AT,
  },
  'migrations/progress': { progress: [], knownGuideSlugs: [] },
  [`projects/${P}/count-visits`]: (role: string) => ({ visits: true, canEdit: mayManage(role) }),
  [`projects/${P}/assistant`]: { enabled: true, label: 'Ask', greeting: null, suggestions: [], knowledge: '', knowledgeChars: 0, knowledgeCap: 40000, usePlatformKey: false, hasOwnKey: true },
  [`projects/${P}/identity-secret`]: { configured: true, createdAt: AT },
  'projects/stats': { projectCount: 1, projectsWithReports: 1, neverIngestedCount: 0, reportsLast24h: 0, reportsLast30d: 4, sdkConnectedCount: 1, activeKeyCount: 3, staleKeyCount: 0, topPriority: 'healthy', activeProjectId: P, activeProjectName: 'Shop' },
}
/** Jobs that gave up, a rule that waits and one in use, a pattern that is ready, a guess and a content check. */
const job = { id: 'j1', report_id: 'r1', project_id: P, stage: 'classify', status: 'dead_letter', attempts: 5, max_attempts: 5, last_error: 'timed out', created_at: AT, completed_at: null }
const rule = { id: 'l1', project_id: P, rule_text: 'Close the socket.', anti_pattern: null, summary_paragraph: null, severity: 'warn', frequency: 3, last_reinforced_at: AT, promoted_at: AT, retired_at: null, approved_at: null, cluster_id: null }
const check = { id: 'q1', project_id: P, content_ref: 'lesson/1', content_type: 'lesson', content_key: 'intro', reason: 'user_flag', judge_score: null, avg_star: null, downvote_ratio: null, flag_count: 2, langfuse_trace_id: null, source_deeplink: null, feedback_summary: null, source: 'app', source_description: null, status: 'open', regen_status: null, regen_requested_at: null, regen_completed_at: null, regen_result: null, created_at: AT, updated_at: AT }
const WAITING_WORK = {
  'queue/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, pending: 0, running: 0, completed: 9, failed: 0, deadLetter: 1, reportsQueued: 2, strandedReports: 1, retryableFailed: 0, stalePending: 0, recoverable: 1, topPriority: 'dead_letter', topPriorityLabel: '1 job gave up', topPriorityTo: '/queue' },
  queue: { items: [job], total: 1 },
  'queue/summary': { byStatus: { dead_letter: 1 }, byStage: { classify: { dead_letter: 1 } }, stages: ['classify'] },
  'queue/throughput': { days: [] },
  'lessons/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, activeLessons: 3, retiredLessons: 0, criticalLessons: 0, waitingApproval: 2, candidateClusters: 1, promotedClusters: 0, readyToPromote: 1, highCoherenceCandidates: 1, totalClusterReports: 4, topPriority: 'healthy' },
  lessons: [rule, { ...rule, id: 'l2' }, { ...rule, id: 'l3', approved_at: AT }],
  clusters: [{ id: 'g1', project_id: P, cluster_size: 4, severity_distribution: {}, first_seen_at: AT, last_seen_at: AT, status: 'candidate', name: 'Socket left open', summary: null, suggested_rule: 'Close the socket.', judge_coherence_score: 0.9 }],
  reports: { reports: [{ id: 'r9', project_id: P, project_name: 'Shop', source: 'code_audit', description: 'A handler does nothing', status: 'new', created_at: AT }], total: 1 },
  'reports/stats': { openSignals: 1 },
  'bug-trail/signals': { hours: [], collection: [], persistence: null },
  'content-quality': { items: [check], total: 1 },
  'content-quality/stats': { open: 1 },
  'content-quality/q1': check,
}
/** Every tool connected, and GitHub linked while the app still lacks access to the repo. */
const INTEGRATIONS = {
  setup: { has_any_project: true, projects: [{ project_id: P, project_name: 'Shop', project_slug: 'shop', created_at: AT, steps: [], required_total: 0, required_complete: 0, total: 0, complete: 0, done: true, report_count: 1, fix_count: 0, merged_fix_count: 0 }] },
  'integrations/platform': (role: string) => ({
    canManage: mayManage(role), organizationId: 'org1', sourceByField: { github_installation_token_ref: 'project', sentry_auth_token_ref: 'project', cursor_api_key_ref: 'project' },
    platform: {
      sentry: { sentry_org_slug: 'shop', sentry_project_slug: 'web', sentry_auth_token_ref: 'set', sentry_auto_import: false },
      github: { github_repo_url: 'https://github.com/o/web', github_default_branch: 'main', github_installation_token_ref: 'set' },
      cursor_cloud: { cursor_api_key_ref: 'set', cursor_default_model: 'm', cursor_auto_create_pr: true },
      claude_code_agent: { claude_api_key_ref: 'set' },
      langfuse: { langfuse_host: 'https://traces.shop.test', langfuse_public_key_ref: 'set', langfuse_secret_key_ref: 'set' },
      linear: { linear_workspace_name: 'Shop', linear_team_id: 'team1' },
    },
  }),
  'health/history': { history: [] },
  integrations: { integrations: ['jira', 'github', 'pagerduty'].map((type) => ({ id: type, integration_type: type, config: {}, is_active: true, last_synced_at: null })) },
  'integrations/stats': { ...EMPTY_INTEGRATION_STATS, hasAnyProject: true, projectId: P, projectName: 'Shop' },
  [`projects/${P}/preflight`]: { ready: false, repoUrl: 'https://github.com/o/web', baseBranch: 'main', checks: [{ key: 'github', ready: false, label: 'GitHub', hint: 'x', fixHref: '/integrations' }] },
  [`projects/${P}/github/share-candidates`]: { repo: 'o/web', candidate: { id: 'p9', name: 'Blog' } },
  [`projects/${P}/codebase/stats`]: CODEBASE_STATS,
  'integrations/claude-code-agent/setup': { workflowYaml: 'on: x', workflowPath: '.github/workflows/x.yml', githubSecrets: [], mushiSupabaseUrl: 'https://api.shop.test', serviceRoleHint: 'x' },
  [`projects/${P}/autofix`]: { enabled: true },
  [`projects/${P}/sentry/policy`]: { policy: { verdictComments: true, archiveNotActionable: false, assignee: null, webVitalsAsSignals: false, titlePatterns: [], minLevel: null, minEvents: 1, minUsers: 1, environments: [] }, filtered: [], filteredTotal: 0, days: 7 },
}

/** Grades that disagree, questions asked before, a group of two and one persona. */
const grade = { id: 'e1', report_id: 'r1', judge_model: 'm', judge_score: 0.4, accuracy_score: 0.4, severity_score: 0.4, component_score: 0.4, repro_score: 0.4, classification_agreed: false, judge_reasoning: 'It is a visual break.', prompt_version: 'v1', created_at: AT, judge_fallback_used: false, report_summary: 'Pay button does nothing', report_severity: 'high', report_status: 'classified', report_category: 'bug', grader_patch: { category: 'visual' }, reviewed: false }
const asked = { id: 'h1', prompt: 'How many bugs this week?', sql: 'select 1', summary: null, explanation: null, row_count: 1, error: null, latency_ms: 5, is_saved: false, mode: 'nl', created_at: AT }
const bug = { id: 'r1', title: null, summary: 'Pay button does nothing', severity: 'high', status: 'new', created_at: AT, state: 'open', came_back: false, part: 'Checkout', page: '/pay' }
const persona = { id: 'v1', name: 'Ann', preset: null, goal: null, locale: 'en-US', device: 'desktop', expertise: 'new', accessibility: [], patienceSteps: 30, costCapUsd: 1, notes: null, brief: 'You are Ann.', plays: { id: 'v1', name: 'Ann', brief: 'x', locale: 'en-US', device: 'desktop', needs: [], steps: 30 }, createdAt: AT, updatedAt: AT, runs: [] }
const LOOK_BACK = {
  'judge/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, totalEvaluations: 4, latestWeekScore: 0.8, latestWeekEvalCount: 4, weekOverWeekDriftPct: 0, disagreementCount: 1, disagreementRatePct: 25, recentWindowDays: 14, recentEvaluations: 4, recentDisagreements: 1, recentToReview: 1, ungradedReports: 1, classifiedReports: 5, topPriority: 'healthy', topPriorityLabel: null, topPriorityTo: null },
  'judge-scores': { weeks: [] },
  'judge/evaluations': { evaluations: [grade], total: 1 },
  'judge/prompts': { prompts: [] },
  'query/stats': { projectId: P, projectName: 'Shop', planId: 'hobby', planDisplayName: 'Free', savedCount: 0, recentCount: 1, teamSavedCount: 1, runs24h: 1, errors24h: 0, nlRuns24h: 1, rawRuns24h: 0, avgLatencyMs: 5, lastRunAt: AT, lastRunPrompt: null, lastRunError: null, schemaDegraded: false },
  'query/history': (role: string) => ({ history: role === 'viewer' ? [] : [asked] }),
  'query/team': { team: [{ ...asked, id: 'h2', prompt: 'Which page breaks most?', user_id: 'u2', author_email: null, author_name: 'Bo' }] },
  groups: (role: string) => ({ groups: ['g1', 'g2'].map((id) => ({ id, project_id: P, title: `Pay fails ${id}`, canonical_report_id: 'r1', members: 2, open: 2, fixing: 0, fixed: 0, dismissed: 0, guess: 0, came_back: 0, newest_at: AT, can_merge: role !== 'viewer', reports: [bug, { ...bug, id: 'r2' }] })) }),
  ontology: { tags: [{ tag: 'checkout', parent_tag: null, description: null, usage_count: 2 }] },
  'graph-backend/status': { backend: 'age_dual', ageAvailable: true, latestAudit: null, unsynced: { nodes: 0, edges: 0 } },
  [`projects/${P}/personas`]: (role: string) => ({
    personas: [persona], presets: [], limit: 10, canEdit: role !== 'viewer', budget: { monthlyUsd: 10, spentUsd: 0 },
    testAccounts: { mode: 'hook', hookUrl: 'https://shop.test/hook', hasSecret: true, canChange: mayManage(role), canUseMushi: false },
  }),
}

/** One test that runs, one Mushi Mushi wrote, a risk check that failed and a part you can change. */
const timed = { id: 't1', project_id: P, name: 'Sign in works', prompt: 'Sign in.', script: null, script_lang: 'ts', browser_provider: 'firecrawl_actions', schedule_cron: '0 * * * *', enabled: true, byok_provider: null, target_url: 'https://shop.test', created_at: AT, updated_at: AT }
const partOf = (key: string) => ({ key, label: `Part ${key}`, lane: 'build', state: 'ok', reason: 'Fine.', lastCheckedAt: AT, facts: {}, findingsCount: 0, links: [] })
const CHECKS = {
  [`projects/${P}/qa-coverage`]: { coverage: [{ story_id: 't1', project_id: P, name: 'Sign in works', enabled: true, browser_provider: 'firecrawl_actions', last_run_status: 'passed', runs_24h: 1, passed_24h: 1, failed_24h: 0, error_24h: 0, pass_rate_pct: 100, last_run_at: AT, last_failure_url: null, last_7d: null }] },
  [`projects/${P}/qa-stories/t1`]: timed,
  [`projects/${P}/qa-stories/t2`]: { ...timed, id: 't2' },
  [`projects/${P}/qa-stories/t1/runs`]: { runs: [] },
  [`inventory/${P}/stories/pending-review`]: { stories: [{ id: 't2', name: 'Pay works', source: 'pdca', origin_story_node_id: null, automation_mode: 'manual', approval_status: 'pending', generated_pr_url: null, created_at: AT }] },
  [`projects/${P}/recipe`]: {
    projectId: P, organizationId: null, generatedAt: AT, worst: 'ok', snapshotHash: null, elements: Object.fromEntries(['schema', 'design', 'routes', 'gates', 'ci', 'deploy', 'env', 'integrations'].map((key) => [key, partOf(key)])),
    manifest: { present: true, path: 'mushi.recipe.json', commitSha: null, capturedAt: AT, validationErrors: [] },
  },
  [`projects/${P}/recipe/elements/env`]: { element: partOf('env'), detail: {} },
  [`projects/${P}/radar`]: { projectId: P, checkedAt: AT, ciCheckedAt: null, vulnsCheckedAt: null, status: 'error', detectors: [{ ruleId: 'stuck', title: 'Stuck builds', prevents: 'A surprise', source: 'public_probe', state: 'error', reason: 'timed out', checkedAt: AT, from: null, findings: [] }] },
  [`projects/${P}/vulnerabilities`]: { available: true, groups: [] },
}

const device = { id: 'd1', project_id: P, device_fingerprint: 'abcdef123456', fingerprint_hash: null, reporter_tokens: ['rk1_a', 'rk1_b'], ip_addresses: [], report_count: 4, distinct_user_count: 2, flagged_as_suspicious: true, cross_account_flagged: false, flag_reason: 'Too many reports', trusted_at: null, updated_at: AT, created_at: AT }
const run = { id: 'pd1', project_id: P, target_url: 'https://shop.test/pay', goal: '', iterations_target: 3, current_iteration: 0, status: 'queued', primary_model: 'm', judge_model: 'm', persona: 'ux', target_score: 0.8, started_at: null, finished_at: null, final_score: null, created_at: AT, iterations: [] }
const DEVICES_AND_PROMISES = {
  'anti-gaming/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, hasIngest: true, trackedDevices: 2, flaggedDevices: 1, crossAccountDevices: 0, totalReports: 5, eventsLast24h: 0, velocityEvents24h: 0, multiAccountEvents24h: 0, manualFlags24h: 0, lastEventAt: null, topPriority: 'flagged', topPriorityLabel: null },
  'anti-gaming/devices': { devices: [device, { ...device, id: 'd2', device_fingerprint: 'fedcba654321', flagged_as_suspicious: false, flag_reason: null }] },
  'anti-gaming/events': { events: [] },
  'pdca/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, total: 1, queued: 1, running: 0, succeeded: 0, failed: 0, aborted: 0, avgFinalScore: null, avgFinalScorePct: null, typicalScore: null, totalIterations: 0, runsMeetingTarget: 0, lastRunAt: AT, daysSinceLastRun: 0, lastFailedUrl: null, lastFailedAt: null, topPriority: 'queued_waiting', topPriorityLabel: null, topPriorityTo: null },
  pdca: { data: [run], total: 1, page: 1, limit: 50 },
  'pdca/pd1': run,
  // As the server answers: the owner alone sets the targets and the reading time.
  [`projects/${P}/promise-health`]: (role: string) => ({ projectId: P, generatedAt: AT, freshDays: 7, promises: [], everyone: [], predicted: [], trends: null, canSetTargets: role === 'owner' }),
  [`projects/${P}/promise-owner`]: (role: string) => ({ attention: { gateOn: true, budgetMinutes: 60, debt: null, week: null, waiting: 0, record: null, canSet: role === 'owner' }, baseline: null, relabel: null }),
  [`projects/${P}/setting-marks`]: { projectId: P, marks: {} },
}

const R = '2000000f-0000-4000-8000-000000000000'
const notes = { id: R, project_id: P, version: '1.4.0', title: 'v1.4.0', body_md: '- Pay works', status: 'draft', published_at: null, fixed_report_ids: ['r1'], credited_reporter_ids: ['u1'], created_at: AT, updated_at: AT, credits: [], fixed_reports: [] }
const RELEASES = {
  'releases/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, draftCount: 1, publishedCount: 0, totalReleases: 1, totalFixesLinked: 1, totalContributors: 1, totalCredits: 1, creditsNotified: 0, creditsPending: 0, fulfilledTicketsShipped: 0, fixedReportsCount: 1, openFeedbackTickets: 0, lastPublishedAt: null, lastDraftAt: AT, topPriority: 'drafts_pending', topPriorityLabel: null, topPriorityTo: null },
  releases: [notes],
  [`releases/${R}`]: notes,
  'releases/auto-release': { blockingDraft: null },
  [`projects/${P}/store`]: { checkedAt: null, status: 'never_run', results: [], checklist: null, findings: [], note: '' },
  [`projects/${P}/store/reviews`]: (role: string) => ({ settings: { enabled: true, maxRating: 2, lastPulledAt: null, lastStatus: null, lastError: null }, sources: [{ store: 'app_store', appId: '1', connected: true }], recent: [], canManage: role === 'owner' || role === 'admin', canPull: role !== 'viewer' }),
  [`projects/${P}/videos`]: { videos: [{ id: 'v1', title: 'Shop in 20 seconds', app: 'Shop', format: 'tall', ref: 'shop/tall', take: 1, source: 'upload', width: 1080, height: 1920, durationMs: 20000, bytes: 1, createdAt: AT, url: 'https://files.test/v1' }] },
  [`projects/${P}/videos/voices/picks`]: { picks: [] },
  'tester-submissions': { items: [{ id: 'ts1', title: 'Pay button does nothing', description: null, status: 'pending', severity: 'high', points_awarded: 0, tester_handle: 'ana', app_name: 'Shop', reviewer_note: null, submitted_at: AT }], total: 1 },
}

const REWARDS = {
  'rewards/stats': { organizationId: 'org-1', organizationName: 'Shop team', projectId: P, projectName: 'Shop', projectRewardsEnabled: true, enabledRulesCount: 0, enabledTiersCount: 1, activeContributors30d: 1, pointsAwarded30d: 10, pendingPayoutLiabilityUsd: 0, activity24hTotal: 1, activity24hRejected: 0, rejectionRatePct24h: 0, webhooksConfigured: 1, webhooksFailing: 0, identityProvidersConfigured: 1, enabledQuestsCount: 1, openDisputesCount: 1, lastActivityAt: AT, topPriority: 'no_rules', topPriorityLabel: null, topPriorityTo: null },
  'rewards/overview': { active_contributors_30d: 1, points_awarded_30d: 10, tier_distribution: {}, pending_payout_liability_usd: 0 },
  'rewards/activity': { events: [], stats_24h: { total: 0, accepted: 0, rejected: 0, points_awarded: 0, rejection_rate_pct: 0, top_actions: [] } },
  'rewards/rules': [{ id: 'rule1', action: 'report.submitted', base_points: 17, max_per_day: 23, max_per_user_lifetime: null, multiplier_eligible: true, enabled: true, project_id: P, organization_id: 'org-1' }],
  'rewards/tiers': [{ id: 'tier1', slug: 'explorer', display_name: 'Pathfinder', display_order: 1, points_threshold: 137, perks: {}, host_credit_payload: null, monetary_reward_usd: null, enabled: true }],
  'rewards/leaderboard': { data: [{ end_user_id: 'eu1', total_points: 10, points_30d: 10, end_users: { external_user_id: 'ana', display_name: 'Ana', anti_fraud_flags: [], last_seen_at: AT }, reward_tiers: null }], meta: { range: '30d', total: 1, limit: 25, offset: 0 } },
  'rewards/quests': [{ id: 'q1', name: 'First look', description: null, steps: [{ action: 'screen_view', label: 'Open the shop' }], completion_points: 50, expires_after_days: null, enabled: true, repeatable: false, project_id: P, created_at: AT }],
  'rewards/webhooks': [{ id: 'w1', url: 'https://shop.test/hook', events: ['reward.tier_changed'], enabled: true, last_delivered_at: null, last_status: null }],
  'rewards/identity-providers': [{ id: 'i1', project_id: P, provider: 'google', jwks_url: 'https://keys.test/jwks', audience: null, issuer: null, enabled: true, created_at: AT }],
  'rewards/payouts': [],
  'rewards/disputes': [{ id: 'd1', end_user_id: 'eu1', payout_id: null, reason: 'Points missing', status: 'open', resolution_notes: null, opened_at: AT, resolved_at: null, end_users: null }],
  [`published-apps/${P}`]: { id: 'l1', project_id: P, slug: 'shop', name: 'Shop for testers', tagline: 'Buy it here', description: 'Look at the till', visibility: 'public', platforms: ['web'], sentry_dsn: null, published_at: AT, created_at: AT },
  [`published-apps/${P}/bounties`]: [{ action: 'bug_high', points_per_event: 777, enabled: true, daily_cap: 3, lifetime_cap_per_tester: null }],
  [`published-apps/${P}/stats`]: { submissions_30d: 0, accepted_30d: 0, active_testers: 0, points_spent_30d: 0, monthly_budget_usd: 0, monthly_budget_used_pct: 0 },
  [`published-apps/${P}/targeting`]: { country_codes: ['JP'], languages: ['ja'], expertise_tags: ['mobile'], reputation_min: 5, min_age: null },
  [`published-apps/${P}/marketplace-settings`]: { marketplace_monthly_budget_usd: 41, marketplace_max_testers: 12 },
}

const opsEvent = { id: 'e1', organization_id: P, project_id: P, category: 'alerts', severity: 'urgent', kind: 'site.down', title: 'The shop is down', body: null, facts: [], url: null, amount_minor: null, currency: null, thread_key: null, parent_id: null, occurred_at: AT, source: 'app', slack_channel: null, slack_ts: null, slack_error: null, acked_by: null, acked_at: null }
const opsApp = { id: P, name: 'Shop', slug: 'shop', icon_url: null }
const shot = { version: '1.4.0', viewport: 'desktop', created_at: AT, score: 7, penalty: null, cost_usd: null, pinned: false }
const OPS_AND_TIMELINE = {
  'ops/coverage': { apps: [opsApp], coverage: [], today: { payments: {}, releases: 0, openAlerts: 1, since: AT }, mutes: [], slack: { enabled: false } },
  'ops/events': (role: string) => ({ events: [opsEvent], apps: [opsApp], nextBefore: null, canAck: role !== 'viewer' }),
  [`projects/${P}/timeline`]: {
    rail: 'runs',
    points: [{ id: 'run:1', kind: 'run', at: AT, label: 'Check of 20 Dec', title: null, status: null, version: null, runs: [], cost_usd: null, judged: 0, cached: 0, score: 7, improved_screens: 0, reports_closed: 0, reports: [], baselines: 1 }],
    surfaces: [{ key: 'home', label: 'Home', path: '/', latest_score: 7, first_score: 7, frames: [{ baseline_id: 'b1', point_id: null, ...shot }], thumb_url: null }],
    month: { since: AT, releases: 0, reports_closed: 0, top_reports: [], screens_improved: 0, runs: 1, cost_usd: null, judged: 0, cached: 0, movers: [] },
    settings: { keep_releases: 24, auto_pin: false },
  },
  [`projects/${P}/timeline/surfaces/home`]: { surface: { key: 'home', label: 'Home', path: '/' }, frames: [{ id: 'b1', surface_key: 'home', path: '/', label: 'Home', release_id: null, run_id: null, url: null, ...shot }], scores: [], changes: [] },
}

const fixSha = 'b'.repeat(40)
const fixId = (n: number) => `7000000f-0000-4000-8000-00000000000${n}`
const attempt = (n: number, over: object = {}) => ({
  id: fixId(n), report_id: `r${n}`, project_id: P, agent: 'cursor_cloud', status: 'completed', started_at: AT, completed_at: AT, branch: `fix/${n}`, pr_number: n, pr_url: `https://github.com/o/web/pull/${n}`,
  pr_state: 'open', commit_sha: fixSha, check_run_conclusion: 'success', review_verdict: 'merge', review_head_sha: fixSha, report_title: `Bug ${n}`, report_fix_state: 'pr_open', is_latest_attempt: true, ...over,
})
const queueRow = (n: number, over: object = {}) => ({ id: `mq${n}`, fix_attempt_id: fixId(n), project_id: P, repo: 'o/web', pr_number: n, state: 'waiting', detail: 'CI is running', head_sha: fixSha, queued_at: AT, updated_at: AT, merged_at: null, conflict_agents: 0, ...over })
const quality = {
  verdict: 'needs_you', reasons: ['A person looks first.'], checks: [{ id: 'model', status: 'needs_person', label: 'Model', detail: 'x' }], notChecked: [], uiTouched: true, model: 'grok', agent: 'cursor', headSha: fixSha,
  approvedAt: null, approvedBy: null, evaluatedAt: AT,
}
const gate = { mode: 'warn', uiModels: ['claude-opus-*'], scoreDrop: 3, requireScreens: true, bannedPatterns: [] }
const madeBy = { agent: 'cursor', model: 'grok', lane: null }
const FIXES = {
  'fixes/queue': {
    projectId: P, needs_you: [{ report_id: 'r7', title: 'Pay button does nothing', severity: 'high', attempt: null, at: AT, bug_state: { state: 'needs_you', label: 'Needs you', line: 'The coding agent needs your decision: "Which currency?"', agent_verdict: 'needs_human', agent_reason: 'Which currency?', action: { kind: 'none', label: '' }, fix_offered: false } }],
    working: [], done: [], counts: { needs_you: 1, working: 0, done: 0 }, stops: [{ cause: 'failure_streak', count: 1, since: AT }], held: [],
  },
  // As the server answers: owners and admins manage the safety switches.
  [`projects/${P}/safety`]: (role: string) => ({
    projectId: P, stops: [{ id: 's1', scope: 'project', cause: 'failure_streak', message: 'x', tripped_at: AT, reset_at: null, reset_reason: null }],
    switches: { platform: { dispatch: false, fix: false, merge: false, llm: false }, project: { dispatch: false, fix: false, merge: false, llm: false } }, canManage: ['owner', 'admin'].includes(role),
  }),
  fixes: { total: 4, fixes: [
    // The CI page names the fix behind a pull request by this one.
    attempt(4, { id: 'f1', report_id: 'r1', pr_url: `https://github.com/${ciAt('j6').repo}/pull/${ciAt('j6').prNumber}`, pr_number: ciAt('j6').prNumber, review_verdict: null }),
    attempt(1),
    attempt(2, { status: 'failed', pr_url: null, pr_number: null, pr_state: null, check_run_conclusion: null, review_verdict: null, report_fix_state: 'failed', retryable: true, error: 'Cursor API error 500: upstream' }),
    attempt(3, { pr_state: 'closed', report_fix_state: 'none', check_run_conclusion: null, review_verdict: null }),
  ] },
  'fixes/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, hasGithub: true, codebaseIndexEnabled: true, indexedFiles: 9, totalAttempts: 3, failed: 1, inProgress: 0, completed: 2, prsOpen: 1, prsCiPassing: 1, specWarnings: 0, inflightDispatches: 0, topFailureCategory: null, topFailureCount: 0, successRatePct: 50, topPriority: 'failed', topPriorityLabel: null, topPriorityTo: null },
  'fixes/summary': { total: 3, completed: 2, failed: 1, inProgress: 0, prsOpen: 1, prsMerged: 0, days: [] },
  'fixes/dispatches': { dispatches: [] },
  [`fixes/${fixId(1)}/timeline`]: { events: [], base_branch: 'main' },
  [`fixes/${fixId(3)}/timeline`]: { events: [], base_branch: 'main' },
  [`fixes/${fixId(1)}/verification`]: { headSha: fixSha, passed: false, secondJudge: null, gates: [{ id: 'ci', status: 'pass', label: 'CI is green', detail: '' }], autoMerge: { state: 'skipped', detail: 'Off.' }, regressions: [] },
  [`fixes/${fixId(1)}/quality`]: { madeBy, quality, policy: gate, installed: true, merged: false, mergedVia: null, revert: null, canRevert: false },
  [`fixes/${fixId(3)}/quality`]: { madeBy, quality: { ...quality, verdict: 'ship' }, policy: gate, installed: true, merged: true, mergedVia: null, revert: null, canRevert: true },
  'merge-queue': {
    rows: [queueRow(4)],
    trains: [{ id: 't1', project_id: P, repo: 'o/web', pr_number: 8, state: 'merged', members: [5, 6], attempt: 1, detail: null, created_at: AT, merged_at: AT, merge_sha: fixSha }],
    release: [{ projectId: P, mode: 'train', intervalMinutes: 180, maxMembers: 5, autoDecide: true, autoDecideChange: null, mergeWithoutCi: false, readyLocalDrafts: true, ownerMergesOnly: false }],
  },
  [`projects/${P}/quality-policy`]: {
    projectId: P, installed: true, policy: gate, rollbackWorkflow: null, freezes: [{ id: 'fz1', repo: 'o/web', mergeSha: fixSha, revertPrUrl: null, createdAt: AT, message: 'o/web waits after a rollback.' }], models: [],
    screens: { serveCommand: 'npm run dev -- --port {port}', signInGrant: null, grantMaxDays: 30, testAccounts: true },
  },
  [`projects/${P}/guards`]: { projectId: P, coverage: { shipped: 2, guarded: 1, byAssertion: 1, exitCodeOnly: 0, unguarded: 1, lax: 0, retired: 0 }, removed: [], lax: [], days: 90, policy: 'require' },
}

const stuck = (id: string, stage: string, label: string, actions: string[], items: object[]) => ({ id, stage, tone: 'stuck', label, count: items.length, oldestAt: AT, actions, settings: null, items })
const stuckFix = (n: number) => ({ id: fixId(n), projectId: P, reportId: `r${n}`, title: `Bug ${n}`, repo: 'o/web', prNumber: n, prUrl: `https://github.com/o/web/pull/${n}`, queueId: null, since: AT, lastError: null, lastEventAt: null, lastEventLabel: null, failingChecks: [], review: null, queueDetail: null })
const stage = (id: string, label: string, groups: Array<{ count: number }> = []) => ({ id, label, count: groups.reduce((n, g) => n + g.count, 0), stuck: groups.reduce((n, g) => n + g.count, 0), oldestAt: AT, groups })
const cleanupItem = { headSha: fixSha, branch: 'fix/9', reason: 'Its pull request closed.', prNumber: 9, updatedAt: AT }
const PULL_REQUESTS_AND_PROGRESS = {
  'repo/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, hasRepo: false, repoUrl: null, defaultBranch: null, hasGithubApp: false, indexingEnabled: false, lastIndexedAt: null, indexedFiles: 0, totalBranches: 0, prOpen: 0, ciPassing: 0, ciFailed: 0, merged: 0, failedToOpen: 0, topPriority: 'no_repo', topPriorityLabel: 'x', topPriorityTo: '/integrations/config' },
  'repo/overview': { repo: { repo_url: 'https://github.com/o/web', default_branch: 'main', github_app_installation_id: '1', last_indexed_at: null, indexing_enabled: true }, counts: { open: 0, ci_passing: 0, ci_failed: 0, merged: 0, failed_to_open: 0, total: 0 }, branches: [] },
  'repo/activity': { events: [] },
  // As the server answers: a viewer only reads, an owner or admin decides.
  [`projects/${P}/repo-cleanup`]: (role: string) => ({
    projectId: P, staleDays: 30, repoNames: ['o/web'], actions: [], migrationPending: false, canDecide: ['owner', 'admin'].includes(role), canRequest: role !== 'viewer', limits: { maxItems: 20, perHour: 5, approvalMinutes: 30 }, raceNote: '',
    restorable: [{ id: 'd1', action_id: 'a0', repo: 'o/web', branch: 'fix/old', deleted_sha: fixSha, created_at: AT }],
    repos: [{
      repo: 'o/web', error: null, defaultBranch: 'main', deleteBranchOnMerge: false, canChangeSetting: true, settingPending: false, kept: [], keptCount: 0, gone: 0, truncated: false,
      branches: [{ ...cleanupItem, key: 'branch:fix/9', prState: 'closed', closedAt: AT, shippedIn: null }], prs: [{ ...cleanupItem, key: 'pr:9', fixAttemptId: 'f9', reportId: null, why: ['stale'], draft: false, ci: null }],
    }],
  }),
  pipeline: {
    generatedAt: AT, projects: [{ id: P, name: 'Shop', lastDeploy: null }], dispatchers: [], trains: [], intake: null, ciReadable: true,
    stages: [
      stage('reported', 'Reported'), stage('triaged', 'Triaged'), stage('pr', 'Fix PR'), stage('review', 'Reviewed', [stuck('hold', 'review', '1 PR: the review says do not merge', ['re_review', 'close'], [stuckFix(6)])]),
      stage('ci', 'CI', [stuck('ci_red', 'ci', '2 PRs: CI is red', ['ci_repair', 'rerun_ci'], [stuckFix(7), stuckFix(8)])]), stage('train', 'Release train'), stage('merged', 'Merged'), stage('deployed', 'Deployed'),
    ],
  },
}

/** An app with these set-up steps done, one gap and GitHub still to connect. */
export function setupAnswers(done: string[]): Record<string, unknown> {
  const steps = ['project_created', 'api_key_generated', 'sdk_installed', 'first_report_received', 'github_connected'].map((id) => ({
    id, label: id, description: 'x', complete: done.includes(id), required: id !== 'github_connected', cta_to: `/${id}`, cta_label: id === 'github_connected' ? 'Connect GitHub' : 'Go',
  }))
  const count = steps.filter((s) => s.required && s.complete).length
  const setup = { has_any_project: true, projects: [{ project_id: P, project_name: 'Shop', project_slug: 'shop', created_at: AT, steps, required_total: 4, required_complete: count, total: 5, complete: count, done: false, report_count: 0, fix_count: 0, merged_fix_count: 0 }] }
  const stats = {
    hasAnyProject: true, projectId: P, projectName: 'Shop', requiredComplete: count, requiredTotal: 4, stepsComplete: count, stepsTotal: 5, optionalComplete: 0, optionalTotal: 1, setupDone: false, nextStepId: null, nextStepLabel: null, sdkInstalled: false,
    sdkHostMismatch: false, adminEndpointHost: null, sdkEndpointHost: null, hasApiKey: count > 1, reportCount: 0, fixCount: 0, mergedFixCount: 0, nextStepTo: null, funnelCounts: null,
  }
  return {
    setup,
    [`projects/${P}/sdk-live`]: { state: 'not_seen' },
    activation: { setup, stats, preflight: null, phase: 'ingest', top_priority: { label: 'x', to: '/onboarding', tone: 'plan' } },
    'setup-gaps': { projects: [{ projectId: P, name: 'Shop', checkedAt: AT, gaps: [{ id: 'g1', projectId: P, audience: 'app_owner', status: 'gap', title: 'GitHub access', summary: 'x', fixHref: '/integrations' }] }] },
  }
}

const section = <T,>(data: T) => ({ status: 'ok', data, connect: null, error: null })
const notConnected = (label: string, to: string) => ({ status: 'not_connected', data: null, connect: { label, to }, error: null })
/** Home of an app that watches no site and has no repository yet. */
export const homeAnswer = {
  [`projects/${P}/home`]: {
    generatedAt: AT, projectId: P, partial: [], fixFirst: section([]), needsYou: section([]), activity: section([]), ownerGates: null,
    app: section({ name: 'Shop', slug: 'shop', iconUrl: null, liveUrl: null, platforms: [], version: null, sdkOrigin: null, repoUrl: null, thumbnail: null, thumbnailState: { available: true, canRefresh: false, reason: null, lastError: null, lastAttemptAt: null } }),
    health: section([
      { id: 'site', label: 'Site up', status: 'not_connected', light: 'off', headline: 'Not watched', detail: 'x', at: null, href: '/inventory', connect: { label: 'Turn on the live-site watch', to: '/inventory' }, liveSite: 'suggest' },
      { id: 'ci', label: 'CI on main', status: 'not_connected', light: 'off', headline: 'No repo', detail: 'x', at: null, href: '/ci', connect: { label: 'Connect GitHub', to: '/connect' } },
    ]),
    release: notConnected('Connect GitHub', '/connect'), sitemap: notConnected('Install the SDK', '/connect'), week: section([]),
    access: section({ projectId: P, createdAt: AT, repo: null, members: { total: 1, people: [] }, sdk: { package: null, version: null, latest: null, status: 'unknown' }, keys: [], keysTotal: 0, keysReadable: true }),
  },
}

const ORG = `orgs/${P}`
const action = (id: string, status: string) => ({ id, connector_instance_id: 'c1', action: 'set_rollout', payload: {}, payload_sha256: 'f'.repeat(64), reason: null, status, requested_by: 'user:x', requested_at: AT, expires_at: null, error: null })
/** A team with one app, one group, one payment problem and one connected source. */
export const teamAnswers: Record<string, unknown> = {
  '/v1/org': (role: string) => ({ organizations: [{ id: P, name: 'Shop team', slug: 'shop', role }] }),
  'workspace/projects': { projects: [{ id: P, name: 'Shop', organizationId: P }] },
  [`${ORG}/project-groups`]: { groups: [{ id: 'g1', name: 'Work', slug: 'work', color: 'brand', sort: 0, project_ids: [P] }] },
  [`${ORG}/monetization`]: {
    hubs: [{
      rcProjectId: 'rc', dashboardUrl: 'https://example.com', observedAt: AT, connector: { id: 'c1', status: 'connected', canAct: true }, read: { state: 'read' }, catalog: { state: 'read', source: 'x', reason: null }, metrics: { state: 'read', currency: 'USD', items: [] }, unattributed: [],
      apps: [{
        projectId: P, name: 'Shop', rcApps: [], entitlements: [], offerings: [], rules: [{ ruleId: 'monetization_catalog_drift', state: 'finding', reason: 'x' }],
        findings: [{ ruleId: 'monetization_catalog_drift', severity: 'warn', target: 'x', projectIds: [P], message: 'x', fix: 'x', action: { action: 'set_rollout', payload: {} } }],
      }],
    }],
    outsideHub: [], planned: [],
  },
  [`${ORG}/connectors`]: {
    instances: [{ id: 'c1', kind: 'google_play', display_name: 'Play', status: 'connected', status_reason: null, granted_scopes: [], enabled_capabilities: ['act'], last_probe_at: AT, bindings: [] }],
    available: [{ kind: 'google_play', title: 'Google Play', credentialNote: 'x', legacyBacked: false, capabilities: [], actions: ['set_rollout'] }],
  },
  [`${ORG}/connector-actions`]: { actions: [action('a1', 'pending_approval'), action('a2', 'approved')] },
  [`${ORG}/digest`]: { settings: { enabled: true, email: true, webPush: false, slackProjectId: null, discordProjectId: null, gtmWeekday: null, sendHourUtc: 9, lastSentAt: null, lastStatus: null }, preview: { title: 'x', lines: [], text: 'x', hasContent: false } },
}

/** You and one more person, who is not an owner, and an invitation. */
export const membersAnswers: Record<string, unknown> = {
  [`/v1/org/${P}/members`]: (role: string) => ({
    organization: { id: P, slug: 'shop', name: 'Shop team', plan_id: 'pro' }, currentUserRole: role,
    members: [['u1', 'sam@shop.test', 'owner'], ['u2', 'ana@shop.test', 'member']].map(([user_id, email, as]) => ({ user_id, email, role: as, last_active_at: AT, created_at: AT, joined_via: null })),
    invitations: [],
  }),
  [`/v1/org/${P}/members/stats`]: (role: string) => ({
    memberCount: 2, pendingInvites: 0, seatLimit: 5, seatsUsed: 2, seatsRemaining: 3, inactiveCount: 0, activeLast7d: 2, expiringSoonInvites: 0, atSeatCap: false, planId: 'pro', planDisplayName: 'Studio', teamsEnabled: true, currentUserRole: role, canManage: mayManage(role), organizationName: 'Shop team',
  }),
}
/** One open bug, or an app that never sent one. */
export const bugsAnswers = (bugs: 0 | 1): Record<string, unknown> => ({
  ...setupAnswers([]),
  reports: {
    reports: bugs ? [{
      id: 'r1', project_id: P, project_name: 'Shop', source: 'widget', description: 'The total is wrong', title: 'Total wrong after a save', summary: 'Total wrong after a save', category: 'bug', user_category: 'bug', severity: 'high', status: 'classified', confidence: 0.9, created_at: AT,
      bug_state: { state: 'diagnosed', label: 'Diagnosed', line: 'A fix can start.', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true },
    }] : [], total: bugs, facets: null,
  },
  'reports/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, setupDone: bugs > 0, hasIngest: bugs > 0, totalAllTime: bugs, total14d: bugs, critical14d: 0, criticalUntriaged14d: 0, high14d: bugs, newUntriaged: bugs, openBacklog: bugs, dismissed14d: 0, openSignals: 0, lastReportAt: null, topPriority: 'clear', topPriorityLabel: null, topPriorityTo: null },
})
/** Somebody's machine with one lane, a run and two queued bugs; or no machine yet. */
export const workersAnswers = (machine: boolean): Record<string, unknown> => ({
  'work/lanes': (role: string) => ({
    generatedAt: AT, projects: [{ id: P, name: 'Shop' }], idleKeys: [], flags: [],
    hosts: machine ? [{ id: 'h1', hostname: 'desk', platform: 'linux', version: '1.0.0', online: true, lastHeartbeatAt: AT, status: { state: 'working', agents: 1 }, guards: { max_agents: 2, min_free_mem_gb: 4, gh_floor: 800 }, revoked: false, mine: false }] : [],
    lanes: machine ? [{
      id: 'l1', hostId: 'h1', projectId: P, projectName: 'Shop', name: 'shop-lane', canChange: mayManage(role),
      config: { paused: false, concurrency: 2, model: 'some-model', mode: 'fix', stop_at: null, drain: false, prune_own: false }, status: { state: 'working', runs: 1 }, lastSeenAt: AT,
      active: [{ claimId: 'c1', reportId: 'r9', title: 'Being fixed', since: AT, leaseUntil: '2099-01-01T00:00:00Z', fromQueue: true }],
      queue: ['First in line', 'Second in line'].map((title, i) => ({ reportId: `r${i}`, title, severity: 'high', status: 'classified', source: 'console', position: i })),
      recent: [], counts7d: { runs: 1, prs: 0, noChange: 0, timeouts: 0, errors: 0, infra: 0 },
    }] : [],
  }),
})
/** A code map with something stored in every part of it, or an app whose code was never indexed. */
export const exploreAnswers = (indexed: boolean): Record<string, unknown> => ({
  'explore/stats': {
    hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, codebaseIndexEnabled: indexed, indexingEnabled: indexed, repoUrl: 'https://github.com/o/web', hasWebhookSecret: true,
    indexedFiles: indexed ? 2 : 0, codeFilesIndexed: indexed ? 2 : 0, symbolCount: 0, withEmbeddings: indexed ? 2 : 0, layers: { ui: indexed ? 1 : 0, lib: indexed ? 1 : 0, backend: 0, test: 0, config: 0, other: 0 },
    topLanguages: ['ts'], lastIndexedAt: indexed ? AT : null, lastIndexAttemptAt: AT, lastIndexError: indexed ? 'rate limited' : null, indexNote: null,
    topPriority: indexed ? 'ready' : 'not_enabled', topPriorityLabel: indexed ? null : 'Code search is off — turn on codebase indexing in Settings.', topPriorityTo: null,
  },
  ...Object.fromEntries(Object.entries({
    explore: indexed
      ? { nodes: [], edges: [], file_graph: { paths: ['src/cart.ts', 'src/total.ts'], lines: [40, 20], edges: [0, 1], layer: ['ui', 'lib'] }, layers: { ui: 1, lib: 1 }, total_files: 2 }
      : { nodes: [], edges: [], layers: {}, total_files: 0 },
    heat: { paths: indexed ? ['src/cart.ts', 'src/total.ts'] : [], lines: indexed ? [40, 20] : [], reports: indexed ? [0, 1] : [], fixes: indexed ? [0, 0] : [], findings: indexed ? [0, 0] : [], report_list: indexed ? [{ id: 'r9', summary: 'The total is wrong', severity: 'high', status: 'new', paths: [1] }] : [], unplaced_reports: 0, source: 'file_graph', window_days: 90, considered: { reports: 1, fixes: 0, findings: 0 } },
    'chat/threads': { threads: indexed ? [{ id: 't1', title: 'Where is the total?', preview: null, created_at: AT, updated_at: AT }] : [] },
    tour: { stops: indexed ? [{ order: 1, title: 'The cart', rationale: 'Start here', node_ids: [], file_paths: ['src/cart.ts'], layer: 'ui' }] : [], cached: true, updated_at: AT },
    domains: { domains: indexed ? [{ id: 'd1', name: 'Paying', description: 'From cart to receipt', flows: [] }] : [], source: 'llm', cached: true, updated_at: AT },
    summary: { summary: 'Adds up the cart.', model: 'm', cached: true, updated_at: AT, outdated: true },
    'wiki/sources': { sources: indexed ? [{ id: 'w1', kind: 'repo_subpath', root_path: 'guides/', label: null, status: 'ready', error: null, updated_at: AT, config: null }] : [] },
    'knowledge/graph': { graphs: indexed ? [{ graph: { nodes: [{ id: 'k1', type: 'concept', name: 'Refund', summary: 'Money back' }] } }] : [] },
    settings: { scope_paths: ['apps/shop'], exclude_globs: null, output_language: 'en' },
  }).map(([path, value]) => [`projects/${P}/codebase/${path}`, value])),
})
/** An app whose site was never scanned, with a recording window open. */
export const journeyAnswers: Record<string, unknown> = {
  [`projects/${P}/journeys`]: {
    projectId: P, days: 30, liveUrl: 'https://shop.test', scan: null, mapScan: null, visits: 0, recording: { until: '2099-01-01T00:00:00Z', sampleRate: 0.1 },
    map: { nodes: [], edges: [], flows: [], findings: [], score: 100, stats: { sessions: 0, pageViews: 0, pages: 0, avgPagesPerSession: null, bounceRate: null, sampled: false } },
  },
}
/** Files sent with `mushi index`, no connected repo: every tab answers. */
export const uploadedAnswers: Record<string, unknown> = {
  ...exploreAnswers(true),
  'explore/stats': { ...(exploreAnswers(true)['explore/stats'] as object), codebaseIndexEnabled: false, codeIndexUse: 'upload', indexingEnabled: null, repoUrl: null, lastIndexError: null, topPriority: 'ready', topPriorityLabel: '2 files sent with mushi index.', topPriorityTo: '/explore?tab=ask' },
}
/** Files stored earlier, and the indexing of the app's repo switched off. */
export const switchedOffAnswers: Record<string, unknown> = {
  ...exploreAnswers(true),
  'explore/stats': { ...(exploreAnswers(true)['explore/stats'] as object), codebaseIndexEnabled: false, codeIndexUse: 'off', indexingEnabled: false, lastIndexError: null, topPriority: 'partial', topPriorityLabel: 'Code indexing is off.', topPriorityTo: '/explore?tab=layers' },
}
/** Mushi Mushi's own health: this many AI calls, one job overdue and two reports stuck. */
export const healthAnswers = (calls: number): Record<string, unknown> => ({
  'health/stats': (role: string) => ({
    hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, window: '24h', totalCalls: calls, errorRatePct: 0, fallbackRatePct: 0, avgLatencyMs: 1, p95LatencyMs: 1, canRunJobs: mayManage(role),
    cronJobCount: 3, cronHealthyCount: 2, cronErrorCount: 0, cronStaleCount: 1, cronWarnCount: 0, redCount: 0, amberCount: 0, lastLlmCallAt: AT, topPriority: 'cron_stale', topPriorityLabel: null, topPriorityTo: null,
  }),
  'health/llm': { window: '24h', totalCalls: calls, fallbacks: 0, fallbackRate: 0, errors: 0, errorRate: 0, avgLatencyMs: 1, byModel: {}, byFunction: {}, recent: [] },
  'health/cron': { byJob: { 'judge-batch': { lastRun: AT, lastStatus: 'success', successRate: 1, avgDurationMs: 1, runs: 1, staleness: 'stale' }, 'intelligence-report': { lastRun: AT, lastStatus: 'success', successRate: 1, avgDurationMs: 1, runs: 1, staleness: 'ok' } }, jobs: null },
  'queue/stats': { hasAnyProject: true, strandedReports: 2, retryableFailed: 0, stalePending: 0, recoverable: 2 },
})
const changed = { id: 'd1', project_id: P, snapshot_id: 'sn1', finding_type: 'dropped_column', severity: 'critical', surface: 'db', path: 'orders', message: 'orders.total is gone', expected: null, actual: null, status: 'open', dismissed_at: null, created_at: AT }
export const driftAnswers = (scans: number): Record<string, unknown> => ({
  'drift/stats': {
    hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, openFindings: scans ? 1 : 0, criticalOpen: 0, warnOpen: scans ? 1 : 0, infoOpen: 0, dismissedFindings: 0, snapshotCount: scans, lastSnapshotAt: scans ? AT : null, lastSnapshotEdges: 1, edgeCountDelta: 0, surfacesWithFindings: 1,
    lastFindingAt: AT, topPriority: scans ? 'open_findings' : 'never_scanned', topPriorityLabel: null, topPriorityTo: null,
  },
  drift: { data: scans ? [changed] : [], total: scans ? 1 : 0 },
})
const spike = { id: 'a1', project_id: P, metric_name: 'error_rate', detected_at: AT, method: 'zscore', score: 5, threshold: 3, value: 9, baseline_mean: 1, baseline_std: 1, status: 'open', confirmed: false, release_id: null, auto_report_id: null, created_at: AT }
export const spikeAnswers: Record<string, unknown> = {
  'anomalies/stats': {
    hasAnyProject: true, projectId: P, projectName: 'Shop', projectCount: 1, openAnomalies: 1, confirmedAnomalies: 0, dismissedAnomalies: 0, autoReported: 0, releaseRegressionOpen: 0, highScoreOpen: 0, metricPointCount: 9, distinctMetrics: 1, lastDetectionAt: AT, lastMetricAt: AT,
    topPriority: 'open_anomalies', topPriorityLabel: null, topPriorityTo: null,
  },
  anomalies: { data: [spike], total: 1 },
  'metric-series': { data: [{ ts: AT, value: 9, metric_name: 'error_rate', dimension: null }] },
}
const allOff = { dispatch: false, fix: false, merge: false, llm: false, reason: null, updatedAt: null }
export const safetyAnswers: Record<string, unknown> = {
  [`projects/${P}/safety`]: (role: string) => ({
    projectId: P, stops: [], switches: { platform: allOff, project: allOff }, widget: { platform: { paused: false, versions: null, reason: null, updatedAt: null }, project: { paused: false, versions: null, reason: null, updatedAt: null } },
    ring: { value: 1, flags: [] }, thresholds: {}, bounds: {}, events: [], daily: [], drift: null, changeFailure: null, loadFreeze: false, canManage: mayManage(role), canManagePlatform: false,
  }),
}
/** An app with a bucket of its own whose last check failed. */
export const storageAnswers: Record<string, unknown> = {
  storage: { settings: [{ project_id: P, provider: 's3', bucket: 'shop-files', region: 'us-east-1', endpoint: null, path_prefix: 'mushi/', signed_url_ttl_secs: 3600, use_signed_urls: true, access_key_vault_ref: 'a', secret_key_vault_ref: 'b', service_account_vault_ref: null, kms_key_id: null, encryption_required: false, health_status: 'failing', last_health_check_at: new Date().toISOString(), last_health_error: 'x', last_health_debug: null }] },
  'storage/usage': { usage: [{ project_id: P, object_count: 3, last_write_at: AT }] },
  'storage/stats': {
    projectId: P, projectName: 'Shop', planId: 'pro', planDisplayName: 'Studio', projectCount: 1, configuredCount: 1, unconfiguredCount: 0, healthyCount: 0, degradedCount: 0, failingCount: 1, unknownCount: 0, neverProbedCount: 0, totalObjects: 3, activeProjectObjects: 3,
    activeProjectLastWrite: AT, activeProjectHealthStatus: 'failing', activeProjectProvider: 's3', activeProjectConfigured: true, lastHealthCheckAt: new Date().toISOString(), latestFailureError: 'x',
  },
}

export const MORE_ANSWERS: Record<string, unknown> = { ...PULL_REQUESTS_AND_PROGRESS, ...FIXES, ...OPS_AND_TIMELINE, ...REWARDS, ...RELEASES, ...DEVICES_AND_PROMISES, ...CHECKS, ...LOOK_BACK, ...SECURITY, ...SCREENS, ...UX_RUNS, ...RESEARCH, ...VOICE, ...INSIGHTS, ...SKILLS, ...SSO, ...COMPLIANCE, ...SETTINGS, ...INVENTORY, ...UPDATES, ...CI, ...MCP, ...INTEGRATIONS, ...PROJECTS, ...WAITING_WORK }
