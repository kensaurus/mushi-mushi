/**
 * FILE: apps/admin/src/lib/metricRegistry.test.ts
 * PURPOSE: Cross-page metric parity (console walk r8, 2026-12-11). Four review rounds each found one
 *          figure shown under several definitions: "shipped in 30 days" 74 · 139 · 149 · 139,
 *          "stuck" 5 · 8 · 9 · 11 · 12, "shipped unread" 7/7 beside 62, release age 204 d beside a
 *          deploy an hour old. Each page had read its own source.
 *
 * METRIC_REGISTRY below lists every number that appears on more than one page, with its ONE
 * definition (the server rule and the console selector) and every place that shows it. The tests:
 *   1. every display imports the registered selector from the registered module (a page that
 *      computes the number itself, or reads another field, fails here);
 *   2. no display keeps a retired source or label (`forbidden`);
 *   3. names are unique: two different numbers never share a name;
 *   4. the selectors agree on one fixture with the walk's numbers (the parts add up to the total).
 *
 * HOW ANOTHER CLUSTER ADDS A METRIC: append an entry. `server` names the file and function that
 * define it; `shows` lists each console file that displays it, with the export it must import and
 * the module it comes from (src-relative, without extension); `forbidden` lists source patterns
 * that mean a second definition crept back (an old field, an old label). If the number is also
 * computed on the server, add a `serverChecks` pattern the server file must contain. Then, if the
 * selector is pure, add its walk numbers to the fixture test at the bottom. The registry lives in
 * this test file (not a lib module) so knip's production run does not see a test-only module.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PipelineGroup, PipelineStage } from './pipeline'
import { needsYouCount, stuckByProject } from './pipelineSignals'
import { stageStuckWords } from '../components/pipeline/PipelineFunnel'
import { FIXED_NAMES } from './numberNames'
import { heldRiskWords } from './heldCounts'
import { lastShipOf } from './appSignals'
import { releaseProgress, stationsFromStages } from './releaseStations'
import { sessionDayBars, sessionsLine } from './overviewView'
import { journeyVisitsDetail } from './numberNames'
import { codeFilesCount } from './exploreCounts'
import { screensImprovedTile } from './timeline'
import { blueprintFindings } from './checkCardStatus'
import { holesSplit, holesSplitWords } from '../components/recipe/dependencyHoles'
import { deciderSegments } from '../components/fixes/FixSupervisionStrip'
import { healthProblems } from '../components/health/healthProblems'
import { summarizeScheduledJobs, type ScheduledJobRow } from '../components/health/scheduledJobs'
import { deployAge } from './deployAge'
import { heldCountsLine } from './heldCounts'
import { findingsInAll } from '../components/recipe/recipeVerdict'

const SRC = join(__dirname, '..')
const SERVER = join(__dirname, '../../../../packages/server/supabase/functions')

interface Display {
  /** src-relative file that shows the number. */
  file: string
  /** The export it must import (the one selector or name). */
  uses: string
  /** src-relative module, without extension, it must come from. */
  from: string
}

interface RegisteredMetric {
  id: string
  /** What is counted, over which window: the console's name for it. Unique across the registry. */
  name: string
  /** The one definition on the server: file (functions-relative) and the rule. */
  server: string
  shows: Display[]
  /** Source patterns a display must not contain: a retired field or label. */
  forbidden?: Array<{ file: string; pattern: RegExp; why: string }>
  /** Patterns a server file must contain, so the server keeps the one rule. */
  serverChecks?: Array<{ file: string; pattern: RegExp; why: string }>
}

