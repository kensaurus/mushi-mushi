/**
 * FILE: apps/admin/src/lib/whoFixes.ts
 * PURPOSE: "Who fixes your bugs, and who pays" on /credits (owner,
 *          2026-12-02: "make this easy to see from mushi console"). Puts two
 *          reads together:
 *
 *            GET /v1/admin/who-fixes   each app's Cursor keys in the order a
 *              cloud fix tries them, the one that fixes and pays (the
 *              server's own pick, with a refused Integrations key skipped),
 *              spend-down and review follow-up keys, and every key's state;
 *            GET /v1/admin/work/lanes  the user's own workers, their apps and
 *              each machine's sign-in check.
 *
 *          Per app: can it be fixed now, who fixes it in order, who pays for
 *          each, the review follow-up key, and the one thing to do next.
 *          The order of Cursor keys is never worked out here: a second copy
 *          is how the console once said "Connected" while the key that paid
 *          was dead (2026-12-02).
 */

import type { RunStatus } from '../components/signal/StatusMark'
import { consoleDate } from './format'
import { maskEmail } from './maskEmail'
import { laneCapturesOnly, laneTaking, workerAgentLabel, type WorkerHost, type WorkerLane, type WorkLanesData } from './workers'

export const WHO_FIXES_PATH = '/v1/admin/who-fixes'

type AccountState = 'works' | 'refused' | 'used_up' | 'off' | 'empty' | 'not_checked' | 'unknown'

interface WhoFixesAccount {
  id: string
  kind: 'app' | 'shared' | 'universal' | 'integrations' | 'server'
  label: string | null
  keyHint: string | null
  appName: string | null
  mine?: boolean
  spendDown: boolean
  state: AccountState
  checkedAt: string | null
  checkedLive: boolean
  until: string | null
}

interface CursorStep {
  accountId: string
  skip: 'refused' | 'empty' | 'used_up' | 'cannot_reach' | null
  fixes: boolean
}

interface WhoFixesApp {
  projectId: string
  name: string
  mode: 'diagnose_only' | 'on_request' | 'confident'
  hasRepo: boolean
  cloudAgent: 'cursor_cloud' | 'claude_code' | 'github_cloud_agent' | 'other'
  cursor: CursorStep[]
  cursorFixer: string | null
  spendDownBy: string | null
  followups: { on: boolean; accountId: string | null } | null
  ai: { payer: 'app' | 'shared' | 'universal' | 'mushi'; provider: 'anthropic' | 'openai' | null } | null
}

export interface WhoFixesData {
  generatedAt: string
  accounts: WhoFixesAccount[]
  apps: WhoFixesApp[]
  /** Apps the caller can open on a team they are not on: not listed, their team's accounts stay private. */
  hidden?: number
}

/**
 * What the section says when it lists no app. "No app yet. Add one" was false for a person given
 * one app of another team (Screens check 2026-12-11, r8: /credits with mushi-mushi open).
 * @internal Exported for tests.
 */
export function whoFixesEmptyLine(data: Pick<WhoFixesData, 'hidden'>): string {
  const n = data.hidden ?? 0
  if (n === 0) return 'No app yet. Add one, and this shows who fixes its bugs.'
  return `${n === 1 ? 'The app you can open belongs' : `The ${n} apps you can open belong`} to a team you are not on, so who fixes ${n === 1 ? 'its' : 'their'} bugs and who pays is shown to that team only.`
}

/** A link inside the console: the one place a step is done. */
interface Step {
  label: string
  to: string
}

/** One fixer of an app, in order, and the account its work bills. */
interface Fixer {
  id: string
  /** 'own': starts fixes by itself; 'ask': when you press "Fix it". */
  when: 'own' | 'ask'
  who: string
  pays: string
  status: RunStatus
  /** Why it is skipped or cannot work now, in a few words. */
  note: string | null
  /** When it is what stops the app: the sentence, and the one place to fix it. */
  why?: string
  fix?: Step
}

