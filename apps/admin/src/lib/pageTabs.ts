/**
 * FILE: apps/admin/src/lib/pageTabs.ts
 * PURPOSE: The tabs of the pages, by page. A page draws its tab row from its list here, and the header search
 *          (lib/searchPlaces) reads the same list, so a new tab can be found the day it is added. Plain data
 *          only: search is on every page, so nothing here may import a page.
 */

/** Keeps each id's own type ("drafts" | "published"), so a page can only ask for a tab it has. */
const tabs = <const Id extends string, Tab extends { label: string; description?: string }>(list: Array<{ id: Id } & Tab>) => list

export const PORTFOLIO_TABS = tabs([
  { id: 'apps', label: 'Each app' }, // Not 'Apps' again under the Apps view row (Screens check 2026-12-05).
  { id: 'releases', label: 'Releases' },
  { id: 'payments', label: 'Payments' },
  // "Spend", not "Spend & accounts": all five tabs fit a 390 px phone (round 2: Digest was off-screen).
  { id: 'spend', label: 'Spend' },
  // Each app's paying-customer target (ADR 0098).
  { id: 'break-even', label: 'Break-even' },
  { id: 'digest', label: 'Digest' },
])

export const ANALYTICS_TABS = tabs([
  { id: 'overview', label: 'Overview' },
  { id: 'funnels', label: 'Funnels' },
  { id: 'paths', label: 'Paths' },
  { id: 'people', label: 'People' },
  { id: 'retention', label: 'Retention' },
])

export const INTELLIGENCE_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture banner, this week\'s narrative, benchmarking opt-in, and generation status.',
  },
  {
    id: 'reports',
    label: 'Digests',
    description: 'Archived weekly digests with stats and exportable HTML summaries.',
  },
  {
    id: 'pipeline',
    label: 'Pipeline',
    description: 'Past runs of this report, and library updates that wait for you.',
  },
])

export const BILLING_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Active project plan, usage bar, invoices, and quota health for this period.',
  },
  {
    id: 'plans',
    label: 'Plans',
    description: 'Compare Free, Builder, Studio and Enterprise side by side: apps, diagnoses and what each includes.',
  },
  {
    id: 'support',
    label: 'Support',
    description: 'Open a billing ticket or email the team — how soon we reply depends on the plan.',
  },
])

export const AI_SPEND_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Daily trend, month-to-date spend, and quick health signals.',
  },
  {
    id: 'breakdown',
    label: 'Breakdown',
    description: 'Roll up spend by edge function (operation) and provider model.',
  },
  {
    id: 'stages',
    label: 'AI stages',
    description: 'Which model runs each AI task, where, and at what cost and speed.',
  },
  {
    id: 'log',
    label: 'Raw log',
    description: 'Every AI call, one per row: search, sort and check each one.',
  },
])

export const AUDIT_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture summary, KPI snapshot strip, and the live event log.',
  },
  {
    id: 'log',
    label: 'Log',
    description: 'Filter by action, actor, resource, or time — expand rows for metadata JSON.',
  },
  {
    id: 'breakdown',
    label: 'Breakdown',
    description: '24h actor mix and 7-day top actions across your owned projects.',
  },
  {
    id: 'mcp',
    label: 'MCP calls',
    description: 'Every MCP tool call on this project: tool, result and time taken.',
  },
])

export const COMPLIANCE_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture summary, severity filters, and cross-section audit trail.',
  },
  {
    id: 'evidence',
    label: 'Evidence',
    description: 'Latest SOC 2 control snapshots — expand payload JSON for auditors.',
  },
  {
    id: 'retention',
    label: 'Retention',
    description: 'Per-project retention windows and legal-hold toggles.',
  },
  {
    id: 'dsars',
    label: 'Data requests',
    description: 'GDPR / CCPA subject requests — file, fulfil, or reject within 30 days.',
  },
  {
    id: 'residency',
    label: 'Residency',
    description: 'Where Mushi Mushi Cloud keeps your data: Tokyo, Japan.',
  },
])

export const DRIFT_TABS = tabs([
  { id: 'overview', label: 'Overview', description: 'Status and how schema scans work.' },
  { id: 'findings', label: 'Changes', description: 'Routes and tables that changed since the baseline, worst first.' },
  { id: 'snapshots', label: 'Scans', description: 'Every scan so far and how many routes and tables each one saw.' },
  { id: 'scanner', label: 'Run a scan', description: 'Scan your API and database now.' },
])

export const ANOMALIES_TABS = tabs([
  { id: 'overview', label: 'Overview', description: 'Status and how your metrics feed spike detection.' },
  { id: 'anomalies', label: 'Spikes', description: 'Spikes to confirm or dismiss, and the reports filed for them.' },
  { id: 'metrics', label: 'Metrics', description: 'Send metric values and see each metric over time.' },
])

