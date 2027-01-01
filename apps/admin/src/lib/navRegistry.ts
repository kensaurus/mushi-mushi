/**
 * FILE: apps/admin/src/lib/navRegistry.ts
 * PURPOSE: Single source of truth for operator-console navigation metadata —
 *          sidebar labels, section grouping, command-palette entries, and
 *          Check sub-group taxonomy. Layout.tsx attaches icons; consumers
 *          import derived lists from here so paths never drift.
 *
 * OVERVIEW:
 * - NAV_REGISTRY: every sidebar + palette route with IA flags
 * - NAV_PARENTS / NAV_GROUPS: where each page sits (ADR 0148). An entry's
 *   `navGroup` places it in the sidebar, the "Choose sidebar pages" list,
 *   ⌘K and the breadcrumb at once
 * - NAV_SECTION_META: the steps of the vibe-coding cycle (ADR 0027), now only
 *   the stage chip's words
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

/**
 * Where a page sits (ADR 0166): Home, one of the five steps of the work, Settings, or Operator.
 * Operator is not a step: it is the operators' own section.
 */
export type NavParentId = 'home' | JourneyStepId | 'settings' | 'operator'

/** The five steps from a bug to a better app, in order. */
export type JourneyStepId = 'catch' | 'fix' | 'check' | 'ship' | 'improve'

/** A headed run of pages in a step. Every registry entry names one (`navGroup`). */
export type NavGroupId =
  | 'home'
  | 'catch'
  | 'catch-reporters'
  | 'fix'
  | 'check'
  | 'ship'
  | 'improve-screens'
  | 'improve-people'
  | 'improve-code'
  | 'settings-setup'
  | 'settings-account'
  | 'operator'

/** ⌘K groups follow the steps. */
type PaletteGroup = NavParentId

interface NavParent {
  title: string
  /** The step's first page. Null: Operator, a section, not a page. */
  path: string | null
  /** What the step gets you, in a few words. */
  say?: string
  /** What its pages are about, over their list. */
  about?: string
}

/** The places, in order. */
export const NAV_PARENTS: Readonly<Record<NavParentId, NavParent>> = {
  home: { title: 'Home', path: '/dashboard', about: 'What to do first, and all your apps.' },
  catch: { title: 'Catch', path: '/reports', say: 'Know what is wrong', about: 'Bugs people report, and trouble nobody reported.' },
  fix: { title: 'Fix', path: '/fixes', say: 'Get it repaired', about: 'Hand a bug to your coding agent and follow the work.' },
  check: { title: 'Check', path: '/sign-offs', say: 'Read and test what changed', about: 'Before a release if you can, after it if you must.' },
  ship: { title: 'Ship', path: '/releases', say: 'See it live', about: 'What went out, and what happens right now.' },
  improve: { title: 'Improve', path: '/screens', say: 'Make the app better', about: 'Screens, people and code. No bug needed.' },
  settings: { title: 'Settings', path: '/settings', about: 'Set up, account and team.' },
  operator: { title: 'Operator', path: null, about: 'Pages about Mushi Mushi itself. Only operators see them.' },
}

/** The five steps, in the order of the work. */
export const JOURNEY_STEPS: readonly JourneyStepId[] = ['catch', 'fix', 'check', 'ship', 'improve']

/** The places in order; ⌘K lists its groups in this order too. */
export const NAV_PARENT_ORDER: readonly NavParentId[] = ['home', ...JOURNEY_STEPS, 'settings', 'operator']

/**
 * The groups, in order. `title` null: the pages stand under the step without a heading. `order`
 * sorts the group's rows (the rest follow in registry order); which pages are in a group is only
 * ever the entries' own `navGroup`, so the two cannot disagree. A heading never repeats a page name.
 */
export const NAV_GROUPS: ReadonlyArray<{ id: NavGroupId; parent: NavParentId; title: string | null; order?: readonly string[] }> = [
  { id: 'home', parent: 'home', title: null, order: ['/dashboard', '/portfolio'] },
  { id: 'catch', parent: 'catch', title: null, order: ['/reports', '/graph', '/signals', '/voice'] },
  { id: 'catch-reporters', parent: 'catch', title: 'People who report', order: ['/notifications', '/rewards', '/anti-gaming'] },
  { id: 'fix', parent: 'fix', title: null, order: ['/fixes', '/lessons', '/explore', '/research', '/ux-runs', '/iterate'] },
  { id: 'check', parent: 'check', title: null, order: ['/sign-offs', '/security', '/qa-coverage', '/inventory', '/checks', '/recipe', '/fullstack-audit'] },
  { id: 'ship', parent: 'ship', title: null, order: ['/releases', '/ops'] },
  { id: 'improve-screens', parent: 'improve', title: 'Your screens', order: ['/screens', '/promises', '/content', '/design'] },
  { id: 'improve-people', parent: 'improve', title: 'Your people', order: ['/first-user-test', '/personas', '/journeys'] },
  { id: 'improve-code', parent: 'improve', title: 'Your code', order: ['/health?view=checks', '/health?view=upkeep', '/health?view=code', '/health?view=schema', '/health?view=spikes'] },
  { id: 'settings-setup', parent: 'settings', title: 'Set up & connect', order: ['/onboarding', '/connect', '/integrations/config', '/mcp'] },
  { id: 'settings-account', parent: 'settings', title: 'Account', order: ['/settings', '/team', '/projects', '/credits'] },
  {
    id: 'operator',
    parent: 'operator',
    title: null,
    order: ['/health', '/queue', '/ci', '/providers', '/revenue', '/judge', '/prompt-lab', '/skills', '/query', '/users'],
  },
]

/**
 * The pages of each step that stand in the menu by themselves; the step's other pages stand under "More" (ADR 0176,
 * which has the visits and the reason for each). A page not named here is under "More", so a new one is never lost.
 */