interface WhoFixesRow {
  projectId: string
  name: string
  canFix: boolean
  /** Why it cannot be fixed now; null when it can. */
  why: string | null
  fixers: Fixer[]
  /** Lanes on workers that were removed: counted, not listed (they fix nothing). */
  removed: number
  followups: string
  action: Step
}

const LINKS = {
  keys: '/settings?tab=byok',
  integrationsCursor: '/integrations/config#platform-card-cursor_cloud',
  repo: '/integrations/config#platform-card-github',
  mode: '/settings?tab=general#autofix-mode',
  workers: '/pipeline?tab=workers',
  bugs: '/reports?status=open&sort=severity&dir=desc',
} as const

/** Where a person cleans what keeps coding agents out of an app's repo (WorkerLaneCard links there too). */
const agentStopLink = (projectId: string): string => `/security?project=${encodeURIComponent(projectId)}&view=ai`

/** A Cursor key by name, never by secret: "Team key (shared)", "glot's key", "An owner's universal key". */
function accountName(a: WhoFixesAccount | undefined): string {
  if (!a) return 'a key you cannot see'
  if (a.kind === 'integrations') return `${a.appName ?? 'the app'}'s Integrations key`
  if (a.kind === 'server') return "the server's Cursor key"
  const name = a.label ?? (a.keyHint ? `key …${a.keyHint.slice(-4)}` : null)
  if (a.kind === 'universal') return a.mine ? `${name ?? 'Your key'} (your key for every app)` : "an owner's key for every app"
  if (a.kind === 'shared') return `${name ?? 'Team key'} (shared)`
  return name ?? `${a.appName ?? 'the app'}'s key`
}

/** A key's state as a mark and a few words. "Checked" is said only for a live check. */
export function accountStateLine(a: WhoFixesAccount, now: Date): { status: RunStatus; text: string } {
  const when = a.checkedLive ? 'checked just now' : a.checkedAt ? `last test ${consoleDate(a.checkedAt, { now })}` : null
  switch (a.state) {
    case 'works':
      return { status: 'passed', text: `Works${when ? `, ${when}` : ''}` }
    case 'refused':
      return { status: 'failed', text: `Cursor refused it${when ? `, ${when}` : ''}` }
    case 'used_up':
      return { status: 'slow', text: a.until ? `Used up until ${consoleDate(a.until, { now })}` : 'Used up' }
    case 'off':
      return { status: 'cancelled', text: 'Turned off' }
    case 'empty':
      return { status: 'failed', text: 'No key saved' }
    case 'not_checked':
      return { status: 'idle', text: 'Never tested' }
    default:
      return { status: 'idle', text: 'Could not be checked just now' }
  }
}

type SignIn = { ok: boolean | null; account: string | null; words: string }

const BAD_SIGN_IN: Record<string, string> = {
  other_account: 'signed in to another account',
  signed_out: 'signed out',
  missing: 'not installed',
}

/** The sign-in a worker uses for one app's agent (ADR 0080: an app may pick an agent other than the machine's). */
function workerSignIn(host: WorkerHost, agent: 'cursor' | 'claude'): SignIn {
  const s = host.status as {
    checks?: { cursor?: { result?: string; account?: string | null }; claude?: { result?: string } }
    agentChecks?: Record<string, { result?: string } | undefined>
  }
  const machine = workerAgentLabel(host.status) === 'Claude Code' ? 'claude' : 'cursor'
  const own = agent === 'cursor' ? s.checks?.cursor : (s.checks?.claude ?? (s.checks?.cursor && !s.checks.cursor.account ? s.checks.cursor : undefined))
  const result = agent === machine ? own?.result : s.agentChecks?.[agent]?.result
  const raw = agent === 'cursor' ? (s.checks?.cursor?.account ?? host.cursorAccount ?? null) : null
  // Never a whole address on screen (2026-12-05).
  const account = raw ? maskEmail(raw) : null
  if (result === 'expected' || result === 'signed_in') return { ok: true, account, words: 'signed in' }
  if (result && BAD_SIGN_IN[result]) return { ok: false, account, words: BAD_SIGN_IN[result]! }
  return { ok: null, account, words: 'sign-in not checked yet' }
}

