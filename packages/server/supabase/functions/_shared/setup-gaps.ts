/**
 * FILE: packages/server/supabase/functions/_shared/setup-gaps.ts
 * PURPOSE: Setup gaps (console ops plan 2026-10-27, P1 "See it"): the owner
 *          configuration that is missing or broken for an app, found before
 *          something fails with a 403. Each gap used to surface only when a
 *          button failed, on a different page each time:
 *
 *            - GITHUB_ACTIONS_WRITE_MISSING when a CI re-run was refused
 *              (api/routes/ci.ts), GH_SECRETS_FORBIDDEN when CI secrets could
 *              not be written (api/routes/project-ci-secrets.ts);
 *            - review follow-ups turned off because their key was deleted
 *              (review_followup_off_reason);
 *            - auto-fix on with no Cursor key that can dispatch (/pipeline's
 *              FixOpeners problem, pipeline-view.ts buildDispatchers);
 *            - no deploy event, so reporters are never told their fix is
 *              live (report 9f64a77b);
 *            - a Slack bot token Slack no longer accepts.
 *
 *          Every check returns a line, also when it passes or could not be
 *          read: a check that could not be read is `unknown` with what was
 *          not read, never left out (a missing line would read as "fine").
 *          Server secrets only the operator can set are in
 *          platform-setup-checks.ts (audience 'platform', super-admin doctor).
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 * The route (api/routes/setup-gaps.ts) does the reads and the GitHub probes.
 */

import { agentCreditsSummary, agentCreditsTitle, CLAUDE_FOLLOWUPS_COMMAND, CLAUDE_WORK_COMMAND, type AgentCreditsState } from './agent-credits.ts'
import { offKeyProblem, offKeyRepair, type OffKey } from './pipeline-view.ts'
import { unpricedEstimateNote } from './llm-budget.ts'
import { createTtlCache } from './ttl-cache.ts'

export type GapAudience = 'app_owner' | 'platform'
export type GapStatus = 'ok' | 'gap' | 'unknown'

export interface SetupGap {
  id: string
  projectId: string | null
  audience: GapAudience
  status: GapStatus
  /** A short name for the line ("GitHub access: kensaurus/glot.it"). */
  title: string
  /** What is wrong and what it breaks, in plain words. */
  summary: string
  /** Where to fix it: a console path, or a docs path for platform checks. */
  fixHref: string
  /**
   * Exact steps when the fix is not a page (a command to run on your own
   * computer). The Health check turns a gap with steps into a guided fix.
   */
  steps?: string[]
}

export const FIX_HREFS = {
  github: '/connect#connect-github',
  followups: '/settings?tab=byok#review-followups',
  cursorKeys: '/credits#cursor-fix-bugs',
  deploys: '/recipe',
  slack: '/integrations/config',
  budget: '/settings#spend-limits',
} as const

const DAY = 24 * 3600_000

/** The 14-day rule: no deploy event in this long means reporters are not being told. */
export const DEPLOY_SILENCE_DAYS = 14
/** Slack is probed every 15 minutes (integration-health-probe); older than this is not a reading. */
export const SLACK_PROBE_STALE_MS = DAY
/** How long a project's checks are reused. */
export const SETUP_GAPS_CACHE_MS = 10 * 60_000

// ── GitHub access ───────────────────────────────────────────────────────────

/** `yes`: proven. `read_only`: reads work, writing was not tried (Mushi never writes to check). */
export type Ability = 'yes' | 'read_only' | 'no' | 'unknown'

export interface TokenAbilities {
  contents: Ability
  pullRequests: Ability
  actions: Ability
  secrets: Ability
  /** Editing `.github/workflows/*`: GitHub refuses those commits without it (the one-click CI cost fixes). */
  workflows: Ability
}

export type TokenSource = 'app' | 'pat_classic' | 'pat_fine_grained' | 'platform' | 'none'

