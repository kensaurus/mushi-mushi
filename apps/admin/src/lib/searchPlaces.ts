/**
 * FILE: apps/admin/src/lib/searchPlaces.ts
 * PURPOSE: What the header search can open besides the pages: every tab with an address, every part of Settings,
 *          and the everyday jobs. The tabs come from the lists the pages draw (lib/pageTabs and the page
 *          registries), so a new tab is found without a line here; searchPlaces.test.ts fails for a page whose
 *          tabs this file does not know.
 *
 *          A place carries its page's gates: what the sidebar hides, search hides. `WORDS` holds what people
 *          call a place that its name does not say. A page's own words are in navRegistry (`paletteKeywords`).
 *
 *          Search is on every page: import plain lists here, never a page.
 */

import { QUERY_TABS } from '../components/query/queryTabs'
import { REWARDS_TABS } from '../components/rewards/rewardsTabs'
import { SETTINGS_TAB_IDS, type SettingsTabId } from '../components/settings/types'
import { EXPLORE_ATLAS_TABS } from './exploreExplainer'
import { HEALTH_PROBE_TABS } from './healthExplainer'
import { NAV_PARENTS } from './navRegistry'
import { APPS_HUB, FIXES_HUB, HEALTH_HUB, TEAM_HUB } from './pageHubs'
import {
  AI_SPEND_TABS, ANALYTICS_TABS, ANOMALIES_TABS, AUDIT_TABS, BILLING_TABS, CI_VIEWS, COMPLIANCE_TABS, CREDITS_TABS, DRIFT_TABS,
  FEEDBACK_TABS, INTELLIGENCE_TABS, INVENTORY_TABS, ITERATE_TABS, JUDGE_TABS, LESSONS_TABS, MCP_PAGE_TABS, NOTIFICATIONS_TABS,
  PORTFOLIO_TABS, PROJECTS_TABS, PROVIDERS_TABS, RECIPE_VIEWS, RELEASES_TABS, SCREENS_VIEWS,
} from './pageTabs'
import { QA_COVERAGE_FILTERS } from './qaCoverageFilter'
import { STATIC_ROUTES, type SearchGate, type SearchItem, type StaticRoute } from './searchIndex'
import { SECURITY_VIEWS } from './securityViews'
import { SETTINGS_TAB_DESCRIPTIONS, SETTINGS_TAB_LABELS } from './settingsTabExplainer'

/** What an action does here, when it is not only a page to open. */
type SearchRun = 'theme' | 'sign-out' | 'hotkeys' | 'explain-page'

export interface SearchPlace extends SearchItem, SearchGate {
  /** Recents keep these ids: a page's is its registry id. */
  id: string
  kind: NonNullable<SearchItem['kind']>
  /** The address, or null for an action that only runs. */
  path: string | null
  /** Where it is, in words: ["What went live", "App stores"]. */
  trail: readonly string[]
  /** The page it belongs to, for the icon. */
  page: string
  run?: SearchRun
}

interface TabRow {
  id: string
  label: string
  description?: string
}

interface TabList {
  /** The page's address in navRegistry; its gates apply. */
  page: string
  param: 'tab' | 'view'
  tabs: readonly TabRow[]
  /** The tab the bare address opens. It is the page itself, so it is not a second result. */
  first: string
  /** Tabs the page hides from somebody who may only read. */
  editOnly?: readonly string[]
}

/** The tab rows that are not a list anywhere: the page writes them out. */
const PULL_REQUEST_TABS: readonly TabRow[] = [
  { id: 'activity', label: 'Activity' },
  { id: 'cleanup', label: 'Clean up', description: 'Branches that can go.' },
]
const PROGRESS_TABS: readonly TabRow[] = [{ id: 'workers', label: 'Workers', description: 'The computers that write your fixes, and what each is doing.' }]
const RELEASE_VIEWS: readonly TabRow[] = [{ id: 'videos', label: 'App videos', description: 'A short video of each release.' }]
const DESIGN_VIEWS: readonly TabRow[] = [{ id: 'directions', label: 'Directions' }]
const SCREEN_REPAIR_VIEWS: readonly TabRow[] = [{ id: 'scorecard', label: 'Scorecard', description: 'Every page, scored.' }]
const SAME_BUG_TABS: readonly TabRow[] = [{ id: 'map', label: 'Map', description: 'The similar bugs, drawn as a map.' }]

