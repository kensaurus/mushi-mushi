/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/viewerButtons.test.tsx
 * PURPOSE: Each page here once offered a viewer buttons the server refuses. One walk per role: a viewer
 *          finds nothing that writes, a member finds what the server lets a member do, an owner finds
 *          everything. A page that gains a button without asking for the role fails here. Add a page
 *          with a line in PAGES and its made-up answer.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
type Role = 'owner' | 'admin' | 'member' | 'viewer'
const state = vi.hoisted(() => ({ role: 'owner' as string, answers: {} as Record<string, unknown>, reload: () => {} }))
const answer = (path: string | null) => {
  const found = path ? (state.answers[path.replace('/v1/admin/', '').split('?')[0]!] ?? null) : null
  return typeof found === 'function' ? found(state.role) : found
}

vi.mock('../lib/useEntitlements', () => ({
  isByokLocked: () => false,
  useServerUpdateWords: () => 'Ask whoever runs this server to update it.',
  useEntitlements: () => ({ projectRole: state.role, canEditProject: state.role !== 'viewer', loading: false, error: null, has: () => true }),
}))
vi.mock('../components/ProjectSwitcher', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useActiveProjectId: () => '1000000f-0000-4000-8000-000000000000' }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: answer(path), loading: false, error: null, errorCode: null, reload: state.reload, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/supabase', async (orig) => {
  const read = async (path: string) => ({ ok: true, data: answer(path) ?? {} })
  return { ...(await orig<Record<string, unknown>>()), apiFetch: read, apiFetchMutate: read }
})
// It listens for changes on a live connection of its own.
vi.mock('../lib/useDispatchPreflight', () => ({
  useDispatchPreflight: (id: string | null) => ({ loading: false, error: null, checks: [], failing: [], ready: false, repoUrl: null, reload: () => {}, ...(answer(`projects/${id}/preflight`) as object) }),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }), useRealtime: () => undefined }))
vi.mock('../lib/useStagedRealtime', () => ({ useStagedRealtime: () => ({ stagedCount: 0, apply: () => {}, discard: () => {}, channelState: 'idle' }) }))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, true] }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, strip, children }: { title: string; strip?: ReactNode; children?: ReactNode }) => createElement('div', null, title, strip, children) }))
vi.mock('../components/security/VerifyItsYouDialog', () => ({ useVerifyItsYou: () => ({ ask: async () => 'verified', dialog: null }) }))

import { SignalsList } from '../components/reports/SignalsList'
import { ApprovalsPage } from './ApprovalsPage'
import { CiPage } from './CiPage'
import { CompliancePage } from './CompliancePage'
import { CreditsPage } from './CreditsPage'
import { DesignPage } from './DesignPage'
import { FirstUserTestPage } from './FirstUserTestPage'
import { FixesHeldPage } from './FixesHeldPage'
import { FixesHubPage } from './FixesHubPage'
import { FixesPage } from './FixesPage'
import { FixesQueuePage } from './FixesQueuePage'
import { IntegrationsPage } from './IntegrationsPage'
import { IntelligencePage } from './IntelligencePage'
import { InventoryPage } from './InventoryPage'
import { GraphPage } from './GraphPage'
import { AntiGamingPage } from './AntiGamingPage'
import { IteratePage } from './IteratePage'
import { JudgePage } from './JudgePage'
import { PromisesPage } from './PromisesPage'
import { ReleasesPage } from './ReleasesPage'
import { RepoPage } from './RepoPage'
import { TesterSubmissionsReviewPage } from './TesterSubmissionsReviewPage'
import { RewardsPage } from './RewardsPage'
import { AppsPage } from './AppsPage'
// The hub loads its views when they are opened; loaded here, they are there at once.
import './PortfolioPage'
import { OrganizationSettingsPage } from './OrganizationSettingsPage'
import './StoragePage'
import './DriftPage'
import './AnomaliesPage'
import './SafetyStopsPage'
import { HealthPage } from './HealthPage'
import { JourneysPage } from './JourneysPage'
import { ReportsPage } from './ReportsPage'
import { OverviewPage } from './OverviewPage'
import { TeamPage } from './TeamPage'
import { DashboardPage } from './DashboardPage'
import { OnboardingPage } from './OnboardingPage'
import { OpsPage } from './OpsPage'
import { TimelinePage } from './TimelinePage'
import { PersonasPage } from './PersonasPage'
import { PipelinePage } from './PipelinePage'
import { QaCoveragePage } from './QaCoveragePage'
import { QueryPage } from './QueryPage'
import { RecipePage } from './RecipePage'
import { McpPage } from './McpPage'
import { NotificationsPage } from './NotificationsPage'
import { ConnectPage } from './ConnectPage'
import { ContentQualityPage } from './ContentQualityPage'
import { DLQPage } from './DLQPage'
import { ExplorePage } from './ExplorePage'
import { LessonsPage } from './LessonsPage'
import { SignalsPage } from './SignalsPage'
import { ProjectsPage } from './ProjectsPage'
import { ResearchPage } from './ResearchPage'
import { ScreensPage } from './ScreensPage'
import { SecurityPage } from './SecurityPage'
import { SettingsPage } from './SettingsPage'
import { SkillPipelinesPage } from './SkillPipelinesPage'
import { SsoPage } from './SsoPage'
import { UxRunsPage } from './UxRunsPage'
import { VoicePage } from './VoicePage'
import { bugsAnswers, driftAnswers, exploreAnswers, healthAnswers, homeAnswer, journeyAnswers, membersAnswers, MORE_ANSWERS, safetyAnswers, setupAnswers, spikeAnswers, storageAnswers, switchedOffAnswers, teamAnswers, uploadedAnswers, workersAnswers } from './__fixtures__/viewerAnswers'
import { FullStackAuditPage } from './FullStackAuditPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= () => {}
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

const AT = '2026-12-20T09:00:00Z'
const SHA = 'a'.repeat(40)
const held = (n: number, over: object = {}) => ({
  attemptId: `6000000e-0000-4000-8000-00000000000${n}`, reportId: `4000000e-0000-4000-8000-00000000000${n}`, reportTitle: `Fix ${n}`, prNumber: n,
  prUrl: 'https://github.com/o/web/pull/1', diffUrl: null, batchPrNumber: 9, batchPrUrl: null, shippedAt: AT, verdict: 'hold', reviewSummary: null, high: false,
  areas: [], highFiles: [], person: null, decidedAt: null, note: null, cameBack: false, pending: false, ...over,
})
const check = { id: 'c1', headSha: SHA, stale: false, status: 'done', outcome: 'hold', reasons: ['x'], checks: [{ id: 'destructive', status: 'fail', label: 'x', detail: 'x', hits: [] }], postError: null, override: null, checkedAt: AT, hasScreens: true }
const pull = (number: number, over: object = {}) => ({
  repo: 'o/web', number, title: `Change ${number}`, url: `https://github.com/o/web/pull/${number}`, draft: false, author: 'sam', headRef: `b/${number}`, baseRef: 'main', updatedAt: AT,
  checks: { required: ['ci'], items: [{ name: 'ci', status: 'completed', conclusion: 'success', url: null, required: true }], passing: true, pending: 0, failing: 0 }, ...over,
})
const cursorKey = { id: 'k1', label: 'spare', keyHint: 'crsr_a…1', scope: 'project', status: 'active', enabled: false, creditsExpireAt: '2099-01-01T00:00:00Z', model: null, dailyLimit: 30, windowDays: 14, state: 'off', startsAt: null, dispatchedToday: 0, remainingToday: 0, projects: [{ id: P, name: 'Shop' }], lastRunAt: null, lastSummary: null }
const audit = { id: 'a1', enabled: true, base_url: 'https://shop.test', page_limit: 50, cadence_days: 7, next_run_at: null, batch_id: null, last_run_at: AT, last_error: null, last_summary: null }

const waiting = { local_run_id: '20261220-090000-ab12', status: 'queued', model: 'm', goal: 'look around', start_url: 'https://shop.test/', ttfv_seconds: null, steps: 0, reached: 0, stalled_at: null, findings: [], dry_run: false, has_account: false, counts: { sessions: 3 }, started_at: AT, finished_at: null }