export const DAY_PAGES: Readonly<Record<JourneyStepId, readonly string[]>> = {
  catch: ['/reports'],
  fix: ['/fixes'],
  check: ['/sign-offs', '/security'],
  ship: ['/releases', '/ops'],
  improve: ['/screens', '/promises'],
}

const NAV_GROUP_BY_ID: ReadonlyMap<NavGroupId, (typeof NAV_GROUPS)[number]> = new Map(NAV_GROUPS.map((g) => [g.id, g] as const))

/**
 * The parent a registry entry sits under.
 * @internal Exported for tests.
 */
export function navParentOf(entry: Pick<NavRegistryEntry, 'navGroup'>): NavParentId {
  return NAV_GROUP_BY_ID.get(entry.navGroup)!.parent
}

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
  /**
   * Where the page sits (ADR 0148): its sidebar group, and through it its parent, its ⌘K group and
   * its breadcrumb. A palette-only view takes the group of the page it is a view of.
   */
  navGroup: NavGroupId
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
  /** Reads a service only Mushi Mushi Cloud has. A self-hosted console leaves it out of the sidebar and the search. */
  cloudOnly?: boolean
  /** false = palette-only utility route */
  inSidebar?: boolean
  /** What the page is, in plain words: the menu, ⌘K and Kenji's note on the page say this sentence. */
  paletteDescription: string
  /** When to come here, from the reader's side. Kenji's note says it (components/guide/PageNote). */
  when?: string
  /** Search aliases. Must include every former label of the page. */
  paletteKeywords: string[]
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
    navGroup: 'settings-setup',
  },
  {
    id: 'nav:connect',
    path: '/connect',
    kind: 'settings',
    label: 'Connect',
    sectionId: 'start',
    iconKey: 'connect',
    paletteDescription: 'Add Mushi Mushi to your app and your editor, and keep it up to date.',
    paletteKeywords: ['connect & update', 'install', 'sdk', 'upgrade', 'update', 'mcp', 'cursor', 'npm', 'package', 'editor'],
    navGroup: 'settings-setup',
  },
  {
    id: 'nav:integrations',
    path: '/integrations/config',
    kind: 'settings',
    label: 'Integrations',
    sectionId: 'start',
    iconKey: 'integrations',
    paletteDescription: 'Link the services you use, such as GitHub, Slack and Sentry, and see if each link works. Only GitHub is needed.',
    when: 'A link is broken, or you want Mushi Mushi to read one more service.',
    paletteKeywords: ['slack', 'discord', 'github', 'sentry', 'linear', 'stripe', 'webhook', 'connect', 'plug', 'integrations', 'services'],
    navGroup: 'settings-setup',
  },
  {
    id: 'nav:mcp',
    path: '/mcp',
    kind: 'settings',
    label: 'Editor agents',
    sectionId: 'start',
    iconKey: 'mcp',
    paletteDescription: 'Let Cursor, Claude and other coding agents read this app’s bugs.',
    when: 'You want your coding agent to find and read the bugs by itself.',
    paletteKeywords: ['code editor', 'vs code', 'mcp', 'agent help', 'claude', 'cursor', 'agent', 'tools', 'context', 'windsurf', 'editor'],
    navGroup: 'settings-setup',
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
    navGroup: 'operator',
  },
  // ── 2 · Bugs ──────────────────────────────────────────────────────────────
  {
    id: 'nav:dashboard',
    path: '/dashboard',
    kind: 'status',
    label: 'Home',
    sectionId: 'plan',
    iconKey: 'dashboard',
    paletteDescription: 'The one thing to do first, and where everything stands.',
    when: 'You open Mushi Mushi.',
    // "Is my app healthy?" lands here: Home carries the app's health strip;
    // Mushi health (/health) is Mushi's own AI calls and jobs (P6).
    paletteKeywords: ['dashboard', 'home', 'overview', 'kpi', 'metrics', 'loop', 'landing', 'summary', 'uptime', 'is my app up', 'app status', 'availability', 'monitoring', 'incidents'],
    navGroup: 'home',
  },
  {
    // Spec §3.2: each promise's numbers for your users and for everyone, with target, window and
    // when the data is from. The Judge page's Promise health is operator only.
    id: 'nav:promises',
    path: '/promises',
    kind: 'status',
    label: 'Experience goals',
    sectionId: 'plan',
    iconKey: 'judge',
    paletteDescription: 'Seven questions about how your app feels to use, each with a number and a goal.',
    when: 'You want to know if the app is good, not only free of bugs.',
    paletteKeywords: ['promises', 'promise health', 'north star', 'experience promise', 'n1', 'n7', 'targets', 'metrics'],
    navGroup: 'improve-screens',
  },
  {
    id: 'nav:reports',
    path: '/reports',
    kind: 'list',
    label: 'Bugs',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'reports',
    paletteDescription: 'Everything that went wrong in your app, worst first.',
    when: 'You want to know what to fix today, or to say if a fix works.',
    paletteKeywords: ['reports', 'bugs to fix', 'bug reports', 'triage', 'complaints', 'issues', 'incidents', 'tickets', 'problems', 'errors', 'crashes'],
    navGroup: 'catch',
  },
  {
    // Owner's North Star UI spec (2026-12-14, P3): Signals is a top-level row. Review r4 P2-11b: it is
    // its own route, /signals, headed Signals (ReportsPage forcedView); /reports?view=signals redirects.
    id: 'nav:signals',
    path: '/signals',
    kind: 'list',
    label: 'Trouble nobody reported',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'anomalies',
    paletteDescription: 'Angry clicks, dead buttons and slow pages, seen without a report.',
    when: 'It is quiet, and you wonder if it really is fine.',
    paletteKeywords: ['signals', 'machine guesses', 'rage clicks', 'dead clicks', 'weak signals', 'code audit findings', 'promote to bug'],
    navGroup: 'catch',
  },
  {
    id: 'nav:graph',
    path: '/graph',
    kind: 'workspace',
    label: 'Same bug, many reports',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'graph',
    paletteDescription: 'Reports about the same problem, put together, so you read it once.',
    when: 'The list is long and looks repetitive.',
    paletteKeywords: ['similar bugs', 'bug clusters', 'clusters', 'graph', 'knowledge graph', 'groups', 'merge duplicates', 'duplicates', 'dedup', 'root cause'],
    navGroup: 'catch',
  },
  {
    id: 'nav:voice',
    path: '/voice',
    kind: 'workspace',
    label: 'Report by voice',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'mic',
    paletteDescription: 'Say a bug into your phone and check the text before it is sent.',
    when: 'You are away from your desk.',
    paletteKeywords: ['voice reports', 'voice', 'mic', 'microphone', 'record', 'dictate', 'phone', 'audio', 'telegram', 'push', 'notify', 'pwa'],
    navGroup: 'catch',
  },
  {
    id: 'nav:anti-gaming',
    path: '/anti-gaming',
    kind: 'list',
    label: 'Spam',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'shield',
    paletteDescription: 'Devices that send too many reports or use many accounts.',
    when: 'Reports look fake.',
    paletteKeywords: ['spam & abuse', 'anti-gaming', 'anti gaming', 'spam', 'abuse', 'collusion', 'rate limit', 'fraud', 'dupes'],
    navGroup: 'catch-reporters',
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
    paletteDescription: 'Every repair in one list: waiting for you, being written, done.',
    when: 'You want to see where a repair is stuck.',
    paletteKeywords: ['to-do', 'todo', 'to do', 'action inbox', 'inbox', 'needs you', 'queue', 'merge queue', 'fixes ready', 'pull request', 'pr', 'patch', 'diff', 'merge', 'codex', 'llm', 'agent', 'drafts'],
    navGroup: 'fix',
  },
  {
    // Owner's North Star UI spec (2026-12-14, §3.4): the held fixes that shipped with no person
    // deciding, read riskiest first. It was Fixes › Shipped past a hold; that view opens this page.
    id: 'nav:sign-offs',
    path: '/sign-offs',
    kind: 'list',
    label: 'Changes to read',
    sectionId: 'do',
    iconKey: 'shield-check',
    paletteDescription: 'Changes written by AI that a person should read, riskiest first.',
    when: 'Before you trust what an agent changed.',
    paletteKeywords: ['sign-offs', 'sign off', 'signoff', 'held fixes', 'shipped past a hold', 'holds', 'read the diff', 'decide', 'review'],
    navGroup: 'check',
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
    paletteDescription: 'Merges, fixes and settings a coding agent or the CLI asked for. Nothing runs until you approve it.',
    when: 'A coding agent asks before it merges, starts a fix or changes your settings.',
    paletteKeywords: ['approvals', 'approve', 'decline', 'waiting', 'ok', 'confirm', 'agent asked', 'set up', 'settings', 'mcp', 'merge request', 'human in the loop'],
    navGroup: 'fix',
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
    paletteDescription: 'Every bug from report to live in one picture: what is stuck, where and why.',
    when: 'A repair does not move, and you want to know why.',
    paletteKeywords: ['pipeline', 'progress', 'stuck', 'funnel', 'release train', 'merge queue', 'ci red', 'conflict', 'triage', 'retry', 'blocked', 'workers', 'local worker', 'lanes', 'mushi work'],
    navGroup: 'fix',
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
    paletteDescription: 'Every fix branch and pull request in your GitHub repo, and whether its code checks passed.',
    when: 'You want to read or merge a change on GitHub.',
    paletteKeywords: ['repo', 'repository', 'branch', 'branches', 'git', 'github', 'pr', 'prs', 'pull request', 'pull requests', 'mergeable', 'ci', 'checks', 'merge', 'activity'],
    navGroup: 'fix',
  },
  {
    id: 'nav:explore',
    path: '/explore',
    kind: 'workspace',
    label: 'Code map',
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'explore',
    paletteDescription: 'A picture of your code that shows where the bugs sit.',
    when: 'You do not know which part of the code is fragile.',
    paletteKeywords: ['explore', 'codebase', 'atlas', 'understand', 'architecture', 'ask', 'tour', 'domains', 'codebase map'],
    navGroup: 'fix',
  },
  {
    id: 'nav:ux-runs',
    path: '/ux-runs',
    kind: 'list',
    operatorOnly: true,
    label: 'Screen repairs',
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'camera',
    paletteDescription: 'Before and after pictures of the screens your agent improved.',
    when: 'You want to see what changed on screen.',
    paletteKeywords: ['ux', 'ux runs', 'ui', 'screens', 'screenshots', 'before after', 'agent', 'mushi ux', 'visual', 'accessibility'],
    navGroup: 'fix',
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
    when: 'You want to see if the app got better with each release.',
    paletteKeywords: ['timeline', 'history', 'before after', 'filmstrip', 'release history', 'screenshots', 'baseline', 'compare', 'progress', 'cost'],
    navGroup: 'fix',
  },
  {
    id: 'nav:iterate',
    path: '/iterate',
    kind: 'list',
    operatorOnly: true,
    label: 'Draft and review rounds',
    sectionId: 'do',
    pdcaStage: 'do',
    iconKey: 'iterate',
    paletteDescription: 'One AI drafts a change and a second one criticises it until it passes.',
    when: 'A fix was not good enough the first time.',
    paletteKeywords: ['improvement runs', 'iterate', 'pdca', 'improve', 'loop', 'producer critic', 'runs'],
    navGroup: 'fix',
  },
  // ── 4 · Verify (sub-grouped in Advanced sidebar) ──────────────────────────
  {
    id: 'nav:qa-coverage',
    path: '/qa-coverage',
    kind: 'status',
    label: 'Robot tests',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'qa-coverage',
    paletteDescription: 'A browser clicks through your app on a schedule and tells you when something breaks.',
    when: 'You want to know before your users do.',
    paletteKeywords: ['scheduled tests', 'qa coverage', 'qa', 'playwright', 'stories', 'coverage', 'test', 'tests'],
    navGroup: 'check',
  },
  {
    // Owner 2026-11-30: every screen of an app and Claude's review of it, in the
    // sidebar for every builder (ADR 0069 amended): the check a founder runs
    // most, made from the user's side (set up → run → see it → fix → check).
    id: 'nav:screens',
    path: '/screens',
    kind: 'status',
    label: 'Screen scores',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'camera',
    paletteDescription: 'Every screen gets a score and a list of what to fix first.',
    when: 'You want the app to look and read better.',
    paletteKeywords: ['screens', 'screenshots', 'ui review', 'design review', 'emulator', 'zip', 'site map', 'claude review', 'ux'],
    navGroup: 'improve-screens',
  },
  {
    // ADR 0095 (owner 2026-12-02): the security check for Supabase apps, in the
    // sidebar for every builder (ADR 0069 amended again): prove it's open, fix
    // it, prove it's closed.
    id: 'nav:security',
    path: '/security',
    kind: 'status',
    label: 'Is it safe to ship?',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'shield-check',
    paletteDescription: 'Open security holes, and which safety checks have not run.',
    when: 'Before every release.',
    paletteKeywords: ['security', 'security check', 'rls', 'row level security', 'policies', 'supabase', 'anon key', 'service role', 'leak', 'exposed data', 'storage bucket', 'scan'],
    navGroup: 'check',
  },
  {
    // Journey optimizer (ADR 0058): how people move through the app and what in the site map gets in their way.
    id: 'nav:journeys',
    path: '/journeys',
    kind: 'status',
    label: 'Where people get stuck',
    sectionId: 'plan',
    pdcaStage: 'plan',
    iconKey: 'explore',
    paletteDescription: 'A map of how people move through your app and where they leave.',
    when: 'People come but do not reach the goal.',
    paletteKeywords: ['journey', 'journeys', 'journey optimizer', 'user journey', 'user flow', 'flow map', 'site map', 'sitemap', 'navigation', 'dead end', 'drop-off', 'exit rate', 'duplicate page', 'orphan page', 'information architecture', 'ia', 'ux'],
    navGroup: 'improve-people',
  },
  {
    // Fresh-eyes runs (ADR 0053): a tab of UX runs called "Fresh eyes" until 2026-10-28.
    id: 'nav:first-user-test',
    path: '/first-user-test',
    kind: 'status',
    label: 'First visit test',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'user',
    paletteDescription: 'An AI that has never seen your app tries to use it. You see where it gets stuck.',
    when: 'New people sign up and leave.',
    paletteKeywords: ['fresh eyes', 'first-time user', 'first time user', 'first-time user test', 'onboarding test', 'new user test', 'new user', 'first run', 'sign up test', 'signup test', 'time to first value', 'ttfv', 'first impression'],
    navGroup: 'improve-people',
  },
  {
    // Project personas (ADR 0073): who a first-time user test plays, and whether it may sign up.
    id: 'nav:personas',
    path: '/personas',
    kind: 'list',
    label: 'Test people',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'members',
    paletteDescription: 'Who the first visit test pretends to be: device, language, patience.',
    when: 'Your users are not like you.',
    paletteKeywords: ['personas', 'persona', 'user persona', 'visitor profile', 'test persona', 'accessibility persona', 'screen reader', 'test accounts', 'test account hook'],
    navGroup: 'improve-people',
  },
  {
    id: 'nav:inventory',
    path: '/inventory',
    kind: 'status',
    label: 'What people can do',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'story',
    requiresFeature: 'inventory_v2',
    requiresAdvancedMode: true,
    paletteDescription: 'Every action in your app, and which ones a test has proven to work.',
    when: 'You want to see what has no test.',
    paletteKeywords: ['stories', 'inventory', 'discovery', 'crawl', 'user stories'],
    navGroup: 'check',
  },
  {
    id: 'nav:checks',
    path: '/checks',
    kind: 'status',
    // "Health" since the owner's North Star UI spec (2026-12-14, P3): the top-level row every other
    // check and app page sits under. "Checks" stays a search alias.
    label: 'All checks in one list',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'shield-check',
    paletteDescription: 'Every automatic check on this app and its last result.',
    when: 'You want one look at everything.',
    paletteKeywords: ['health check', 'checks', 'verify', 'quality', 'health', 'app health', 'is my app ok', 'audit', 'tests', 'qa'],
    navGroup: 'check',
  },
  {
    id: 'nav:fullstack-audit',
    path: '/fullstack-audit',
    kind: 'status',
    operatorOnly: true,
    label: 'Front to back check',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'shield-check',
    paletteDescription: 'Looks at the screens, the server and the database together.',
    when: 'A bug seems to sit between two parts.',
    paletteKeywords: ['full-stack audit', 'audit', 'fullstack', 'fe', 'be', 'schema'],
    navGroup: 'check',
  },
  {
    id: 'nav:recipe',
    path: '/recipe',
    kind: 'status',
    label: 'What it is built from',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'pipeline',
    paletteDescription: 'The database, hosting and services your app uses, and what changed.',
    when: 'Something changed and you do not know what.',
    paletteKeywords: ['app blueprint', 'recipe', 'app recipe', 'blueprint', 'stack', 'design system', 'tokens', 'gates', 'ci', 'deploy', 'env', 'integrations', 'manifest', 'mushi.recipe.json'],
    navGroup: 'check',
  },
  {
    id: 'nav:ci',
    path: '/ci',
    kind: 'status',
    operatorOnly: true,
    label: 'CI runners',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'gauge',
    paletteDescription: 'Where your tests run, how long they wait for a machine, and what slows your fixes down.',
    paletteKeywords: ['ci', 'ci runners', 'runners', 'self-hosted', 'github actions', 'actions', 'queue', 'build queue', 'test machine', 'runner', 'slow ci', 'jobs'],
    navGroup: 'operator',
  },
  {
    id: 'nav:providers',
    path: '/providers',
    kind: 'status',
    operatorOnly: true,
    cloudOnly: true,
    // The shared AI provider accounts and model routes of every Kensaurus app
    // (kensaurus-ops on kenji, 2026-11-18). Operator only: route-guarded too.
    label: 'Providers & AI routes',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'cost',
    paletteDescription: 'The AI provider accounts behind every app: health and balance, spend against sales, the model each app tries first, and who changed what.',
    paletteKeywords: ['providers', 'ai providers', 'ai routes', 'model routes', 'routing', 'llm providers', 'provider health', 'balance', 'spend', 'margin', 'kensaurus', 'provider watch', 'models'],
    navGroup: 'operator',
  },
  {
    id: 'nav:revenue',
    path: '/revenue',
    kind: 'status',
    operatorOnly: true,
    cloudOnly: true,
    // What every app earned, from Stripe and the app
    // stores (kensaurus-ops ?view=revenue, 2026-12-20). Route-guarded too.
    label: 'Payments & revenue',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'billing',
    paletteDescription: 'What every app earned and gave back, from the web, the App Store and Google Play: payments, refunds, subscriptions, and anyone charged and not given what they bought.',
    paletteKeywords: ['revenue', 'payments', 'sales', 'income', 'earnings', 'money', 'refunds', 'subscriptions', 'stripe', 'revenuecat', 'app store', 'google play', 'kensaurus'],
    navGroup: 'operator',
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
    iconKey: 'health',
    paletteDescription: 'Is Mushi Mushi itself working: its AI calls and background jobs. Also your code size, schema changes and unusual spikes.',
    paletteKeywords: ['app health', 'health', 'mushi health', 'status', 'ai calls', 'llm', 'cron', 'background jobs', 'verification hub'],
    navGroup: 'operator',
  },
  {
    id: 'nav:design',
    path: '/design',
    kind: 'status',
    operatorOnly: true,
    label: 'Matching colors and sizes',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'sliders',
    paletteDescription: 'Where the code does not follow your own colors, sizes and spacing.',
    when: 'Screens look slightly different from each other.',
    paletteKeywords: ['design', 'design system', 'tokens', 'dtcg', 'colors', 'contrast', 'typography', 'spacing', 'radius', 'deviance', 'off-token', 'rules'],
    navGroup: 'improve-screens',
  },
  {
    id: 'nav:content',
    path: '/content',
    kind: 'status',
    label: 'Wrong or weak texts',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'content',
    paletteDescription: 'Texts by AI or by users that look wrong.',
    when: 'Your app shows generated text.',
    paletteKeywords: ['content checks', 'content qa', 'content', 'qa', 'quality', 'moderation'],
    navGroup: 'improve-screens',
  },
  {
    id: 'nav:judge',
    path: '/judge',
    kind: 'status',
    operatorOnly: true,
    label: 'Triage grading',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'judge',
    paletteDescription: 'A second AI grades how well each bug was diagnosed (severity, category, cause) and flags where it disagrees with the first.',
    paletteKeywords: ['fix grading', 'judge', 'score', 'eval', 'quality', 'grade', 'grading', 'verification', 'llm-as-judge'],
    navGroup: 'operator',
  },
  {
    id: 'nav:lessons',
    path: '/lessons',
    kind: 'list',
    label: 'Rules for your agent',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'lessons',
    paletteDescription: 'What past bugs taught Mushi Mushi. Your agent reads the ones you approve.',
    when: 'Your agent keeps making the same mistake.',
    paletteKeywords: ['lessons', 'learned', 'patterns'],
    navGroup: 'fix',
  },
  {
    id: 'nav:prompt-lab',
    path: '/prompt-lab',
    kind: 'workspace',
    operatorOnly: true,
    label: 'AI prompts',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'fine-tuning',
    paletteDescription: 'Edit and compare the prompts that turn bug reports into pull requests.',
    paletteKeywords: ['prompt lab', 'prompt', 'llm', 'model', 'ai', 'tuning', 'evals', 'template', 'system prompt'],
    navGroup: 'operator',
  },
  // ── 5 · Ship & watch ──────────────────────────────────────────────────────
  {
    id: 'nav:portfolio',
    path: '/portfolio',
    kind: 'status',
    // "All apps" since ADR 0148: Home is this app, All apps is every app (ADR 0027 keeps the name for /portfolio).
    label: 'All apps',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'overview',
    paletteDescription: 'All your apps side by side, and what needs you in each.',
    when: 'You have more than one app.',
    paletteKeywords: ['portfolio', 'all apps', 'apps', 'fix once', 'sdk skew', 'sdk version', 'radar', 'holes', 'team', 'organization'],
    navGroup: 'home',
  },
  {
    id: 'nav:releases',
    path: '/releases',
    kind: 'status',
    label: 'What went live',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'releases',
    paletteDescription: 'Every release, what was in it and who reported the bugs it fixed.',
    when: 'You ask yourself: is my fix out yet?',
    paletteKeywords: ['releases', 'changelog', 'ship', 'deploy', 'app videos', 'video', 'lazycow', 'release notes', 'what is new', 'version history', 'shipped'],
    navGroup: 'ship',
  },
  {
    // The Ops hub (docs/execplans/ops-hub-slack.md): every app's payments,
    // releases and alerts, and the team's own Slack bot. A product page for
    // every team (each connects its own bot), not an operator page.
    id: 'nav:ops',
    path: '/ops',
    kind: 'status',
    label: 'Alarms',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'bell',
    paletteDescription: 'Errors, payments and releases of all your apps, as they happen.',
    when: 'Something feels off right now.',
    paletteKeywords: ['ops', 'ops hub', 'payments', 'sales', 'revenue', 'releases', 'deploys', 'alerts', 'incidents', 'slack bot', 'slash command', 'uptime', 'is everything connected'],
    navGroup: 'ship',
  },
  {
    id: 'nav:notifications',
    path: '/notifications',
    kind: 'list',
    label: 'Answers to reporters',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'bell',
    paletteDescription: 'What the people who reported a bug were told, and whether they saw it.',
    when: 'You want people to know that their report mattered.',
    paletteKeywords: ['messages', 'inbox', 'replies', 'notifications', 'reporter notifications', 'reporter updates', 'widget messages', 'alert routing'],
    navGroup: 'catch-reporters',
  },
  {
    id: 'nav:research',
    path: '/research',
    kind: 'workspace',
    operatorOnly: true,
    label: 'Fresh docs for a fix',
    sectionId: 'act',
    pdcaStage: 'act',
    iconKey: 'globe',
    paletteDescription: 'Web pages and docs added to a fix, so it uses current facts.',
    when: 'A fix depends on a tool that changed.',
    paletteKeywords: ['research', 'firecrawl', 'web search', 'docs', 'scrape', 'crawl', 'knowledge'],
    navGroup: 'fix',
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
    when: 'You have AI credits that run out soon, and nothing uses them.',
    paletteKeywords: ['credits', 'spend credits', 'spend down', 'spend-down', 'expiring credits', 'cursor credits', 'firecrawl credits', 'usage', 'site watch', 'review changes', 'budget'],
    navGroup: 'settings-account',
  },
  {
    id: 'nav:settings',
    path: '/settings',
    kind: 'settings',
    label: 'Settings',
    sectionId: 'workspace',
    iconKey: 'settings',
    paletteDescription: 'How this app works with Mushi Mushi: AI keys, alerts and limits.',
    when: 'You want to change an AI key, an alert or a limit.',
    paletteKeywords: ['settings', 'config', 'api key', 'api keys', 'ai keys', 'your ai keys', 'byok', 'bring your own key', 'anthropic', 'openai', 'keys', 'preferences', 'firecrawl', 'web tools', 'web research', 'browserbase', 'cloud browser', 'voice', 'voice reports', 'sdk', 'sdk & connection', 'install widget', 'test bug', 'debug logging', 'theme', 'dark mode', 'light mode', 'branding', 'pause fixes', 'stop fixes', 'turn off fixes', 'automatic fixes', 'autofix', 'passkey', 'two step sign in'],
    navGroup: 'settings-account',
  },
  {
    id: 'nav:team',
    path: '/team',
    kind: 'settings',
    label: 'Team',
    sectionId: 'workspace',
    iconKey: 'members',
    paletteDescription: 'Who is in your team, what you pay and what the AI costs.',
    when: 'Someone joins or leaves, or you want to check the bill.',
    paletteKeywords: ['team', 'organization', 'members', 'billing', 'spend', 'cost', 'audit', 'sso', 'compliance', 'storage', 'workspace'],
    navGroup: 'settings-account',
  },
  {
    id: 'nav:projects',
    path: '/projects',
    kind: 'list',
    label: 'Manage apps',
    sectionId: 'workspace',
    iconKey: 'projects',
    paletteDescription: 'Add, rename or archive an app, and see its key and set-up.',
    when: 'You start a new app, or you need the key of one.',
    paletteKeywords: ['projects', 'apps', 'create project', 'new app', 'delete project', 'delete app', 'archive', 'rename', 'sdk key', 'ingest key', 'team', 'members', 'organisation', 'workspace'],
    navGroup: 'settings-account',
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
    navGroup: 'operator',
  },
  {
    id: 'nav:rewards',
    path: '/rewards',
    kind: 'list',
    label: 'Thank-you points',
    sectionId: 'workspace',
    iconKey: 'rewards',
    paletteDescription: 'Points and gifts for people who report bugs.',
    when: 'You want more people to report.',
    paletteKeywords: ['rewards', 'tester', 'testers', 'tester rewards', 'bounty', 'wallet', 'points'],
    navGroup: 'catch-reporters',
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
    navGroup: 'operator',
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
    navGroup: 'operator',
  },
  {
    id: 'nav:feedback',
    path: '/feedback',
    kind: 'list',
    label: 'Help & support',
    sectionId: 'workspace',
    iconKey: 'chat',
    paletteDescription: 'Ask the Mushi Mushi team for help and read their replies to feedback you sent.',
    when: 'You are stuck, or something in Mushi Mushi itself is broken.',
    paletteKeywords: ['support', 'feedback', 'help', 'contact', 'bug', 'request', 'contact support', 'get help', 'talk to a person'],
    navGroup: 'settings-account',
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
    paletteDescription: 'The last 7 days of every app: visits, devices and open bugs.',
    when: 'You want to know which app people use most.',
    paletteKeywords: ['overview', 'app activity', 'portfolio view', 'all projects', 'activity', 'sessions', 'consolidated'],
    navGroup: 'home',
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
    paletteDescription: "Which links of your apps are broken, with one button to fix each.",
    when: 'An app stopped sending bugs or opening fixes.',
    paletteKeywords: ['connections', 'health', 'github access', 'reconnect', 'integrations', 'all apps', 'needs attention', 'set it up', 'screens capture'],
    navGroup: 'home',
  },
  {
    id: 'nav:code-health',
    path: '/health?view=code',
    kind: 'status',
    label: 'App weight',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'gauge',
    paletteDescription: 'How big the app is getting, and which files are too large.',
    when: 'The app loads slowly.',
    paletteKeywords: ['code size', 'code health', 'bundle', 'loc', 'god file', 'refactor', 'gzip', 'ci', 'budget', 'file size', 'speed', 'app speed', 'slow app', 'performance', 'app size'],
    navGroup: 'improve-code',
  },
  {
    id: 'nav:check-time',
    path: '/health?view=checks',
    kind: 'status',
    label: 'Wasted check time',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'activity',
    paletteDescription: 'Finds automatic checks on GitHub that run twice, often fail or get cut off.',
    when: 'You wait a long time after every change.',
    paletteKeywords: ['upkeep', 'ci', 'ci upkeep', 'github actions', 'slow checks', 'duplicate runs', 'machine time', 'minutes'],
    navGroup: 'improve-code',
  },
  {
    id: 'nav:upkeep',
    path: '/health?view=upkeep',
    kind: 'status',
    label: 'Code clean-up',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'gauge',
    paletteDescription: 'Your agent removes code nothing uses, one small tested step at a time.',
    when: 'The code grows and gets harder to change.',
    paletteKeywords: ['upkeep', 'unused code', 'copied code', 'dead code', 'clean up', 'refactor', 'duplicate'],
    navGroup: 'improve-code',
  },
  {
    id: 'nav:drift',
    path: '/health?view=schema',
    kind: 'status',
    label: 'Database changes',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'drift',
    paletteDescription: 'What is different in your database since the last look.',
    when: 'A database change may have gone wrong.',
    paletteKeywords: ['schema changes', 'drift', 'schema', 'backend', 'migration', 'database'],
    navGroup: 'improve-code',
  },
  {
    id: 'nav:anomalies',
    path: '/health?view=spikes',
    kind: 'status',
    label: 'Sudden jumps',
    sectionId: 'check',
    pdcaStage: 'check',
    iconKey: 'anomalies',
    paletteDescription: 'Errors or reports that suddenly went up, and the release they started with.',
    when: 'Something got worse overnight.',
    paletteKeywords: ['unusual spikes', 'anomalies', 'anomaly', 'spike', 'outlier', 'metrics'],
    navGroup: 'improve-code',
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
    paletteDescription: 'How many people use this app, and which pages they open.',
    when: 'You want to know if people use this app.',
    paletteKeywords: ['activity', 'sessions', 'users', 'page views', 'analytics', 'dau', 'engagement'],
    navGroup: 'home',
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
    paletteDescription: 'Where people stop on their way through your app, and who comes back.',
    when: 'People start something in your app and do not finish it.',
    paletteKeywords: ['users & funnels', 'funnel', 'funnels', 'events', 'track', 'analytics', 'retention', 'paths', 'people', 'conversion', 'cohort', 'visitors', 'how many users', 'stats', 'statistics', 'usage charts'],
    navGroup: 'home',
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
    paletteDescription: 'A short report each week: what broke most, and who it hit.',
    when: 'You want the week in a few sentences.',
    paletteKeywords: ['intelligence', 'insights', 'analytics', 'trends', 'heatmap', 'cohort', 'weekly report'],
    navGroup: 'home',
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
    navGroup: 'operator',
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
    when: 'Someone joins or leaves your team.',
    paletteKeywords: ['members', 'invite', 'team', 'organization', 'roles'],
    navGroup: 'settings-account',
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
    paletteDescription: 'Your plan, your invoices and what you pay for use.',
    when: 'You want to check a bill or change the plan.',
    paletteKeywords: ['billing', 'stripe', 'plan', 'price', 'pricing', 'invoice', 'receipt', 'payment', 'card', 'seats', 'usage', 'subscription', 'upgrade', 'change plan', 'cancel plan', 'cancel subscription', 'plan limit', 'spend cap'],
    navGroup: 'settings-account',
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
    when: 'You want to know what the AI costs, and why.',
    paletteKeywords: ['llm cost', 'ai cost', 'cost', 'llm', 'tokens', 'spend', 'usage'],
    navGroup: 'settings-account',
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
    paletteDescription: 'Let your team sign in with your company’s own accounts (SAML).',
    when: 'Your company wants one sign-in for everything.',
    paletteKeywords: ['sso', 'saml', 'oidc', 'identity', 'login', 'auth'],
    navGroup: 'settings-account',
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
    paletteDescription: 'Privacy requests, how long data is kept, and proof for an audit.',
    when: 'Someone asks for their data, or an auditor asks for proof.',
    paletteKeywords: ['compliance', 'soc2', 'gdpr', 'dsar', 'privacy', 'retention', 'evidence', 'regulator'],
    navGroup: 'settings-account',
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
    when: 'Something changed and you do not know who did it.',
    paletteKeywords: ['activity log', 'audit log', 'log', 'history', 'forensic', 'security', 'changes', 'who did what', 'mcp calls', 'export', 'who changed', 'what changed', 'recent changes'],
    navGroup: 'settings-account',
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
    paletteDescription: 'How much space screenshots take, and when they are deleted.',
    when: 'Screenshots fill your storage, or you want them kept longer.',
    paletteKeywords: ['storage', 's3', 'bucket', 'screenshots', 'attachments', 'retention', 'lifecycle'],
    navGroup: 'settings-account',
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
    navGroup: 'settings-setup',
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
    navGroup: 'settings-setup',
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
    navGroup: 'settings-account',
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
    navGroup: 'settings-setup',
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
    navGroup: 'settings-setup',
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
    navGroup: 'settings-setup',
  },
]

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
  cloudOnly?: boolean
}