/** @internal Exported for its test. */
export const TAB_LISTS: readonly TabList[] = [
  { page: '/portfolio', param: 'tab', tabs: PORTFOLIO_TABS, first: 'apps' },
  { page: '/portfolio?view=funnels', param: 'tab', tabs: ANALYTICS_TABS, first: 'overview' },
  { page: '/portfolio?view=insights', param: 'tab', tabs: INTELLIGENCE_TABS, first: 'overview' },
  { page: '/team?view=billing', param: 'tab', tabs: BILLING_TABS, first: 'overview' },
  { page: '/team?view=spend', param: 'tab', tabs: AI_SPEND_TABS, first: 'overview' },
  { page: '/team?view=audit', param: 'tab', tabs: AUDIT_TABS, first: 'overview' },
  { page: '/team?view=compliance', param: 'tab', tabs: COMPLIANCE_TABS, first: 'overview' },
  { page: '/releases', param: 'tab', tabs: RELEASES_TABS, first: 'drafts', editOnly: ['draft'] },
  { page: '/releases', param: 'view', tabs: RELEASE_VIEWS, first: '' },
  { page: '/health', param: 'tab', tabs: HEALTH_PROBE_TABS.map((t) => ({ id: t.id, label: t.label, description: t.plain })), first: 'overview' },
  { page: '/health?view=schema', param: 'tab', tabs: DRIFT_TABS, first: 'overview', editOnly: ['scanner'] },
  { page: '/health?view=spikes', param: 'tab', tabs: ANOMALIES_TABS, first: 'overview' },
  { page: '/fixes?view=pipeline', param: 'tab', tabs: PROGRESS_TABS, first: 'pipeline' },
  { page: '/fixes?view=prs', param: 'tab', tabs: PULL_REQUEST_TABS, first: 'branches' },
  { page: '/mcp', param: 'tab', tabs: MCP_PAGE_TABS, first: 'overview' },
  { page: '/explore', param: 'tab', tabs: EXPLORE_ATLAS_TABS.map((t) => ({ id: t.id, label: t.label, description: t.plain })), first: 'overview' },
  { page: '/graph', param: 'tab', tabs: SAME_BUG_TABS, first: 'groups' },
  { page: '/inventory', param: 'tab', tabs: INVENTORY_TABS, first: 'stories' },
  { page: '/qa-coverage', param: 'tab', tabs: QA_COVERAGE_FILTERS, first: 'all' },
  { page: '/security', param: 'view', tabs: SECURITY_VIEWS, first: 'findings' },
  { page: '/screens', param: 'view', tabs: SCREENS_VIEWS, first: 'overview' },
  { page: '/recipe', param: 'view', tabs: RECIPE_VIEWS, first: 'list' },
  { page: '/design', param: 'view', tabs: DESIGN_VIEWS, first: 'tokens' },
  { page: '/ux-runs', param: 'view', tabs: SCREEN_REPAIR_VIEWS, first: 'runs' },
  { page: '/lessons', param: 'tab', tabs: LESSONS_TABS, first: 'clusters', editOnly: ['query'] },
  { page: '/notifications', param: 'tab', tabs: NOTIFICATIONS_TABS, first: 'overview' },
  { page: '/rewards', param: 'tab', tabs: REWARDS_TABS, first: 'overview', editOnly: ['sandbox'] },
  { page: '/projects', param: 'tab', tabs: PROJECTS_TABS, first: 'overview' },
  { page: '/credits', param: 'tab', tabs: CREDITS_TABS, first: 'bought' },
  { page: '/feedback', param: 'tab', tabs: FEEDBACK_TABS, first: 'all' },
  { page: '/iterate', param: 'tab', tabs: ITERATE_TABS, first: 'runs', editOnly: ['new'] },
  { page: '/judge', param: 'tab', tabs: JUDGE_TABS, first: 'overview' },
  { page: '/ci', param: 'view', tabs: CI_VIEWS, first: 'now' },
  { page: '/providers', param: 'tab', tabs: PROVIDERS_TABS, first: 'routes' },
  { page: '/query', param: 'tab', tabs: QUERY_TABS, first: 'ask' },
]

interface SettingsPart {
  /** The element the address scrolls to. General opens its folds for one inside them. */
  id: string
  tab: SettingsTabId
  /** As the page writes it. */
  label: string
  description: string
}