const scan = { runId: 'r1', status: 'warn', score: 38, scannedFiles: 41, scannedLines: 9000, matchedFiles: 41, truncated: false, commitSha: SHA, startedAt: AT, completedAt: AT, breakdown: [], counts: {}, storedFindings: 0, error: null }
const design = {
  state: 'drift', reason: null, manifest: { present: true, path: 'mushi.recipe.json' }, snapshot: { id: 's1', capturedAt: AT, commitSha: SHA, source: 'repo_file' },
  sets: [{ name: 'day', kind: 'default', active: true, files: [], tokenCount: 0 }], activeSet: 'day', shownSet: 'day', tokens: [], contrast: [], cssScopes: [], components: [], issues: [], rules: [],
  deviance: { latest: scan, trend: [], topFindings: [] }, editable: { enabled: true, reason: null, manifestWritable: true, tokenFiles: ['tokens/base.json'] }, lastError: null, historyCount: 1,
}

const ANSWERS: Record<string, unknown> = {
  ...MORE_ANSWERS,
  [`projects/${P}/design`]: design,
  [`projects/${P}/design/deviance`]: { latest: scan, trend: [], findings: [] },
  'fullstack-audit/stats': { hasAnyProject: true, projectId: P, projectName: 'Shop', errorCount: 1, warnCount: 0, failedGateCount: 0, topPriority: 'failures' },
  [`inventory/${P}/findings`]: { runs: [{ id: 'g1', gate: 'api_contract', status: 'fail', started_at: AT, completed_at: AT }], findings: [{ id: 'f1', gate_run_id: 'g1', severity: 'error', message: 'No total', file_path: 'src/a.ts', line: 3, rule_id: null }] },
  [`projects/${P}/vulnerabilities`]: { available: true, lastRun: null, dailyLimit: 5, filedToday: 0, counts: null, groups: [] },
  [`projects/${P}/pull-requests`]: { pullRequests: [pull(1), pull(2, { mushiCheck: check })], repos: ['o/web'], mushiCheckMode: 'warn' },
  [`projects/${P}/pr-checks`]: { mode: 'warn', floor: 6, scoreDrop: 2, checkName: 'Mushi check', checks: [], setup: { repos: [], serveCommand: true, branchWorker: true } },
  'repo/repos': [{ id: 'r1', repo_url: 'https://github.com/o/web', role: 'frontend', is_primary: true, default_branch: 'main', path_globs: [], github_app_installation_id: '1', indexing_enabled: true, last_indexed_at: null, created_at: AT, updated_at: null }],
  [`projects/${P}/fresh-eyes`]: {
    runs: [waiting],
    trend: [], defaults: { url: 'https://shop.test/', urlSource: 'site_watch', goal: 'look around', sessions: 3 }, canUseTestAccount: false, runner: { state: 'ready', hostname: 'desk', lastSeenAt: AT },
  },
  [`projects/${P}/fresh-eyes/${waiting.local_run_id}`]: { run: { ...waiting, timeline: [] }, shots: {}, reports: [] },
  approvals: { approvals: [{ id: 'a1', projectId: P, kind: 'fix_merge', target: { fixAttemptId: 'f1', prNumber: 42, repo: 'o/web', headSha: SHA }, summary: 'Merge 42', status: 'pending', requestedBy: { keyPrefix: 'mushi_t', userId: 'u1', via: 'mcp' }, approverUserId: null, decidedVia: null, reason: null, result: null, createdAt: AT, expiresAt: '2099-01-01T00:00:00Z', decidedAt: null }] },
  [`projects/${P}/held-fixes`]: { projectId: P, days: 30, rows: [held(1, { high: true, areas: ['payments'] }), held(2), held(3)], counts: { shipped: 9, unreviewed: 3, high: 1, highUnreviewed: 1 } },
  [`projects/${P}/held-fixes/sample`]: { population: 2, options: [{ limit: 0.1, sampleSize: 2, atMost: 1 }], run: null },
  reports: { reports: [{ id: 's1', project_id: P, project_name: 'Shop', source: 'sentry', title: 'A guess', summary: null, description: 'Seen', created_at: AT }], total: 1 },
  'byok/credits': { keys: [{ id: 'fc', provider: 'firecrawl', credits: { kind: 'credits', remaining: 10, limit: 100, used: null, periodEnd: '2099-01-01T00:00:00Z', unit: 'credits', source: 'x' } }] },
  'byok/spend-down': { projectId: P, keys: [cursorKey] },
  'byok/review-followups': { available: true, canManage: false, settings: { enabled: true, keyId: null, model: 'm', escalationModel: 'm', dailyLimit: 20 } },
  'firecrawl/apps': { apps: [{ projectId: P, watch: { base_url: 'https://shop.test', page_limit: 30, status: 'active', estimated_credits_per_month: 900 }, openPages: [], suggestedUrl: null, firecrawlReady: true, audit, auditFindings: 0, ranks: [{ id: 'r1', query: 'shop', country: 'US', last_rank: 2, last_top: [], last_checked_at: AT, last_error: null, history: [] }], rankTarget: 'shop.test', failed: [] }] },
  'skill-runs': { skills: [{ slug: 'audit-accessibility', label: 'Accessibility', measure: 'x', inCatalog: true }], runs: [{ id: 'run1', project_id: P, skill_slug: 'audit-accessibility', scope: 'checkout', rounds_max: 3, round: 1, auto_merge: false, status: 'active', stop_reason: null, current_report_id: null, history: [], created_at: AT, updated_at: AT }] },
}

/**
 * `member`: words a member must find on a control. `settle`: words only an owner or admin may find.
 * `press`: words on the buttons that unfold a part of the page first.
 * `steps`: words on the plain links and buttons that lead to a change, which a viewer must not find either.
 */