const ABILITY_WORDS: Record<keyof TokenAbilities, { verb: string; permission: string }> = {
  contents: { verb: 'push fix branches', permission: 'Contents: Read and write' },
  pullRequests: { verb: 'open pull requests', permission: 'Pull requests: Read and write' },
  actions: { verb: 're-run CI', permission: 'Actions: Read and write' },
  secrets: { verb: 'write CI secrets', permission: 'Secrets: Read and write' },
  workflows: { verb: 'edit workflow files', permission: 'Workflows: Read and write' },
}

/**
 * Needed for fixes to reach a PR and for CI re-runs. Secrets are optional:
 * Mushi hands out copy-paste commands instead. Workflows are optional: only
 * the one-click CI cost fix PRs edit workflow files.
 */
const CORE: Array<keyof TokenAbilities> = ['contents', 'pullRequests', 'actions']

/** Every ability here is a write; an App permission of `read` means it cannot. */
function level(v: unknown): Ability {
  return v === 'write' || v === 'admin' ? 'yes' : 'no'
}

/**
 * A GitHub App installation token: the access-token mint answers with the
 * installation's permissions. They are installation-wide, so `reachable`
 * (GET /repos/:o/:r with the token) says whether this repo is in it.
 */
export function abilitiesFromInstallation(permissions: Record<string, unknown> | null, reachable: boolean | null): TokenAbilities {
  if (reachable === false) return { contents: 'no', pullRequests: 'no', actions: 'no', secrets: 'no', workflows: 'no' }
  if (!permissions) return { contents: 'unknown', pullRequests: 'unknown', actions: 'unknown', secrets: 'unknown', workflows: 'unknown' }
  return {
    contents: level(permissions.contents),
    pullRequests: level(permissions.pull_requests),
    actions: level(permissions.actions),
    secrets: level(permissions.secrets),
    workflows: level(permissions.workflows),
  }
}

/**
 * A classic personal access token: GitHub lists its scopes in
 * `X-OAuth-Scopes` on any answer. `repo` covers contents, pull requests,
 * Actions re-runs and repository secrets; with neither `repo` nor
 * `public_repo` it can only read public repos. Editing workflow files needs
 * the separate `workflow` scope on top.
 */
export function abilitiesFromClassicScopes(header: string, reachable: boolean): TokenAbilities {
  if (!reachable) return { contents: 'no', pullRequests: 'no', actions: 'no', secrets: 'no', workflows: 'no' }
  const scopes = new Set(header.split(',').map((s) => s.trim()).filter(Boolean))
  const workflows: Ability = scopes.has('workflow') ? 'yes' : 'no'
  if (scopes.has('repo')) return { contents: 'yes', pullRequests: 'yes', actions: 'yes', secrets: 'yes', workflows }
  if (scopes.has('public_repo')) return { contents: 'yes', pullRequests: 'yes', actions: 'unknown', secrets: 'no', workflows }
  return { contents: 'no', pullRequests: 'no', actions: 'no', secrets: 'no', workflows: 'no' }
}

/** The classic scopes a feature here asks for: fixes and CI, workflow files, and a personal account's GitHub bill (ci-billing.ts). */
const USED_SCOPES: ReadonlySet<string> = new Set(['repo', 'public_repo', 'workflow', 'user'])

/**
 * Scope → the scopes that already include it, so it is not named beside them. From
 * https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps (read 2026-12-29).
 */
const INCLUDED_IN: Readonly<Record<string, readonly string[]>> = {
  public_repo: ['repo'],
  'repo:status': ['repo'],
  repo_deployment: ['repo'],
  'repo:invite': ['repo'],
  security_events: ['repo'],
  'admin:repo_hook': ['repo'],
  'write:repo_hook': ['repo', 'admin:repo_hook'],
  'read:repo_hook': ['repo', 'admin:repo_hook', 'write:repo_hook'],
  'write:org': ['admin:org'],
  'read:org': ['admin:org', 'write:org'],
  'write:public_key': ['admin:public_key'],
  'read:public_key': ['admin:public_key', 'write:public_key'],
  'write:gpg_key': ['admin:gpg_key'],
  'read:gpg_key': ['admin:gpg_key', 'write:gpg_key'],
  'read:user': ['user'],
  'user:email': ['user'],
  'user:follow': ['user'],
  'read:project': ['project'],
  'read:packages': ['write:packages'],
}