/** @internal Exported for its test: each part's words must stand on the page. */
export const SETTINGS_PARTS: readonly SettingsPart[] = [
  { id: 'web-address', tab: 'general', label: 'Web address', description: 'Where your app opens in a browser.' },
  { id: 'slack', tab: 'general', label: 'Bug alerts in Slack', description: 'Posts each new bug to a channel.' },
  { id: 'slack-webhook', tab: 'general', label: 'Older Slack webhook', description: 'A simpler way to post alerts.' },
  { id: 'error-tracking', tab: 'general', label: 'Sentry', description: 'Turns production errors into bugs here.' },
  { id: 'supabase', tab: 'general', label: 'Supabase project', description: 'Lets a diagnosis read your database schema and logs.' },
  { id: 'bug-sorting', tab: 'general', label: 'Bug sorting', description: 'How the AI scores and groups new bugs.' },
  { id: 'dedup', tab: 'general', label: 'Grouping similar bugs', description: 'How alike two bugs must be to count as one.' },
  { id: 'daily-limits', tab: 'general', label: 'Daily limits', description: 'Pages read and tests written per day.' },
  { id: 'widget', tab: 'general', label: '“Bug reports by Mushi Mushi” line', description: 'Show or hide the line under the bug form.' },
  { id: 'autofix-mode', tab: 'general', label: 'Fixes', description: 'Which bugs an agent may fix by itself.' },
  { id: 'spend-limits', tab: 'general', label: 'Spend limits', description: 'Stops the AI when this app has spent this much.' },
  { id: 'verified-merge', tab: 'general', label: 'Verified merge', description: 'Merge a fix by itself once it is proven.' },
  { id: 'ci-cost', tab: 'general', label: 'CI cost', description: 'Prices for the minutes your checks use.' },
  { id: 'ci-policy', tab: 'general', label: 'CI policy', description: 'Where your checks may run.' },
  { id: 'settings-account-wide', tab: 'general', label: 'For every app', description: 'Settings for your whole account.' },
  { id: 'two-step-sign-in', tab: 'general', label: 'Two-step sign-in', description: 'A second step when you sign in.' },
  { id: 'slack-links', tab: 'general', label: 'Slack buttons', description: 'The Slack accounts that act as you.' },
  { id: 'ops-slack-bot', tab: 'general', label: 'Team Slack bot', description: 'Alarms and commands for the whole team.' },
  { id: 'close-account', tab: 'general', label: 'Close your account', description: 'Delete your account and its data.' },
  { id: 'ai-provider', tab: 'byok', label: 'Run AI on', description: 'Which AI service reads your bugs.' },
  { id: 'ai-privacy', tab: 'byok', label: 'AI privacy', description: 'What an AI service may see and keep.' },
  { id: 'cursor-caps', tab: 'byok', label: 'Stop using a Cursor key at', description: 'How much of a Cursor plan may be used.' },
  { id: 'review-followups', tab: 'byok', label: 'Review changes', description: 'Whether an agent answers a review by itself.' },
  { id: 'firecrawl', tab: 'tools', label: 'Firecrawl (web pages)', description: 'Reads public web pages for a diagnosis.' },
  { id: 'known-issues-search', tab: 'tools', label: 'Search the web for known fixes', description: 'Looks for others with the same error.' },
  { id: 'acceptance-checks', tab: 'tools', label: 'Make an acceptance check at triage', description: 'A small test for each new bug.' },
  { id: 'browserbase', tab: 'tools', label: 'Browserbase (cloud browser)', description: 'Runs robot tests in a cloud browser.' },
  { id: 'connection', tab: 'sdk', label: 'Check the connection', description: 'Whether your app reaches Mushi Mushi, and a test bug.' },
  { id: 'debug-logging', tab: 'sdk', label: 'Debug logging (this browser)', description: 'More detail in the browser console.' },
  { id: 'live-tests', tab: 'security', label: 'Live tests', description: 'Safe tests against your connected project.' },
  { id: 'notices', tab: 'display', label: 'Notices on your devices', description: 'Which notices you get, and quiet hours.' },
  { id: 'sidebar-pages', tab: 'display', label: 'Choose sidebar pages', description: 'Show or hide pages in the menu.' },
]

interface Job {
  id: string
  label: string
  description: string
  keywords: readonly string[]
  /** An address of a page, tab or part above, whose gates apply; or what it runs. */
  to?: string
  run?: SearchRun
  editOnly?: boolean
  /** Shown before anything is typed. */
  common?: boolean
}