const PAGES: Array<{ name: string; at: string; page: () => ReactNode; member: string[]; settle: string[]; steps?: string[]; press?: string[]; answers?: Record<string, unknown>; says?: string }> = [
  {
    name: 'Pull requests', at: '/fixes?view=prs#mushi-check-c1', press: ['Repository settings'], steps: ['Connect repo'], member: ['Merge', 'Check again', '+ Add repo', 'Edit https', 'Remove https'], settle: ['Override…', 'Block'],
    page: () => createElement(RepoPage),
  },
  { name: 'First visit test', at: '/first-user-test', page: () => createElement(FirstUserTestPage), member: ['New test', 'Cancel'], settle: [] },
  { name: 'Approvals', at: '/approvals', page: () => createElement(ApprovalsPage), member: ['Approve', 'Decline'], settle: [] },
  { name: 'Changes to read', at: '/sign-offs', page: () => createElement(FixesHeldPage), member: ['Needs a fix'], settle: ['I read it: fine', 'Revert it', 'Pick'] },
  { name: 'Signals', at: '/signals', page: () => createElement(SignalsList, { scope: 'project', enabled: true, onChanged: () => {} }), member: ['Promote', 'Dismiss'], settle: [] },
  { name: 'Spend credits', at: '/credits', page: () => createElement(CreditsPage), member: ['Run now', 'Check now', 'Stop', 'Audit links'], settle: ['Turn on spend-down', 'Fix open bugs'] },
  { name: 'Security', at: '/security?view=findings&finding=r1', page: () => createElement(SecurityPage), member: ['Scan now', 'Fix all', 'Fix it', 'Meant to be', 'Select: Finding r1'], settle: [] },
  { name: 'Security, a finding for later', at: '/security?view=findings&finding=r3', page: () => createElement(SecurityPage), member: ['Bring back now'], settle: [] },
  { name: 'Security, tenancy', at: '/security?view=findings&finding=tenancy', page: () => createElement(SecurityPage), member: ['Confirm'], settle: [] },
  { name: 'Security, AI and agents', at: '/security?view=ai', page: () => createElement(SecurityPage), member: ['Fix all', 'Fix it', 'Approve these tools'], settle: [] },
  { name: 'Security, endpoint probes', at: '/security?view=probes', page: () => createElement(SecurityPage), member: ['Run probes', 'Get a marker'], settle: ['My app runs no tools'] },
  { name: 'Security, encryption', at: '/security?view=encryption', page: () => createElement(SecurityPage), member: ['Scan now'], settle: ['Check now'] },
  { name: 'Security, history', at: '/security?view=history', page: () => createElement(SecurityPage), member: ['Scan now'], settle: [] },
  { name: 'Screens', at: '/screens', page: () => createElement(ScreensPage), member: ['Score the rest'], settle: [], steps: ['Check new screens', 'Cancel'] },
  { name: 'Screens, a problem', at: '/screens?finding=open', page: () => createElement(ScreensPage), member: ['Real problem', 'Not a problem', 'Make it a bug'], settle: [], steps: ['Check new screens'] },
  { name: 'Screens, a problem with an answer', at: '/screens?finding=settled', page: () => createElement(ScreensPage), member: [], settle: [], steps: ['Undo'] },
  { name: 'Screens, past checks', at: '/screens?view=checks', page: () => createElement(ScreensPage), member: ['Start the review', 'Stop it'], settle: [], steps: ['Check new screens'] },
  { name: 'Screen repairs', at: '/ux-runs', page: () => createElement(UxRunsPage), member: ['Merge to main', 'File as bug'], settle: [], steps: ['Start another run'] },
  { name: 'Screen repairs, scorecard', at: '/ux-runs?view=scorecard', page: () => createElement(UxRunsPage), member: ['Next run at'], settle: [] },
  { name: 'Research', at: '/research', page: () => createElement(ResearchPage), member: ['Search'], settle: [] },
  { name: 'Report by voice', at: '/voice', page: () => createElement(VoicePage), member: ['Confirm'], settle: [], steps: ['Cancel', 'Upload'] },
  { name: 'Insights', at: '/intelligence', page: () => createElement(IntelligencePage), member: ['Generate this week', 'Cancel job', 'Sharing off'], settle: [] },
  { name: 'Insights, digests', at: '/intelligence?tab=reports', page: () => createElement(IntelligencePage), member: ['Generate this week'], settle: [] },
  { name: 'Insights, pipeline', at: '/intelligence?tab=pipeline', page: () => createElement(IntelligencePage), member: ['Start a fix', 'Bump all minor', 'Dismiss'], settle: [] },
  { name: 'Agent skills', at: '/skills?tab=catalog&skill=workflow-fix-and-ship', page: () => createElement(SkillPipelinesPage), member: ['Start pipeline'], settle: [], steps: ['Run a skill on a bug'] },
  { name: 'Agent skills, runs', at: '/skills?tab=pipelines&run=run1', page: () => createElement(SkillPipelinesPage), member: ['Cancel', 'Mark done', 'Skip step', 'Mark failed'], settle: [], steps: ['Run a skill on a bug'] },
  { name: 'Agent skills, sources', at: '/skills?tab=sources', page: () => createElement(SkillPipelinesPage), member: ['Remove'], settle: [], steps: ['Add source', 'Sync now', 'Full re-sync'] },
  { name: 'Single sign-on', at: '/sso', page: () => createElement(SsoPage), press: ['Add a provider'], member: [], settle: ['Disconnect', 'Add provider', 'Remove'] },
  { name: 'Compliance, evidence', at: '/compliance?tab=evidence', page: () => createElement(CompliancePage), member: ['Refresh evidence'], settle: [] },
  { name: 'Compliance, retention', at: '/compliance?tab=retention', page: () => createElement(CompliancePage), member: [], settle: ['Lift legal hold'] },
  { name: 'Compliance, data requests', at: '/compliance?tab=dsars', page: () => createElement(CompliancePage), member: ['File request', 'Start triage', 'Complete', 'Reject'], settle: ['Erase data'] },
  { name: 'Settings, general', at: '/settings', page: () => createElement(SettingsPage), member: ['Send test message'], settle: ["Your app's web address", 'Channel ID'] },
  {
    name: 'Settings, advanced', at: '/settings#bug-sorting', page: () => createElement(SettingsPage), press: ['Change models', 'Change'], member: ['Send test message'],
    settle: ['Webhook URL', 'Remove slack webhook url', 'Sentry DSN', 'Also turn Sentry', 'Supabase project ref', 'Confidence needed', 'Similarity needed', 'Branch name pattern', 'Pages per day', 'Show the line'],
  },
  { name: 'Settings, fixes and CI', at: '/settings#verified-merge', page: () => createElement(SettingsPage), member: [], settle: ['Review cloud agent pull requests', 'Review model'] },
  { name: 'Settings, AI keys', at: '/settings?tab=byok', page: () => createElement(SettingsPage), member: ['Add a key', 'Test'], settle: [], steps: ['Add another key', 'Turn off', 'Remove'] },
  { name: 'Settings, web tools', at: '/settings?tab=tools', page: () => createElement(SettingsPage), member: ['Allowed websites', 'Pages per lookup', 'Ask Firecrawl to keep nothing'], settle: ['Search the web for known fixes', 'Review'] },
  { name: 'Settings, voice', at: '/settings?tab=voice', page: () => createElement(SettingsPage), member: [], settle: ['Reconnect webhook', 'Make link code', 'Unlink', 'English'] },
  { name: 'Settings, security', at: '/settings?tab=security', page: () => createElement(SettingsPage), member: ['Run live tests', 'Publishable (anon) key', 'Account A email'], settle: ['My app runs no tools'], steps: ['Change'] },
  { name: 'What people can do', at: '/inventory', page: () => createElement(InventoryPage), member: ['Check every action', 'Crawl the app', 'Check this story', 'Crawl its pages'], settle: [] },
  { name: 'What people can do, all actions', at: '/inventory?tab=tree', page: () => createElement(InventoryPage), member: ['Check every action'], settle: [] },
  { name: 'What people can do, code checks', at: '/inventory?tab=gates&finding=g1', page: () => createElement(InventoryPage), member: ['Check every action'], settle: [], steps: ['Dismiss'] },
  { name: 'What people can do, discovery', at: '/inventory?tab=discovery', page: () => createElement(InventoryPage), member: ['Draft again', 'Map my live site', 'Check now', 'Turn off'], settle: [], steps: ['Change', 'Review the draft'] },
  { name: 'What people can do, a draft', at: '/inventory?tab=discovery', page: () => createElement(InventoryPage), press: ['Open draft'], member: ['Discard', 'Accept & ingest'], settle: [], steps: ['Edit as YAML'] },
  { name: 'What people can do, map file', at: '/inventory?tab=yaml', page: () => createElement(InventoryPage), member: ['Edit'], settle: [], steps: ['Clear'] },
  { name: 'Answers to reporters', at: '/notifications', page: () => createElement(NotificationsPage), member: [], settle: [] },
  { name: 'Answers to reporters, sent', at: '/notifications?tab=inbox', page: () => createElement(NotificationsPage), member: ['Mark read', 'Mark all read'], settle: [] },
  { name: 'Answers to reporters, how they hear back', at: '/notifications?tab=outbox', page: () => createElement(NotificationsPage), press: ['Change the wording of automatic messages', 'What the reporter sees'], member: ['Send', 'Edit', 'Discard'], settle: ['Email updates', 'Browser push'], steps: ['Review first'] },
  { name: 'Answers to reporters, setup', at: '/notifications?tab=setup', page: () => createElement(NotificationsPage), member: [], settle: ['Answers to reporters', 'Link reporters to the fix PR'] },
  { name: 'CI runners', at: '/ci?view=now&job=j6', page: () => createElement(CiPage), member: [], settle: [], steps: ['Re-run tests'] },
  { name: 'CI runners, a failed job', at: '/ci?view=now', page: () => createElement(CiPage), press: ['Why? Why it failed: the failing step, the log and a plain-English cause'], member: ['Explain this failure', 'Re-run failed jobs', 'Cancel run', 'Send to CI repair'], settle: [] },
  { name: 'CI runners, machines', at: '/ci?view=machines', page: () => createElement(CiPage), member: [], settle: [], steps: ['Re-run'] },
  { name: 'CI runners, speed and cost', at: '/ci?view=cost', page: () => createElement(CiPage), member: ['Open fix PR'], settle: [], steps: ['Apply to every app'] },
  { name: 'CI runners, settings', at: '/ci?view=settings', page: () => createElement(CiPage), member: ['Ask to revert'], settle: ['Approve', 'Reject'] },
  { name: 'Editor agents, setup', at: '/mcp?tab=setup', page: () => createElement(McpPage), member: ['Test connection'], settle: ['Make an editor key here', 'Add to Cursor', 'Add to VS Code'] },
  // One line per tool: its settings open beside the page.
  ...([
    ['GitHub', 'platform-card-github', ['Test now', 'Run dry-run'], ['Finish connecting', 'Use the same GitHub access', 'Edit integration', 'Rotate secret', 'Reconfigure', 'Save preferences']],
    ['Slack', 'integrations-slack', [], ['Send test', 'Re-add to Slack']],
    ['Discord', 'integrations-discord', [], ['Remove']],
    ['Teams', 'integrations-teams', [], ['Remove']],
    ['Cursor', 'platform-card-cursor_cloud', ['Test now'], ['Edit integration']],
    ['Claude Code', 'platform-card-claude_code_agent', ['Test now'], ['Edit integration']],
    ['Linear', 'integrations-linear', ['Test now'], ['Pause', 'Disconnect', 'Reconnect']],
    ['Jira', 'integrations-jira', ['Test now'], ['Pause integration', 'Disconnect integration', 'Edit integration']],
    ['GitHub Issues', 'integrations-github_issues', ['Test now'], ['Pause integration', 'Disconnect integration', 'Edit integration']],
    ['PagerDuty', 'integrations-pagerduty', ['Test now'], ['Pause integration', 'Disconnect integration', 'Edit integration']],
    ['Sentry', 'platform-card-sentry', ['Test now', 'Import newest'], ['Edit integration', 'Import new Sentry issues automatically', 'Save Sentry intake']],
    ['Langfuse', 'platform-card-langfuse', ['Test now'], ['Edit integration']],
  ] as Array<[string, string, string[], string[]]>).map(([tool, card, member, settle]) => ({ name: `Integrations, ${tool}`, at: `/integrations#${card}`, page: () => createElement(IntegrationsPage), member, settle })),
  { name: 'Manage apps', at: '/projects', page: () => createElement(ProjectsPage), member: ['Open PRs', 'Open PR: SDK bump for Shop'], settle: [] },
  { name: 'Manage apps, your apps', at: '/projects?tab=list', page: () => createElement(ProjectsPage), press: ['Shop: 1 more action', 'Shop: 2 more actions', 'Shop: 4 more actions'], steps: ['Send a test report'],
    member: ['Send test report', 'Create upgrade PR'],
    settle: ['Rename Shop to Shop It', 'Follow the store name', 'Generate API key for Shop', 'Revoke key', 'Can ask to merge', 'Create an ops key', 'Count visits', 'Make a key and fill it in', 'Enable assistant', 'Save assistant', 'Rotate secret', 'Disable'],
  },
  { name: 'Processing jobs', at: '/queue', page: () => createElement(DLQPage), member: ['Try it again', 'Read them now', 'Start it again', 'Try again'], settle: [] },
  { name: 'Lessons', at: '/lessons?tab=lessons', page: () => createElement(LessonsPage), press: ['Open rule details'], member: ['Retire lesson'], settle: ['Select all 2 lessons', 'Approve all 2 shown', 'Reject all 2 shown', 'Select to approve', 'Approve'] },
  { name: 'Lessons, patterns', at: '/lessons?tab=clusters', page: () => createElement(LessonsPage), member: ['Promote'], settle: [] },
  { name: 'Lessons, try a change', at: '/lessons?tab=query', page: () => createElement(LessonsPage), member: ['Query lessons'], settle: [] },
  { name: 'Signals', at: '/signals', page: () => createElement(SignalsPage), member: ['Promote to bug', 'Dismiss'], settle: [] },
  { name: 'Content quality', at: '/content', page: () => createElement(ContentQualityPage), member: ['Select: this page', 'Dismiss all 1 matching', 'Select: intro', 'Regenerate & push', 'Resolve'], settle: [] },
  { name: 'Robot tests', at: '/qa-coverage?story=t1', page: () => createElement(QaCoveragePage), member: ['New test', 'Run now', 'Change', 'Turn off', 'Delete'], settle: [] },
  { name: 'Robot tests, one to review', at: '/qa-coverage?story=t2', page: () => createElement(QaCoveragePage), member: ['New test', 'Approve', 'Reject'], settle: [] },
  { name: 'Blueprint, a check', at: '/recipe?item=stuck', page: () => createElement(RecipePage), member: ['Run checks', 'Run again'], settle: [], steps: ['Refresh'] },
  { name: 'Blueprint, a part', at: '/recipe?item=env', page: () => createElement(RecipePage), member: ['Run checks'], settle: [], steps: ['Change'] },
  { name: 'Judge', at: '/judge', page: () => createElement(JudgePage), member: ['Run judge now', 'Accept grader', 'Keep diagnosis'], settle: [] },
  { name: 'Judge, disagreements', at: '/judge?tab=evaluations&filter=disagreement', page: () => createElement(JudgePage), member: ['Run judge now', 'Accept grader', 'Keep diagnosis'], settle: [] },
  { name: 'SQL query', at: '/query', page: () => createElement(QueryPage), member: ['Run prompt'], settle: [], steps: ['Ask'] },
  { name: 'SQL query, asked before', at: '/query?tab=history', page: () => createElement(QueryPage), member: ['Pin to Saved', 'Remove from history'], settle: [], steps: ['How many bugs this week?', 'Ask'] },
  { name: 'Same bug, many reports', at: '/graph?group=g1', page: () => createElement(GraphPage), member: ['Merge into another group'], settle: [] },
  { name: 'Same bug, many reports, map', at: '/graph?tab=map', page: () => createElement(GraphPage), press: ['Tags and storagefor developers', 'Add tag'], member: ['Snapshot drift', 'Add to ontology'], settle: [], steps: ['Cancel'] },
  { name: 'Personas', at: '/personas', page: () => createElement(PersonasPage), member: ['Add a test person', 'Edit Ann'], settle: [], steps: ['Test with this person', 'Ann'] },
  { name: 'Personas, test accounts', at: '/personas', page: () => createElement(PersonasPage), press: ['personas-accounts-line'], member: ['Add a test person'], settle: ['Make a new signing secret'] },
  { name: 'Spam', at: '/anti-gaming?filter=all&device=d1', page: () => createElement(AntiGamingPage), member: ['Unflag device'], settle: [] },
  { name: 'Spam, a device not flagged', at: '/anti-gaming?filter=all&device=d2', page: () => createElement(AntiGamingPage), member: ['Flag as suspicious'], settle: [] },
  { name: 'Draft and review rounds', at: '/iterate', page: () => createElement(IteratePage), member: ['Trigger', 'Abort'], settle: [], steps: ['New Run'] },
  { name: 'Draft and review rounds, one run', at: '/iterate', page: () => createElement(IteratePage), press: ['Open run detail'], member: ['Trigger now', 'Abort'], settle: [] },
  { name: 'Draft and review rounds, from a link to a new one', at: '/iterate?tab=new', page: () => createElement(IteratePage), member: [], settle: [], steps: ['Queue run'] },
  { name: 'Promises', at: '/promises', page: () => createElement(PromisesPage), member: [], settle: [] },
  { name: 'Releases, drafts', at: '/releases?tab=drafts', page: () => createElement(ReleasesPage), member: [], settle: ['Auto-release'], steps: ['+ Draft'] },
  { name: 'Releases, a draft', at: '/releases?release=2000000f-0000-4000-8000-000000000000', page: () => createElement(ReleasesPage), member: ['Publish and tell', 'Save draft', 'Delete'], settle: [] },
  { name: 'Releases, from a link to a new draft', at: '/releases?tab=draft', page: () => createElement(ReleasesPage), member: [], settle: [], steps: ['Generate draft with AI'] },
  { name: 'Releases, app stores', at: '/releases?tab=store', page: () => createElement(ReleasesPage), member: ['Run store review'], settle: ['File new store reviews'], steps: ['Pull now'] },
  { name: 'Releases, app videos', at: '/releases?view=videos', page: () => createElement(ReleasesPage), member: ['Delete'], settle: ['Connect Lazycow'], steps: ['Add a video'] },
  { name: 'Tester submissions', at: '/rewards/tester-review', page: () => createElement(TesterSubmissionsReviewPage), member: ['Accept', 'Duplicate', 'Spam'], settle: [] },
  { name: 'Thank-you points', at: '/rewards', page: () => createElement(RewardsPage), member: [], settle: [], steps: ['Simulator'] },
  { name: 'Thank-you points, listing', at: '/rewards?tab=publishing', page: () => createElement(RewardsPage), member: ['Pause', 'Save draft', 'Save budget', 'Save bounties', 'Save targeting'], settle: [] },
  { name: 'Thank-you points, rules', at: '/rewards?tab=rules', page: () => createElement(RewardsPage), member: [], settle: [] },
  { name: 'Thank-you points, tiers', at: '/rewards?tab=tiers', page: () => createElement(RewardsPage), member: [], settle: ['Enabled'] },
  { name: 'Thank-you points, contributors', at: '/rewards?tab=contributors', page: () => createElement(RewardsPage), member: [], settle: [] },
  { name: 'Thank-you points, quests', at: '/rewards?tab=quests', page: () => createElement(RewardsPage), member: [], settle: ['New quest', 'Disable', 'Delete quest'] },
  { name: 'Thank-you points, from a link to the simulator', at: '/rewards?tab=sandbox', page: () => createElement(RewardsPage), member: ['Run simulation'], settle: [] },
  { name: 'Thank-you points, settings', at: '/rewards?tab=settings', page: () => createElement(RewardsPage), member: [], settle: ['Turn off', 'Add webhook', 'Remove webhook', 'Send test event', 'Add provider', 'Disable', 'Remove google'] },
  { name: 'Ops', at: '/ops', page: () => createElement(OpsPage), member: ['Acknowledge'], settle: [] },
  { name: 'Timeline', at: '/fixes?view=timeline', page: () => createElement(TimelinePage), member: ['Pin on publish'], settle: [], steps: ['Pin current screens', 'Keep forever'] },
  { name: 'Fixes', at: '/fixes', page: () => createElement(FixesQueuePage), member: ['Answer and retry'], settle: ['Reset'] },
  {
    name: 'Fix attempts', at: '/fixes?view=attempts&fix=7000000f-0000-4000-8000-000000000001#fixes-automation', page: () => createElement(FixesPage),
    member: ['Merge it when ready', 'Remove #4 from the queue', 'Select all 4', 'Retry', 'Re-check', 'Check again', "Score this fix's screens"],
    settle: ['Let Mushi Mushi merge approved fixes', 'Let Mushi Mushi merge a fix that no CI', 'Let Mushi Mushi mark local', 'Let nothing merge', 'Lift', 'Roll back', 'Approve this commit', 'Let them sign in'],
    steps: ['Refresh from GitHub', 'Ask for changes'],
  },
  {
    name: 'Pull requests, clean up', at: '/fixes?view=prs&tab=cleanup', page: () => createElement(RepoPage), press: ['Restore a deleted branch1'], settle: [],
    member: ['fix/9 at', '#9 (fix/9)', 'Ask to turn it on', 'o/web: fix/old'], steps: ['Tick all', 'Connect repo'],
  },
  { name: 'Fixes, progress', at: '/fixes?view=pipeline', page: () => createElement(PipelinePage), member: ['Send to CI repair', 'Re-run review'], settle: [] },
  { name: 'Fixes, workers', at: '/fixes?view=pipeline&tab=workers', page: () => createElement(PipelinePage), answers: workersAnswers(true), member: ['Move to the top', 'Move down', 'Remove from the queue'], settle: ['Pause all lanes', 'Taking reports', 'Drain', 'Stop'], steps: ['New worker key'] },
  { name: 'Fixes, workers, none yet', at: '/fixes?view=pipeline&tab=workers', page: () => createElement(PipelinePage), answers: workersAnswers(false), member: ['Create a worker key'], settle: [] },
  { name: 'Fix attempts, one that closed', at: '/fixes?view=attempts&fix=7000000f-0000-4000-8000-000000000003', page: () => createElement(FixesPage), member: ['Retry'], settle: ['Revert this fix'], steps: ['Link'] },
  {
    name: 'Connect, the report button', at: '/connect#connect-sdk', page: () => createElement(ConnectPage), press: ['sdk-customize-toggle'], member: ['Open the upgrade'],
    settle: ['Make a key and fill it in', 'File a CSP task', 'It does: write the keys', 'Fix all'],
  },
  { name: 'Connect, the editor', at: '/connect#connect-studio', page: () => createElement(ConnectPage), press: ['Add another editor'], member: [], settle: ['Add to Cursor'] },
  { name: 'Connect, GitHub', at: '/connect#connect-github', page: () => createElement(ConnectPage), member: [], settle: ['Finish connecting'] },
  { name: 'Set up, the app key', at: '/onboarding?tab=verify', page: () => createElement(OnboardingPage), answers: setupAnswers(['project_created']), member: [], settle: ['Make the key and show the code'] },
  {
    name: 'Set up, the report button', at: '/onboarding?tab=steps&view=all', page: () => createElement(OnboardingPage), answers: setupAnswers(['project_created', 'api_key_generated']),
    member: [], settle: ['Make a key and show the code'], steps: ['Fix: GitHub access', 'Connect GitHub'],
  },
  {
    name: 'Set up, the test report', at: '/onboarding?tab=verify&view=all', page: () => createElement(OnboardingPage), answers: setupAnswers(['project_created', 'api_key_generated', 'sdk_installed']),
    member: ['Send a test report from here'], settle: [],
  },
  { name: 'Set up, first run', at: '/onboarding', page: () => createElement(OnboardingPage), answers: setupAnswers(['project_created', 'api_key_generated']), member: ['Send test report'], settle: [] },
  {
    name: 'Home, setting up', at: '/dashboard', page: () => createElement(DashboardPage), answers: { ...setupAnswers(['project_created']), ...homeAnswer },
    member: ['No live site'], settle: [], steps: ['Make the key', 'Connect GitHub', 'Turn on the live-site watch'],
  },
  { name: 'Home, first report', at: '/dashboard', page: () => createElement(DashboardPage), answers: { ...setupAnswers(['project_created', 'api_key_generated', 'sdk_installed']), ...homeAnswer }, member: ['Send test report', 'No live site'], settle: [], steps: ['Connect GitHub'] },
  { name: 'Apps, groups', at: '/portfolio?group=work', page: () => createElement(AppsPage), answers: teamAnswers, press: ['Manage groups'], member: [], settle: ['Rename Work', 'Delete Work', 'Shop'] },
  { name: 'Apps, payments', at: '/portfolio?tab=payments', page: () => createElement(AppsPage), answers: teamAnswers, member: ['Ask to fix'], settle: [] },
  {
    name: 'Apps, spend and accounts', at: '/portfolio?tab=spend', page: () => createElement(AppsPage), answers: teamAnswers, steps: ['Ask for an action'],
    member: [], settle: ['Approve', 'Run now', 'Reject'],
  },
  { name: 'Apps, digest', at: '/portfolio?tab=digest', page: () => createElement(AppsPage), answers: teamAnswers, member: [], settle: ['Send'] },
  {
    name: 'Team, members', at: '/team', page: () => createElement(OrganizationSettingsPage), answers: membersAnswers, says: 'Only owners and admins can invite people.',
    member: [], settle: ['Remove ', 'Team name'],
  },
  { name: 'Team, storage', at: '/team?view=storage', page: () => createElement(TeamPage), answers: storageAnswers, press: [`storage-app-${P}`], member: ['Health check', 'Check again'], settle: ['Use signed URLs', 'Require encryption'] },
  { name: 'Health, overview', at: '/health', page: () => createElement(HealthPage), answers: healthAnswers(0), member: [], settle: ['Run '], steps: ['Open setup wizard'] },
  { name: 'Health, scheduled jobs', at: '/health?tab=cron', page: () => createElement(HealthPage), answers: healthAnswers(4), member: [], settle: ['Run now', 'Run recovery now'] },
  { name: 'Health, recent traces', at: '/health?tab=activity', page: () => createElement(HealthPage), answers: healthAnswers(4), member: ['Test now'], settle: [] },
  { name: 'Database changes, no scan yet', at: '/health?view=schema', page: () => createElement(HealthPage), answers: driftAnswers(0), member: [], settle: [], steps: ['Run first scan'] },
  { name: 'Database changes, to review', at: '/health?view=schema&tab=findings', page: () => createElement(HealthPage), answers: driftAnswers(2), member: ['Make a lesson', 'Dismiss: '], settle: [], steps: ['Run a scan'] },
  { name: 'Database changes, run a scan', at: '/health?view=schema&tab=scanner', page: () => createElement(HealthPage), answers: driftAnswers(2), member: ['Run scan'], settle: [] },
  { name: 'Sudden jumps, no numbers yet', at: '/health?view=spikes', page: () => createElement(HealthPage), member: [], settle: [], steps: ['Add metrics'] },
  { name: 'Sudden jumps, to review', at: '/health?view=spikes&tab=anomalies', page: () => createElement(HealthPage), answers: spikeAnswers, member: ['Confirm the spike', 'Dismiss the spike', 'Check now'], settle: [] },
  { name: 'Sudden jumps, metrics', at: '/health?view=spikes&tab=metrics', page: () => createElement(HealthPage), answers: spikeAnswers, member: ['Add value'], settle: [] },
  { name: 'Safety stops', at: '/health?view=safety', page: () => createElement(HealthPage), answers: safetyAnswers, member: [], settle: ['Pause: ', 'Turn the widget off', 'Get Mushi Mushi changes first'] },
  { name: 'Journeys', at: '/journeys', page: () => createElement(JourneysPage), answers: journeyAnswers, member: ['Scan my site', 'Restart', 'Stop'], settle: [] },
  { name: 'Bugs', at: '/reports', page: () => createElement(ReportsPage), answers: bugsAnswers(1), says: 'Only an owner or member can start a fix or dismiss it.', member: ['Select'], settle: [], steps: ['Report an issue', 'Import from Sentry'] },
  { name: 'Activity, nothing yet', at: '/portfolio', page: () => createElement(OverviewPage), answers: { ...bugsAnswers(0), portfolio: [] }, member: ['Send test report'], settle: [] },
  { name: 'Bugs, none yet', at: '/reports', page: () => createElement(ReportsPage), answers: bugsAnswers(0), member: ['Send test report'], settle: [], steps: ['Open the setup guide'] },
  { name: 'Code map, ask', at: '/explore?tab=ask', page: () => createElement(ExplorePage), answers: exploreAnswers(true), member: ['New'], settle: [], steps: ['How does authentication work', 'Rename thread', 'Delete thread'] },
  { name: 'Code map, tour', at: '/explore?tab=tour', page: () => createElement(ExplorePage), answers: exploreAnswers(true), member: ['Regenerate'], settle: [] },
  { name: 'Code map, knowledge', at: '/explore?tab=knowledge', page: () => createElement(ExplorePage), answers: exploreAnswers(true), member: ['Add source', 'Re-read'], settle: [] },
  { name: 'Code map, index', at: '/explore?tab=index', page: () => createElement(ExplorePage), answers: exploreAnswers(true), member: ['Save scope', 'Rebuild the code map', 'Retry indexing now'], settle: [] },
  { name: 'Code map, search', at: '/explore?tab=search', page: () => createElement(ExplorePage), answers: exploreAnswers(true), member: [], settle: [], steps: ['Semantic', 'payment processing logic'] },
  { name: 'Code map, not indexed', at: '/explore?tab=layers', page: () => createElement(ExplorePage), answers: exploreAnswers(false), member: [], settle: [], steps: ['Set up the code index'] },
  { name: 'Settings, bug widget', at: '/settings?tab=sdk', page: () => createElement(SettingsPage), member: ['Send test bug'], settle: [] },
  { name: 'Design system', at: '/design?item=drift', page: () => createElement(DesignPage), member: ['Check for drift'], settle: [] },
  { name: 'Front to back check', at: '/fullstack-audit', page: () => createElement(FullStackAuditPage), member: ['Run audit'], settle: [] },
]

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  state.answers = ANSWERS
  window.localStorage.setItem('mushi:active_project_id', P)
  window.localStorage.setItem('mushi:active_org_id', P)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const said = (el: Element) => (el.getAttribute('aria-label') ?? (el.matches('select, textarea') ? (el as HTMLSelectElement).labels?.[0]?.textContent : null) ?? (el.textContent?.trim() || el.closest('label')?.textContent) ?? '').trim()