const SCOPE_WORDS: Readonly<Record<string, string>> = {
  'repo:status': 'change commit statuses in private repositories',
  repo_deployment: 'change deployment statuses in private repositories',
  'repo:invite': 'accept repository invitations',
  security_events: 'read and change code scanning results',
  'admin:repo_hook': 'change and delete repository webhooks',
  'write:repo_hook': 'change repository webhooks',
  'read:repo_hook': 'read repository webhooks',
  'admin:org': 'manage your organizations, their teams and members',
  'write:org': "change your organizations' members and projects",
  'read:org': "read your organizations' members and teams",
  'admin:org_hook': 'change and delete organization webhooks',
  'admin:public_key': 'add and delete SSH keys on your account',
  'write:public_key': 'add SSH keys to your account',
  'read:public_key': 'read the SSH keys on your account',
  'admin:gpg_key': 'add and delete GPG keys on your account',
  'write:gpg_key': 'add GPG keys to your account',
  'read:gpg_key': 'read the GPG keys on your account',
  gist: 'create and change gists',
  notifications: 'read your notifications and mark them as read',
  'read:user': 'read your profile',
  'user:email': 'read your email addresses',
  'user:follow': 'follow and unfollow people',
  project: 'change your projects',
  'read:project': 'read your projects',
  delete_repo: 'delete repositories',
  'write:packages': 'publish packages',
  'read:packages': 'download packages',
  'delete:packages': 'delete packages',
  codespace: 'create and manage codespaces',
  'read:audit_log': 'read audit logs',
}

/**
 * The scopes a classic token has and the ones nothing here uses. Null when the
 * header is empty: GitHub then names nothing, which is not proof that the token
 * can do nothing more (GitHub's own `gh` also stops guessing there).
 * @internal exported for its test
 */
export function classicScopeUse(header: string): { used: string[]; extra: string[] } | null {
  const scopes = [...new Set(header.split(',').map((s) => s.trim()).filter(Boolean))]
  if (scopes.length === 0) return null
  // offline_access asks for a refresh token; it gives no access of its own.
  const own = scopes.filter((s) => s !== 'offline_access' && !(INCLUDED_IN[s] ?? []).some((parent) => scopes.includes(parent)))
  return { used: own.filter((s) => USED_SCOPES.has(s)), extra: own.filter((s) => !USED_SCOPES.has(s)) }
}

/** HTTP status of a harmless read, or null when it did not answer in time. */
export interface ReadProbes {
  contents: number | null
  pullRequests: number | null
  actions: number | null
  secrets: number | null
}

/**
 * A fine-grained token has no scope header, and its write permissions cannot
 * be seen without writing. So a read that works proves only `read_only`; a
 * 403 or 404 proves the permission is missing. Workflows has no read of its
 * own to try, so it stays `unknown`.
 */
export function abilitiesFromReadProbes(p: ReadProbes): TokenAbilities {
  const one = (s: number | null): Ability => (s === null ? 'unknown' : s >= 200 && s < 300 ? 'read_only' : s === 403 || s === 404 ? 'no' : 'unknown')
  return { contents: one(p.contents), pullRequests: one(p.pullRequests), actions: one(p.actions), secrets: one(p.secrets), workflows: 'unknown' }
}

export interface RepoAccessInput {
  projectId: string
  /** owner/name */
  repo: string
  source: TokenSource
  abilities: TokenAbilities | null
  /** Why it could not be read (a timeout, GitHub 5xx); null when it was. */
  readError: string | null
  /** A classic token's scope list as GitHub states it; absent for every other kind of access. */
  classicScopes?: string
}

function sourceWords(s: TokenSource): string {
  switch (s) {
    case 'app':
      return 'The Mushi Mushi GitHub App'
    case 'pat_classic':
      return 'Your GitHub token'
    case 'pat_fine_grained':
      return 'Your fine-grained GitHub token'
    default:
      return 'GitHub'
  }
}