/** The everyday jobs, as the person says them. */
const JOBS: readonly Job[] = [
  { id: 'action:filter:new-reports', label: 'See new bugs', description: 'Bugs nobody has looked at yet.', keywords: ['new bug reports', 'open new bug reports', 'latest bugs', 'untriaged'], to: '/reports?status=new', common: true },
  { id: 'action:filter:urgent-reports', label: 'See critical bugs', description: 'New bugs marked critical.', keywords: ['urgent', 'urgent bugs', 'serious bugs', 'sev1', 'escalation', 'worst bugs'], to: '/reports?status=new&severity=critical' },
  { id: 'action:one-prompt', label: 'Set up or fix with one prompt', description: 'Your coding agent checks, suggests, and you approve once.', keywords: ['one prompt', 'set up with one prompt', 'fix my setup', 'fix setup', 'setup help', 'i am stuck', 'stuck', 'troubleshoot', 'prompt', 'setup prompt', 'copy the prompt', 'agent setup', 'install with ai', 'add mushi to my app', 'one click configuration', 'one click setup', 'easy setup', 'configurator'], to: '/onboarding?tab=prompt', editOnly: true, common: true },
  { id: 'action:bug-button', label: 'Change the bug button', description: 'Its words, colour and corner in your app.', keywords: ['bug button', 'report button', 'feedback button', 'button color', 'button colour', 'button text', 'widget color', 'move the button', 'add the report button'], to: '/onboarding?tab=sdk', common: true },
  { id: 'action:connect-slack', label: 'Connect Slack', description: 'Get each new bug in a Slack channel.', keywords: ['slack', 'slack alert', 'slack channel', 'slack notifications'], to: '/settings?tab=general#slack', common: true },
  { id: 'action:invite', label: 'Invite someone', description: 'Add a teammate by email.', keywords: ['invite', 'invite teammate', 'add user', 'add member', 'add teammate', 'share access', 'coworker', 'colleague'], to: '/team?view=members&tab=invites', common: true },
  { id: 'action:store-versions', label: 'See store versions', description: 'All your apps in both app stores.', keywords: ['app store versions', 'google play versions', 'store version', 'live version', 'ios version', 'android version', 'review status of every app'], to: '/portfolio?tab=releases', common: true },
  { id: 'action:spend-limit', label: 'Set a spending limit', description: 'Stop the AI at an amount you choose.', keywords: ['spending limit', 'budget', 'limit cost', 'limit ai cost', 'cap spending', 'max spend'], to: '/settings?tab=general#spend-limits', common: true },
  { id: 'action:theme', label: 'Switch between light and dark', description: 'For this browser.', keywords: ['theme', 'dark mode', 'light mode', 'dark theme', 'light theme', 'night mode', 'dark', 'light'], run: 'theme', common: true },
  { id: 'action:connect:upgrade', label: 'Update the bug button code', description: 'A pull request with the newest version.', keywords: ['update sdk', 'upgrade sdk', 'sdk version', 'sdk update', 'npm update', 'new sdk version'], to: '/connect' },
  { id: 'action:starting-point', label: 'Change starting point', description: 'What Mushi Mushi should do first.', keywords: ['starting point', 'goal', 'use case', 'first steps', 'getting started'], to: '/settings?tab=display#starting-point' },
  { id: 'action:hotkeys', label: 'Keyboard shortcuts', description: 'Every shortcut in the console.', keywords: ['keyboard', 'shortcuts', 'hotkeys', 'cheatsheet'], run: 'hotkeys' },
  { id: 'action:ask-this-page', label: 'Ask Mushi about this page', description: 'What you can do here.', keywords: ['what can i do on this page', 'explain this page'], run: 'explain-page' },
  { id: 'action:sign-out', label: 'Sign out', description: 'Of every account on this device.', keywords: ['log out', 'logout', 'sign off', 'log off', 'switch account', 'exit'], run: 'sign-out', common: true },
]

