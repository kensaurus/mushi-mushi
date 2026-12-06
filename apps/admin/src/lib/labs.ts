/**
 * FILE: apps/admin/src/lib/labs.ts
 * PURPOSE: Per-feature opt-in for the pages that are not part of the core
 *          bug → diagnosis → fix loop (console audit 2026-10-20, Phase 1).
 *          Replaces the global Quick / Beginner / Advanced switch: the
 *          sidebar always shows the same five pages (ADR 0069), and each Lab
 *          adds its page to a "Labs" group when switched on in Settings › Labs.
 *          Every Lab starts off, the owner's too: they see what customers see.
 *          Modelled on Supabase Studio's Feature Previews (per feature, with
 *          a route to try it), not on an "expert mode".
 *
 *          Every page stays reachable by URL and from ⌘K whether or not its
 *          Lab is on; the toggle only decides what the sidebar lists.
 *
 *          The choice follows the signed-in account (its user metadata,
 *          `mushi_labs`), cached in this browser: on 2026-10-24 the owner
 *          opened another browser and found every Lab "Off".
 */

import { useCallback, useSyncExternalStore } from 'react'

export interface LabFeature {
  id: string
  label: string
  /** One sentence, from the user's side: what they get, not how it is built. */
  description: string
  /** Sidebar route the Lab adds when enabled (first) and any routes it covers. */
  paths: readonly string[]
  /** Group heading in Settings › Labs. */
  group: 'bugs' | 'fixing' | 'checks' | 'team' | 'automation' | 'operator'
  /**
   * True: while this Lab is off its page has no row in the sidebar at all (not even under More pages); it
   * still opens by URL, from ⌘K and from Settings › Labs. Housekeeping 2026-12-06: these pages had little or
   * no use in 30–90 days, and NN/g measured hidden navigation at about half the use of visible navigation, so
   * a long More pages list only buried the pages people do use (ADR 0075 §3, amended).
   */
  hiddenWhenOff?: boolean
}

export const LAB_FEATURES: readonly LabFeature[] = [
  { id: 'bug-clusters', label: 'Bug clusters', description: 'Bugs grouped by shared cause, so one fix can close several reports.', paths: ['/graph'], group: 'bugs' },
  { id: 'voice-reports', label: 'Voice reports', description: 'File a bug or a fix request by talking, from your phone or the console.', paths: ['/voice'], group: 'bugs', hiddenWhenOff: true },
  { id: 'spam-abuse', label: 'Spam & abuse', description: 'Devices and tokens that flood the queue or game tester rewards.', paths: ['/anti-gaming'], group: 'bugs', hiddenWhenOff: true },
  { id: 'ci-runners', label: 'CI runners', description: 'Where your tests run, how long they wait for a machine, and what slows your fixes down.', paths: ['/ci'], group: 'fixing', hiddenWhenOff: true },
  { id: 'code-map', label: 'Code map', description: 'A map of your indexed repository you can ask questions about.', paths: ['/explore'], group: 'fixing', hiddenWhenOff: true },
  { id: 'ux-runs', label: 'UX runs', description: 'A coding agent works through your screens; you see what improved.', paths: ['/ux-runs'], group: 'fixing' },
  { id: 'improvement-runs', label: 'Improvement runs', description: 'One AI drafts a change and a second AI critiques it until it passes.', paths: ['/iterate'], group: 'fixing', hiddenWhenOff: true },
  { id: 'editor-agents', label: 'Editor agents', description: 'Status and catalog of the MCP connection your editor uses.', paths: ['/mcp'], group: 'automation' },
  { id: 'agent-skills', label: 'Agent skills', description: 'Browse agent skills and run skill pipelines on a report.', paths: ['/skills'], group: 'automation' },
  { id: 'ai-prompts', label: 'AI prompts', description: 'Edit and compare the prompts that turn reports into fixes.', paths: ['/prompt-lab'], group: 'checks' },
  { id: 'content-checks', label: 'Content checks', description: 'Review AI-written or user-submitted content flagged as wrong or low quality.', paths: ['/content'], group: 'checks', hiddenWhenOff: true },
  { id: 'fullstack-audit', label: 'Full-stack audit', description: 'One audit across your front end, API and database, with a fix prompt per finding.', paths: ['/fullstack-audit'], group: 'checks', hiddenWhenOff: true },
  { id: 'first-user-test', label: 'First-time user test', description: 'An AI that has never seen your app tries to sign up and use it, and shows where it gets stuck.', paths: ['/first-user-test', '/personas'], group: 'checks', hiddenWhenOff: true },
  { id: 'research', label: 'Research', description: 'Web research attached to a report, through your Firecrawl key.', paths: ['/research'], group: 'checks', hiddenWhenOff: true },
  { id: 'releases', label: 'Releases', description: 'Draft and publish release notes from merged fixes.', paths: ['/releases'], group: 'team' },
  { id: 'ops', label: 'Ops', description: "Payments, releases and alerts from every app in one feed, and your team's own Slack bot.", paths: ['/ops'], group: 'team' },
  { id: 'reporter-updates', label: 'Reporter updates', description: 'Messages your bug reporters see in the widget.', paths: ['/notifications'], group: 'team' },
  { id: 'processing-jobs', label: 'Processing jobs', description: 'The triage and fix job queue, with retries and dead letters.', paths: ['/queue'], group: 'automation' },
  { id: 'tester-rewards', label: 'Tester rewards', description: 'Points, tiers and payouts for people who report bugs.', paths: ['/rewards'], group: 'team', hiddenWhenOff: true },
  { id: 'sql-query', label: 'SQL query', description: 'Ask your Mushi Mushi data a question in plain words or SQL.', paths: ['/query'], group: 'team' },
  // ADR 0069: these left the sidebar's five pages. Each one still opens by URL, ⌘K and in-page links.
  // ADR 0075 batch 2: To-do, Pull requests, Pipeline and Timeline are views of Fixes now, not Labs.
  { id: 'journey-optimizer', label: 'Journey optimizer', description: 'Scans your live site for slow, broken or confusing pages. The scan needs your own Firecrawl key.', paths: ['/journeys'], group: 'checks' },
  { id: 'apps', label: 'Apps', description: 'Every app in this team side by side, with what each one still needs set up.', paths: ['/portfolio'], group: 'operator' },
  { id: 'integrations', label: 'Integrations', description: 'Sentry, Slack, GitHub, Linear and the other tools Mushi Mushi talks to.', paths: ['/integrations/config'], group: 'operator' },
  { id: 'checks', label: 'Checks', description: 'Scheduled tests and page checks for your app, and whether your test runs are healthy.', paths: ['/checks'], group: 'operator' },
  { id: 'team', label: 'Team', description: 'Members, invites, billing and how your team signs in.', paths: ['/team'], group: 'operator' },
] as const