/** "a", "a or b", "a, b or c". */
function orList(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`
}

/** No repo connected at all: nothing else about GitHub can be checked. */
export function noRepoGap(projectId: string): SetupGap {
  return {
    id: 'github_access',
    projectId,
    audience: 'app_owner',
    status: 'gap',
    title: 'GitHub repo',
    summary: 'No GitHub repo is connected, so Mushi Mushi cannot open fix pull requests or read CI for this app.',
    fixHref: FIX_HREFS.github,
  }
}

const UNSEEN_TOKEN = 'Mushi Mushi cannot see what else this token can do, because GitHub does not tell it. The token\'s own page on GitHub lists it.'

/** "a", "a and b", "a, b and c". */
function andList(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/**
 * What a stored classic token can do beyond what Mushi uses, by name. One line
 * per app: every repo of an app shares the token. Its own id, never
 * `github_access`: a token that can do too much breaks nothing, and a gap
 * there pauses fixes (health-checks.ts CHECK_META).
 */
export function tokenScopesGap(projectId: string, header: string): SetupGap {
  const base = { id: 'github_token_scopes', projectId, audience: 'app_owner' as const, title: 'What your GitHub token can do', fixHref: FIX_HREFS.github }
  const use = classicScopeUse(header)
  if (!use) return { ...base, status: 'unknown', summary: `GitHub names no scopes for this token. ${UNSEEN_TOKEN}` }
  // A classic token cannot be kept to one repo: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
  const everywhere = 'A classic token also works on every repository you can open'
  if (use.extra.length === 0) {
    return { ...base, status: 'ok', summary: `Your GitHub token has no scopes beyond the ones Mushi Mushi uses (${andList(use.used)}). ${everywhere}; a fine-grained token can be kept to one.` }
  }
  const can = andList(use.extra.map((s) => (SCOPE_WORDS[s] ? `${SCOPE_WORDS[s]} (${s})` : s)))
  return {
    ...base,
    status: 'gap',
    title: 'Your GitHub token can do more than Mushi Mushi needs',
    summary: `Mushi Mushi does not use these: ${can}. Anyone who gets hold of the token can. ${everywhere}. Nothing is broken.`,
    steps: [
      `On GitHub, make a fine-grained token for only the repositories of this app, with Contents, Pull requests and Actions: Read and write. Add Workflows: Read and write for one-click CI cost fixes, and Secrets and Variables: Read and write if Mushi Mushi sets those for you.${use.used.includes('user') ? ' To keep your GitHub bill here, add Plan: Read for a personal account, or Administration: Read for an organization.' : ''}`,
      'Save it in the GitHub connection in place of the old one.',
      'If nothing else uses the old token, delete it on GitHub.',
    ],
  }
}

/** One line per repo: what Mushi's GitHub access there can and cannot do. */
export function githubAccessGap(input: RepoAccessInput): SetupGap {
  const base = { id: `github_access:${input.repo}`, projectId: input.projectId, audience: 'app_owner' as const, title: `GitHub access: ${input.repo}`, fixHref: FIX_HREFS.github }
  if (input.source === 'none') {
    return { ...base, status: 'gap', summary: `No GitHub connection for ${input.repo}: Mushi Mushi cannot open fix pull requests or read CI there.` }
  }
  if (input.source === 'platform') {
    return {
      ...base,
      status: 'unknown',
      summary: `This app has no GitHub token of its own for ${input.repo}; Mushi Mushi uses its own fallback token, so what your access can do is not checked. Connect GitHub.`,
    }
  }
  if (input.readError || !input.abilities) {
    return { ...base, status: 'unknown', summary: `Mushi Mushi could not check what its GitHub access can do in ${input.repo} (${input.readError ?? 'no answer'}).` }
  }
  const a = input.abilities
  const who = sourceWords(input.source)
  const missing = CORE.filter((k) => a[k] === 'no')
  const unproven = CORE.filter((k) => a[k] === 'unknown' || a[k] === 'read_only')
  const can = CORE.filter((k) => a[k] === 'yes').map((k) => ABILITY_WORDS[k].verb)
  const secretsLine =
    a.secrets === 'yes'
      ? ' It can write CI secrets.'
      : a.secrets === 'no'
        ? " It can't write CI secrets; Mushi Mushi gives you copy-paste commands for those instead."
        : ''
  const workflowsLine =
    a.workflows === 'yes'
      ? ' It can edit workflow files, so one-click CI cost fixes can open their pull request.'
      : a.workflows === 'no'
        ? ` It can't edit workflow files (${ABILITY_WORDS.workflows.permission}), so one-click CI cost fixes fail until you add it.`
        : ''
  // GitHub states no list of a fine-grained token's permissions, so silence here would read as "nothing more".
  const unseenLine = input.source === 'pat_fine_grained' ? ` ${UNSEEN_TOKEN}` : ''
  const extra = `${secretsLine}${workflowsLine}${unseenLine}`
  if (missing.length) {
    const list = missing.map((k) => `${ABILITY_WORDS[k].verb} (${ABILITY_WORDS[k].permission})`).join(', ')
    return { ...base, status: 'gap', summary: `${who} in ${input.repo} can't ${list}. Those steps fail until you add it.${extra}` }
  }
  if (unproven.length) {
    const list = orList(unproven.map((k) => ABILITY_WORDS[k].verb))
    return {
      ...base,
      status: 'unknown',
      summary: `${who} in ${input.repo} can read, but Mushi Mushi can't tell whether it may ${list} without writing, and it never writes to check.${extra}`,
    }
  }
  return { ...base, status: 'ok', summary: `${who} in ${input.repo} can ${can.join(', ')}.${extra}` }
}