/** Everyday words for a place, by address. @internal Exported for its test: an address here must exist. */
export const WORDS: Readonly<Record<string, readonly string[]>> = {
  '/releases?tab=store': ['app store', 'appstore', 'app stores', 'google play', 'play store', 'playstore', 'app store connect', 'testflight', 'review status', 'app review', 'store review', 'store listing', 'in review', 'rejected', 'apple', 'android', 'version', 'app version', 'store version'],
  '/releases?tab=published': ['release notes', 'changelog', 'whats new', 'what is new', 'past releases'],
  '/releases?tab=batch': ['next release', 'ready to ship', 'about to ship', 'release batch'],
  '/portfolio?tab=payments': ['who paid', 'app payments'],
  '/portfolio?tab=break-even': ['profit', 'break even', 'paying customers'],
  '/team?view=billing&tab=plans': ['plans', 'pricing', 'compare plans', 'change plan', 'upgrade plan'],
  '/team?view=billing&tab=support': ['billing help', 'refund', 'billing question'],
  '/team?view=spend&tab=stages': ['which model', 'which ai model', 'ai model'],
  '/team?view=compliance&tab=dsars': ['delete user data', 'data request', 'gdpr request', 'dsar'],
  '/team?view=compliance&tab=residency': ['where is my data', 'data location', 'data residency'],
  '/health?tab=cron': ['cron', 'cron jobs'],
  '/health?view=safety': ['kill switch', 'emergency stop'],
  '/fixes?view=attempts': ['past fixes', 'fix history', 'failed fixes'],
  '/mcp?tab=setup': ['connect cursor', 'connect claude', 'connect my editor', 'mcp setup'],
  '/mcp?tab=catalog': ['mcp tools', 'tool list'],
  '/qa-coverage?tab=failing': ['failed tests', 'failing tests', 'broken tests'],
  '/security?view=encryption': ['post quantum'],
  '/screens?view=add': ['upload screenshots', 'add screenshots'],
  '/notifications?tab=outbox': ['email reporters', 'reply to users', 'reply wording'],
  '/projects?tab=create': ['add app', 'create app', 'new project', 'add project', 'create project', 'add another app'],
  '/settings?tab=byok': ['api key', 'ai key', 'your ai keys', 'byok', 'bring your own key', 'anthropic', 'anthropic key', 'openai', 'openai key', 'openrouter', 'claude key', 'cursor key', 'llm key'],
  '/settings?tab=voice': ['telegram', 'siri'],
  '/settings?tab=sdk': ['install widget', 'sdk', 'project id', 'test bug'],
  '/settings?tab=display': ['look', 'looks', 'dark mode', 'light mode', 'theme', 'appearance', 'density', 'compact', 'focus mode', 'font size', 'colors'],
  '/settings?tab=general': ['general settings'],
  '/settings?tab=general#slack': ['bug alerts', 'slack alert', 'alerts', 'channel'],
  '/settings?tab=general#error-tracking': ['connect sentry', 'error tracking', 'crashes'],
  '/settings?tab=general#supabase': ['connect supabase', 'database link', 'connect database'],
  '/settings?tab=general#dedup': ['duplicate bugs', 'duplicates'],
  '/settings?tab=general#widget': ['branding', 'powered by', 'hide branding', 'remove logo'],
  '/settings?tab=general#autofix-mode': ['autofix', 'automatic fixes', 'auto fix', 'pause fixes', 'stop fixes', 'turn off fixes', 'pause'],
  '/settings?tab=general#spend-limits': ['ai budget'],
  '/settings?tab=general#verified-merge': ['auto merge', 'automerge', 'merge automatically'],
  '/settings?tab=general#settings-account-wide': ['account', 'my account', 'account settings', 'profile'],
  '/settings?tab=general#two-step-sign-in': ['2fa', 'mfa', 'two factor', 'authenticator', 'passkey', 'password', 'two step'],
  '/settings?tab=general#close-account': ['delete account', 'delete my account', 'remove account', 'close account', 'delete my data'],
  '/settings?tab=byok#ai-privacy': ['privacy', 'personal data', 'what ai sees'],
  '/settings?tab=tools#browserbase': ['cloud browser'],
  '/settings?tab=sdk#connection': ['test connection', 'is it connected', 'not receiving bugs', 'send test bug'],
  '/settings?tab=display#notices': ['notifications', 'turn off notifications', 'push notifications', 'mute', 'quiet hours', 'do not disturb', 'email me', 'alerts on my phone'],
  '/settings?tab=display#sidebar-pages': ['menu', 'hide pages', 'show pages', 'pin', 'labs', 'more pages', 'customize menu', 'missing page'],
}

const PAGE_BY_PATH = new Map(STATIC_ROUTES.map((r) => [r.path, r]))

function pageAt(path: string): StaticRoute {
  const page = PAGE_BY_PATH.get(path)
  if (!page) throw new Error(`searchPlaces: no page at ${path}`)
  return page
}

const gatesOf = ({ superAdmin, operatorOnly, cloudOnly }: SearchGate): SearchGate => ({ superAdmin, operatorOnly, cloudOnly })
const withQuery = (path: string, param: string, value: string) => `${path}${path.includes('?') ? '&' : '?'}${param}=${value}`

