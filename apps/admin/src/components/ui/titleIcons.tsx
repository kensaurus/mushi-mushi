/**
 * FILE: apps/admin/src/components/ui/titleIcons.tsx
 * PURPOSE: The one list that gives each panel, tab and page its icon, so the same
 *          thing wears the same icon everywhere (owner 2026-12-20: "real icons for each api,
 *          config, usage, tabs, panels, pages").
 *
 *   panelIcon(title)      the icon before a panel's title; a service's panel wears its logo
 *   tabIcons(labels)      one icon per tab, or null when any tab has none: a strip with a gap
 *                         reads as a mistake
 *   PageIcon(pathname)    the page's own sidebar icon, also for its detail pages
 *
 * Icons are decoration: the words beside them carry the meaning, so all are aria-hidden.
 */

import type { ComponentType, ReactElement, ReactNode } from 'react'
import { NAV_ITEM_BY_PATH } from '../../lib/buildNav'
import { BrandIcon, resolveBrand } from './BrandIcon'
import {
  IconAlertTriangle, IconAnomalies, IconAudit, IconBell, IconBilling, IconBolt, IconCamera, IconCatalog, IconChat,
  IconCheck, IconClock, IconCloud, IconCompliance, IconCost, IconDashboard, IconDiff, IconDrift, IconExplore, IconEye,
  IconFlag, IconGauge, IconGit, IconGlobe, IconGraph, IconHealth, IconInbox, IconIntelligence,
  IconIterate, IconJudge, IconKey, IconLessons, IconLink, IconLock, IconMembers, IconMic, IconMobile, IconNetwork, IconNote,
  IconPencil, IconPlay, IconProjects, IconQaCoverage, IconQuery, IconQueue, IconRefresh, IconReleases, IconReports,
  IconRewards, IconSend, IconServer, IconSettings, IconShield, IconShieldCheck, IconSidebar, IconSkills,
  IconSliders, IconSSO, IconStorage, IconStory, IconTerminal, IconUser,
} from '../icons'

type Icon = ComponentType<{ size?: number; className?: string }>