function laneFixer(lane: WorkerLane, host: WorkerHost | undefined, now: number): Fixer {
  const agent: 'cursor' | 'claude' = lane.agent ?? (host && workerAgentLabel(host.status) === 'Claude Code' ? 'claude' : 'cursor')
  const agentName = agent === 'claude' ? 'Claude Code' : 'Cursor'
  const hostname = host?.hostname ?? 'a worker'
  const base = { id: lane.id, when: 'own' as const, who: `Your worker ${hostname} (${agentName})` }
  if (!host || host.revoked) return { ...base, pays: '—', status: 'cancelled', note: 'removed' }
  const sign = workerSignIn(host, agent)
  const pays = agent === 'claude' ? `Claude Code sign-in on ${hostname}` : `Cursor sign-in ${sign.account ?? `on ${hostname}`}`
  const blocked = (note: string, label: string, status: RunStatus = 'failed'): Fixer => ({
    ...base,
    pays,
    status,
    note,
    why: `Your worker ${hostname} is ${note}.`,
    fix: { label, to: LINKS.workers },
  })
  if (!host.online) return blocked(`offline since ${consoleDate(host.lastHeartbeatAt, { time: true, now: new Date(now) })}`, 'Start the worker')
  // The server's own sentence, as the Workers tab shows it: signing in or resuming would not help.
  if (lane.agentStop) return { ...base, pays, status: 'waiting', note: 'waits for you', why: lane.agentStop, fix: { label: 'Open Security', to: agentStopLink(lane.projectId) } }
  if (!laneTaking(lane, host, now)) return blocked(lane.config.paused ? 'paused' : 'not taking new bugs', 'Resume the worker', 'waiting')
  if (sign.ok === false) return blocked(sign.words, sign.words === BAD_SIGN_IN.missing ? 'Install the coding agent' : 'Sign in on the worker')
  return { ...base, pays, status: sign.ok ? 'passed' : 'idle', note: sign.ok ? null : sign.words }
}

const SKIP_WORDS: Record<NonNullable<CursorStep['skip']>, string> = {
  refused: 'Cursor refused it, so it is skipped',
  empty: 'no key saved, so it is skipped',
  used_up: 'used up',
  cannot_reach: 'its Cursor account cannot open the repo',
}

/** What to do about the key a cloud fix would use when it cannot work. */
function keyFix(a: WhoFixesAccount | undefined, skip: CursorStep['skip']): { why: string; fix: Step } | null {
  const name = accountName(a)
  if (skip === 'cannot_reach') return { why: `The Cursor account of ${name} cannot open the repo.`, fix: { label: 'Add a key that can open the repo', to: LINKS.keys } }
  if (a?.state === 'refused') return { why: `Cursor refused ${name}.`, fix: { label: 'Replace the key', to: LINKS.keys } }
  if (a?.state === 'used_up' || skip === 'used_up') {
    const until = a?.until ? ` until ${consoleDate(a.until)}` : ''
    return { why: `${name} is used up${until}, and no other key is left.`, fix: { label: 'Add a Cursor key', to: LINKS.keys } }
  }
  return null
}

/** The cloud fix's Cursor keys: the ones skipped, then the one that fixes (and pays). */
function cursorFixers(app: WhoFixesApp, accounts: Map<string, WhoFixesAccount>, now: Date): Fixer[] {
  const out: Fixer[] = []
  for (const step of app.cursor) {
    const a = accounts.get(step.accountId)
    const base = { id: step.accountId, when: 'ask' as const, who: 'Cursor in the cloud', pays: accountName(a) }
    if (step.fixes) {
      // The pick can be a used-up key when every key is used up: Cursor answers for itself then.
      const problem = keyFix(a, step.skip)
      if (problem) out.push({ ...base, status: 'failed', note: step.skip ? SKIP_WORDS[step.skip] : accountStateLine(a!, now).text.toLowerCase(), ...problem })
      else {
        const st = a ? accountStateLine(a, now) : null
        out.push({ ...base, status: st?.status === 'passed' ? 'passed' : 'idle', note: st?.status === 'passed' ? null : (st?.text.toLowerCase() ?? 'state not known') })
      }
      break
    }
    if (step.skip) out.push({ ...base, status: 'cancelled', note: SKIP_WORDS[step.skip] })
  }
  return out
}