const METRIC_REGISTRY: readonly RegisteredMetric[] = [
  {
    id: 'stuck',
    name: 'Stuck (every pipeline group with tone stuck)',
    server: '_shared/pipeline-view.ts buildPipeline: groups with tone "stuck"; byProject per app before the 100-item cut',
    shows: [
      { file: 'pages/PipelinePage.tsx', uses: 'needsYouCount', from: 'lib/pipelineSignals' },
      { file: 'pages/ProjectsPage.tsx', uses: 'stuckByProject', from: 'lib/pipelineSignals' },
      { file: 'components/pipeline/PipelineFunnel.tsx', uses: 'stageStuckWords', from: 'components/pipeline/PipelineFunnel' },
      { file: 'components/home/ReleaseCard.tsx', uses: 'releaseProgress', from: 'lib/releaseStations' },
    ],
    forbidden: [
      { file: 'components/projects/projectNextSteps.ts', pattern: /stuck\s*=.*pdca_bottleneck_count/, why: 'Apps read the PDCA bottleneck count as "stuck" (5 beside 12, r8 #3)' },
      { file: 'components/projects/ProjectNextStepsPanel.tsx', pattern: /pdca_bottleneck_count/, why: 'the stuck column is the pipeline split (r8 #3)' },
      { file: 'components/pipeline/PipelineFunnel.tsx', pattern: /empty = s\.count === 0(?! && !words)/, why: 'a stage with stuck work drawn as an empty stop (r8 #4)' },
    ],
    serverChecks: [{ file: '_shared/pipeline-view.ts', pattern: /byProject: countByProject\(items\)/, why: 'per-app counts over every item, not the cut list' }],
  },
  {
    id: 'bugs_with_fix_30d',
    name: FIXED_NAMES.withFix30d,
    server: '_shared/report-repair.ts withFixInWindow (report_repair: agent_fix or owner_fix, repaired_at in the window)',
    shows: [
      { file: 'pages/TimelinePage.tsx', uses: 'FIXED_NAMES', from: 'lib/numberNames' },
    ],
    forbidden: [
      { file: 'pages/TimelinePage.tsx', pattern: /FIXED_NAMES\.marked30d|Live, last 30 days/, why: 'Timeline read reports.fixed_at as "Live" (139 beside 149, r8 #1)' },
      { file: 'lib/promiseHealth.ts', pattern: /repair_paths: 'Bugs repaired'/, why: 'Judge called closes without a fix "repaired" (r8 #1)' },
    ],
    serverChecks: [
      { file: 'api/routes/ux-timeline.ts', pattern: /from\('report_repair'\)/, why: 'the Timeline month reads the repairs' },
      { file: '_shared/ux-timeline.ts', pattern: /withFixInWindow\(/, why: 'the Timeline month counts by the one rule' },
      { file: '_shared/promise-health.ts', pattern: /with_fix: withFixInWindow\(/, why: "Judge's N3 carries the same count" },
    ],
  },
  {
    id: 'mushi_fix_shipped_30d',
    name: FIXED_NAMES.mushiFix30d,
    server: '_shared/fix-queue.ts buildFixQueue counts.done (merged or live, shipped in the 30-day window); the list is capped, the count is not',
    shows: [
      { file: 'pages/FixesQueuePage.tsx', uses: 'FIXED_NAMES', from: 'lib/numberNames' },
      { file: 'pages/FixesQueuePage.tsx', uses: 'showAllLabel', from: 'lib/fixQueue' },
      // Review r9 #1: the line that places it inside Timeline and Judge's "Bugs with a fix".
      { file: 'pages/FixesQueuePage.tsx', uses: 'MUSHI_FIX_SCOPE', from: 'lib/numberNames' },
    ],
    forbidden: [{ file: 'pages/FixesQueuePage.tsx', pattern: /Show all \{allRows\.length\}/, why: '"Show all 50" under 74 (r8 #1)' }],
  },
  {
    id: 'deploys_30d',
    name: 'Deploys, last 30 days',
    server: '_shared/deploy-timeline.ts buildDeployTimeline (distinct production commits, live-observation.ts); lists 40, counts all',
    shows: [{ file: 'components/releases/DeployTimeline.tsx', uses: 'olderDeploysLabel', from: 'lib/deployTimeline' }],
    forbidden: [{ file: 'components/releases/DeployTimeline.tsx', pattern: /Show \{pluralizeWithCount\(data\.deploys\.length - FIRST_ROWS/, why: '6 + "34 older" under "139" (r8 #9)' }],
  },
  {
    id: 'held_unread_high',
    name: 'Shipped past a hold, not read since it shipped, high risk (no file list counts as unknown, never low)',
    server: '_shared/hold-decisions-db.ts loadHeldShips counts (high includes riskUnknown); a part of the 30-day shipped fixes (fix_attempts.shipped_at)',
    shows: [
      { file: 'pages/FixesHeldPage.tsx', uses: 'heldCountsLine', from: 'lib/heldFixes' },
      { file: 'pages/FixesHeldPage.tsx', uses: 'HELD_SCOPE', from: 'lib/heldFixes' },
      { file: 'lib/homeOwnerGates.ts', uses: 'heldRiskWords', from: 'lib/heldCounts' },
    ],
    forbidden: [
      { file: 'pages/FixesHeldPage.tsx', pattern: /not read yet, \$\{heldRiskWords/, why: '"62 not read yet" read as Supervision\'s "Shipped unread 78/78" (r9 #2)' },
      { file: 'lib/homeOwnerGates.ts', pattern: /shipped past a hold, not read yet/, why: 'Home said the same words for a read after shipping (r9 #2)' },
    ],
    serverChecks: [{ file: '_shared/hold-decisions-db.ts', pattern: /const isHigh = unknownRisk \|\|/, why: 'an empty file list is not low risk (r8 #2a)' }],
  },
  {
    id: 'held_read_least',
    name: 'Time to read the unread high-risk held fixes (each fix\'s own lower bound, summed)',
    server: '_shared/hold-decisions-db.ts loadHeldShips counts.highUnreadLeastMinutes (heldReadLeastMinutes per unread high-risk fix)',
    shows: [
      { file: 'pages/FixesHeldPage.tsx', uses: 'heldReadLeast', from: 'lib/facts' },
      { file: 'components/home/SignOffHero.tsx', uses: 'heldReadLeast', from: 'lib/facts' },
      { file: 'lib/signOffs.ts', uses: 'heldReadLeast', from: 'lib/facts' },
    ],
    forbidden: [
      { file: 'lib/signOffs.ts', pattern: /HIGH_RISK_READ_MINUTES|\* 10\b/, why: 'Home said "≥2.5 h" (10 minutes × the count) beside Changes to read\' "at least 8½ hours" (review 2026-12-16)' },
      { file: 'pages/FixesHeldPage.tsx', pattern: /highRiskReadTimeFromRows/, why: 'Changes to read summed its rows while Home used the count (review 2026-12-16)' },
    ],
    serverChecks: [{ file: '_shared/hold-decisions-db.ts', pattern: /highUnreadLeastMinutes \+= heldReadLeastMinutes\(read\.bucket\)/, why: 'the counts carry the one sum, in the same loop as the rows' }],
  },
  {
    id: 'shipped_unread',
    name: 'Shipped before a person read it (every fix shipped in 30 days, batch ships included)',
    server: '_shared/fix-supervision.ts summarizeSupervision with the shipped attempts (fix_attempts.shipped_at)',
    shows: [{ file: 'components/fixes/FixSupervisionStrip.tsx', uses: 'deciderSegments', from: 'components/fixes/FixSupervisionStrip' }],
    forbidden: [
      { file: 'components/fixes/FixSupervisionStrip.tsx', pattern: /key: 'no_decision'/, why: 'undecided ships drawn as a decider: 0+0+7+3+4+1+71 = 86 beside 78 (r9 NEW 4)' },
      { file: 'components/fixes/FixSupervisionStrip.tsx', pattern: />Shipped unread</, why: '"Shipped unread" read as Holds\' "not read yet" (r9 #2)' },
    ],
    serverChecks: [
      { file: '_shared/fix-supervision.ts', pattern: /ships\.error \? null : shipRows/, why: 'the strip counts shipped attempts, not decisions only (7/7 beside 62, r8 #2)' },
      { file: '_shared/promise-health-db.ts', pattern: /shipRows\.filter\(\(a\) => highIds\.has\(a\.id\)\)/, why: "Judge's N6 counts the same shipped fixes" },
    ],
  },
  {
    id: 'fix_openers_24h',
    name: 'Apps that opened a fix, last 24 h',
    server: '_shared/pipeline-view.ts dispatcher status (server dispatches, local and MCP runs, 24 h)',
    shows: [{ file: 'pages/PipelinePage.tsx', uses: 'openerSummaryLine', from: 'lib/pipeline' }],
    forbidden: [{ file: 'pages/PipelinePage.tsx', pattern: /server \{openers\.server\} · local \{openers\.local\}/, why: 'bare "server 0 · local 0" beside fix counts (r8 #5)' }],
  },
  {
    id: 'last_ship',
    name: 'Release age (newest production deploy, else newest release)',
    server: 'api/routes/portfolio.ts loadLastDeploys (live-observation.ts) + latestRelease',
    shows: [
      { file: 'components/portfolio/AppSignalGrid.tsx', uses: 'lastShipOf', from: 'lib/appSignals' },
    ],
    forbidden: [{ file: 'lib/appSignals.ts', pattern: /const shipped = card\.latestRelease\?\.publishedAt/, why: 'release age from 7-month-old test releases (r8 #10)' }],
  },
  // ── r8-numbers-usage (review r8 #13 #14 #30 #7 #8 #15 #16) ────────────────────────────────
  // One app session: an end_user_sessions row that is not a bot. One N-day window: UTC midnight
  // N-1 days ago, today included (_shared/app-sessions.ts sessionWindowStartIso = the report windows).
  {
    id: 'app_sessions_week',
    name: 'App sessions, this week (not bots; today and the 6 days before, from UTC midnight)',
    server: '_shared/app-sessions.ts sessionWindowStartIso(7) + is_bot false: Home week table, Signals, Judge N2 (readRageCounts), org_portfolio_summary sessions_7d',
    shows: [{ file: 'pages/OverviewPage.tsx', uses: 'sessionsLine', from: 'lib/overviewView' }, { file: 'pages/OverviewPage.tsx', uses: 'sessionDayBars', from: 'lib/overviewView' }],
    forbidden: [
      { file: 'pages/OverviewPage.tsx', pattern: /\.map\(\(p\) => p\.dau\)/, why: 'the "Sessions a day" bars drew devices over 8 day buckets (r8 #13)' },
      { file: 'pages/OverviewPage.tsx', pattern: /<\/span> sessions\n/, why: '"941 sessions" with no window beside Home\'s "this week" 750 (r8 #13)' },
    ],
    serverChecks: [
      { file: '_shared/app-sessions.ts', pattern: /return reportWindowStartIso\(days, now\)/, why: 'the session week is the report week' },
      { file: 'api/routes/project-home.ts', pattern: /select\('started_at'\)\.eq\('project_id', id\)\.eq\('is_bot', false\)/, why: 'Home counted bots (r8 #13)' },
      { file: 'api/routes/project-home.ts', pattern: /count: 'exact', head: true \}\)\.eq\('project_id', id\)\.eq\('is_bot', false\)/, why: "Home's fallback head count leaves bots out too" },
      { file: '_shared/signal-history.ts', pattern: /readRageCounts\(db, ids, sessionWindowStartIso\(RAGE_WINDOW_DAYS/, why: 'Signals counted the last 168 hours (942 beside 750, r8 #13)' },
      { file: '_shared/promise-health-db.ts', pattern: /readRageSessions\(db, projectId, reportWindowStartIso\(SESSION_DAYS, now\)\)/, why: 'Judge N2 counted the last 168 hours' },
      { file: '../migrations/20261216211000_one_session_definition.sql', pattern: /v_window_start timestamptz := \(date_trunc\('day', now\(\) at time zone 'utc'\) - interval '6 days'\) at time zone 'utc';/, why: "Overview's week is the same 7 days" },
    ],
  },
  {
    id: 'sessions_30d',
    name: 'Sessions, last 30 days (not bots; from UTC midnight, today included)',
    server: 'project_activity_summary (migration 20261216211000): v_window_start at UTC midnight N-1 days ago, not now() minus N days',
    shows: [],
    serverChecks: [{ file: '../migrations/20261216211000_one_session_definition.sql', pattern: /- \(greatest\(coalesce\(p_window_days, 30\), 1\) - 1\) \* interval '1 day'\) at time zone 'utc';/, why: 'User activity used a rolling 30 days' }],
  },
  {
    id: 'devices',
    name: 'Devices (distinct device keys), this week or 30 days',
    server: 'org_portfolio_summary users_7d and project_activity_summary unique_devices / dau_series: count(distinct reporter_token_hash)',
    shows: [{ file: 'pages/OverviewPage.tsx', uses: 'sessionsLine', from: 'lib/overviewView' }],
    forbidden: [
      { file: 'pages/OverviewPage.tsx', pattern: /label="Users \(7d\)"|<\/span> users\n/, why: 'device keys read as users (r8 #13)' },
      { file: 'pages/ActivityPage.tsx', pattern: /Daily Active Users|Daily active users/, why: 'the chart counts devices a day, not people' },
    ],
  },
  {
    id: 'signed_in_visit',
    name: 'Signed in during a visit, last 30 days (user token or identify() in that session)',
    server: 'project_activity_summary: coalesce(session end_user_id, the end_user_id of a product event in the same session)',
    shows: [{ file: 'pages/ActivityPage.tsx', uses: 'signedInPeople', from: 'lib/numberNames' }, { file: 'pages/ActivityPage.tsx', uses: 'PEOPLE_HINTS', from: 'lib/numberNames' }],
    forbidden: [{ file: 'pages/ActivityPage.tsx', pattern: /\$\{fmt\(data\.identified_users\)\} identified/, why: '"0 identified" beside Users & funnels\' 10 (r8 #14)' }],
    serverChecks: [{ file: '../migrations/20261216211000_one_session_definition.sql', pattern: /coalesce\(s\.end_user_id, n\.end_user_id\) as person_id/, why: 'identify() in a visit names the person' }],
  },
  {
    id: 'named_people',
    name: 'People named by the app, with an event in the window (server events too)',
    server: 'product_events_summary identified: distinct person with an end_user_id, calendar window',
    shows: [{ file: 'pages/AnalyticsPage.tsx', uses: 'peopleWindowDetail', from: 'lib/analyticsLists' }, { file: 'pages/AnalyticsPage.tsx', uses: 'PEOPLE_HINTS', from: 'lib/numberNames' }],
    forbidden: [{ file: 'lib/analyticsLists.ts', pattern: /\$\{identified\} identified`/, why: 'one word ("identified") for two different groups (r8 #14)' }],
  },
  {
    id: 'journey_visits',
    name: 'Journey visits: app sessions over the chosen days, each with its first page',
    server: 'api/routes/journeys.ts: session_page_views plus each session\'s entry_route (journey-map.ts withEntryPages); visits = every app session in the window',
    shows: [{ file: 'pages/JourneysPage.tsx', uses: 'journeyVisitsDetail', from: 'lib/numberNames' }, { file: 'pages/JourneysPage.tsx', uses: 'VISIT_NAMES', from: 'lib/numberNames' }],
    forbidden: [{ file: 'pages/JourneysPage.tsx', pattern: /visitsWithViews|Visits with page views/, why: 'the map saw only the 21 of 1,130 visits that opened a second page (r8 #13)' }],
    serverChecks: [
      { file: 'api/routes/journeys.ts', pattern: /withEntryPages\(viewsRes\.rows, entries\)/, why: 'every visit is drawn with its first page' },
      { file: 'api/routes/journeys.ts', pattern: /const since = sessionWindowStartIso\(days, now\)/, why: 'the session window' },
    ],
  },
  {
    id: 'rage_counted_visits',
    name: 'Visits that count rage taps, this week (web SDK 1.47 or later)',
    server: '_shared/app-sessions.ts readRageCounts: one reader for Signals ("23 of 942 sessions") and Judge N2 ("27 of 952 visits")',
    shows: [],
    serverChecks: [
      { file: '_shared/signal-history.ts', pattern: /readRageCounts\(/, why: 'Signals reads the one reader' },
      { file: '_shared/promise-health-db.ts', pattern: /readRageCounts\(db, \[projectId\], since\)/, why: 'Judge reads the one reader' },
    ],
  },
  {
    id: 'screen_checks_cost_30d',
    name: "Screen checks' AI cost, 30 days (a part of AI spend)",
    server: '_shared/ux-timeline.ts monthSummary cost_usd: ux_runs.cost_usd of the month\'s runs (the same calls are llm_invocations stage ux-scorecard in AI spend)',
    shows: [{ file: 'pages/TimelinePage.tsx', uses: 'SCREEN_CHECKS_COST', from: 'lib/timeline' }],
    forbidden: [{ file: 'pages/TimelinePage.tsx', pattern: /label="AI cost, 30 days"/, why: '"AI cost $2.66" beside AI spend "$11.53" (r8 #15)' }],
  },
  {
    id: 'screens_improved_30d',
    name: 'Screens improved, 30 days (score up 2+ points after a new version)',
    server: '_shared/ux-timeline.ts monthSummary screens_up / screens_down: every mover across two builds, before the top-5 slice',
    shows: [{ file: 'pages/TimelinePage.tsx', uses: 'screensImprovedTile', from: 'lib/timeline' }, { file: 'pages/TimelinePage.tsx', uses: 'betterLine', from: 'lib/timeline' }],
    forbidden: [{ file: 'pages/TimelinePage.tsx', pattern: /value=\{m\.screens_improved\}/, why: 'improve-loop changes (0) beside two screens that rose 2 points (r8 #16)' }],
    serverChecks: [{ file: '_shared/ux-timeline.ts', pattern: /screens_up: movers\.filter\(\(m\) => m\.to > m\.from\)\.length/, why: 'counted before the top-5 slice' }],
  },
  {
    id: 'code_files_indexed',
    name: 'Code files indexed (the last index sweep)',
    server: 'api/routes/project-codebase.ts codeFilesIndexed = project_repos.index_files_indexed (the status banner\'s number)',
    shows: [
      { file: 'pages/ExplorePage.tsx', uses: 'codeFilesCount', from: 'lib/exploreCounts' },
      { file: 'components/explore/ExploreGlance.tsx', uses: 'codeFilesCount', from: 'lib/exploreCounts' },
      { file: 'lib/statTooltips/explore.ts', uses: 'codeFilesCount', from: 'lib/exploreCounts' },
    ],
    forbidden: [
      { file: 'pages/ExplorePage.tsx', pattern: /value=\{stats\.indexedFiles\}/, why: '"Files 1141" whole-file rows under "5,000 of 6,577 code files" (r8 #8)' },
      { file: 'components/explore/ExploreGlance.tsx', pattern: /value=\{stats\.indexedFiles\}/, why: '"Files 1141" whole-file rows under "5,000 of 6,577 code files" (r8 #8)' },
    ],
    serverChecks: [{ file: 'api/routes/project-codebase.ts', pattern: /primaryRepo\?\.index_files_indexed/, why: 'the sweep count, not the whole-file rows' }],
  },
  {
    id: 'shipped_holes',
    name: 'Packages with known holes, split into shipped and development-only',
    server: 'GET /vulnerabilities open hole groups and their dev flag; one split, components/recipe/dependencyHoles.ts holesSplit',
    shows: [
      { file: 'pages/RecipePage.tsx', uses: 'holesSplit', from: 'components/recipe/dependencyHoles' },
      { file: 'pages/CodeHealthPage.tsx', uses: 'holesSplit', from: 'components/recipe/dependencyHoles' },
      { file: 'pages/CodeHealthPage.tsx', uses: 'holesSplitWords', from: 'components/recipe/dependencyHoles' },
    ],
    forbidden: [{ file: 'components/recipe/recipeVerdict.ts', pattern: /'Dependency with holes'|'Dependencies with holes'/, why: '"Dependency with holes 1" beside "4 upgrades" and "4 packages" (r8 #7)' }],
  },
  {
    id: 'blueprint_findings',
    name: 'What it is built from findings (every finding on a part that drifted or errored)',
    server: 'GET /recipe elements: findingsCount of drift and error elements; one sum, lib/checkCardStatus.ts blueprintFindings',
    shows: [
      { file: 'pages/RecipePage.tsx', uses: 'blueprintFindings', from: 'lib/checkCardStatus' },
      { file: 'lib/checkCardStatus.ts', uses: 'blueprintFindings', from: 'lib/checkCardStatus' },
    ],
    forbidden: [{ file: 'lib/checkCardStatus.ts', pattern: /const n = elements\.reduce\(/, why: 'Checks summed the findings itself (77) while What it is built from led with 4 parts (r8 #7)' }],
  },
  // ── r9-numbers (review r9 #29, NEW 2, NEW 3, NEW 11) ───────────────────────────────────────
  {
    id: 'reports_received',
    name: 'Reports received, all time, test reports included (Bugs and Progress leave test reports out)',
    server: 'api/routes/admin-ops.ts anti-gaming status: a head count of every reports row; Bugs and Progress use report_dismissal_breakdown (lane bug, no test or sample source)',
    shows: [{ file: 'pages/AntiGamingPage.tsx', uses: 'REPORTS_RECEIVED', from: 'lib/numberNames' }],
    forbidden: [{ file: 'pages/AntiGamingPage.tsx', pattern: /label="Total reports"|received from tracked devices/, why: '"Total reports 402" beside "84 of 401 bugs", described as tracked-device reports (r9 #29)' }],
  },
  {
    id: 'open_accounts',
    name: 'Accounts open now (closed and synthetic test accounts not counted)',
    server: 'super_admin_metrics (migration 20261216220000): auth.users less synthetic_accounts',
    // 2026-12-25: once on the page; the developer details no longer repeat the page's numbers.
    shows: [{ file: 'components/users/UsersSnapshotStrip.tsx', uses: 'OPEN_ACCOUNTS_LABEL', from: 'lib/statTooltips/users' }],
    forbidden: [{ file: 'lib/statTooltips/users.ts', pattern: /Every account ever created/, why: '"all time" over a count that fell 29 → 26 (r9 NEW 2)' }],
    serverChecks: [{ file: '../migrations/20261216220000_super_admin_metrics_open_accounts.sql', pattern: /not exists \(select 1 from public\.synthetic_accounts s where s\.user_id = u\.id\)/, why: 'the 24-hour test accounts the sweep deletes are not counted' }],
  },
  {
    id: 'jobs_need_you',
    name: 'Scheduled jobs that need you (failed or overdue)',
    server: '_shared/scheduled-jobs.ts word "Needs you"; the doctor card counts the same rows',
    shows: [{ file: 'pages/HealthPage.tsx', uses: 'summarizeScheduledJobs', from: 'components/health/scheduledJobs' }],
    serverChecks: [{ file: '_shared/doctor-checks.ts', pattern: /const needs = rows\.filter\(\(r\) => r\.word === 'Needs you'\)/, why: 'the card counts every Needs you row, failed and late' }],
  },
  {
    id: 'deploy_age',
    name: 'Deploy age (newest live production deploy, whole units rounded down)',
    server: '_shared/live-observation.ts isLiveObservation: Home liveDeployFrom, Apps loadLastDeploys and Progress lastDeploy',
    shows: [
      { file: 'components/home/ReleaseCard.tsx', uses: 'DeployAgeText', from: 'components/release/DeployAgeText' },
      { file: 'components/releases/DeployTimeline.tsx', uses: 'DeployAgeText', from: 'components/release/DeployAgeText' },
      { file: 'pages/PipelinePage.tsx', uses: 'deployAge', from: 'lib/deployAge' },
      { file: 'components/portfolio/AppSignalGrid.tsx', uses: 'deployAge', from: 'lib/deployAge' },
      { file: 'lib/appSignals.ts', uses: 'deployAge', from: 'lib/deployAge' },
    ],
    forbidden: [
      { file: 'pages/PipelinePage.tsx', pattern: /ageLabel\(p\.lastDeploy\.at/, why: '"37 h" beside Home\'s "2 days" (r9 NEW 11)' },
      { file: 'components/home/ReleaseCard.tsx', pattern: /deployed <RelativeTime|seen live <RelativeTime/, why: 'formatRelative rounds 37 h up to 2 days (r9 NEW 11)' },
      { file: 'components/portfolio/AppSignalGrid.tsx', pattern: /display: `\$\{r\.releaseAgeDays\}d`/, why: '"1d" beside "37 h" (r9 NEW 11)' },
    ],
    serverChecks: [{ file: 'api/routes/pipeline.ts', pattern: /d\.ok === false \|\| isLiveObservation\(/, why: 'Progress read the newest row of any kind' }],
  },
  {
    id: 'page_paths',
    name: "One page, one path (the console's old base path folded)",
    server: "_shared/app-sessions.ts canonicalRoute and SQL public.app_route_key: '/mushi-mushi/admin/x' counts as '/x' (ADR 0091)",
    shows: [],
    serverChecks: [
      { file: '_shared/project-home.ts', pattern: /canonicalRoute\(path\)/, why: "Home's page list" },
      { file: 'api/routes/journeys.ts', pattern: /route: canonicalRoute\(v\.route\)/, why: 'Journeys' },
      { file: 'api/routes/ux-capture-coverage.ts', pattern: /\.map\(canonicalRoute\)/, why: "the coverage map's visitor routes" },
      { file: '../migrations/20261216211000_one_session_definition.sql', pattern: /public\.app_route_key\(pv\.route\) as route/, why: "User activity's top pages (r8 #30)" },
    ],
  },
]

const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8')

/** True when `source` imports `name` from a specifier ending in `module` (named import, any order). */
function importsFrom(source: string, name: string, module: string, file: string): boolean {
  // The file that defines the selector uses it without importing it.
  if (file.replace(/\.tsx?$/, '') === module) return new RegExp(`export (function|const) ${name}\\b`).test(source)
  const leaf = module.split('/').pop()!
  const re = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g
  for (const m of source.matchAll(re)) {
    const names = m[1]!.split(',').map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0])
    if (names.includes(name) && (m[2]!.endsWith(`/${leaf}`) || m[2] === `./${leaf}`)) return true
  }
  return false
}

describe('metric registry: one definition per number shown on more than one page', () => {
  it('names are unique: two different numbers never share a name', () => {
    const names = METRIC_REGISTRY.map((m) => m.name)
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(METRIC_REGISTRY.map((m) => m.id)).size).toBe(METRIC_REGISTRY.length)
  })

  for (const m of METRIC_REGISTRY) {
    for (const d of m.shows) {
      it(`${m.id}: ${d.file} reads ${d.uses} from ${d.from}`, () => {
        expect(importsFrom(read(SRC, d.file), d.uses, d.from, d.file), `${d.file} must import ${d.uses} from ${d.from} (${m.server})`).toBe(true)
      })
    }
    for (const f of m.forbidden ?? []) {
      it(`${m.id}: ${f.file} keeps no second definition`, () => {
        expect(read(SRC, f.file), f.why).not.toMatch(f.pattern)
      })
    }
    for (const s of m.serverChecks ?? []) {
      it(`${m.id}: server ${s.file} keeps the one rule`, () => {
        expect(read(SERVER, s.file), s.why).toMatch(s.pattern)
      })
    }
  }
})

// The walk's numbers on one fixture: mushi-mushi, 2026-12-11.
describe('metric registry: the selectors agree on the walk fixture', () => {
  const g = (id: string, stage: PipelineStage['id'], count: number, byProject: Record<string, number>): PipelineGroup =>
    ({ id, stage, tone: 'stuck', label: id, count, oldestAt: null, actions: [], settings: null, items: [], byProject }) as PipelineGroup
  const stages: PipelineStage[] = [
    // Refused reports are stuck too (Reported stage); Home's Waiting station holds them.
    { id: 'reported', label: 'Reported', count: 3, stuck: 3, oldestAt: null, groups: [g('intake_rejected', 'reported', 3, { mm: 3 })] },
    { id: 'triaged', label: 'Diagnosed', count: 13, stuck: 9, oldestAt: null, groups: [g('waiting_pr_closed', 'triaged', 5, { mm: 5 }), g('parked_after_tries', 'triaged', 3, { mm: 3 }), g('no_fix_old', 'triaged', 1, { mm: 1 })] },
    { id: 'review', label: 'In review', count: 2, stuck: 2, oldestAt: null, groups: [g('agent_decide', 'review', 2, { mm: 2 })] },
    { id: 'train', label: 'Waiting to merge', count: 0, stuck: 0, oldestAt: null, groups: [] },
    { id: 'merged', label: 'Merged', count: 0, stuck: 1, stuckApart: 1, oldestAt: null, groups: [g('revert_held', 'merged', 1, { mm: 1 })] },
    { id: 'ci', label: 'Tests', count: 0, stuck: 0, oldestAt: null, groups: [] },
  ]

  it('stuck: the header, the stops on the line, Home\'s stations and the per-app split are one number', () => {
    const total = needsYouCount(stages).total
    expect(total).toBe(15)
    // Home's "N stuck." line (ReleaseCard releaseStuckLine) adds the stations' stuck and the reverts.
    expect(releaseProgress(stationsFromStages(stages)).stuck).toBe(total)
    expect(stages.reduce((n, s) => n + (stageStuckWords(s) ? Number.parseInt(stageStuckWords(s)!.lead, 10) : 0), 0)).toBe(total)
    expect(stuckByProject(stages).get('mm')).toBe(total)
  })

  it('held: 62 not read, 16 known high risk and 5 with no file list, never "16 high risk" alone', () => {
    expect(heldRiskWords({ highUnreviewed: 21, riskUnknownUnreviewed: 5 })).toBe('16 of them high risk, 5 with no file list (risk unknown)')
  })

  it('release age: a deploy an hour ago is the newest ship, not a 204-day-old release', () => {
    const now = Date.parse('2026-12-11T12:00:00Z')
    const iso = (h: number) => new Date(now - h * 3600_000).toISOString()
    expect(lastShipOf({ lastDeploy: { at: iso(1), label: '3568c91' }, latestRelease: { version: 'v3.0.0', publishedAt: iso(24 * 204) } })).toMatchObject({ kind: 'deploy' })
  })

  it("usage (r8 #13 #7 #8 #16): the walk's numbers read as one source each", () => {
    // Overview: the week's sessions and the bars under them are one count.
    const week = [80, 120, 140, 130, 150, 160, 161].map((n, i) => ({ day: `2026-12-0${i + 5}`, sessions: n, dau: 10 }))
    const bars = sessionDayBars(week)
    expect(bars.values.reduce((a, b) => a + b, 0)).toBe(941)
    expect(sessionsLine(941, 74)).toEqual({ sessions: '941 sessions this week', devices: '74 devices' })
    // Journeys: every visit drawn, so the tile needs no "of N".
    expect(journeyVisitsDetail({ drawn: 1130, all: 1130, days: 30, sampled: false })).toBe('last 30 days')
    // Explore: the Files tile is the banner's 5,000, not the 1,141 whole-file rows.
    expect(codeFilesCount({ indexedFiles: 1141, codeFilesIndexed: 5000 }).value).toBe(5000)
    // Recipe / Health: 4 packages, 1 shipped.
    const split = holesSplit([{ dev: false }, { dev: true }, { dev: true }, { dev: true }])
    expect(split).toEqual({ all: 4, shipped: 1, devOnly: 3 })
    expect(holesSplitWords(split)).toBe('1 ships to your users, 3 are development-only')
    // Checks / Recipe: 77 findings on the parts that drifted or errored.
    expect(blueprintFindings([{ state: 'drift', findingsCount: 70 }, { state: 'error', findingsCount: 7 }, { state: 'ok', findingsCount: 5 }])).toBe(77)
    // Timeline: 2 screens up and 3 down after a new version, not the improve loop's 0.
    expect(screensImprovedTile({ screens_improved: 0, runs: 10, movers: [], screens_up: 2, screens_down: 3 }).value).toBe('2')
  })

  it("r9: the walk's numbers add up, and each pair of numbers says how it relates", () => {
    // NEW 4: the deciders are the 15 decisions, apart from the 71 undecided ships out of 78.
    const sup = { days: 30, shipped: 78, shippedUnread: 78, noDecision: 71, byKind: { person: 0, agent: 0, fold_agent: 7, mushi_policy: 3, external: 5 }, consoleUnverified: 4, regressed: 1 }
    const { segments, total } = deciderSegments(sup)
    expect(segments.reduce((n, x) => n + x.value, 0)).toBe(total)
    expect(total).toBe(15)
    // #2: 62 held ships are read after shipping; the strip counts reads before.
    expect(heldCountsLine({ shipped: 62, unreviewed: 62, high: 18, highUnreviewed: 18 }).text).toContain('not read since shipping')
    // NEW 3: the banner's total is the doctor card's (every Needs you row).
    const job = (key: string, late: boolean): ScheduledJobRow => ({ key, jobname: key, schedule: '0 * * * *', word: 'Needs you', tone: late ? 'warn' : 'danger', reason: '', lastRunAt: null, failed: !late, late })
    const jobs = summarizeScheduledJobs([job('a', false), job('b', false), job('cron-history-prune', true), { ...job('ok', false), word: 'OK', tone: 'ok' }])
    const [lead] = healthProblems({ stats: { errorRatePct: 0, fallbackRatePct: 0, totalCalls: 1 }, failing: jobs.failing, overdue: jobs.overdue, window: '24h' })
    expect(`${lead?.title}: ${lead?.detail}`).toMatch(/^3 scheduled jobs are not OK: 2 failed/)
    // NEW 11: one deploy, one age on Home, Apps and Progress.
    const now = Date.parse('2026-12-11T03:56:37Z')
    expect(deployAge('2026-12-09T14:56:37Z', now)).toMatchObject({ short: '37h', words: '37 hours ago', days: 1 })
    // #7: the 89 findings stand beside the parts on App blueprint, not only behind an (i).
    expect(findingsInAll(89)).toBe('89 findings in all')
  })
})