export function buildStaticRoutes(): StaticRouteFromRegistry[] {
  return NAV_REGISTRY.map((entry) => ({
    id: entry.id,
    label: entry.label,
    path: entry.path,
    description: entry.paletteDescription,
    group: navParentOf(entry),
    keywords: entry.paletteKeywords,
    ...(entry.superAdmin ? { superAdmin: true } : {}),
    ...(entry.operatorOnly ? { operatorOnly: true } : {}),
    ...(entry.cloudOnly ? { cloudOnly: true } : {}),
  }))
}

/**
 * The sidebar pages of one group, in the group's order (ADR 0148): its `order` first, then the
 * rest in registry order. Palette-only views (inSidebar false) are left out.
 */
export function navGroupEntries(groupId: NavGroupId): NavRegistryEntry[] {
  const order = NAV_GROUP_BY_ID.get(groupId)?.order ?? []
  const members = NAV_REGISTRY.filter((e) => e.navGroup === groupId && e.inSidebar !== false)
  const rank = (e: NavRegistryEntry) => {
    const i = order.indexOf(e.path)
    return i === -1 ? order.length : i
  }
  return members
    .map((e, i) => ({ e, i }))
    .sort((x, y) => rank(x.e) - rank(y.e) || x.i - y.i)
    .map((x) => x.e)
}