// ── Review follow-ups ───────────────────────────────────────────────────────

export interface FollowupKeyInput {
  projectId: string
  /** null: the settings could not be read. */
  settings: { enabled: boolean; offReason: string | null; keyId: string | null } | null
  /** The chosen key's status, null when no row exists (deleted). Undefined when no key is chosen. */
  keyStatus?: string | null
}

export function followupKeyGap(input: FollowupKeyInput): SetupGap {
  const base = { id: 'review_followup_key', projectId: input.projectId, audience: 'app_owner' as const, title: 'Review changes key', fixHref: FIX_HREFS.followups }
  const s = input.settings
  if (!s) return { ...base, status: 'unknown', summary: 'Mushi Mushi could not read the review changes settings.' }
  if (!s.enabled && s.offReason) return { ...base, status: 'gap', summary: `Mushi Mushi turned review changes off: ${s.offReason} Pick another Cursor key to turn them back on.` }
  if (!s.enabled) return { ...base, status: 'ok', summary: 'Review changes are off (your choice). The apps on your own computer can take them.' }
  if (s.keyId && input.keyStatus === null) return { ...base, status: 'gap', summary: 'Review changes are on, but the Cursor key they use was deleted. They will not start.' }
  if (s.keyId && input.keyStatus && input.keyStatus !== 'active') {
    return { ...base, status: 'gap', summary: `Review changes are on, but the Cursor key they use is ${input.keyStatus.replace(/_/g, ' ')}. They will not start.` }
  }
  return { ...base, status: 'ok', summary: 'Review changes are on and their Cursor key is active.' }
}

/**
 * Follow-ups that are on with an active key still do not start while the
 * agents are out of credits (2026-11-07 on: 133 held PRs waited on them while
 * this line said "their Cursor key is active").
 */
export function withFollowupCredits(gap: SetupGap, credits: AgentCreditsState | null | undefined): SetupGap {
  if (!credits?.out || gap.status !== 'ok' || !/\bare on\b/.test(gap.summary)) return gap
  return {
    ...gap,
    status: 'gap',
    summary: `Review changes are on, but the coding agent's account is out of credits, so they do not start. ${agentCreditsSummary(credits)}`,
    fixHref: '/credits#agent-credits',
    steps: [`For the pull requests waiting on review fixes, run in your app's folder: ${CLAUDE_FOLLOWUPS_COMMAND}`],
  }
}

// ── Auto-fix dispatch ───────────────────────────────────────────────────────