/** Panels by their title, Settings first. A title that names a service resolves to its logo instead. */
const PANELS: Record<string, Icon> = {
  'your app': IconProjects,
  'when did each editor last call?': IconClock, 'ask your editor one of these': IconChat, 'what to ask your editor': IconChat,
  'what can your editor do here?': IconTerminal, 'get an agent talking in 60 seconds': IconBolt, 'connected apps': IconLink, 'account key': IconKey,
  'look something up on the web': IconGlobe, 'earlier searches': IconClock,
  'who stands where on the ladder?': IconRewards, 'what earned points in the last 24 hours, all apps': IconGauge,
  'which version reads the reports?': IconSliders, 'grades week by week': IconClock, 'ready to switch: needs your approval': IconCheck,
  'reports the versions are graded on': IconInbox,
  connections: IconLink,
  'bug sorting': IconSliders,
  'daily limits': IconGauge,
  'feedback widget': IconChat,
  fixes: IconDiff,
  'spend limits': IconCost,
  'debug logging (this browser)': IconTerminal,
  'check the connection': IconHealth,
  'install the bug widget': IconBolt,
  'report by voice': IconMic,
  'coding agents': IconTerminal,
  notifications: IconBell, 'notices on your devices': IconBell,
  'for every app': IconProjects,
  'choose sidebar pages': IconSidebar,
  'ci cost': IconCost,
  'ci policy': IconShield,
  'verified merge': IconShieldCheck,
  'cloud agent pull requests': IconCloud,
  'starting point': IconFlag,
  'self-host setup': IconServer,
  'your account': IconUser,
  'your authenticator app': IconKey, 'your passkeys and authenticator apps': IconKey,
  'ai spend each day': IconCost, 'by task': IconGraph, 'by model': IconIntelligence, 'month-end forecast': IconGauge,
  'alert rules': IconBell,
  'endpoint probes': IconShield,
  'live tests': IconPlay,
  'on each bug': IconReports,
  display: IconEye,
  'how ai runs': IconIntelligence,
  keys: IconKey,
  'ai keys': IconKey,
  members: IconMembers,
  invites: IconSend,
  'team rules': IconShieldCheck,
  'more to connect': IconLink,
  'fix a problem': IconHealth,
  advanced: IconSliders,
  'fixes and ci': IconGit,
  'developer details': IconTerminal,
  // Home
  'needs you': IconFlag, 'where your bugs stand': IconAnomalies, 'this week': IconAnomalies, 'experience goals': IconShieldCheck,
  'where flow breaks': IconDrift, 'bugs with a fix this month': IconReports, 'screens that moved after a new version': IconCamera,
  'where visits start': IconReports, release: IconReleases, releases: IconReleases, pages: IconReports, screens: IconCamera,
  'access and details': IconKey, 'recent activity': IconClock,
  'each app: sdk and stuck reports': IconProjects,
  // Integrations
  'your code': IconGit, alerts: IconBell, 'alert events': IconBell, 'fix agent': IconTerminal, 'issue trackers': IconCatalog,
  'errors you already catch (optional)': IconAlertTriangle, 'connected sources': IconLink, 'native app ci secrets': IconLock,
  'update center': IconRefresh, 'sdk health': IconHealth, 'widget on your sites': IconChat, 'setup gaps': IconAlertTriangle, 'add an app': IconProjects,
  // Sign-in, storage, notices and journeys
  'sign-in domains': IconGlobe, 'identity providers': IconSSO, 'add a provider': IconSSO, 'registered. one step is left, in your provider': IconSSO,
  'your apps': IconProjects, 'needs attention': IconAlertTriangle, setup: IconSliders, 'did reporters hear back?': IconBell,
  'where people get stuck': IconAlertTriangle, 'large files': IconGauge,
  // Credits, spend and payments
  'what the credit bought': IconCost, 'who fixes your bugs, and who pays': IconMembers, 'workers on your computer: models': IconServer,
  'try a local model': IconServer, 'break-even: paying customers each app needs': IconBilling, 'payments across apps': IconBilling,
  'payout budget': IconBilling, 'spend per app (30 days)': IconCost, 'per-function breakdown': IconGraph, 'per-model breakdown': IconGraph,
  'ai stages, last 30 days': IconNetwork, 'token use': IconGauge, 'store and payment actions': IconBilling,
  // SQL query and processing jobs
  'tables you can ask about': IconStorage, 'questions to start with': IconChat, 'where the jobs are': IconNetwork,
  'daily throughput · last 14 days': IconAnomalies,
  // Providers and AI routes
  'who is tried first, and what steps in': IconNetwork, 'each provider, for every app': IconSliders, 'cheaper models': IconCost,
  'newer model ready': IconIntelligence, 'fallback orders by feature': IconNetwork, 'cost per hour, last 48 hours': IconAnomalies,
  // Payments
  'paid for, not given': IconAlertTriangle, subscriptions: IconRefresh, payments: IconBilling, 'last heard from': IconClock,
  'refund or look up': IconLink, 'not on this page': IconEye,
  // Upkeep
  'this run': IconPlay, 'what the tools found': IconCatalog,
  // Security and safety
  'ai and agents': IconIntelligence, 'ai and agents: closed': IconIntelligence, encryption: IconLock, 'open findings': IconAlertTriangle,
  'open findings by check': IconAlertTriangle, 'known holes in your dependencies': IconShield, 'risk checks': IconShield, tenancy: IconShield,
  'accounts and resilience': IconShieldCheck, 'what the last ai and agents scan read': IconEye, 'what the last probe run did': IconPlay,
  'what this run checked': IconEye, 'open safety stops': IconAlertTriangle, 'pause switches': IconSliders, 'when mushi mushi stops on its own': IconAlertTriangle,
  'mcp tools waiting for approval': IconTerminal, 'when the score is too high': IconAlertTriangle,
  // Bugs, fixes and grading
  'to fix': IconDiff, 'worth a look': IconEye, closed: IconCheck, 'fix once': IconDiff, 'fixes that broke something': IconAlertTriangle,
  'stuck reports': IconAlertTriangle, 'open reports': IconReports, 'set for later': IconClock, 'shared between apps': IconProjects,
  'how often the grader agrees': IconJudge, 'score distribution': IconGraph, 'prompt versions by step': IconChat,
  // Apps, stores and reporters
  'store review': IconMobile, 'versions in the stores': IconMobile, 'listing details': IconMobile, 'reporter inbox': IconInbox, 'how reporters hear back': IconBell,
  'daily digest': IconInbox, 'what mushi mushi heard': IconMic, 'early access to mushi mushi changes': IconFlag, everyone: IconMembers,
  'mushi mushi bounties': IconRewards, 'bounty schedule': IconClock, 'tester targeting': IconMembers,
  // Rewards
  'point rules': IconSliders, profile: IconUser, disputes: IconAlertTriangle, 'identity verification': IconShieldCheck, 'tier distribution': IconGraph,
  'activity feed · all apps · last 24 h': IconHealth, 'payout ledger': IconBilling, quests: IconFlag, 'retention impact': IconAnomalies,
  'sandbox simulator': IconPlay, 'host webhooks': IconLink, 'tier ladder': IconRewards,
  // CI
  'stopped by the test machine': IconAlertTriangle, 'last 7 days': IconClock, timeline: IconClock, 'job times': IconGauge, machines: IconServer,
  'runner map (advanced)': IconNetwork, 'speed it up': IconBolt, 'slow jobs': IconClock, 'cost and speed': IconCost, 'where ci runs': IconCloud,
  // Ops and all apps
  'needs a look': IconAlertTriangle, today: IconClock, 'is every app reporting?': IconHealth, feed: IconAudit,
  'incoming reports and deploys': IconInbox, 'merge batches, last 7 days': IconGit, 'on the way to a release': IconReleases, 'on the way to your users': IconReleases,
  "what's stuck": IconAlertTriangle, 'set up a worker': IconServer, workers: IconServer, 'flow map': IconNetwork, 'oversized files': IconGauge, 'token files': IconSliders,
  // The bug page and voice
  'recommended skills': IconSkills, environment: IconGlobe, 'device & build': IconMobile, evidence: IconShieldCheck,
  'bugs that share a cause': IconGraph, 'first steps': IconFlag, 'dismissed bugs': IconCheck, 'others who hit this': IconMembers,
  'store reviews as reports': IconMobile, talk: IconMic, 'recent voice requests': IconMic,
  // User stories
  'map from live app': IconGlobe, 'watch your live site': IconEye, 'learn from real visits': IconExplore, drafts: IconInbox,
  'pages the sdk has seen': IconReports, 'map file': IconNote, 'crawler and live probes': IconHealth, 'for your own scripts': IconTerminal,
  // Users and funnels
  'behaviour trend': IconAnomalies, 'by signup source': IconGlobe, 'funnel across apps': IconSliders, 'top events': IconHealth,
  'top pages by views': IconReports, 'top paths': IconNetwork, 'weekly funnel — drop-off between adjacent stages': IconSliders, 'weekly history': IconClock,
  'spikes to check': IconAnomalies,
  // Code, design and database
  'bundle size over time': IconGauge, 'largest file over time': IconGauge, 'how to split each file': IconGit, 'what the code lives with': IconLessons,
  'css variables by scope': IconSliders, components: IconStorage, contrast: IconEye, 'drift from your design': IconDrift, 'drift rules': IconDrift,
  'hard-coded styles by file': IconNote, library: IconCatalog, 'queued token edits': IconPencil, 'your colours': IconSliders, 'database health': IconStorage,
  // Runs and operators
  answered: IconCheck, 'waiting for your ok': IconInbox, submissions: IconInbox, 'looking for something else?': IconLink,
  history: IconClock, 'did the page get better?': IconIterate, 'every ai call': IconAudit, 'queue new run': IconPlay, 'pipeline checklist': IconCheck,
  'test the ai providers': IconHealth, 'what the calls were for': IconNetwork, 'which models answered': IconIntelligence, 'changes to review': IconDrift,
  'provider probes': IconHealth, 'new worker key': IconKey, 'console help index (only you see this)': IconQuery, 'server doctor (only you see this)': IconServer,
  // Testers' pages
  'how it works': IconLessons, 'what points are worth': IconRewards, 'activate your tester profile': IconUser, 'where you stand': IconRewards, 'your points': IconRewards, 'apps you test': IconProjects, 'apps open for testing': IconProjects,
  'what they were told': IconSend,
  'gift card milestone': IconBilling, 'redeem points': IconRewards, 'redemptions on their way': IconSend,
  guide: IconLessons, 'the guide': IconLessons, 'waiting for an answer': IconClock, 'apps that fit you': IconProjects,
  'before you submit': IconCheck, 'your first points are one app away': IconFlag, 'public profile': IconUser,
  'identity verification (kyc)': IconShieldCheck, 'send feedback': IconChat, 'data & privacy': IconLock, 'report a bug': IconReports,
  'sent so far': IconInbox,
}