/** Every control on the page that would change something: not a link, a filter, a copy or a closed switch. */
function writes(): string[] {
  // The whole document: details open in a drawer beside the page.
  const live = [...document.querySelectorAll('[data-button-kind], [role="switch"], input[type="checkbox"]')]
    .filter((el) => !['open', 'quiet', 'bring'].includes(el.getAttribute('data-button-kind') ?? ''))
  const modes = [...host.querySelectorAll('[aria-label^="Mushi check on pull requests"] button')]
  const choices = [...host.querySelectorAll('select')].flatMap((el) => el.closest('label') ?? []).filter((el) => el.textContent!.startsWith('Next run at'))
  // The fields and choices of a setting. What is yours alone stays yours: your sign-in, this device, this browser.
  const own = '#two-step-sign-in, #slack-links, #close-account, #debug-logging, [data-testid="your-passkeys"], [data-testid="push-notify"], [data-testid="mcp-account-key"], [data-testid="mcp-connected-apps-section"], [data-testid="mcp-connected-apps-for-app"]'
  const fields = [...document.querySelectorAll('[data-settings-row] :is(input, textarea, select, [role="radio"])')]
  // Two checks side by side: a tick there only picks what to compare. The setup check only reads.
  return [...live, ...modes, ...choices, ...fields].filter((el) => !el.closest(own) && !el.matches(':disabled')).map(said).filter((words) => !words.startsWith('Select: compare') && !['Emails from Mushi Mushi', 'Check that fixes can start', 'Only not acknowledged', 'Leave this team'].includes(words))
}
async function walk(role: Role, { at, page, press = [], answers }: (typeof PAGES)[number]): Promise<string[]> {
  state.role = role
  if (answers) state.answers = { ...ANSWERS, ...answers }
  // A link to a check opens its pull request.
  window.location.hash = at.split('#')[1] ?? ''
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, page())))
  await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
  for (const words of press) for (const el of [...host.querySelectorAll('button')].filter((b) => said(b) === words || b.dataset.testid === words)) await act(async () => el.click())
  // What waits behind "⋯" counts too.
  for (const more of host.querySelectorAll<HTMLElement>('[aria-label="More Mushi check actions"], [data-testid^="byok-menu-"]')) await act(async () => more.click())
  return writes()
}

