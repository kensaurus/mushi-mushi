/**
 * FILE: apps/admin/src/lib/navRegistry.ts
 * PURPOSE: Single source of truth for operator-console navigation metadata —
 *          sidebar labels, section grouping, command-palette entries, and
 *          Check sub-group taxonomy. Layout.tsx attaches icons; consumers
 *          import derived lists from here so paths never drift.
 *
 * OVERVIEW:
 * - NAV_REGISTRY: every sidebar + palette route with IA flags
 * - NAV_SECTION_META: the Advanced sections, one per step of the vibe-coding
 *   cycle (ADR 0027): 1 Connect, 2 Bugs, 3 Fix, 4 Verify, 5 Ship & watch,
 *   then Account
 * - CHECK_SUB_GROUPS: progressive-disclosure buckets inside Check (Advanced)
 * - buildStageRoutes / buildStaticRoutes: derived exports for pdca + palette
 *
 * NAMING (Oct 2026 navigation pass): labels are plain words. Every name a
 * page used to have stays in `paletteKeywords`, so a search for the old name
 * ("Judge", "Drift", "Recipe", "Iterate", "Action Inbox", …) still finds it.
 *
 * DEPENDENCIES: pdca.ts (PdcaStageId type only)
 */

import { isConsentFocusPath } from './focusMode'
import { legacyHubRoutes } from './pageHubs'
import type { PdcaStageId } from './pdca'
import { DEFAULT_SKILL_SOURCE } from './skillSource'
import type { FeatureFlag } from './useEntitlements'

export type NavSectionId = 'start' | 'plan' | 'do' | 'check' | 'act' | 'workspace'

export type CheckSubGroupId = 'system-health' | 'ci' | 'quality-gates'

type PaletteGroup = 'Start' | 'Plan' | 'Do' | 'Check' | 'Act' | 'Workspace'

/** Icon keys resolved to components in Layout.tsx */
export type NavIconKey =
  | 'bolt'
  | 'connect'
  | 'dashboard'
  | 'inbox'
  | 'chat'
  | 'reports'
  | 'content'
  | 'qa-coverage'
  | 'story'
  | 'graph'
  | 'explore'
  | 'queue'
  | 'shield'
  | 'shield-check'
  | 'fixes'
  | 'git'
  | 'fine-tuning'
  | 'judge'
  | 'health'
  | 'audit'
  | 'gauge'
  | 'cost'
  | 'lessons'
  | 'drift'
  | 'anomalies'
  | 'releases'
  | 'intelligence'
  | 'globe'
  | 'external-link'
  | 'iterate'
  | 'skills'
  | 'catalog'
  | 'pipeline'
  | 'source'
  | 'integrations'
  | 'mcp'
  | 'terminal'
  | 'key'
  | 'bell'
  | 'projects'
  | 'members'
  | 'settings'
  | 'rewards'
  | 'billing'
  | 'sso'
  | 'compliance'
  | 'storage'
  | 'query'
  | 'user'
  | 'activity'
  | 'overview'
  | 'mic'
  | 'sliders'
  | 'camera'

/** What a page is for; see NavRegistryEntry.kind. */
type NavPageKind = 'status' | 'list' | 'detail' | 'settings' | 'workspace'

export interface NavRegistryEntry {
  id: string
  path: string
  /** Sidebar + palette primary label — plain words, no internal jargon. */
  label: string
  /**
   * What the page is for (console IA, r13 "one job per view"): 'status' pages show state and the
   * next action and set nothing up (check:status-forms); 'settings' pages hold the setup;
   * 'list' pages are queues of items; 'detail' is one item; 'workspace' is a tool whose
   * controls are the job (SQL, prompts, the graph).
   */
  kind: NavPageKind
  sectionId: NavSectionId
  /** PDCA stage for chip + sidebar badge — omit for Start / Workspace */
  pdcaStage?: PdcaStageId
  checkSubGroup?: CheckSubGroupId
  iconKey: NavIconKey
  requiresFeature?: FeatureFlag
  requiresAdvancedMode?: boolean
  superAdmin?: boolean
  /**
   * Mushi-operator-only (entitlements `operator`): company dashboards like
   * /growth, and since 2026-11-11 the operator cockpit (ADR 0052): pages about
   * Mushi Mushi's own machinery (processing jobs, triage grading, prompts,
   * agent skills, CI runners, Mushi's health) or the local-agent studios. A
   * builder's sidebar, More pages and ⌘K leave them out; OPERATOR_ROUTES are
   * also guarded in App.tsx.
   */
  operatorOnly?: boolean
  /** false = palette-only utility route */
  inSidebar?: boolean
  paletteDescription: string
  /** Search aliases. Must include every former label of the page. */
  paletteKeywords: string[]
  paletteGroup?: PaletteGroup
}

export const CHECK_SUB_GROUPS: Record<
  CheckSubGroupId,
  { title: string; hint: string }
> = {
  // Three plain buckets (owner, 2026-11-19: "group … so it's easier to read"):
  // what checks YOUR app, what runs YOUR builds, and Mushi Mushi's own
  // health and AI quality. Ids kept so saved state and tests stay valid.
  'system-health': {
    title: 'Your app',
    hint: 'Is your app sound: scheduled tests, user stories, audits, its blueprint, design tokens, content and a first-time user test.',
  },
  ci: {
    title: 'Builds & tests (CI)',
    hint: 'Where your GitHub Actions jobs run, what failed and why, and what slows your fixes down.',
  },
  'quality-gates': {
    title: 'Mushi Mushi itself',
    hint: 'Mushi Mushi’s own health, AI providers, and how good its diagnoses are: grading, lessons and prompts.',
  },
}

export const NAV_SECTION_META: Record<
  NavSectionId,
  {
    title: string
    /** Position in the vibe-coding cycle (ADR 0027); the rail shows it as the
     *  section glyph. Account has none: it sits outside the cycle. */
    step?: number
    /** PDCA stage: colours the glyph and maps the section to its stage chip. */
    stage?: 'P' | 'D' | 'C' | 'A'
    /** Required: the collapsed rail has no room for a section label, so this
     *  is the only explanation a user gets. A missing hint yields a
     *  title-only flyout and an empty aria-describedby target — the exact
     *  contract nav-rail.test.tsx exists to hold. */
    hint: string
    defaultCollapsed?: boolean
  }
> = {
  start: {
    // Not "Connect": that is also the page's name, so More pages read
    // "Connect › Connect" and the breadcrumb "1 · Connect › Connect"
    // (owner, 2026-11-28: "uiux is confusing").
    title: 'Set up & connect',
    step: 1,
    hint: 'Install Mushi Mushi in your app and connect your editor, your tools and your coding agents.',
    defaultCollapsed: true,
  },
  plan: {
    // Not "Bugs", the name of its main page ("2 · Bugs › Bugs").
    title: 'Find & sort bugs',
    step: 2,
    stage: 'P',
    hint: 'Your home page and the bugs your users and monitoring send in, sorted and grouped.',
  },
  do: {
    title: 'Fix',
    step: 3,
    stage: 'D',
    hint: 'Every fix in one queue: what needs you, what is being written and what merged.',
  },
  check: {
    title: 'Verify',
    step: 4,
    stage: 'C',
    hint: 'Prove the app works before you ship: scheduled tests, audits, Mushi Mushi’s own health, and how good the AI’s diagnoses are.',
  },
  act: {
    title: 'Ship & watch',
    step: 5,
    stage: 'A',
    hint: 'Ship it and keep watching: all your apps, releases, what reporters hear back and research.',
  },
  workspace: {
    title: 'Account',
    hint: 'Settings, team, apps, plugins, billing and admin tools — outside the bug-fix cycle.',
    defaultCollapsed: true,
  },
}