/** Whether the address shows the view a registry path names (`/health?view=code`); a path without a query has none to match. */
export function pathQueryMatches(navPath: string, search: string): boolean {
  const query = navPath.split('?')[1]
  if (!query) return true
  const have = new URLSearchParams(search)
  return [...new URLSearchParams(query)].every(([key, value]) => have.get(key) === value)
}

/** The menu pages that are one view of an address (`/health?view=code`). */
const VIEW_PAGES: readonly NavRegistryEntry[] = NAV_REGISTRY.filter((e) => e.inSidebar !== false && e.path.includes('?'))

/** The menu page that is this very view, when the address names one. */
function viewPage(pathname: string, search: string): NavRegistryEntry | null {
  return VIEW_PAGES.find((e) => e.path.split('?')[0] === pathname && pathQueryMatches(e.path, search)) ?? null
}

/**
 * The registry page an address opens: its view when the view is a page of its own, else the longest
 * page path it sits under (`/reports/abc` → Bugs). Null for an address with no page.
 */
export function pageEntryFor(pathname: string, search = ''): NavRegistryEntry | null {
  const view = viewPage(pathname, search)
  if (view) return view
  let best: NavRegistryEntry | null = null
  for (const entry of NAV_REGISTRY) {
    if (entry.path.includes('?')) continue
    if (pathname !== entry.path && !pathname.startsWith(`${entry.path}/`)) continue
    if (!best || entry.path.length > best.path.length) best = entry
  }
  return best
}