describe.each(PAGES)('$name, by role', (one) => {
  const has = (found: string[], words: string) => found.some((f) => f.startsWith(words))
  it('a viewer finds no control that writes, and the page says who can help', async () => {
    expect(await walk('viewer', one)).toEqual([])
    const all = [...document.querySelectorAll('button, a, summary')].map(said)
    expect(all.filter((words) => one.steps?.some((s) => words.startsWith(s)))).toEqual([])
    // The team's page and the bug beside the list say it in their own words.
    if (one.says) expect(host.textContent).toContain(one.says)
    else expect(host.querySelectorAll('[data-testid="read-only-line"]')).toHaveLength(1)
  })
  it('a member keeps what the server lets a member do, and no more', async () => {
    const found = await walk('member', one)
    for (const words of one.member) expect(has(found, words), `${words} in ${JSON.stringify(found)}`).toBe(true)
    for (const words of one.settle) expect(has(found, words), `${words} in ${JSON.stringify(found)}`).toBe(false)
    const all = [...document.querySelectorAll('button, a, summary')].map(said)
    for (const words of one.steps ?? []) expect(has(all, words), `${words} in ${JSON.stringify(all)}`).toBe(true)
  })
  it.each(['admin', 'owner'] as const)('an %s finds all of it', async (role) => {
    const found = await walk(role, one)
    for (const words of [...one.member, ...one.settle]) expect(has(found, words), `${words} in ${JSON.stringify(found)}`).toBe(true)
    expect(host.querySelector('[data-testid="read-only-line"]')).toBeNull()
  })
})