/** Canonical registry — keep lock-step with App.tsx routes. */
export const NAV_REGISTRY: NavRegistryEntry[] = [
  // ── 1 · Connect ───────────────────────────────────────────────────────────
  {
    id: 'nav:onboarding',
    path: '/onboarding',
    kind: 'settings',
    label: 'Set up',
    sectionId: 'start',
    iconKey: 'bolt',
    paletteDescription: 'Four steps: name your app, make an app key, add the report button, send a test report.',
    paletteKeywords: ['get started', 'setup', 'install', 'quickstart', 'first run', 'widget', 'snippet', 'project'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:connect',
    path: '/connect',
    kind: 'settings',
    label: 'Connect',
    sectionId: 'start',
    iconKey: 'connect',
    paletteDescription: 'Wire up your editor and app: SDK install, MCP for Cursor/Claude, upgrade PRs.',
    paletteKeywords: ['connect & update', 'install', 'sdk', 'upgrade', 'update', 'mcp', 'cursor', 'npm', 'package', 'editor'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:integrations',
    path: '/integrations/config',
    kind: 'settings',
    label: 'Integrations',
    sectionId: 'start',
    iconKey: 'integrations',
    paletteDescription: 'Connect services: Slack, Sentry, GitHub, Linear, Discord — tokens, webhooks, health.',
    paletteKeywords: ['slack', 'discord', 'github', 'sentry', 'linear', 'stripe', 'webhook', 'connect', 'plug', 'integrations', 'services'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:mcp',
    path: '/mcp',
    kind: 'settings',
    label: 'Editor agents',
    sectionId: 'start',
    iconKey: 'mcp',
    paletteDescription: 'Connect Cursor, Claude and other coding agents to this app through MCP.',
    paletteKeywords: ['mcp', 'agent help', 'claude', 'cursor', 'agent', 'tools', 'context', 'windsurf', 'editor'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:skills',
    path: '/skills',
    kind: 'list',
    operatorOnly: true,
    label: 'Agent skills',
    sectionId: 'start',
    iconKey: 'skills',
    paletteDescription: 'Browse agent skills, track the runs that use them, and sync skill sources.',
    paletteKeywords: ['skills', 'skill pipelines', 'skill catalog', 'kenji skills', 'handoff', 'catalog', DEFAULT_SKILL_SOURCE],
    paletteGroup: 'Start',
  },
  // ── 2 · Bugs ──────────────────────────────────────────────────────────────
  {
    id: 'nav:dashboard',
    path: '/dashboard',
    kind: 'status',
    label: 'Home',
    sectionId: 'plan',
    iconKey: 'dashboard',
    paletteDescription: 'Summary for the selected app: open bugs, fixes in progress, setup and recent activity.',
    // "Is my app healthy?" lands here: Home carries the app's health strip;
    // Mushi health (/health) is Mushi's own AI calls and jobs (P6).
    paletteKeywords: ['dashboard', 'home', 'overview', 'kpi', 'metrics', 'loop', 'landing', 'summary', 'uptime', 'is my app up', 'app status', 'availability', 'monitoring', 'incidents'],
    paletteGroup: 'Plan',
  },
  {
    // Spec §3.2: each promise's numbers for your users and for everyone, with target, window and
    // when the data is from. The Judge page's Promise health is operator only.
    id: 'nav:promises',
    path: '/promises',
    kind: 'status',
    label: 'Promises',
    sectionId: 'plan',
    iconKey: 'judge',
    paletteDescription: 'The seven promises of the experience promise: each number, for your users and for everyone, against its target.',
    paletteKeywords: ['promises', 'promise health', 'north star', 'experience promise', 'n1', 'n7', 'targets', 'metrics'],
    paletteGroup: 'Plan',
  },
  {
    id: 'nav:reports',
    path: '/reports',
    kind: 'list',
    label: 'Bugs',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'reports',
    paletteDescription: 'Every bug report from your users — search, filter, sort and open one to fix it.',
    paletteKeywords: ['reports', 'bugs to fix', 'bug reports', 'triage', 'complaints', 'issues', 'incidents', 'tickets'],
    paletteGroup: 'Plan',
  },
  {
    // Owner's North Star UI spec (2026-12-14, P3): Signals is a top-level row. Review r4 P2-11b: it is
    // its own route, /signals, headed Signals (ReportsPage forcedView); /reports?view=signals redirects.
    id: 'nav:signals',
    path: '/signals',
    kind: 'list',
    label: 'Signals',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'anomalies',
    paletteDescription: 'What nobody reported: rage and dead clicks, code-audit guesses, and which sources are collecting.',
    paletteKeywords: ['signals', 'machine guesses', 'rage clicks', 'dead clicks', 'weak signals', 'code audit findings', 'promote to bug'],
    paletteGroup: 'Plan',
  },
  {
    id: 'nav:graph',
    path: '/graph',
    kind: 'workspace',
    label: 'Bug clusters',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'graph',
    paletteDescription: 'Bugs grouped by shared cause, so one fix can close several reports.',
    paletteKeywords: ['graph', 'cluster', 'dedup', 'duplicates', 'fingerprint', 'similar bugs', 'root cause', 'network'],
    paletteGroup: 'Plan',
  },
  {
    id: 'nav:voice',
    path: '/voice',
    kind: 'workspace',
    label: 'Voice reports',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'mic',
    paletteDescription: 'Talk a bug or a fix request from your phone; confirm the transcript; the draft PR comes back as a push.',
    paletteKeywords: ['voice', 'mic', 'microphone', 'record', 'dictate', 'phone', 'audio', 'telegram', 'push', 'notify', 'pwa'],
    paletteGroup: 'Plan',
  },
  {
    id: 'nav:anti-gaming',
    path: '/anti-gaming',
    kind: 'list',
    label: 'Spam & abuse',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'shield',
    paletteDescription: 'Catch spam, duplicate submissions and testers gaming the rewards.',
    paletteKeywords: ['anti-gaming', 'anti gaming', 'spam', 'abuse', 'collusion', 'rate limit', 'fraud', 'dupes'],
    paletteGroup: 'Plan',
  },
  // ── 3 · Fix ───────────────────────────────────────────────────────────────
  {
    id: 'nav:fixes',
    path: '/fixes',
    kind: 'list',
    label: 'Fixes',
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'fixes',
    // ADR 0075 batch 2: the one merge queue. To-do (/inbox) retired into its Queue; its former names stay searchable.
    paletteDescription: 'Every fix in one list: what needs you, what a coding agent is writing, and what merged.',
    paletteKeywords: ['to-do', 'todo', 'to do', 'action inbox', 'inbox', 'needs you', 'queue', 'merge queue', 'fixes ready', 'pull request', 'pr', 'patch', 'diff', 'merge', 'codex', 'llm', 'agent', 'drafts'],
    paletteGroup: 'Do',
  },
  {
    // Owner's North Star UI spec (2026-12-14, §3.4): the held fixes that shipped with no person
    // deciding, read riskiest first. It was Fixes › Shipped past a hold; that view opens this page.
    id: 'nav:sign-offs',
    path: '/sign-offs',
    kind: 'list',
    label: 'Sign-offs',
    sectionId: 'do',
    iconKey: 'shield-check',
    paletteDescription: 'Held fixes that shipped with nobody deciding: read the ones that failed after shipping and the high-risk ones first.',
    paletteKeywords: ['sign-offs', 'sign off', 'signoff', 'held fixes', 'shipped past a hold', 'holds', 'read the diff', 'decide', 'review'],
    paletteGroup: 'Do',
  },
  {
    // ADR 0088: merges and fixes an API key asked for wait here for a person.
    // The server links here (approvals?id=…); searchable, not a sidebar entry.
    id: 'nav:approvals',
    path: '/approvals',
    kind: 'list',
    label: 'Waiting for your OK',
    inSidebar: false,
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'fixes',
    paletteDescription: 'Merges and fixes a coding agent or the CLI asked for. Nothing runs until you approve it.',
    paletteKeywords: ['approvals', 'approve', 'decline', 'waiting', 'ok', 'confirm', 'agent asked', 'mcp', 'merge request', 'human in the loop'],
    paletteGroup: 'Do',
  },
  {
    id: 'nav:pipeline',
    path: '/fixes?view=pipeline',
    kind: 'list',
    label: 'Fix progress',
    // A view of Fixes now (ADR 0075 batch 2; lib/pageHubs.ts FIXES_HUB): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'pipeline',
    paletteDescription: 'Every bug from report to deploy as one picture: what is stuck where, why, and one-click fixes.',
    paletteKeywords: ['pipeline', 'progress', 'stuck', 'funnel', 'release train', 'merge queue', 'ci red', 'conflict', 'triage', 'retry', 'blocked', 'workers', 'local worker', 'lanes', 'mushi work'],
    paletteGroup: 'Do',
  },
  {
    id: 'nav:repo',
    path: '/fixes?view=prs',
    kind: 'list',
    label: 'Pull requests',
    // A view of Fixes now (ADR 0075 batch 2): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'git',
    paletteDescription: 'Every fix branch and pull request in your connected GitHub repo, with CI status.',
    paletteKeywords: ['repo', 'repository', 'branch', 'branches', 'git', 'github', 'pr', 'prs', 'pull request', 'pull requests', 'mergeable', 'ci', 'checks', 'merge', 'activity'],
    paletteGroup: 'Do',
  },
  {
    id: 'nav:explore',
    path: '/explore',
    kind: 'workspace',
    label: 'Code map',
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'explore',
    paletteDescription: 'Map, ask questions about, and tour your indexed repository.',
    paletteKeywords: ['explore', 'codebase', 'atlas', 'understand', 'architecture', 'ask', 'tour', 'domains', 'codebase map'],
    paletteGroup: 'Do',
  },
  {
    id: 'nav:ux-runs',
    path: '/ux-runs',
    kind: 'list',
    operatorOnly: true,
    label: 'UX runs',
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'camera',
    paletteDescription: 'Your coding agent worked through every screen; see which were improved, rolled back or moved by another fix, with before/after screenshots.',
    paletteKeywords: ['ux', 'ux runs', 'ui', 'screens', 'screenshots', 'before after', 'agent', 'mushi ux', 'visual', 'accessibility'],
    paletteGroup: 'Do',
  },
  {
    // Plan 025 P1 / ADR 0072: how the app got better, release by release. For every builder (not
    // operator-only like UX runs): releases, fixed bugs and pinned screens are the founder's own.
    id: 'nav:timeline',
    path: '/fixes?view=timeline',
    kind: 'list',
    label: 'Timeline',
    // A view of Fixes now (ADR 0075 batch 2): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'releases',
    paletteDescription: 'Release by release: bugs fixed, screens improved, scores, AI cost, and a before/after of every screen.',
    paletteKeywords: ['timeline', 'history', 'before after', 'filmstrip', 'releases', 'screenshots', 'baseline', 'compare', 'progress', 'cost'],
    paletteGroup: 'Do',
  },
  {
    id: 'nav:iterate',
    path: '/iterate',
    kind: 'list',
    operatorOnly: true,
    label: 'Improvement runs',
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'iterate',
    paletteDescription: 'Runs where one AI drafts a change and a second AI critiques it until it passes — for fixes, prompts and tests.',
    paletteKeywords: ['iterate', 'pdca', 'improve', 'loop', 'producer critic', 'runs'],
    paletteGroup: 'Do',
  },
  // ── 4 · Verify (sub-grouped in Advanced sidebar) ──────────────────────────
  {
    id: 'nav:qa-coverage',
    path: '/qa-coverage',
    kind: 'status',
    label: 'Scheduled tests',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'qa-coverage',
    paletteDescription: 'Browser tests of your user stories that run on a schedule and alert when one breaks.',
    paletteKeywords: ['qa coverage', 'qa', 'playwright', 'stories', 'coverage', 'test', 'tests'],
    paletteGroup: 'Check',
  },
  {
    // Owner 2026-11-30: every screen of an app and Claude's review of it, in the
    // sidebar for every builder (ADR 0069 amended): the check a founder runs
    // most, made from the user's side (set up → run → see it → fix → check).
    id: 'nav:screens',
    path: '/screens',
    kind: 'status',
    label: 'Screens',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'camera',
    paletteDescription: "Your app's screens on one map, each with Claude's review beside it and which pages the check reached; download them all; compare with the last check.",
    paletteKeywords: ['screens', 'screenshots', 'ui review', 'design review', 'emulator', 'zip', 'site map', 'claude review', 'ux'],
    paletteGroup: 'Check',
  },
  {
    // ADR 0095 (owner 2026-12-02): the security check for Supabase apps, in the
    // sidebar for every builder (ADR 0069 amended again): prove it's open, fix
    // it, prove it's closed.
    id: 'nav:security',
    path: '/security',
    kind: 'status',
    label: 'Security',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'shield-check',
    paletteDescription: "What your Supabase data leaves open (row level security, policies, buckets, secret keys), proven by a live test, fixed by a migration PR and re-tested until it's closed.",
    paletteKeywords: ['security', 'security check', 'rls', 'row level security', 'policies', 'supabase', 'anon key', 'service role', 'leak', 'exposed data', 'storage bucket', 'scan'],
    paletteGroup: 'Check',
  },
  {
    // Journey optimizer (ADR 0058): how people move through the app and what in the site map gets in their way.
    id: 'nav:journeys',
    path: '/journeys',
    kind: 'status',
    label: 'Journey optimizer',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'explore',
    paletteDescription: 'A map of how people move through your app: dead ends, pages people leave from, duplicate pages and pages nothing links to, each with a fix to hand your coding agent.',
    paletteKeywords: ['journey', 'journeys', 'journey optimizer', 'user journey', 'user flow', 'flow map', 'site map', 'sitemap', 'navigation', 'dead end', 'drop-off', 'exit rate', 'duplicate page', 'orphan page', 'information architecture', 'ia', 'ux'],
    paletteGroup: 'Plan',
  },
  {
    // Fresh-eyes runs (ADR 0053): a tab of UX runs called "Fresh eyes" until 2026-10-28.
    id: 'nav:first-user-test',
    path: '/first-user-test',
    kind: 'status',
    label: 'First-time user test',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'user',
    paletteDescription: 'An AI that has never seen your app tries to sign up and use it; see where a new user gets stuck and how long it takes.',
    paletteKeywords: ['fresh eyes', 'first-time user', 'first time user', 'first-time user test', 'onboarding test', 'new user test', 'new user', 'first run', 'sign up test', 'signup test', 'time to first value', 'ttfv', 'first impression'],
    paletteGroup: 'Check',
  },
  {
    // Project personas (ADR 0073): who a first-time user test plays, and whether it may sign up.
    id: 'nav:personas',
    path: '/personas',
    kind: 'list',
    label: 'Personas',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'members',
    paletteDescription: 'The kinds of people a first-time user test plays: their device, language, needs, patience and AI budget, and test accounts for your sign-up.',
    paletteKeywords: ['personas', 'persona', 'user persona', 'visitor profile', 'test persona', 'accessibility persona', 'screen reader', 'test accounts', 'test account hook'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:inventory',
    path: '/inventory',
    kind: 'status',
    label: 'User stories',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'story',
    requiresFeature: 'inventory_v2',
    requiresAdvancedMode: true,
    paletteDescription: 'The things users can do in your app, found by crawling it, and which ones broke.',
    paletteKeywords: ['stories', 'inventory', 'discovery', 'crawl', 'user stories'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:checks',
    path: '/checks',
    kind: 'status',
    // "Health" since the owner's North Star UI spec (2026-12-14, P3): the top-level row every other
    // check and app page sits under. "Checks" stays a search alias.
    label: 'Health',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'shield-check',
    paletteDescription: 'Every automatic check on this app in one place: scheduled tests, audits, user stories, design, content, AI diagnosis quality and Mushi Mushi’s own health.',
    paletteKeywords: ['checks', 'verify', 'quality', 'health', 'app health', 'is my app ok', 'audit', 'tests', 'qa'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:fullstack-audit',
    path: '/fullstack-audit',
    kind: 'status',
    operatorOnly: true,
    label: 'Full-stack audit',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'shield-check',
    paletteDescription: 'End-to-end audit across frontend, API, and database.',
    paletteKeywords: ['full-stack audit', 'audit', 'fullstack', 'fe', 'be', 'schema'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:recipe',
    path: '/recipe',
    kind: 'status',
    label: 'App blueprint',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'pipeline',
    paletteDescription: 'What this app is built from — database, design system, routes, CI, deploy, env and integrations — and what changed.',
    paletteKeywords: ['recipe', 'app recipe', 'blueprint', 'stack', 'design system', 'tokens', 'gates', 'ci', 'deploy', 'env', 'integrations', 'manifest', 'mushi.recipe.json'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:ci',
    path: '/ci',
    kind: 'status',
    operatorOnly: true,
    label: 'CI runners',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'ci',
    iconKey: 'gauge',
    paletteDescription: 'Where your tests run, how long they wait for a machine, and what slows your fixes down.',
    paletteKeywords: ['ci', 'ci runners', 'runners', 'self-hosted', 'github actions', 'actions', 'queue', 'build queue', 'test machine', 'runner', 'slow ci', 'jobs'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:providers',
    path: '/providers',
    kind: 'status',
    operatorOnly: true,
    // The shared AI provider accounts and model routes of every Kensaurus app
    // (kensaurus-ops on kenji, 2026-11-18). Operator only: route-guarded too.
    label: 'Providers & AI routes',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'cost',
    paletteDescription: 'The AI provider accounts behind every app: health and balance, spend against sales, the model each app tries first, and who changed what.',
    paletteKeywords: ['providers', 'ai providers', 'ai routes', 'model routes', 'routing', 'llm providers', 'provider health', 'balance', 'spend', 'margin', 'kensaurus', 'provider watch', 'models'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:health',
    path: '/health',
    kind: 'status',
    operatorOnly: true,
    // Mushi's own AI calls and background jobs, not the user's app (pattern
    // P6, console journeys 2026-10-27). The app's uptime and errors are on
    // Home. "app health" stays a keyword: every former label must.
    label: 'Mushi Mushi health',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'health',
    paletteDescription: 'Is Mushi Mushi itself working: its AI calls and background jobs. Also your code size, schema changes and unusual spikes.',
    paletteKeywords: ['app health', 'health', 'mushi health', 'status', 'ai calls', 'llm', 'cron', 'background jobs', 'verification hub'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:design',
    path: '/design',
    kind: 'status',
    operatorOnly: true,
    label: 'Design system',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'sliders',
    paletteDescription: 'Design tokens, contrast pairs, type scale and the deviance score for off-token code; token and rule edits open a draft PR.',
    paletteKeywords: ['design', 'design system', 'tokens', 'dtcg', 'colors', 'contrast', 'typography', 'spacing', 'radius', 'deviance', 'off-token', 'rules'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:content',
    path: '/content',
    kind: 'status',
    label: 'Content checks',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'system-health',
    iconKey: 'content',
    paletteDescription: 'Review AI-generated and user-submitted content flagged as wrong or low quality.',
    paletteKeywords: ['content qa', 'content', 'qa', 'quality', 'moderation'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:judge',
    path: '/judge',
    kind: 'status',
    operatorOnly: true,
    label: 'Triage grading',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'judge',
    paletteDescription: 'A second AI grades how well each bug was diagnosed (severity, category, cause) and flags where it disagrees with the first.',
    paletteKeywords: ['fix grading', 'judge', 'score', 'eval', 'quality', 'grade', 'grading', 'verification', 'llm-as-judge'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:lessons',
    path: '/lessons',
    kind: 'list',
    label: 'Lessons',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'lessons',
    paletteDescription: 'Patterns learned from past bugs and fixes.',
    paletteKeywords: ['lessons', 'learned', 'patterns'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:prompt-lab',
    path: '/prompt-lab',
    kind: 'workspace',
    operatorOnly: true,
    label: 'AI prompts',
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'fine-tuning',
    paletteDescription: 'Edit and compare the prompts that turn bug reports into pull requests.',
    paletteKeywords: ['prompt lab', 'prompt', 'llm', 'model', 'ai', 'tuning', 'evals', 'template', 'system prompt'],
    paletteGroup: 'Check',
  },
  // ── 5 · Ship & watch ──────────────────────────────────────────────────────
  {
    id: 'nav:portfolio',
    path: '/portfolio',
    kind: 'status',
    label: 'Apps',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'overview',
    paletteDescription: 'Every app in this team side by side: setup state, open bugs, SDK version and problems to fix once across apps.',
    paletteKeywords: ['portfolio', 'all apps', 'apps', 'fix once', 'sdk skew', 'sdk version', 'radar', 'holes', 'team', 'organization'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:releases',
    path: '/releases',
    kind: 'status',
    label: 'Releases',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'releases',
    paletteDescription: 'Shipped releases with reporter credit.',
    paletteKeywords: ['releases', 'changelog', 'ship', 'deploy'],
    paletteGroup: 'Act',
  },
  {
    // The Ops hub (docs/execplans/ops-hub-slack.md): every app's payments,
    // releases and alerts, and the team's own Slack bot. A product page for
    // every team (each connects its own bot), not an operator page.
    id: 'nav:ops',
    path: '/ops',
    kind: 'status',
    label: 'Ops',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'bell',
    paletteDescription: "Payments, releases and alerts from every app in one feed, which app is not reporting, and your team's Slack bot.",
    paletteKeywords: ['ops', 'ops hub', 'payments', 'sales', 'revenue', 'releases', 'deploys', 'alerts', 'incidents', 'slack bot', 'slash command', 'uptime', 'is everything connected'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:notifications',
    path: '/notifications',
    kind: 'list',
    label: 'Reporter updates',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'bell',
    paletteDescription: 'The updates your bug reporters see in the widget: classified, fixed, replied.',
    paletteKeywords: ['notifications', 'reporter notifications', 'reporter updates', 'widget messages', 'alert routing'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:research',
    path: '/research',
    kind: 'workspace',
    operatorOnly: true,
    label: 'Research',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'globe',
    paletteDescription: 'Pull web pages and docs (via Firecrawl) into a fix so it uses current information.',
    paletteKeywords: ['research', 'firecrawl', 'web search', 'docs', 'scrape', 'crawl', 'knowledge'],
    paletteGroup: 'Act',
  },
  // ── Account ───────────────────────────────────────────────────────────────
  {
    id: 'nav:credits',
    path: '/credits',
    kind: 'status',
    label: 'Spend credits',
    sectionId: 'workspace',
    iconKey: 'cost',
    paletteDescription: 'Expiring Cursor and Firecrawl credits, and a switch for every way Mushi Mushi can spend them finding and fixing bugs.',
    paletteKeywords: ['credits', 'spend credits', 'spend down', 'spend-down', 'expiring credits', 'cursor credits', 'firecrawl credits', 'usage', 'site watch', 'review changes', 'budget'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:settings',
    path: '/settings',
    kind: 'settings',
    label: 'Settings',
    sectionId: 'workspace',
    iconKey: 'settings',
    paletteDescription: 'Project settings: your AI keys, alerts, web research, voice and health check.',
    paletteKeywords: ['settings', 'config', 'api key', 'api keys', 'ai keys', 'your ai keys', 'byok', 'bring your own key', 'anthropic', 'openai', 'keys', 'preferences', 'firecrawl', 'web tools', 'web research', 'browserbase', 'cloud browser', 'voice', 'voice reports', 'sdk', 'sdk & connection', 'install widget', 'test bug', 'debug logging', 'health check', 'theme', 'branding'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:team',
    path: '/team',
    kind: 'settings',
    label: 'Team',
    sectionId: 'workspace',
    iconKey: 'members',
    paletteDescription: 'Your team in one place: members, billing, AI spend, audit log, single sign-on, compliance and storage.',
    paletteKeywords: ['team', 'organization', 'members', 'billing', 'spend', 'cost', 'audit', 'sso', 'compliance', 'storage', 'workspace'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:projects',
    path: '/projects',
    kind: 'list',
    label: 'Manage apps',
    sectionId: 'workspace',
    iconKey: 'projects',
    paletteDescription: 'Create, rename and archive apps (projects), and see their keys and setup.',
    paletteKeywords: ['projects', 'apps', 'create project', 'new app', 'delete project', 'delete app', 'archive', 'rename', 'sdk key', 'ingest key', 'team', 'members', 'organisation', 'workspace'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:queue',
    path: '/queue',
    kind: 'status',
    operatorOnly: true,
    label: 'Processing jobs',
    sectionId: 'workspace',
    iconKey: 'queue',
    paletteDescription: 'Background jobs that read and sort new reports; retry the ones that failed.',
    paletteKeywords: ['failed events', 'queue', 'dlq', 'dead letter', 'retry', 'failures', 'pipeline', 'jobs'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:rewards',
    path: '/rewards',
    kind: 'list',
    label: 'Tester rewards',
    sectionId: 'workspace',
    iconKey: 'rewards',
    paletteDescription: 'Points, tiers and payouts for the people who report bugs.',
    paletteKeywords: ['rewards', 'tester', 'testers', 'tester rewards', 'bounty', 'wallet', 'points'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:query',
    path: '/query',
    kind: 'workspace',
    operatorOnly: true,
    label: 'SQL query',
    sectionId: 'workspace',
    iconKey: 'query',
    paletteDescription: 'Run read-only SQL against your project schema.',
    paletteKeywords: ['query', 'sql', 'postgres', 'ad-hoc', 'data', 'explorer'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:users',
    path: '/users',
    kind: 'list',
    label: 'All users',
    sectionId: 'workspace',
    iconKey: 'user',
    superAdmin: true,
    paletteDescription: 'Operator-only user directory.',
    paletteKeywords: ['users', 'operators', 'directory'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:feedback',
    path: '/feedback',
    kind: 'list',
    label: 'Help & support',
    sectionId: 'workspace',
    iconKey: 'chat',
    paletteDescription: 'Ask the Mushi Mushi team for help and read their replies to feedback you sent.',
    paletteKeywords: ['support', 'feedback', 'help', 'contact', 'bug', 'request'],
    paletteGroup: 'Workspace',
  },
  // ── Palette-only utility routes ───────────────────────────────────────────
  {
    id: 'nav:overview',
    path: '/portfolio?view=apps',
    kind: 'status',
    label: 'Overview',
    // A view of Apps now (ADR 0069; Home's until then): searchable, not a sidebar entry. Named
    // Overview so "All apps" means only /portfolio (ADR 0027).
    inSidebar: false,
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'overview',
    paletteDescription: 'Last 7 days for every app in this team: sessions, users and open bugs, with links into each app.',
    paletteKeywords: ['overview', 'app activity', 'portfolio view', 'all projects', 'activity', 'sessions', 'consolidated'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:connections',
    path: '/portfolio?view=connections',
    kind: 'status',
    label: 'Connections',
    // A view of Apps (owner, 2026-12-01): searchable, not a sidebar entry. Home links here when an app needs attention.
    inSidebar: false,
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'integrations',
    paletteDescription: "Every app's GitHub, Sentry, fix agent and Screens captures, with one button to fix each problem.",
    paletteKeywords: ['connections', 'health', 'github access', 'reconnect', 'integrations', 'all apps', 'needs attention', 'set it up', 'screens capture'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:code-health',
    path: '/health?view=code',
    kind: 'status',
    label: 'Code size',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'gauge',
    paletteDescription: 'Bundle-size trends and very large files, pushed from your repo’s CI.',
    paletteKeywords: ['code health', 'bundle', 'loc', 'god file', 'refactor', 'gzip', 'ci', 'budget', 'file size'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:drift',
    path: '/health?view=schema',
    kind: 'status',
    label: 'Schema changes',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'drift',
    paletteDescription: 'Your database schema compared with the last scan: dropped columns, missing access rules, unexpected changes.',
    paletteKeywords: ['drift', 'schema', 'backend', 'migration', 'database'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:anomalies',
    path: '/health?view=spikes',
    kind: 'status',
    label: 'Unusual spikes',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'check',
    pdcaStage: 'check',
    checkSubGroup: 'quality-gates',
    iconKey: 'anomalies',
    paletteDescription: 'Sudden jumps in errors or reports, including ones that started with a release.',
    paletteKeywords: ['anomalies', 'anomaly', 'spike', 'outlier', 'metrics'],
    paletteGroup: 'Check',
  },
  {
    id: 'nav:activity',
    path: '/portfolio?view=users',
    kind: 'status',
    label: 'User activity',
    // A view of Apps now (ADR 0069; Home's until then): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'activity',
    paletteDescription: 'Per-app activity — sessions, page views, identified vs. anonymous users, top routes.',
    paletteKeywords: ['activity', 'sessions', 'users', 'page views', 'analytics', 'dau', 'engagement'],
    paletteGroup: 'Act',
  },
  {
    // `/users` + `nav:users` are the operator-only signup directory below
    // (docs: apps/docs/content/admin/users.mdx), so the customer-facing
    // product-analytics page lives at `/analytics`.
    id: 'nav:analytics',
    path: '/portfolio?view=funnels',
    kind: 'status',
    label: 'Users & funnels',
    // A view of Apps now (ADR 0069; Home's until then): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'gauge',
    paletteDescription: 'Product analytics from Mushi.track() — event volume, funnels, next-step paths, people, and weekly retention.',
    paletteKeywords: ['users & funnels', 'funnel', 'funnels', 'events', 'track', 'analytics', 'retention', 'paths', 'people', 'conversion', 'cohort'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:intelligence',
    path: '/portfolio?view=insights',
    kind: 'status',
    label: 'Weekly insights',
    // A view of Apps now (ADR 0069; Home's until then): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'intelligence',
    paletteDescription: 'A weekly plain-English report across your apps: what breaks most and who it hits.',
    paletteKeywords: ['intelligence', 'insights', 'analytics', 'trends', 'heatmap', 'cohort', 'weekly report'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:growth',
    path: '/portfolio?view=growth',
    kind: 'status',
    label: 'Growth',
    // A view of Apps now (ADR 0069; Home's until then): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'gauge',
    operatorOnly: true,
    paletteDescription: 'Operator-only company funnel — activated external projects per week, by signup source.',
    paletteKeywords: ['growth', 'funnel', 'signups', 'activation', 'activated', 'paid', 'source', 'operator'],
    paletteGroup: 'Act',
  },
  {
    id: 'nav:members',
    path: '/team?view=members',
    kind: 'settings',
    label: 'Team members',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'workspace',
    iconKey: 'members',
    requiresFeature: 'teams',
    paletteDescription: 'Invite teammates and manage their roles.',
    paletteKeywords: ['members', 'invite', 'team', 'organization', 'roles'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:billing',
    path: '/team?view=billing',
    kind: 'settings',
    label: 'Billing',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'workspace',
    iconKey: 'billing',
    paletteDescription: 'Plan, seats, invoices, and usage-based charges.',
    paletteKeywords: ['billing', 'stripe', 'plan', 'invoice', 'seats', 'usage', 'subscription', 'upgrade'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:cost',
    path: '/team?view=spend',
    kind: 'settings',
    label: 'AI spend',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'workspace',
    iconKey: 'cost',
    paletteDescription: 'What the AI behind diagnoses and fixes costs, by step and day.',
    paletteKeywords: ['llm cost', 'cost', 'llm', 'tokens', 'spend', 'usage'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:sso',
    path: '/team?view=sso',
    kind: 'settings',
    label: 'Single sign-on',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'workspace',
    iconKey: 'sso',
    requiresFeature: 'sso',
    paletteDescription: 'Single sign-on, SAML, and identity provider setup.',
    paletteKeywords: ['sso', 'saml', 'oidc', 'identity', 'login', 'auth'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:compliance',
    path: '/team?view=compliance',
    kind: 'settings',
    label: 'Compliance',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'workspace',
    iconKey: 'compliance',
    requiresFeature: 'soc2',
    paletteDescription: 'SOC 2, GDPR, and DSAR — evidence bundles and retention rules.',
    paletteKeywords: ['compliance', 'soc2', 'gdpr', 'dsar', 'privacy', 'retention', 'evidence', 'regulator'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:audit',
    path: '/team?view=audit',
    kind: 'settings',
    label: 'Activity log',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    // Every plan (ADR 0090); owners and admins read it.
    inSidebar: false,
    sectionId: 'workspace',
    iconKey: 'audit',
    paletteDescription: 'Who changed what in this console, and when. Owners and admins.',
    paletteKeywords: ['activity log', 'audit log', 'log', 'history', 'forensic', 'security', 'changes', 'who did what', 'mcp calls', 'export'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:storage',
    path: '/team?view=storage',
    kind: 'settings',
    label: 'Storage',
    // A view of a hub page now (Plan 021, lib/pageHubs.ts): searchable, not a sidebar entry.
    inSidebar: false,
    sectionId: 'workspace',
    iconKey: 'storage',
    paletteDescription: 'Bucket usage, screenshot retention, and data-lifecycle policies.',
    paletteKeywords: ['storage', 's3', 'bucket', 'screenshots', 'attachments', 'retention', 'lifecycle'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:setup-copilot',
    path: '/setup-copilot',
    kind: 'settings',
    label: 'Setup copilot',
    sectionId: 'start',
    iconKey: 'terminal',
    // The Diagnose tab of /onboarding now (Plan 021): opens /onboarding?tab=diagnose.
    inSidebar: false,
    paletteDescription: 'Check your setup: whether your app checks in, its SDK version and whether fixes start, with commands to copy.',
    paletteKeywords: ['setup', 'copilot', 'verify', 'dispatch', 'guided', 'diagnose'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:cli-auth',
    path: '/cli-auth',
    kind: 'settings',
    label: 'CLI sign-in',
    sectionId: 'start',
    iconKey: 'key',
    inSidebar: false,
    paletteDescription: 'Approve the Mushi Mushi CLI sign-in from your terminal.',
    paletteKeywords: ['cli auth', 'cli', 'oauth', 'auth', 'terminal', 'login'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:docs-bridge',
    path: '/docs-bridge',
    kind: 'workspace',
    label: 'Docs',
    sectionId: 'workspace',
    iconKey: 'external-link',
    inSidebar: false,
    paletteDescription: 'Open the documentation, signed in, in a new tab.',
    paletteKeywords: ['docs bridge', 'docs', 'documentation', 'bridge', 'token'],
    paletteGroup: 'Workspace',
  },
  {
    id: 'nav:skills-catalog',
    path: '/skills?tab=catalog',
    kind: 'list',
    label: 'Skill catalog',
    sectionId: 'start',
    iconKey: 'catalog',
    inSidebar: false,
    paletteDescription: 'Browse the agent skills catalog by category.',
    paletteKeywords: ['catalog', 'skill catalog', DEFAULT_SKILL_SOURCE, 'kenji skills'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:skills-pipelines',
    path: '/skills?tab=pipelines',
    kind: 'list',
    label: 'Skill runs',
    sectionId: 'start',
    iconKey: 'pipeline',
    inSidebar: false,
    paletteDescription: 'Track live skill pipeline runs and check in each step.',
    paletteKeywords: ['skill pipelines', 'pipeline runs', 'handoff', 'context packet', 'checkin'],
    paletteGroup: 'Start',
  },
  {
    id: 'nav:skills-sources',
    path: '/skills?tab=sources',
    kind: 'list',
    label: 'Skill sources',
    sectionId: 'start',
    iconKey: 'source',
    inSidebar: false,
    paletteDescription: `Add GitHub repos (e.g. ${DEFAULT_SKILL_SOURCE}) and sync SKILL.md files.`,
    paletteKeywords: ['skill sources', 'skill sync', 'skills.sh', 'kenji skills', DEFAULT_SKILL_SOURCE],
    paletteGroup: 'Start',
  },
]

function paletteGroupForSection(sectionId: NavSectionId): PaletteGroup {
  const map: Record<NavSectionId, PaletteGroup> = {
    start: 'Start',
    plan: 'Plan',
    do: 'Do',
    check: 'Check',
    act: 'Act',
    workspace: 'Workspace',
  }
  return map[sectionId]
}

/** Routes with a PDCA stage chip — derived from registry (lock-step with sidebar). */
export function buildStageRoutes(): Array<{ prefix: string; stage: PdcaStageId }> {
  const seen = new Set<string>()
  const routes: Array<{ prefix: string; stage: PdcaStageId }> = []
  for (const entry of NAV_REGISTRY) {
    if (!entry.pdcaStage || entry.inSidebar === false) continue
    const basePath = entry.path.split('?')[0]
    if (seen.has(basePath)) continue
    seen.add(basePath)
    routes.push({ prefix: basePath, stage: entry.pdcaStage })
  }
  return routes.sort((a, b) => b.prefix.length - a.prefix.length)
}

export interface StaticRouteFromRegistry {
  id: string
  label: string
  path: string
  description: string
  group: PaletteGroup
  keywords: string[]
  /** Same role gates the sidebar applies (see Layout `visibleByRole`). */
  superAdmin?: boolean
  operatorOnly?: boolean
}

export function buildStaticRoutes(): StaticRouteFromRegistry[] {
  return NAV_REGISTRY.map((entry) => ({
    id: entry.id,
    label: entry.label,
    path: entry.path,
    description: entry.paletteDescription,
    group: entry.paletteGroup ?? paletteGroupForSection(entry.sectionId),
    keywords: entry.paletteKeywords,
    ...(entry.superAdmin ? { superAdmin: true } : {}),
    ...(entry.operatorOnly ? { operatorOnly: true } : {}),
  }))
}

function sidebarEntriesForSection(sectionId: NavSectionId): NavRegistryEntry[] {
  return NAV_REGISTRY.filter(
    (e) => e.sectionId === sectionId && e.inSidebar !== false,
  )
}

export function checkEntriesBySubGroup(subGroup: CheckSubGroupId): NavRegistryEntry[] {
  return NAV_REGISTRY.filter(
    (e) => e.sectionId === 'check' && e.checkSubGroup === subGroup && e.inSidebar !== false,
  )
}

/**
 * Dynamic / auth / tester routes in App.tsx without a 1:1 NAV_REGISTRY row.
 * Listed before registry matchers so `/reports/:id` wins over `/reports`.
 */
const EXTRA_ROUTE_TITLE_MATCHERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/reports\/[^/]+$/, 'Bug report'],
  [/^\/content\/[^/]+$/, 'Content checks'],
  [/^\/projects\/[^/]+\/qa-coverage\/[^/]+$/, 'Scheduled tests'],
  [/^\/rewards\/tester-review$/, 'Review submissions'],
  [/^\/integrations$/, 'Integrations'],
  [/^\/fine-tuning$/, 'AI prompts'],
  // Retired pages (MB-013, lib/retiredPages.tsx): named after where they redirect.
  [/^\/experiments$/, 'Settings'],
  [/^\/marketplace$/, 'Settings'],
  [/^\/feature-board$/, 'Help & support'],
  [/^\/console$/, 'Home'],
  [/^\/mcp\/manual$/, 'Editor agents'],
  [/^\/org\/.+\/settings/, 'Organization settings'],
  [/^\/invite\/accept$/, 'Accept invite'],
  // Inside <Layout> with no registry row: without a name it read "Page not found".
  [/^\/slack\/link$/, 'Link Slack account'],
  [/^\/login$/, 'Sign in'],
  [/^\/reset-password$/, 'Reset password'],
  [/^\/tester\/apps$/, 'Tester · Apps'],
  [/^\/tester\/wallet$/, 'Tester · Wallet'],
  [/^\/tester\/learn$/, 'Tester · Learn'],
  [/^\/tester\/settings$/, 'Tester · Settings'],
  [/^\/tester$/, 'Tester'],
]

let cachedRouteTitleMatchers: ReadonlyArray<readonly [RegExp, string]> | null = null

/**
 * Route → tab-title fallback derived from NAV_REGISTRY labels (longest path first).
 * @internal Exported for tests; scripts/check-nav-registry.mjs also requires the export.
 */
export function buildRouteTitleMatchers(): ReadonlyArray<readonly [RegExp, string]> {
  if (cachedRouteTitleMatchers) return cachedRouteTitleMatchers

  const byBase = new Map<string, string>()
  for (const entry of NAV_REGISTRY) {
    // A super-admin page answers everyone else with a look-alike 404
    // (UsersPage). Naming it in the breadcrumb or tab title gave that away
    // ("Account › All users" over "We can't find that page").
    if (entry.superAdmin) continue
    const base = entry.path.split('?')[0]
    if (!byBase.has(base)) byBase.set(base, entry.label)
  }

  const registryMatchers: Array<readonly [RegExp, string]> = [...byBase.entries()]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([base, label]) => {
      const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return [new RegExp(`^${escaped}$`), label] as const
    })

  cachedRouteTitleMatchers = [...EXTRA_ROUTE_TITLE_MATCHERS, ...registryMatchers]
  return cachedRouteTitleMatchers
}

/**
 * The sidebar section a route sits in, for the breadcrumb ("2 · Bugs ›
 * Bugs"): its title and the section's first sidebar page. Matches the route's
 * own sidebar entry, or the longest sidebar path it sits under
 * (`/reports/:id` → Bugs). null for routes outside the sidebar.
 */
export function routeSection(pathname: string): { title: string; firstPath: string } | null {
  let best: NavRegistryEntry | null = null
  for (const entry of NAV_REGISTRY) {
    if (entry.inSidebar === false) continue
    const base = entry.path.split('?')[0]
    if (pathname !== base && !pathname.startsWith(`${base}/`)) continue
    if (!best || base.length > best.path.split('?')[0].length) best = entry
  }
  if (!best) return null
  const first = sidebarEntriesForSection(best.sectionId)[0]
  return { title: NAV_SECTION_META[best.sectionId].title, firstPath: first?.path ?? best.path }
}

/** Resolve a document/tab title when the page has not published PageContext. */
export function routeFallbackTitle(pathname: string): string | null {
  for (const [re, label] of buildRouteTitleMatchers()) {
    if (re.test(pathname)) return label
  }
  return null
}

/** What the tab and breadcrumb call a URL that is not a page. */
export const MISSING_PAGE_TITLE = 'Page not found'

/** Checkout returns. They redirect, so they are not missing pages. */
const TRANSIENT_REDIRECTS = ['/billing/success', '/billing/cancel']

let legacyRedirectPaths: ReadonlySet<string> | null = null

function isLegacyRedirect(pathname: string): boolean {
  if (!legacyRedirectPaths) legacyRedirectPaths = new Set(legacyHubRoutes().map((r) => r.path))
  return legacyRedirectPaths.has(pathname)
}

/**
 * Label for the browser tab and the breadcrumb.
 * A known page uses its registry name. A URL that is not a page, including
 * the super-admin directory, is "Page not found", so that tab is
 * distinguishable and the directory does not name itself for everyone else.
 * A redirect and a consent page stay null: they are real addresses.
 */
export function routeChromeLabel(pathname: string): string | null {
  const named = routeFallbackTitle(pathname)
  if (named) return named
  if (isConsentFocusPath(pathname)) return null
  if (TRANSIENT_REDIRECTS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null
  if (isLegacyRedirect(pathname)) return null
  return MISSING_PAGE_TITLE
}

/**
 * IA decisions:
 * - Check hub: extend `/health?hub=check` (not a new `/check` route) — Health already owns integration telemetry.
 * - Oct 2026: one sidebar for every account — CORE_NAV_PATHS plus Labs (lib/labs.ts);
 *   Advanced keeps every page under plain section names. Overlapping pages
 *   stay separate but are named for what they do: Home (/dashboard, summary)
 *   vs To-do (/inbox, decisions) vs Improvement runs (/iterate); Bugs
 *   (/reports) vs Processing jobs (/queue); All apps (/portfolio, setup and
 *   holes) vs Overview (/portfolio?view=apps, 7-day usage).
 * - Plan 021 (owner, 2026-10-06) supersedes the "stay separate" part for three
 *   families: Home (/dashboard), Mushi health (/health) and Team (/team) each
 *   host their former pages as `?view=` views (lib/pageHubs.ts); the old
 *   routes redirect. Palette entries stay so every former label still finds
 *   its page.
 * - ADR 0027 (owner, 2026-10-14): the sections follow the vibe-coding cycle
 *   in order (Connect → Bugs → Fix → Verify → Ship & watch, then Account).
 *   The six section ids stay, so only titles, order and membership moved; a
 *   moved page takes its stage, palette group and badge with it.
 */

/**
 * The top-level pages: the five sidebar pages plus the pages that head a
 * family of their own (console audit 2026-10-20; ADR 0027). Since ADR 0069
 * only BUILDER_CORE_NAV_PATHS is the sidebar; the rest are Labs, off by
 * default for every account (lib/labs.ts). The breadcrumb
 * treats each of these as a page that names its own views.
 */
export const CORE_NAV_PATHS: readonly string[] = [
  '/dashboard',
  '/reports',
  '/fixes',
  '/journeys',
  '/portfolio',
  '/connect',
  '/integrations/config',
  '/checks',
  '/team',
  '/settings',
]

/**
 * Signals, a top-level row of its own (spec P3), on its own route since review r4 P2-11b.
 * @internal Exported for tests.
 */
export const SIGNALS_NAV_PATH = '/signals'

/**
 * The top level under Home, in the owner's order (North Star UI spec, 2026-12-14, P3: Promises ·
 * Sign-offs · Reports · Fixes · Signals · Screens · Health · Settings; ADR 0069 amendment, Proposed).
 * "Reports" is /reports, still named Bugs; "Health" is /checks. Every other page is under one of these
 * (lib/sidebarTree.ts NAV_CHILDREN): Bugs, Fixes, Health or Settings.
 * @internal Exported for tests.
 */
export const TOP_LEVEL_NAV_PATHS: readonly string[] = ['/promises', '/sign-offs', '/reports', '/fixes', SIGNALS_NAV_PATH, '/screens', '/checks', '/settings']

/**
 * The sidebar is the fix loop (ADR 0069, owner 2026-11-24): Home, Bugs,
 * Fixes, Connect, Settings. Sign-offs and Promises follow Home (owner's North Star UI spec,
 * 2026-12-14, §3.2 and §3.4). Set up shows above it until setup is done
 * (Layout). Every account gets this list, the owner's too: they see what
 * customers see. The Journey optimizer, Apps, Integrations, Checks and Team
 * became Labs, off by default; like every other page they are under "More
 * pages" and in ⌘K. Pipeline, Pull requests, To-do and Timeline are views of
 * Fixes (ADR 0075 batch 2).
 *
 * Since the owner's North Star UI spec (2026-12-14, P3; ADR 0069 amendment, Proposed): Home, then
 * TOP_LEVEL_NAV_PATHS. Security and Connect left the top level: Security is under Health, Connect
 * under Settings. "More pages" is gone: every other page sits under its top-level page.
 */
export const BUILDER_CORE_NAV_PATHS: readonly string[] = [
  '/dashboard',
  ...TOP_LEVEL_NAV_PATHS,
]

/**
 * Operator pages that are also route-guarded (App.tsx OperatorRoute): Mushi
 * Mushi's own processing queue, SQL console, triage grading and prompts. The
 * other operator-only pages are left out of a builder's navigation but still
 * open from a link, since product pages link to them.
 */
/** @internal Exported for tests. */
export const OPERATOR_ROUTES: readonly string[] = ['/queue', '/query', '/judge', '/prompt-lab', '/providers']

/** Every check on the Checks page, in order within its group. Every path must exist in NAV_REGISTRY. */
export const CHECK_GROUPS: ReadonlyArray<{ id: CheckSubGroupId; paths: readonly string[] }> = [
  {
    id: 'system-health',
    paths: ['/qa-coverage', '/first-user-test', '/inventory', '/fullstack-audit', '/recipe', '/design', '/content'],
  },
  { id: 'ci', paths: ['/ci'] },
  { id: 'quality-gates', paths: ['/health', '/providers', '/judge', '/lessons', '/prompt-lab'] },
]

const SECTION_BY_STAGE: Record<PdcaStageId, NavSectionId> = {
  plan: 'plan',
  do: 'do',
  check: 'check',
  act: 'act',
}

/**
 * A stage chip in the user's words: the cycle step it belongs to (ADR 0027),
 * e.g. "Verify", "step 4", never "PDCA stage: Check".
 */
function cycleStepForStage(stage: PdcaStageId): { step: number; title: string; hint: string } {
  const meta = NAV_SECTION_META[SECTION_BY_STAGE[stage]]
  return { step: meta.step ?? 0, title: meta.title, hint: meta.hint }
}

/** Words for the header's stage chip: cycle step number, title and hint. */
export function stageChipCopy(chip: 'overview' | PdcaStageId): { glyph: string; label: string; hint: string; ariaLabel: string } {
  if (chip === 'overview') {
    const hint = 'Everything that needs you across your bugs, fixes and releases.'
    return { glyph: '∞', label: 'Home', hint, ariaLabel: `Home: ${hint}` }
  }
  const { step, title, hint } = cycleStepForStage(chip)
  return { glyph: String(step), label: title, hint, ariaLabel: `Step ${step}: ${title}. ${hint}` }
}