const PAGES: readonly SearchPlace[] = STATIC_ROUTES.map((r) => ({
  id: r.id, kind: 'page', label: r.label, path: r.path, description: r.description, keywords: r.keywords, trail: [NAV_PARENTS[r.group].title], page: r.path, ...gatesOf(r),
}))

function tabPlaces({ page: at, param, tabs, first, editOnly }: TabList): SearchPlace[] {
  const page = pageAt(at)
  return tabs
    .map((t) => ({ t, path: withQuery(at, param, t.id) }))
    // The first tab is the page; one with a registry entry of its own is a page already.
    .filter(({ t, path }) => t.id !== first && t.id !== 'overview' && !PAGE_BY_PATH.has(path))
    .map(({ t, path }) => ({
      id: `tab:${path}`, kind: 'tab', label: t.label, path, description: t.description ?? '', keywords: WORDS[path] ?? [], trail: [page.label, t.label], page: at,
      ...gatesOf(page), ...(editOnly?.includes(t.id) ? { editOnly: true } : {}),
    }))
}

/** A hub's views that navRegistry does not list, such as Fixes › All attempts. */
const HUB_PLACES: readonly SearchPlace[] = [APPS_HUB, HEALTH_HUB, TEAM_HUB, FIXES_HUB].flatMap((hub) => {
  const page = pageAt(hub.path)
  return hub.views.slice(1).flatMap((v): SearchPlace[] => {
    const path = withQuery(hub.path, 'view', v.id)
    if (PAGE_BY_PATH.has(path)) return []
    return [{ id: `tab:${path}`, kind: 'tab', label: v.label, path, description: '', keywords: WORDS[path] ?? [], trail: [page.label, v.label], page: hub.path, ...gatesOf(page), ...(v.operatorOnly ? { operatorOnly: true } : {}) }]
  })
})

// Settings opens the tab it showed last, so each address here names its tab.
const SETTINGS = pageAt('/settings')
const SETTINGS_PLACES: readonly SearchPlace[] = [
  ...SETTINGS_TAB_IDS.map((tab): SearchPlace => {
    const path = `/settings?tab=${tab}`
    return { id: `tab:${path}`, kind: 'tab', label: SETTINGS_TAB_LABELS[tab], path, description: SETTINGS_TAB_DESCRIPTIONS[tab], keywords: WORDS[path] ?? [], trail: [SETTINGS.label, SETTINGS_TAB_LABELS[tab]], page: '/settings' }
  }),
  ...SETTINGS_PARTS.map((s): SearchPlace => {
    const path = `/settings?tab=${s.tab}#${s.id}`
    return { id: `setting:${s.id}`, kind: 'setting', label: s.label, path, description: s.description, keywords: WORDS[path] ?? [], trail: [SETTINGS.label, SETTINGS_TAB_LABELS[s.tab], s.label], page: '/settings' }
  }),
]

const PLACES: readonly SearchPlace[] = [...TAB_LISTS.flatMap(tabPlaces), ...HUB_PLACES, ...SETTINGS_PLACES]

/** The page, tab or part an address opens: the exact one, else its page. */
function placeAt(path: string): SearchPlace | undefined {
  const page = path.split(/[?#]/)[0]
  return [...PAGES, ...PLACES].find((p) => p.path === path) ?? PAGES.find((p) => path.startsWith(`${p.path}&`)) ?? PAGES.find((p) => p.path === page)
}

const ACTIONS: readonly SearchPlace[] = JOBS.map((j): SearchPlace => {
  const there = j.to ? placeAt(j.to) : undefined
  const trail = there ? (there.kind === 'page' ? [there.label] : there.trail) : []
  return {
    id: j.id, kind: 'action', label: j.label, path: j.to ?? null, description: j.description, keywords: j.keywords, trail, page: there?.page ?? '',
    ...(there ? { superAdmin: there.superAdmin, operatorOnly: there.operatorOnly, cloudOnly: there.cloudOnly, editOnly: there.editOnly } : {}), ...(j.editOnly ? { editOnly: true } : {}), ...(j.run ? { run: j.run } : {}),
  }
})

/** Everything search can open. Of two that rank the same, the earlier one comes first. */
export const SEARCH_PLACES: readonly SearchPlace[] = [...PAGES, ...ACTIONS, ...PLACES]

/** What people do most, for a search box with nothing typed. */
export const COMMON_JOB_IDS: readonly string[] = JOBS.filter((j) => j.common).map((j) => j.id)