it.each(['viewer', 'member', 'admin', 'owner'] as const)('Promises offers its targets and the reading time to the owner alone (%s)', async (role) => {
  await walk(role, { name: '', at: '/promises', page: () => createElement(PromisesPage), member: [], settle: [] })
  for (const id of ['promise-targets-open', 'attention-budget-open']) expect(host.querySelectorAll(`[data-testid="${id}"]`), id).toHaveLength(role === 'owner' ? 1 : 0)
})

it.each(['', '?tab=cron'])('Health shows no greyed-out job button to who may not run one (/health%s)', async (tab) => {
  for (const role of ['viewer', 'member'] as const) {
    await walk(role, { name: '', at: `/health${tab}`, page: () => createElement(HealthPage), answers: healthAnswers(4), member: [], settle: [] })
    expect([...host.querySelectorAll('button')].map(said).filter((words) => words.startsWith('Run '))).toEqual([])
    // The member reads who can, once.
    expect(host.textContent!.split('Owners and admins only').length - 1).toBe(role === 'member' ? 1 : 0)
    await act(async () => root.render(null))
  }
})

describe('Thank-you points, for who may not change it', () => {
  const tab = (id: string) => ({ name: '', at: `/rewards?tab=${id}`, page: () => createElement(RewardsPage), member: [], settle: [] })
  const fields = () => host.querySelectorAll('[role="tabpanel"] :is(input, textarea)').length
  it.each(['member', 'viewer'] as const)('a %s reads the rules and tiers', async (role) => {
    await walk(role, tab('rules'))
    for (const words of ['report.submitted', '17', '23', 'On']) expect(host.querySelector('[role="tabpanel"]')!.textContent).toContain(words)
    expect(fields()).toBe(0)
    // The team's plan has rewards: an upgrade would not help.
    expect(host.textContent).not.toContain('Upgrade')
    expect(host.querySelectorAll('[data-testid="settings-admin-only"]')).toHaveLength(role === 'member' ? 1 : 0)
    await act(async () => root.render(null))
    await walk(role, tab('tiers'))
    for (const words of ['Pathfinder', '137 points']) expect(host.textContent).toContain(words)
    expect(fields()).toBe(0)
  })
  it('a viewer reads the listing', async () => {
    await walk('viewer', tab('publishing'))
    for (const words of ['Shop for testers', 'Buy it here', 'Look at the till', '777', '$41', '12', 'JP', 'ja', 'mobile']) expect(host.textContent).toContain(words)
    expect(fields()).toBe(0)
  })
  it('a member keeps the listing, with no line about owners', async () => {
    await walk('member', tab('publishing'))
    expect(fields()).toBeGreaterThan(5)
    expect(host.querySelector('[data-testid="settings-admin-only"]')).toBeNull()
  })
})