/** Panels named after a service, whose title is more than the service's name. */
const PANEL_BRANDS: Record<string, string> = {
  'firecrawl (web pages)': 'firecrawl',
  'browserbase (cloud browser)': 'browserbase',
  telegram: 'telegram',
  'team slack bot': 'slack',
  'sentry context': 'sentry',
  'cursor: fix bugs': 'cursor',
  'cursor: improve your apps with skills': 'cursor',
  'firecrawl: find bugs on your live sites': 'firecrawl',
}

const key = (words: string) => words.trim().toLowerCase()

/** The icon before a panel's title, or null for a title with none. */
export function panelIcon(title: string): ReactElement | null {
  const k = key(title)
  const brand = PANEL_BRANDS[k]
  if (brand) return <BrandIcon brand={brand} size={16} decorative />
  const Glyph = PANELS[k]
  return Glyph ? <Glyph size={16} className="shrink-0 text-fg-muted" /> : null
}

/** Tabs by their label. One meaning per word, so "Overview" looks the same on every page. */
const TABS: Record<string, Icon> = {
  // Settings
  general: IconSettings, 'ai keys': IconKey, 'web tools': IconGlobe, 'report by voice': IconMic, 'sdk & connection': IconLink,
  security: IconShield, 'display & sidebar': IconSidebar,
  // Shared by many pages
  overview: IconDashboard, all: IconCatalog, 'all apps': IconProjects, 'this app': IconUser, history: IconClock, recent: IconClock,
  search: IconExplore, settings: IconSettings, setup: IconBolt, configure: IconSliders, usage: IconGauge, log: IconAudit,
  'raw log': IconAudit, breakdown: IconGraph, metrics: IconGauge, trend: IconAnomalies, files: IconStorage, sources: IconRefresh,
  // Home, team and health hubs
  timeline: IconClock, 'weekly insights': IconIntelligence, members: IconMembers, billing: IconBilling, 'activity log': IconAudit,
  compliance: IconCompliance, 'single sign-on': IconSSO, storage: IconStorage, 'all attempts': IconCatalog, 'pull requests': IconGit,
  progress: IconNetwork, queue: IconQueue, 'safety stops': IconAlertTriangle, 'code clean-up': IconRefresh, 'wasted check time': IconClock, 'sudden jumps': IconAnomalies, 'ai spend': IconCost,
  'database changes': IconDrift, 'app weight': IconGauge, growth: IconAnomalies, 'users & funnels': IconMembers, 'user activity': IconHealth,
  connections: IconLink, 'mushi mushi’s ai & jobs': IconServer,
  // Bugs and fixes
  bugs: IconReports, signals: IconHealth, workers: IconServer, 'stopped early': IconAlertTriangle,
  // Credits
  'your credits': IconCost, 'who fixes and who pays': IconMembers,
  // Analytics, cost, quality
  funnels: IconSliders, paths: IconNetwork, people: IconMembers, retention: IconRefresh, 'ai stages': IconNetwork, evaluations: IconJudge,
  prompts: IconChat, spikes: IconAnomalies, changes: IconDrift, scans: IconEye, 'run a scan': IconPlay,
  'agent runs': IconPlay, scorecard: IconQaCoverage, runs: IconPlay, 'new run': IconBolt, 'past checks': IconClock, 'add screens': IconCamera,
  // Compliance and billing
  evidence: IconShieldCheck, dsars: IconInbox, 'data requests': IconInbox, residency: IconGlobe, plans: IconBilling, support: IconChat, 'mcp calls': IconTerminal,
  // Design
  tokens: IconSliders, directions: IconFlag,
  // Codebase
  summary: IconDashboard, ask: IconChat, tour: IconPlay, domains: IconCatalog, knowledge: IconLessons, graph: IconGraph, layers: IconStorage,
  index: IconQuery, explore: IconExplore, groups: IconCatalog,
  // Stories and lessons
  'user stories': IconStory, 'all actions': IconGraph, 'code checks': IconShieldCheck, 'live probes': IconHealth,
  discovery: IconExplore, 'map file': IconNote, stories: IconStory, yaml: IconNote,
  'recurring patterns': IconIterate, 'rules in use': IconLessons, 'try a change': IconQuery,
  // Notifications, onboarding, team
  sent: IconSend, 'how they hear back': IconBell, 'more to connect': IconLink, 'test it': IconPlay, install: IconBolt, 'fix a problem': IconAlertTriangle,
  roster: IconMembers, invites: IconSend,
  // Apps and releases
  'your apps': IconProjects, 'new app': IconBolt, drafts: IconPencil, published: IconReleases, 'app stores': IconMobile,
  // Database, feedback, portfolio, CI, providers, skills
  'natural language': IconChat, 'raw sql': IconTerminal, saved: IconCheck, team: IconMembers, active: IconPlay, shipped: IconReleases,
  digests: IconInbox, pipeline: IconNetwork, 'each app': IconProjects, releases: IconReleases, spend: IconCost, 'fix once': IconDiff,
  payments: IconBilling, digest: IconInbox, now: IconHealth, machines: IconServer, 'speed and cost': IconGauge, 'clean up': IconRefresh,
  'need a look': IconAlertTriangle, working: IconCheck, 'open incidents': IconAlertTriangle, 'skill catalog': IconSkills, 'pipeline runs': IconPlay,
  // Editor agents, rewards, security
  tools: IconSliders, resources: IconStorage, catalog: IconCatalog, examples: IconNote, bounties: IconRewards, 'activity rules': IconSliders,
  'tier ladder': IconAnomalies, contributors: IconMembers, quests: IconFlag, simulator: IconPlay, findings: IconAlertTriangle,
  'ai and agents': IconIntelligence, 'endpoint probes': IconShield, encryption: IconLock,
  // Names the page copy gives (lib/copy.ts tabLabels)
  'ai calls': IconIntelligence, 'scheduled jobs': IconClock, 'recent traces': IconNetwork, severity: IconAlertTriangle, map: IconGraph,
  'in flight': IconPlay, attempts: IconCatalog, grades: IconJudge, branches: IconGit, activity: IconHealth, jobs: IconQueue,
  failing: IconAlertTriangle, 'new draft': IconPencil,
  // A release's panel
  notes: IconNote, video: IconPlay, stores: IconMobile,
}