const AI_PAYER: Record<NonNullable<WhoFixesApp['ai']>['payer'], string> = {
  app: "the app's own AI key",
  shared: "your team's shared AI key",
  universal: "an owner's AI key for every app",
  mushi: "Mushi Mushi's AI, within your plan",
}

function cloudFixers(app: WhoFixesApp, accounts: Map<string, WhoFixesAccount>, now: Date): Fixer[] {
  if (app.cloudAgent === 'cursor_cloud') {
    const keys = cursorFixers(app, accounts, now)
    if (!keys.some((f) => f.status !== 'cancelled')) {
      keys.push({ id: 'cursor-none', when: 'ask', who: 'Cursor in the cloud', pays: 'no Cursor key', status: 'failed', note: 'no Cursor key it can use', why: 'No Cursor key it can use.', fix: { label: 'Add a Cursor key', to: LINKS.keys } })
    }
    return keys
  }
  if (app.cloudAgent === 'claude_code') {
    const provider = app.ai?.provider === 'openai' ? ' (OpenAI)' : app.ai?.provider === 'anthropic' ? ' (Claude)' : ''
    return [{ id: 'mushi-fixer', when: 'ask', who: "Mushi Mushi's fixer", pays: app.ai ? `${AI_PAYER[app.ai.payer]}${provider}` : 'not known just now', status: app.ai ? 'passed' : 'idle', note: null }]
  }
  if (app.cloudAgent === 'github_cloud_agent') return [{ id: 'github', when: 'ask', who: "GitHub's coding agent", pays: 'your GitHub plan', status: 'passed', note: null }]
  return [{ id: 'other', when: 'ask', who: 'A fix agent Mushi Mushi cannot start', pays: '—', status: 'failed', note: 'choose another', why: 'Its fix agent is not one Mushi Mushi can start.', fix: { label: 'Choose a fix agent', to: LINKS.integrationsCursor } }]
}

function followupsLine(app: WhoFixesApp, accounts: Map<string, WhoFixesAccount>): string {
  if (!app.followups) return 'Not known just now'
  if (!app.followups.on) return 'Off'
  if (!app.followups.accountId) return 'On, but no Cursor key'
  const a = accounts.get(app.followups.accountId)
  const name = accountName(a)
  return a?.state === 'refused' ? `${name}: Cursor refused it` : name
}

/**
 * Every app as one row: can it be fixed now, who fixes it in order (your
 * workers and spend-down on their own, then the cloud fix when you ask), who
 * pays for each, the review follow-up key, and the one next step. Apps that
 * cannot be fixed come first.
 */