export interface DispatchInput {
  projectId: string
  /** From buildDispatchers; null when it could not be read. */
  dispatcher: { autofixOn: boolean; server: { agentKeys: number; offKeys: number; offKeyList?: OffKey[] } } | null
  /** Whether the fix agents have credits (agent-credits.ts); absent when not read. */
  credits?: AgentCreditsState | null
  /**
   * A fixer still runs when someone presses Fix it (Mushi Mushi's fixer, Spend credits' "when
   * you ask"). Set by the shared fix-availability rule (fix-together, J5); absent = unknown.
   */
  fixerOnRequest?: boolean
}

export function autofixKeyGap(input: DispatchInput): SetupGap {
  const base = { id: 'autofix_agent_key', projectId: input.projectId, audience: 'app_owner' as const, title: 'Auto-fix agent key', fixHref: FIX_HREFS.cursorKeys }
  const d = input.dispatcher
  if (!d) return { ...base, status: 'unknown', summary: 'Mushi Mushi could not read the auto-fix setting and its Cursor keys.' }
  if (!d.autofixOn) return { ...base, status: 'ok', summary: 'Auto-fix is off (your choice).' }
  // Out of credits (2026-11-07 on): the remedy is not "pick a key", it is
  // another agent until the credits come back (console audit 2026-11-11).
  if (input.credits?.out) {
    return {
      ...base,
      status: 'gap',
      title: agentCreditsTitle(input.credits),
      summary: agentCreditsSummary(input.credits),
      fixHref: '/credits#agent-credits',
      steps: [
        `On your computer, in your app's folder, run: ${CLAUDE_WORK_COMMAND}`,
        `For the pull requests waiting on review fixes, run there: ${CLAUDE_FOLLOWUPS_COMMAND}`,
      ],
    }
  }
  if (d.server.agentKeys === 0 && input.fixerOnRequest) {
    // J5 (user-walk 2026-12-06): Home said "automatic fixes are stopped" while Spend credits said
    // the app can be fixed now, when you ask. Both are true; only automatic fixes wait for a key,
    // so it is one quiet line, not an alert.
    return {
      ...base,
      status: 'ok',
      // F1: the app has a Cursor key that starts fixes when asked, only not automatically.
      summary: d.server.offKeys > 0
        ? 'Fixes run when you press Fix it, on your Cursor key. For automatic fixes, let that key start them on Spend credits.'
        : 'Fixes run when you press Fix it. Add a Cursor key for automatic fixes.',
    }
  }
  if (d.server.agentKeys === 0) {
    // Present tense: automatic fixes are stopped now, not at risk later. Each
    // key gets its own problem and its own repair (report e32cd161).
    // The title names the problem to fix: the health gate prints it as
    // "Paused until this is fixed: <title>. <summary>", where "Automatic fixes
    // are stopped" read as the pause repeated, not what to fix.
    const list = d.server.offKeyList ?? []
    const off = d.server.offKeys
    const keysPart = list.length
      ? ` ${list.map(offKeyProblem).join(' ')}`
      : off
        ? ` ${off} key${off === 1 ? ' is' : 's are'} off, used up, or have spend-down off.`
        : ' You have no Cursor key for this app.'
    return {
      ...base,
      status: 'gap',
      title: 'No Cursor key can start fixes',
      summary: `Auto-fix is on, but no Cursor key can start an agent, so automatic fixes are stopped.${keysPart}`,
      ...(list.length ? { steps: list.map(offKeyRepair) } : off === 0 ? { steps: ['Add a Cursor key for this app.'] } : {}),
    }
  }
  return { ...base, status: 'ok', summary: `Auto-fix is on with ${d.server.agentKeys} Cursor key${d.server.agentKeys === 1 ? '' : 's'} that can start agents.` }
}

// ── Deploy events ───────────────────────────────────────────────────────────

/**
 * The 14-day rule: Mushi tells a reporter their fix is live when a deploy
 * event shows the fix commit running. No deploy event for DEPLOY_SILENCE_DAYS
 * means that message is not going out (report 9f64a77b).
 * `lastDeployAt` undefined: the read failed.
 */