/** One icon per label, in order; null when any label has none, so a strip is whole or plain. */
export function tabIcons(labels: readonly string[]): ReactElement[] | null {
  const found = labels.map((l) => TABS[key(l)])
  if (found.length === 0 || found.some((g) => !g)) return null
  return found.map((Glyph, i) => <Glyph key={i} size={14} className="shrink-0" />)
}

/** The page's sidebar icon; a detail page ("/reports/123") wears its list's. Null for a page outside the registry. */
export function PageIcon({ pathname }: { pathname: string }): ReactElement | null {
  const parts = pathname.replace(/\/+$/, '').split('/').slice(1)
  for (let n = parts.length; n > 0; n -= 1) {
    const item = NAV_ITEM_BY_PATH.get(`/${parts.slice(0, n).join('/')}`)
    if (item) return <item.icon />
  }
  return null
}

/**
 * The maker of an AI model, from the id a run stored: "grok-4.7?reasoning_effort=xhigh" → grok,
 * "claude-opus-5-5" → claude, "anthropic/claude…" → claude. Null when the name says nothing.
 */
export function modelBrand(model: string | null | undefined): string | null {
  const id = (model ?? '').split('?')[0]!.toLowerCase().split('/').pop()!.trim()
  if (!id) return null
  if (/^(?:claude|opus|sonnet|haiku|fable)\b/.test(id)) return 'claude'
  if (/^(?:gpt|o[1-9]\b|codex|chatgpt|text-embedding|whisper)/.test(id)) return 'openai'
  if (/^grok\b/.test(id)) return 'grok'
  if (/^gemini\b/.test(id)) return 'googlegemini'
  if (/^(?:composer|cursor|vega)\b/.test(id)) return 'cursor'
  if (/^deepseek\b/.test(id)) return 'deepseek'
  if (/^(?:mistral|codestral|devstral)/.test(id)) return 'mistralai'
  return null
}