export const LAB_GROUP_LABEL: Record<LabFeature['group'], string> = {
  bugs: 'Bugs',
  fixing: 'Fixing',
  checks: 'Checks and AI quality',
  team: 'Team and reporters',
  automation: 'Automation',
  operator: 'Several apps and a team',
}

const STORAGE_KEY = 'mushi:labs'
const EVENT = 'mushi:labs-change'
const KNOWN = new Set(LAB_FEATURES.map((f) => f.id))

let cached: ReadonlySet<string> | null = null

function read(): ReadonlySet<string> {
  if (cached) return cached
  let ids: string[] = []
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) ids = parsed.filter((v): v is string => typeof v === 'string' && KNOWN.has(v))
  } catch {
    ids = []
  }
  cached = new Set(ids)
  return cached
}

function write(next: ReadonlySet<string>): void {
  cached = next
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]))
      window.dispatchEvent(new CustomEvent(EVENT))
    }
  } catch {
    /* private mode: memory only */
  }
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      cached = null
      listener()
    }
  }
  window.addEventListener(EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}



const ACCOUNT_KEY = 'mushi_labs'

async function pushToAccount(ids: ReadonlySet<string>): Promise<void> {
  try {
    const { supabase } = await import('./supabase')
    await supabase.auth.updateUser({ data: { [ACCOUNT_KEY]: [...ids] } })
  } catch {
    /* offline or signed out: this browser keeps the choice */
  }
}

/**
 * On sign-in: the account's Labs win; a browser that has choices while the
 * account has none sends them up once.
 */
export function syncLabsFromAccount(value: unknown): void {
  if (Array.isArray(value)) {
    const account = new Set(value.filter((v): v is string => typeof v === 'string' && KNOWN.has(v)))
    const local = read()
    if (account.size !== local.size || [...account].some((id) => !local.has(id))) write(account)
    return
  }
  const local = read()
  if (local.size > 0) void pushToAccount(local)
}

function setLabEnabled(id: string, enabled: boolean): void {
  if (!KNOWN.has(id)) return
  const next = new Set(read())
  if (enabled) next.add(id)
  else next.delete(id)
  write(next)
  void pushToAccount(next)
}

/** The Lab that owns a route, if any. */
export function labForPath(pathname: string): LabFeature | null {
  return LAB_FEATURES.find((f) => f.paths.some((p) => pathname === p || pathname.startsWith(`${p}/`))) ?? null
}


export function useLabs(): {
  enabled: ReadonlySet<string>
  isEnabled: (id: string) => boolean
  setEnabled: (id: string, enabled: boolean) => void
} {
  const enabled = useSyncExternalStore(subscribe, read, read)
  const isEnabled = useCallback((id: string) => enabled.has(id), [enabled])
  return { enabled, isEnabled, setEnabled: setLabEnabled }
}