export function deployGap(
  projectId: string,
  lastDeployAt: string | null | undefined,
  now: Date,
  /** False: no fix merged yet, so there is no "your fix is live" to send. Unknown counts as true. */
  hasMergedFix = true,
): SetupGap {
  const base = { id: 'deploy_events', projectId, audience: 'app_owner' as const, title: 'Deploy events', fixHref: FIX_HREFS.deploys }
  if (lastDeployAt === undefined) return { ...base, status: 'unknown', summary: 'Mushi Mushi could not read the deploy events.' }
  if (lastDeployAt === null && !hasMergedFix) {
    // A new app: nothing has shipped, so nothing is missing yet.
    return { ...base, status: 'ok', summary: 'No fix has shipped yet. Once one does, send deploy events so reporters hear their fix is live.' }
  }
  if (lastDeployAt === null) {
    return { ...base, status: 'gap', summary: 'Mushi Mushi has never seen a deploy of this app, so reporters are not told when their fix goes live.' }
  }
  const days = Math.floor((now.getTime() - Date.parse(lastDeployAt)) / DAY)
  if (days >= DEPLOY_SILENCE_DAYS) {
    return { ...base, status: 'gap', summary: `No deploy seen in ${days} days, so reporters are not told when their fix goes live.` }
  }
  return { ...base, status: 'ok', summary: days === 0 ? 'A deploy was seen today.' : `Last deploy seen ${days} day${days === 1 ? '' : 's'} ago.` }
}

// ── Slack ───────────────────────────────────────────────────────────────────

const SLACK_TOKEN_DEAD = /\b(invalid_auth|token_revoked|token_expired|account_inactive|not_authed)\b/

export interface SlackInput {
  projectId: string
  /** null: the settings could not be read. */
  connected: boolean | null
  /** The latest integration_health_history row of kind 'slack'. */
  latest: { status: string; message: string | null; checked_at: string } | null
}

/** The probe's detail when the stored channel cannot take posts (integration-probes.ts). */
const SLACK_CHANNEL_DEAD = /\b(channel_not_found|is_archived|not_in_channel)\b/

export function slackGap(input: SlackInput, now: Date): SetupGap {
  const base = { id: 'slack_bot_token', projectId: input.projectId, audience: 'app_owner' as const, title: 'Slack bot token', fixHref: FIX_HREFS.slack }
  if (input.connected === null) return { ...base, status: 'unknown', summary: 'Mushi Mushi could not read whether Slack is connected.' }
  const row = input.latest
  // Checked before `connected`: an operator-owned app posts with the env
  // bot token and has no slack_bot_token_ref, so it reads as "not
  // connected" while its stored channel fails every send
  // (MUSHI-MUSHI-SERVER-3A, glot.it / the-wanting-mind / yen-yen, 2026-10-31).
  const channelDead = row && row.status === 'down' ? SLACK_CHANNEL_DEAD.exec(row.message ?? '') : null
  if (row && channelDead && now.getTime() - Date.parse(row.checked_at) <= SLACK_PROBE_STALE_MS) {
    return { ...base, status: 'gap', summary: `Slack cannot post to this app's channel (${channelDead[1]}), so Mushi Mushi's Slack messages are skipped. Invite the Mushi Mushi bot to the channel, or pick another one.` }
  }
  if (!input.connected) return { ...base, status: 'ok', summary: 'Slack is not connected (optional).' }
  if (!row || now.getTime() - Date.parse(row.checked_at) > SLACK_PROBE_STALE_MS) {
    return { ...base, status: 'unknown', summary: 'Slack is connected, but Mushi Mushi has not checked its token in the last day.' }
  }
  const dead = SLACK_TOKEN_DEAD.exec(row.message ?? '')
  if (row.status === 'down' && dead) {
    return { ...base, status: 'gap', summary: `Slack no longer accepts the bot token (${dead[1]}), so Mushi Mushi's Slack messages fail. Reconnect Slack.` }
  }
  if (row.status === 'ok') return { ...base, status: 'ok', summary: 'Slack accepts the bot token.' }
  return { ...base, status: 'unknown', summary: `The last Slack check did not pass: ${(row.message ?? row.status).slice(0, 160)}` }
}

// ── Monthly AI budget ───────────────────────────────────────────────────────