/** Who makes the models in a Cursor plan's two pools: its own, and the other makers'. */
export const CURSOR_POOL_BRANDS = { first: ['cursor', 'grok'], other: ['claude', 'openai', 'googlegemini'] } as const

/** A small row of logos, for a number that covers several services. */
export function BrandRow({ brands, size = 12 }: { brands: readonly string[]; size?: number }) {
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center gap-1 self-center text-fg-secondary">
      {brands.map((b) => (
        <BrandIcon key={b} brand={b} size={size} decorative />
      ))}
    </span>
  )
}

/** A service, account or model by name, with its logo before it. Without a known logo it is only the name. */
export function BrandName({ brand, size = 16, truncate = false, children }: { brand: string | null | undefined; size?: number; /** Cut a long name with an ellipsis, as the cell around it does. */ truncate?: boolean; children: ReactNode }) {
  if (!resolveBrand(brand)) return <>{children}</>
  return (
    // Baseline, not centre: the name sits on the line of the words around it, the logo centred beside it.
    <span className="inline-flex max-w-full min-w-0 items-baseline gap-1.5">
      <BrandIcon brand={brand!} size={size} decorative className="self-center text-fg" />
      <span className={truncate ? 'min-w-0 truncate' : 'min-w-0'}>{children}</span>
    </span>
  )
}