// No Overview tab: the banner states the posture and the readout sits at the page foot.
export const RELEASES_TABS = tabs([
  { id: 'drafts', label: 'Drafts', description: 'Edit changelog Markdown, link feedback tickets, then publish to notify credited reporters.' },
  { id: 'published', label: 'Published', description: 'Shipped changelogs with fix counts, contributor credits, and notification stamps.' },
  { id: 'draft', label: 'Draft', description: 'Generate a new AI changelog from fixed reports in a time window.' },
  { id: 'batch', label: 'Next to ship', description: 'The approved fixes that merge together now or next: their review and tests, database changes, and the deploy after them.' },
  { id: 'store', label: 'App stores', description: 'Store listing checks, the pre-submission checklist, and store reviews filed as reports.' },
])

export const PROJECTS_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Workspace posture — app count, ingest coverage, SDK heartbeats, and recommended next steps.',
  },
  {
    id: 'list',
    label: 'Your apps',
    description: 'Switch context, mint keys, send test reports, and inspect per-app SDK health.',
  },
  {
    id: 'create',
    label: 'New app',
    description: 'Add an app or environment — API keys and its inbox follow on the list tab.',
  },
])

export const NOTIFICATIONS_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Messages your bug reporters see in the widget: how many, how recent, and whether updates are on.',
  },
  {
    id: 'inbox',
    label: 'Sent',
    description: 'Every update sent to a reporter, newest first; open one to see exactly what the widget received.',
  },
  {
    id: 'outbox',
    label: 'How they hear back',
    description: 'Email and push switches, message wording, and updates waiting for your review.',
  },
  {
    id: 'setup',
    label: 'Setup',
    description: 'Whether reporter notifications are enabled and how messages reach the widget.',
  },
])

// No Overview tab: the banner states the posture and the readout sits at the page foot.
// Recurring patterns first: they are what the page asks you to act on.
// Ids are unchanged (?tab=clusters, ?tab=lessons, ?tab=query keep working).
export const LESSONS_TABS = tabs([
  { id: 'clusters', label: 'Recurring patterns', description: 'Bugs that keep coming back with the same cause, each with a suggested rule.' },
  { id: 'lessons',  label: 'Rules in use', description: 'Rules Mushi Mushi follows when it diagnoses and fixes a new report.' },
  { id: 'query',    label: 'Try a change', description: 'Paste a change and see which rules would apply to it.' },
])

export const SCREENS_VIEWS = tabs([
  { id: 'overview', label: 'Overview' },
  { id: 'checks', label: 'Past checks' },
  { id: 'add', label: 'Add screens' },
])

export const RECIPE_VIEWS = tabs([{ id: 'list', label: 'List' }, { id: 'diagram', label: 'Diagram' }])

export const CREDITS_TABS = tabs([
  { id: 'bought', label: 'Your credits' },
  { id: 'pays', label: 'Who fixes and who pays' },
])

export const FEEDBACK_TABS = tabs([
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'shipped', label: 'Shipped' },
])

export const JUDGE_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture banner, workflow, and run-judge CTA.',
  },
  {
    id: 'trend',
    label: 'Trend',
    description: '12-week score sparkline, dimension bars, and distribution histogram.',
  },
  {
    id: 'evaluations',
    label: 'Evaluations',
    description: 'Per-report judge grades — filter disagreements or lowest scores.',
  },
  {
    id: 'prompts',
    label: 'Prompts',
    description: 'Prompt-version leaderboard ranked by mean judge score.',
  },
])

export const ITERATE_TABS = tabs([
  {
    id: 'runs',
    label: 'Runs',
    description: 'All producer/critic loops — Trigger queued runs, abort active ones, open detail drawer.',
  },
  {
    id: 'new',
    label: 'New Run',
    description: 'Queue a target URL with critic persona, score target, and iteration cap.',
  },
])

export const CI_VIEWS = tabs([
  { id: 'now', label: 'Now' },
  { id: 'machines', label: 'Machines' },
  { id: 'cost', label: 'Speed and cost' },
  { id: 'settings', label: 'Settings' },
])

export const MCP_PAGE_TABS = tabs([
  {
    id: 'overview',
    label: 'Overview',
    description: 'Whether your editor is connected, which keys it has, and what to do next.',
  },
  {
    id: 'setup',
    label: 'Setup',
    description: 'Make a key, copy the snippet, and check that your editor sees the Mushi Mushi tools.',
  },
  {
    id: 'catalog',
    label: 'Catalog',
    description: 'Every tool, resource and prompt your editor can use, and which are on by default.',
  },
  {
    id: 'examples',
    label: 'Examples',
    description: 'Real agent asks you can paste into Cursor or Claude Desktop today.',
  },
])

export const INVENTORY_TABS = tabs([
  { id: 'stories', label: 'Stories' },
  { id: 'tree', label: 'All actions' },
  { id: 'gates', label: 'Code checks' },
  { id: 'discovery', label: 'Discovery' },
  { id: 'yaml', label: 'Map file' },
])

/** Routes first and the default (2026-11-21): the overview and the switches are what the page is for. */
export const PROVIDERS_TABS = tabs([
  { id: 'routes', label: 'Routes' },
  { id: 'providers', label: 'Providers' },
  { id: 'spend', label: 'Spend' },
  { id: 'history', label: 'History' },
])