it('a viewer reads how the timeline keeps its shots, and who connects Slack for Ops', async () => {
  await walk('viewer', { name: '', at: '/fixes?view=timeline', page: () => createElement(TimelinePage), member: [], settle: [] })
  for (const words of ['Pin on publish: off', 'Keeps the last 24 releases per screen']) expect(host.textContent).toContain(words)
  expect(host.querySelectorAll('select, input')).toHaveLength(0)
})
it.each(['member', 'admin'] as const)('Ops leads to the Slack bot only for who may connect it (%s)', async (role) => {
  await walk(role, { name: '', at: '/ops', page: () => createElement(OpsPage), member: [], settle: [] })
  expect(host.querySelectorAll('a[href="/settings?tab=slack-bot"]')).toHaveLength(role === 'admin' ? 1 : 0)
  expect(host.textContent).toContain('Events are kept here only.')
})

it.each(['viewer', 'member'] as const)("a %s reads a lane's settings in words", async (role) => {
  await walk(role, { name: '', at: '/fixes?view=pipeline&tab=workers', page: () => createElement(PipelinePage), answers: workersAnswers(true), member: [], settle: [] })
  const saved = Object.fromEntries([...host.querySelectorAll('[data-testid="worker-lane-l1-settings-saved"] dt')].map((t) => [t.textContent, t.nextElementSibling?.textContent]))
  expect(saved).toMatchObject({ Model: 'some-model', 'Runs at once': '2', 'Stop date': 'None', Takes: 'Every severity' })
  expect(host.textContent).toContain('Taking reports')
  for (const words of ['First in line', 'Second in line', 'Being fixed']) expect(host.textContent).toContain(words)
  expect(host.querySelectorAll('[data-testid="worker-lane-l1-add"]')).toHaveLength(role === 'member' ? 1 : 0)
  expect(host.textContent!.includes('You can still queue reports below.')).toBe(role === 'member')
})
it('a viewer of an app without a worker reads what one is, with no setup command', async () => {
  await walk('viewer', { name: '', at: '/fixes?view=pipeline&tab=workers', page: () => createElement(PipelinePage), answers: workersAnswers(false), member: [], settle: [] })
  expect(host.querySelector('[data-testid="workers-none-read-only"]')!.textContent).toContain('An owner, admin or member can set one up on their own computer.')
  expect(host.textContent).not.toContain('worker install')
})

it('a viewer reads what a clean-up would delete, with nothing to tick', async () => {
  await walk('viewer', { name: '', at: '/fixes?view=prs&tab=cleanup', page: () => createElement(RepoPage), press: ['Restore a deleted branch1'], member: [], settle: [] })
  for (const words of ['fix/9 at', '#9 (fix/9)', 'fix/old']) expect(host.textContent).toContain(words)
  expect(host.querySelectorAll('input[type="checkbox"], [data-testid^="repo-cleanup-bar"]')).toHaveLength(0)
})
it('the Fixes hub opens the pages walked here', async () => {
  await walk('viewer', { name: '', at: '/fixes?view=prs', page: () => createElement(FixesHubPage), member: [], settle: [] })
  await vi.waitFor(() => expect(host.querySelector('[data-testid="mushi-page-repo"]')).not.toBeNull())
})

describe('Connect, for who may not change the bug widget', () => {
  const one = { name: '', at: '/connect#connect-sdk', page: () => createElement(ConnectPage), press: ['sdk-customize-toggle'], member: [], settle: [] }
  it.each(['viewer', 'member'] as const)('a %s reads its saved settings, with no field', async (role) => {
    await walk(role, one)
    const box = host.querySelector('#sdk-customize-button')!
    for (const words of ['Top left', 'Always dark', 'Tell us', 'console logs', 'Only owners and admins']) expect(box.textContent).toContain(words)
    expect(box.querySelectorAll('input, select, textarea, [role="radio"]')).toHaveLength(0)
  })
  it('an owner keeps the fields', async () => {
    await walk('owner', one)
    expect(host.querySelectorAll('#sdk-customize-button :is(input, [role="radio"])').length).toBeGreaterThan(5)
  })
})

describe('Fix attempts, for who may not change it', () => {
  const attempts = { name: '', at: '/fixes?view=attempts#fixes-automation', page: () => createElement(FixesPage), member: [], settle: [] }
  const automation = () => host.querySelector('[data-testid="fixes-automation"]')!
  it.each(['member', 'viewer'] as const)('a %s reads the merge rules', async (role) => {
    await walk(role, attempts)
    for (const words of ['Decide for me: on', 'Merge without CI: off', 'Ready worker drafts: on', 'Only the owner merges: off', 'Quality gate: Warn', 'npm run dev -- --port {port}', 'Waits for a person']) expect(automation().textContent).toContain(words)
    // A member still picks how approved fixes are released, and how often.
    expect(automation().querySelectorAll('[role="radiogroup"], select')).toHaveLength(role === 'member' ? 2 : 0)
    expect(automation().querySelectorAll('input:not([type="checkbox"]), [data-testid="quality-gate-change"]')).toHaveLength(0)
    if (role === 'viewer') expect(automation().textContent).toContain('Release: Merge batch, every 3 hours')
  })
  it.each([['viewer', 0], ['member', 0], ['admin', 1]] as const)('before the first fix, a %s is offered Autofix %i times', async (role, times) => {
    state.answers = { ...ANSWERS, fixes: { fixes: [], total: 0 }, [`projects/${P}/preflight`]: { checks: [{ key: 'github', ready: true }, { key: 'autofix', ready: false }] } }
    await walk(role, attempts)
    expect(host.querySelectorAll('[data-testid="fixes-turn-on-autofix"]')).toHaveLength(times)
    expect(host.querySelectorAll('[data-testid="read-only-line"]')).toHaveLength(role === 'viewer' ? 1 : 0)
    expect(host.textContent).toContain('How a fix starts')
  })
})