export interface LlmBudgetInput {
  budgetUsd: number | null
  spendUsd: number
  over: boolean
  /** When the budget starts over (the 1st, 00:00 UTC). */
  resetsAt: string
  /** The part of spendUsd estimated for calls the price book could not price. */
  unpricedEstimateUsd?: number
  unpricedCalls?: number
  unestimatedCalls?: number
}

/**
 * Over its monthly AI budget, an app's bugs stop being triaged, reviewed and
 * fixed (llm-budget.ts), and the only sign was an error in Sentry
 * (MUSHI-MUSHI-SERVER-3J, 83 events, 2026-10-29). `state` undefined: the read failed.
 */
export function llmBudgetGap(projectId: string, state: LlmBudgetInput | undefined): SetupGap {
  const base = { id: 'llm_budget', projectId, audience: 'app_owner' as const, title: 'Monthly AI budget', fixHref: FIX_HREFS.budget }
  if (!state) return { ...base, status: 'unknown', summary: 'Mushi Mushi could not read this month\'s AI spend.' }
  if (state.budgetUsd == null) return { ...base, status: 'ok', summary: 'No monthly AI budget is set.' }
  const money = (n: number) => `$${n.toFixed(2)}`
  const estimated = unpricedEstimateNote(state)
  if (state.over) {
    return {
      ...base,
      status: 'gap',
      summary: `This app spent ${money(state.spendUsd)} of its ${money(state.budgetUsd)} monthly AI budget, so Mushi Mushi stopped triaging and fixing its bugs until ${state.resetsAt.slice(0, 10)}. Raise the budget to start again now.${estimated}`,
    }
  }
  return { ...base, status: 'ok', summary: `${money(state.spendUsd)} of ${money(state.budgetUsd)} spent this month.${estimated}` }
}

// ── Lists ───────────────────────────────────────────────────────────────────

const STATUS_ORDER: Record<GapStatus, number> = { gap: 0, unknown: 1, ok: 2 }

/** Gaps first, then checks that could not be read, then passes; stable within each. */
export function sortGaps<T extends Pick<SetupGap, 'status'>>(gaps: T[]): T[] {
  return gaps.map((g, i) => ({ g, i })).sort((a, b) => STATUS_ORDER[a.g.status] - STATUS_ORDER[b.g.status] || a.i - b.i).map((x) => x.g)
}

/** Only the lines this audience may see: an app's page never shows platform checks. */
export function forAudience<T extends Pick<SetupGap, 'audience'>>(gaps: T[], audience: GapAudience): T[] {
  return gaps.filter((g) => g.audience === audience)
}

export function countByStatus(gaps: Array<Pick<SetupGap, 'status'>>): Record<GapStatus, number> {
  const out: Record<GapStatus, number> = { ok: 0, gap: 0, unknown: 0 }
  for (const g of gaps) out[g.status]++
  return out
}

// ── What each repo's access can do, as last probed ──────────────────────────

/** By `projectId:owner/repo` (lowercase), kept as long as the setup gaps themselves. */
const repoAbilities = createTtlCache<TokenAbilities>(SETUP_GAPS_CACHE_MS)

/** The setup check (api/routes/setup-gaps.ts) records what it probed. */
export function rememberRepoAbilities(projectId: string, repo: string, abilities: TokenAbilities, nowMs: number): void {
  repoAbilities.set(`${projectId}:${repo.toLowerCase()}`, abilities, nowMs)
}

export function clearRepoAbilities(): void {
  repoAbilities.clear()
}

/**
 * Whether Mushi's GitHub access may edit workflow files in this repo, as the
 * last setup check in this isolate found it; null when no fresh check knows.
 * Cache only: it never probes GitHub. The CI cost fix rollout preview
 * (ci-cost-fix-bundle routes) reads it to warn before a bundle fails on
 * GITHUB_WORKFLOWS_WRITE_MISSING.
 */
export function knownWorkflowsAbility(projectId: string, repo: string, nowMs: number): Ability | null {
  return repoAbilities.get(`${projectId}:${repo.toLowerCase()}`, nowMs)?.value.workflows ?? null
}