export function whoFixesRows(data: WhoFixesData, lanes: WorkLanesData | null | undefined, now: number = Date.now()): WhoFixesRow[] {
  const nowDate = new Date(now)
  const accounts = new Map(data.accounts.map((a) => [a.id, a]))
  const hosts = new Map((lanes?.hosts ?? []).map((h) => [h.id, h]))
  const rows = data.apps.map((app): WhoFixesRow => {
    // A "Captures only" lane fixes nothing, so it is not one of the app's fixers.
    const appLanes = (lanes?.lanes ?? []).filter((l) => l.projectId === app.projectId && l.config.mode === 'fix' && !laneCapturesOnly(l))
    // A lane on a removed worker fixes nothing: it is counted, not listed, so the order shows who fixes
    // (Screens check 2026-12-05: "Removed workers obscure the active route").
    const allLocal = appLanes.map((l) => laneFixer(l, hosts.get(l.hostId), now))
    const local = allLocal.filter((f) => f.note !== 'removed')
    const removed = allLocal.length - local.length
    const spend = app.spendDownBy ? accounts.get(app.spendDownBy) : undefined
    const spendFixer: Fixer[] = app.spendDownBy
      ? [
          spend?.state === 'refused'
            ? { id: `spend-${app.spendDownBy}`, when: 'own', who: 'Cursor in the cloud, spending credits', pays: accountName(spend), status: 'failed', note: 'Cursor refused it', why: `Cursor refused ${accountName(spend)}.`, fix: { label: 'Replace the key', to: LINKS.keys } }
            : { id: `spend-${app.spendDownBy}`, when: 'own', who: 'Cursor in the cloud, spending credits', pays: accountName(spend), status: 'passed', note: null },
        ]
      : []
    const askAllowed = app.mode !== 'diagnose_only' && app.hasRepo
    const cloud = cloudFixers(app, accounts, nowDate).map((f): Fixer =>
      askAllowed || f.status === 'cancelled' ? f : { ...f, status: 'cancelled', note: app.hasRepo ? 'off: this app only explains bugs' : 'no GitHub repo connected', why: undefined, fix: undefined },
    )
    const fixers = [...local, ...spendFixer, ...cloud]
    const canFix = fixers.some((f) => f.status === 'passed' || (f.status === 'idle' && (f.when === 'own' || askAllowed)))
    let why: string | null = null
    let action: Step = { label: 'Fix one now', to: LINKS.bugs }
    if (!canFix) {
      // Your own worker first (you chose it), then the app's setting, its repo, then the cloud key.
      const blocked = [...local, ...spendFixer].find((f) => f.fix) ??
        (app.mode === 'diagnose_only'
          ? { why: 'This app only explains bugs, and no worker takes them.', fix: { label: 'Let Mushi Mushi draft fixes', to: LINKS.mode } }
          : !app.hasRepo
            ? { why: 'No GitHub repo is connected, and no worker takes its bugs.', fix: { label: 'Connect a repo', to: LINKS.repo } }
            : cloud.find((f) => f.fix))
      why = blocked?.why ?? 'Nothing fixes this app yet.'
      action = blocked?.fix ?? { label: 'Start a worker', to: LINKS.workers }
    } else if (app.cursor.some((s) => s.skip === 'refused' && accounts.get(s.accountId)?.kind === 'integrations')) {
      // It fixes on the next key, but the refused key is still saved: the one thing left to tidy.
      action = { label: 'Remove the refused key', to: LINKS.integrationsCursor }
    }
    return { projectId: app.projectId, name: app.name, canFix, why, fixers, removed, followups: followupsLine(app, accounts), action }
  })
  return rows.sort((a, b) => Number(a.canFix) - Number(b.canFix) || a.name.localeCompare(b.name))
}

/** The Cursor keys, with the apps each one pays for when you press "Fix it". */
export function cloudAccounts(data: WhoFixesData): Array<{ account: WhoFixesAccount; name: string; paysFor: string[]; skippedBy: string[] }> {
  return data.accounts.map((a) => ({
    account: a,
    name: accountName(a),
    paysFor: data.apps.filter((app) => app.cursorFixer === a.id).map((app) => app.name),
    skippedBy: data.apps.filter((app) => app.cursor.some((s) => s.accountId === a.id && s.skip)).map((app) => app.name),
  }))
}

/** Each of your workers' sign-ins: the accounts local fixes bill. */
export function workerLogins(lanes: WorkLanesData | null | undefined): Array<{ hostId: string; hostname: string; agent: string; online: boolean; signIn: SignIn }> {
  return (lanes?.hosts ?? [])
    .filter((h) => !h.revoked)
    .map((h) => {
      const agent = workerAgentLabel(h.status)
      return { hostId: h.id, hostname: h.hostname, agent, online: h.online, signIn: workerSignIn(h, agent === 'Claude Code' ? 'claude' : 'cursor') }
    })
}