it('Health tells a viewer what is wrong, and asks nothing of them', async () => {
  await walk('viewer', { name: '', at: '/health', page: () => createElement(HealthPage), answers: healthAnswers(0), member: [], settle: [] })
  expect(host.textContent).toContain('There is nothing to judge yet.')
  expect(host.textContent).not.toContain('Submit a test report')
  for (const [tab, words] of [['', 'Not scanned yet.'], ['&tab=findings', 'The first scan remembers'], ['&tab=scanner', 'Not scanned yet.'], ['&tab=snapshots', 'Each scan is compared']] as const) {
    act(() => root.render(null))
    await walk('viewer', { name: '', at: `/health?view=schema${tab}`, page: () => createElement(HealthPage), answers: driftAnswers(0), member: [], settle: [] })
    expect(host.textContent, tab).toContain(words)
    for (const ask of ['Run a scan', 'Run the first one', 'Run scan']) expect(host.textContent, tab).not.toContain(ask)
  }
})

it('Manage apps speaks of "this app" only under the readout of one', async () => {
  const page = { name: '', at: '/projects', page: () => createElement(ProjectsPage), member: [], settle: [] }
  await walk('viewer', { ...page, answers: { 'projects/stats': { ...(MORE_ANSWERS['projects/stats'] as object), activeProjectId: null, activeProjectName: null } } })
  expect(host.querySelector('[data-testid="read-only-line"]')).toBeNull()
})

describe('Code map, for who may not change it', () => {
  const open = async (tab: string, indexed = true) => {
    // A router keeps its place when it is drawn again.
    act(() => root.render(null))
    await walk('viewer', { name: '', at: `/explore${tab}`, page: () => createElement(ExplorePage), answers: exploreAnswers(indexed), member: [], settle: [] })
  }
  // 2026-12-25: the page opens on where the bugs are, for everybody.
  it('opens on the bugs, and Ask holds the past chats without a field', async () => {
    await open('')
    expect(host.querySelector('[data-testid="explore-heat-lead"]')!.textContent).toContain('total.ts has the most open bugs here')
    await open('?tab=ask')
    expect(host.textContent).toContain('Where is the total?')
    expect(host.querySelector('textarea')).toBeNull()
    await open('?tab=ask', false)
    expect(host.textContent).toContain('Your code has not been read yet')
  })
  it('reads what is stored: the domains, the docs, the scope, the explanation of a file', async () => {
    await open('?tab=domains')
    expect(host.textContent).toContain('From cart to receipt')
    expect([...host.querySelectorAll('button')].filter((b) => said(b) === 'Refresh')).toHaveLength(0)
    await open('?tab=knowledge')
    for (const words of ['guides/', 'Refund']) expect(host.textContent).toContain(words)
    expect(host.querySelector('input')).toBeNull()
    await open('?tab=index')
    for (const words of ['apps/shop', 'None', 'rate limited']) expect(host.textContent).toContain(words)
    expect(host.querySelector('textarea')).toBeNull()
    await open('?tab=layers')
    await act(async () => [...host.querySelectorAll<HTMLElement>('[data-testid="explore-layer-lane"] button')].find((b) => b.textContent!.includes('total.ts'))!.click())
    expect(host.textContent).toContain('Adds up the cart.')
    expect(host.textContent).toContain('The file has changed since.')
    for (const words of ['Explain this file', 'Ask about this file', 'Find similar', 'Add QA story']) expect(host.textContent).not.toContain(words)
  })
  it('asks nobody to set it up', async () => {
    for (const tab of ['?tab=overview', '?tab=layers', '?tab=tour', '?tab=domains', '?tab=knowledge']) {
      await open(tab, false)
      for (const words of ['turn on', 'Turn on', 'index the repo first', 'Add a folder', 'Retry', 'connect your repo']) expect(host.textContent, tab).not.toContain(words)
    }
  })
})

describe('Code map, with uploaded files and no connected repo', () => {
  it.each([['', 'has the most open bugs here'], ['?tab=ask', ''], ['?tab=tour', 'The cart'], ['?tab=domains', 'Paying']])('a member gets an answer on /explore%s', async (tab, words) => {
    act(() => root.render(null))
    await walk('member', { name: '', at: `/explore${tab}`, page: () => createElement(ExplorePage), answers: uploadedAnswers, member: [], settle: [] })
    expect(host.querySelector('[data-testid="explore-answers-need"]')).toBeNull()
    if (words === '') expect(host.querySelector('textarea')).not.toBeNull()
    else expect(host.textContent).toContain(words)
  })
})

describe('Code map, with indexing switched off', () => {
  const open = async (role: 'member' | 'viewer', tab: string) => {
    act(() => root.render(null))
    await walk(role, { name: '', at: `/explore${tab}`, page: () => createElement(ExplorePage), answers: switchedOffAnswers, member: [], settle: [] })
  }
  it.each(['member', 'viewer'] as const)('a %s lands on the map, and nothing calls it ready', async (role) => {
    await open(role, '')
    expect(host.querySelector('[data-testid="explore-heat-lead"]')!.textContent).toContain('total.ts has the most open bugs here')
    expect(host.textContent).toContain('Code map is partial')
    await open(role, '?tab=layers')
    expect([...host.querySelectorAll('[data-testid="explore-layer-lane"]')].map((l) => l.textContent).join()).toContain('total.ts')
    expect(host.textContent).toContain('Code map is partial')
    expect(host.textContent).not.toMatch(/map is ready/i)
    await act(async () => [...host.querySelectorAll<HTMLElement>('[data-testid="explore-layer-lane"] button')].find((b) => b.textContent!.includes('total.ts'))!.click())
    expect(host.textContent).toContain('An explanation needs code indexing, which is off for this app.')
    for (const words of ['Explain this file', 'Ask about this file']) expect(host.textContent).not.toContain(words)
  })
  it.each([['ask', 'Ask needs'], ['tour', 'The tour needs'], ['domains', 'Domains need']])('%s says what is missing; who may change the app gets the way there', async (tab, words) => {
    for (const role of ['member', 'viewer'] as const) {
      await open(role, `?tab=${tab}`)
      const box = host.querySelector('[data-testid="explore-answers-need"]')!
      expect(box.textContent).toContain(`${words} code indexing, which is off for this app.`)
      expect([...box.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(role === 'member' ? ['/integrations/config#integrations-codebase'] : [])
      expect(host.querySelector('textarea')).toBeNull()
    }
  })
})

describe('Settings, for who may not change it', () => {
  const advanced = { name: '', at: '/settings#bug-sorting', page: () => createElement(SettingsPage), member: [], settle: [] }
  it.each(['member', 'viewer'] as const)('a %s reads what is saved', async (role) => {
    await walk(role, advanced)
    for (const words of ['https://shop.test', 'C0123ABCDEF', '$20', 'abcdefghijklmnopqrst', '70%', 'bugfix/MUSHI-{reportId}-{category}', 'Plan default']) expect(host.textContent).toContain(words)
    expect(host.querySelectorAll('[data-testid="settings-admin-only"]')).toHaveLength(role === 'member' ? 1 : 0)
  })
  it('an owner reads no line about who may change it', async () => {
    await walk('owner', advanced)
    expect(host.querySelector('[data-testid="settings-admin-only"]')).toBeNull()
  })
})