/**
 * Dynamic / auth / tester routes in App.tsx without a 1:1 NAV_REGISTRY row.
 * Listed before registry matchers so `/reports/:id` wins over `/reports`.
 */
const EXTRA_ROUTE_TITLE_MATCHERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/reports\/[^/]+$/, 'Bug report'],
  [/^\/content\/[^/]+$/, 'Wrong or weak texts'],
  [/^\/projects\/[^/]+\/qa-coverage\/[^/]+$/, 'Robot tests'],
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
  const bare = NAV_REGISTRY.filter((e) => !e.path.includes('?'))
  for (const entry of [...bare, ...NAV_REGISTRY]) {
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
 * The step or place a route sits in, for the breadcrumb: its title and first page. Null for a route
 * that is no page and for Operator pages: Operator is not a page, and /health or /ci opened by a
 * builder's link must not name it.
 */
export function routeSection(pathname: string, search = ''): { title: string; path: string } | null {
  const entry = pageEntryFor(pathname, search)
  if (!entry || entry.inSidebar === false) return null
  const parent = NAV_PARENTS[navParentOf(entry)]
  return parent.path ? { title: parent.title, path: parent.path } : null
}

/** Resolve a document/tab title when the page has not published PageContext. */
export function routeFallbackTitle(pathname: string, search = ''): string | null {
  const view = viewPage(pathname, search)
  if (view) return view.label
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
export function routeChromeLabel(pathname: string, search = ''): string | null {
  const named = routeFallbackTitle(pathname, search)
  if (named) return named
  // Opened by an editor only, so it is no entry of the search; its screen still says what it is.
  if (isConsentFocusPath(pathname)) return 'Editor sign-in'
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
 * - ADR 0148 (2026-12-18): the section ids now drive only the stage chip and
 *   badges. Where a page sits in the sidebar, ⌘K and the breadcrumb is its
 *   `navGroup` (NAV_GROUPS), so those three can no longer disagree.
 * - ADR 0166 (owner, 2026-12-26): the parents are the five steps of the work (Catch, Fix, Check,
 *   Ship, Improve), Home and Settings. A step's first page is a page like the others.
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
  '/sign-offs',
  '/releases',
  '/screens',
  '/team',
  '/settings',
]

/**
 * The first page of each place after Home: the five steps, then Settings (ADR 0166).
 * @internal Exported for tests.
 */
export const TOP_LEVEL_NAV_PATHS: readonly string[] = NAV_PARENT_ORDER.filter((id) => id !== 'home').flatMap((id) => NAV_PARENTS[id].path ?? [])

/** The icon rail draws one thin rule above each of these: the steps stand together, Settings apart. */
export const NAV_BAND_STARTS: readonly string[] = ['/reports', '/settings']

/** The first page of every place, Home first. Every account gets them, the owner's too (ADR 0069). */
export const BUILDER_CORE_NAV_PATHS: readonly string[] = ['/dashboard', ...TOP_LEVEL_NAV_PATHS]

/**
 * Operator pages that are also route-guarded (App.tsx OperatorRoute): Mushi
 * Mushi's own processing queue, SQL console, triage grading and prompts. The
 * other operator-only pages are left out of a builder's navigation but still
 * open from a link, since product pages link to them.
 */
/** @internal Exported for tests. */
export const OPERATOR_ROUTES: readonly string[] = ['/queue', '/query', '/judge', '/prompt-lab', '/providers', '/revenue']

/**
 * Every check card on the Health page (/checks), in order. Every path must exist in NAV_REGISTRY.
 * It was CHECK_GROUPS; the sidebar no longer reads it (ADR 0148), and the page never showed its groups.
 */
export const HEALTH_CARD_PATHS: readonly string[] = [
  '/qa-coverage', '/first-user-test', '/inventory', '/fullstack-audit', '/recipe', '/design', '/content',
  '/ci', '/health', '/providers', '/judge', '/lessons', '/prompt-lab',
]
