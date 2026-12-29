/**
 * FILE: setup-gaps.test.ts
 * PURPOSE: The setup-gaps rules (console ops plan 2026-10-27, P1): what the
 *          GitHub token can do from the App's permissions, a classic token's
 *          scopes or a fine-grained token's reads (writes are never proven by
 *          reading); the 14-day deploy rule; follow-up key, auto-fix key and
 *          Slack lines; platform secrets as present/missing only; audience
 *          filtering; and the 10-minute cache.
 */
import { describe, expect, it } from 'vitest'
import {
  clearRepoAbilities,
  knownWorkflowsAbility,
  rememberRepoAbilities,
  abilitiesFromClassicScopes,
  abilitiesFromInstallation,
  abilitiesFromReadProbes,
  autofixKeyGap,
  classicScopeUse,
  countByStatus,
  deployGap,
  DEPLOY_SILENCE_DAYS,
  followupKeyGap,
  forAudience,
  githubAccessGap,
  llmBudgetGap,
  noRepoGap,
  SETUP_GAPS_CACHE_MS,
  slackGap,
  sortGaps,
  tokenScopesGap,
  type SetupGap,
} from '../../supabase/functions/_shared/setup-gaps.ts'
import { createTtlCache } from '../../supabase/functions/_shared/ttl-cache.ts'
import { platformGaps } from '../../supabase/functions/_shared/platform-setup-checks.ts'

const P = 'p1'
const NOW = new Date('2026-10-27T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 3600_000).toISOString()

describe('GitHub abilities', () => {
  it('reads the App installation permissions (write = yes; read or absent = cannot)', () => {
    expect(abilitiesFromInstallation({ contents: 'write', pull_requests: 'write', actions: 'read', metadata: 'read' }, true)).toEqual({
      contents: 'yes',
      pullRequests: 'yes',
      actions: 'no',
      secrets: 'no',
      workflows: 'no',
    })
    expect(abilitiesFromInstallation({ contents: 'write', workflows: 'write' }, true).workflows).toBe('yes')
  })

  it('a repo outside the installation can do nothing; no permissions in the answer is unknown', () => {
    expect(abilitiesFromInstallation({ contents: 'write' }, false)).toEqual({ contents: 'no', pullRequests: 'no', actions: 'no', secrets: 'no', workflows: 'no' })
    expect(abilitiesFromInstallation(null, true).contents).toBe('unknown')
  })

  it('reads a classic token scope header; workflow files need the workflow scope on top of repo', () => {
    expect(abilitiesFromClassicScopes('read:org, repo, workflow', true)).toEqual({ contents: 'yes', pullRequests: 'yes', actions: 'yes', secrets: 'yes', workflows: 'yes' })
    expect(abilitiesFromClassicScopes('repo', true).workflows).toBe('no')
    expect(abilitiesFromClassicScopes('public_repo', true)).toEqual({ contents: 'yes', pullRequests: 'yes', actions: 'unknown', secrets: 'no', workflows: 'no' })
    expect(abilitiesFromClassicScopes('read:org', true).contents).toBe('no')
    expect(abilitiesFromClassicScopes('repo', false).contents).toBe('no')
  })

  it('a fine-grained token: a working read proves only reading; 403/404 proves it is missing; no answer is unknown', () => {
    expect(abilitiesFromReadProbes({ contents: 200, pullRequests: 200, actions: 403, secrets: 404 })).toEqual({
      contents: 'read_only',
      pullRequests: 'read_only',
      actions: 'no',
      secrets: 'no',
      workflows: 'unknown',
    })
    expect(abilitiesFromReadProbes({ contents: null, pullRequests: 502, actions: 200, secrets: 200 })).toMatchObject({ contents: 'unknown', pullRequests: 'unknown' })
  })
})

describe('githubAccessGap', () => {
  const line = (over: Partial<Parameters<typeof githubAccessGap>[0]>) =>
    githubAccessGap({ projectId: P, repo: 'kensaurus/glot.it', source: 'app', abilities: { contents: 'yes', pullRequests: 'yes', actions: 'yes', secrets: 'no', workflows: 'yes' }, readError: null, ...over })

  it('the App without secrets is not a gap: the owner gets copy-paste commands instead', () => {
    const g = line({})
    expect(g.status).toBe('ok')
    expect(g.summary).toContain("can't write CI secrets; Mushi Mushi gives you copy-paste commands")
    expect(g.fixHref).toBe('/connect#connect-github')
  })

  it('names a missing Workflows permission without making the line a gap: only one-click CI cost fixes need it', () => {
    const g = line({ abilities: { contents: 'yes', pullRequests: 'yes', actions: 'yes', secrets: 'no', workflows: 'no' } })
    expect(g.status).toBe('ok')
    expect(g.summary).toContain("can't edit workflow files (Workflows: Read and write), so one-click CI cost fixes fail")
    expect(line({}).summary).toContain('It can edit workflow files')
    const unknown = line({ source: 'pat_fine_grained', abilities: { contents: 'read_only', pullRequests: 'read_only', actions: 'read_only', secrets: 'read_only', workflows: 'unknown' } })
    expect(unknown.summary).not.toContain('workflow files')
  })

  it('a missing core permission is a gap that names it (the GITHUB_ACTIONS_WRITE_MISSING case)', () => {
    expect(line({ abilities: { contents: 'yes', pullRequests: 'yes', actions: 'read_only', secrets: 'no', workflows: 'yes' } }).status).toBe('unknown')
    const gap = line({ abilities: { contents: 'yes', pullRequests: 'yes', actions: 'no', secrets: 'no', workflows: 'yes' } })
    expect(gap.status).toBe('gap')
    expect(gap.summary).toContain("can't re-run CI (Actions: Read and write)")
  })

  it('a fine-grained token never reads as ok: writes cannot be proven without writing', () => {
    const g = line({ source: 'pat_fine_grained', abilities: { contents: 'read_only', pullRequests: 'read_only', actions: 'read_only', secrets: 'read_only', workflows: 'unknown' } })
    expect(g.status).toBe('unknown')
    expect(g.summary).toContain('it never writes to check')
  })

  it("Mushi's own fallback token is never reported on: it says the app has no token of its own", () => {
    const g = line({ source: 'platform', abilities: null })
    expect(g.status).toBe('unknown')
    expect(g.summary).toContain('no GitHub token of its own')
    expect(g.summary).not.toMatch(/can (push|open|re-run)/)
  })

  it('no token, no repo and an unreadable probe each get a line', () => {
    expect(line({ source: 'none', abilities: null }).status).toBe('gap')
    expect(noRepoGap(P).status).toBe('gap')
    const u = line({ abilities: null, readError: 'GitHub did not answer' })
    expect(u.status).toBe('unknown')
    expect(u.summary).toContain('GitHub did not answer')
  })
})

describe('what a stored token can do beyond what Mushi uses', () => {
  it('names each extra scope once, in plain words, and says nothing is broken', () => {
    const g = tokenScopesGap(P, 'admin:org, delete_repo, gist, read:org, repo, workflow')
    expect(g).toMatchObject({ id: 'github_token_scopes', status: 'gap', fixHref: '/connect#connect-github' })
    expect(g.summary).toBe('Mushi Mushi does not use these: manage your organizations, their teams and members (admin:org), delete repositories (delete_repo) and create and change gists (gist). Anyone who gets hold of the token can. A classic token also works on every repository you can open. Nothing is broken.')
    expect(g.steps).toHaveLength(3)
  })

  it('a scope that another one includes is not named beside it', () => {
    expect(classicScopeUse('repo, public_repo, repo:status, repo_deployment, repo:invite, security_events, admin:repo_hook, write:repo_hook, workflow')).toEqual({ used: ['repo', 'workflow'], extra: [] })
    expect(classicScopeUse('repo, admin:org, write:org, read:org, write:packages, read:packages')?.extra).toEqual(['admin:org', 'write:packages'])
    // Without repo, the webhook scope reaches private repositories, which public_repo does not.
    expect(classicScopeUse('public_repo, write:repo_hook')).toEqual({ used: ['public_repo'], extra: ['write:repo_hook'] })
  })

  it('user is used: Mushi asks for it to read a personal GitHub bill; the smaller token keeps that', () => {
    expect(classicScopeUse('repo, user, user:email')).toEqual({ used: ['repo', 'user'], extra: [] })
    expect(tokenScopesGap(P, 'repo, user, gist').steps![0]).toContain('Plan: Read')
    expect(tokenScopesGap(P, 'repo, gist').steps![0]).not.toContain('Plan: Read')
  })

  it('a scope GitHub adds later is named as it is, never dropped', () => {
    expect(tokenScopesGap(P, 'repo, manage:moon').summary).toContain('does not use these: manage:moon.')
  })

  it('no extras is fine, but it still says that the token reaches every repository', () => {
    const g = tokenScopesGap(P, 'repo, workflow')
    expect(g.status).toBe('ok')
    expect(g.summary).toContain('(repo and workflow)')
    expect(g.summary).toContain('every repository you can open')
  })

  it('an empty scope list is not known, never fine', () => {
    for (const header of ['', ' , ']) {
      expect(classicScopeUse(header)).toBeNull()
      expect(tokenScopesGap(P, header)).toMatchObject({ status: 'unknown', summary: expect.stringContaining('cannot see what else this token can do') })
    }
  })

  it('a fine-grained token says so on its own line, also when a permission is missing; other access does not', () => {
    const read = { contents: 'read_only', pullRequests: 'read_only', actions: 'read_only', secrets: 'no', workflows: 'unknown' } as const
    const line = (source: 'pat_fine_grained' | 'app', actions: 'read_only' | 'no') => githubAccessGap({ projectId: P, repo: 'acme/app', source, abilities: { ...read, actions }, readError: null })
    for (const [actions, status] of [['read_only', 'unknown'], ['no', 'gap']] as const) {
      expect(line('pat_fine_grained', actions)).toMatchObject({ status, summary: expect.stringContaining('cannot see what else this token can do') })
      expect(line('app', actions).summary).not.toContain('what else')
    }
  })
})

describe('deployGap: the 14-day rule (report 9f64a77b)', () => {
  it('never seen, 14 days and older are gaps; 13 days is fine; a failed read is unknown', () => {
    expect(deployGap(P, null, NOW).status).toBe('gap')
    expect(deployGap(P, daysAgo(DEPLOY_SILENCE_DAYS), NOW)).toMatchObject({ status: 'gap', summary: expect.stringContaining('No deploy seen in 14 days') })
    expect(deployGap(P, daysAgo(13.9), NOW)).toMatchObject({ status: 'ok', summary: 'Last deploy seen 13 days ago.' })
    expect(deployGap(P, daysAgo(0.2), NOW).summary).toBe('A deploy was seen today.')
    expect(deployGap(P, undefined, NOW).status).toBe('unknown')
  })

  it('a new app with no fix shipped yet is not a gap: there is nothing to announce', () => {
    const fresh = deployGap(P, null, NOW, false)
    expect(fresh.status).toBe('ok')
    expect(fresh.summary).toContain('No fix has shipped yet')
    // Once a fix shipped, never seeing a deploy is the gap again.
    expect(deployGap(P, null, NOW, true).status).toBe('gap')
  })
})

describe('followupKeyGap', () => {
  it('Mushi turned follow-ups off because the key was deleted: a gap with the reason', () => {
    const g = followupKeyGap({ projectId: P, settings: { enabled: false, offReason: 'The Cursor key was deleted.', keyId: null } })
    expect(g).toMatchObject({ status: 'gap', fixHref: '/settings?tab=byok#review-followups' })
    expect(g.summary).toContain('The Cursor key was deleted.')
  })

  it('on with a deleted or disabled key is a gap; off by choice and on with an active key are fine', () => {
    const s = { enabled: true, offReason: null, keyId: 'k1' }
    expect(followupKeyGap({ projectId: P, settings: s, keyStatus: null }).status).toBe('gap')
    expect(followupKeyGap({ projectId: P, settings: s, keyStatus: 'quota_exhausted' }).summary).toContain('quota exhausted')
    expect(followupKeyGap({ projectId: P, settings: s, keyStatus: 'active' }).status).toBe('ok')
    expect(followupKeyGap({ projectId: P, settings: { enabled: false, offReason: null, keyId: null } }).status).toBe('ok')
    expect(followupKeyGap({ projectId: P, settings: null }).status).toBe('unknown')
  })
})

describe('autofixKeyGap', () => {
  it('auto-fix on with no key that can dispatch is a gap; off or with a key is fine', () => {
    expect(autofixKeyGap({ projectId: P, dispatcher: { autofixOn: true, server: { agentKeys: 0, offKeys: 2 } } })).toMatchObject({
      status: 'gap',
      summary: expect.stringContaining('2 keys are off'),
      fixHref: '/credits#cursor-fix-bugs',
    })
    expect(autofixKeyGap({ projectId: P, dispatcher: { autofixOn: true, server: { agentKeys: 1, offKeys: 0 } } }).status).toBe('ok')
    expect(autofixKeyGap({ projectId: P, dispatcher: { autofixOn: false, server: { agentKeys: 0, offKeys: 0 } } }).status).toBe('ok')
    expect(autofixKeyGap({ projectId: P, dispatcher: null }).status).toBe('unknown')
  })

  it('says fixes are stopped now and names each key with its own problem and repair', () => {
    const gap = autofixKeyGap({
      projectId: P,
      dispatcher: {
        autofixOn: true,
        server: {
          agentKeys: 0,
          offKeys: 3,
          offKeyList: [
            { label: 'main', issue: 'used_up', until: '2026-11-22T06:00:00Z' },
            { label: 'backup', issue: 'spend_down_off' },
            { label: null, issue: 'turned_off' },
          ],
        },
      },
    })
    expect(gap.title).toBe('No Cursor key can start fixes')
    expect(gap.summary).toContain('so automatic fixes are stopped.')
    expect(gap.summary).not.toContain('will')
    expect(gap.summary).toContain('Key "main" is used up until 22 Nov.')
    expect(gap.summary).toContain('Key "backup" has spend-down off.')
    expect(gap.summary).toContain('A key without a name is turned off.')
    expect(gap.steps).toEqual([
      'Key "main": wait until 22 Nov, or add another Cursor key.',
      'Key "backup": turn on spend-down for it.',
      'A key without a name: turn it back on, or add a new Cursor key.',
    ])
  })
})

describe('slackGap', () => {
  const row = (status: string, message: string | null, at = daysAgo(0.01)) => ({ status, message, checked_at: at })
  it('Slack rejecting the token is a gap; a stale or other failure is unknown, not ok', () => {
    expect(slackGap({ projectId: P, connected: true, latest: row('down', 'Slack auth.test error: invalid_auth') }, NOW)).toMatchObject({ status: 'gap', summary: expect.stringContaining('invalid_auth') })
    expect(slackGap({ projectId: P, connected: true, latest: row('down', 'TypeError: fetch failed') }, NOW).status).toBe('unknown')
    expect(slackGap({ projectId: P, connected: true, latest: row('ok', null, daysAgo(2)) }, NOW).status).toBe('unknown')
    expect(slackGap({ projectId: P, connected: true, latest: null }, NOW).status).toBe('unknown')
    expect(slackGap({ projectId: P, connected: true, latest: row('ok', 'Connected') }, NOW).status).toBe('ok')
    expect(slackGap({ projectId: P, connected: false, latest: null }, NOW).status).toBe('ok')
  })

  // MUSHI-MUSHI-SERVER-3A (2026-10-31): the stored channel was not found on
  // every send, for apps on the operator bot (no slack_bot_token_ref).
  it('a channel Slack refuses is a gap, even for an app on the operator bot token', () => {
    const dead = row('down', 'Slack channel C0B82A322RW cannot take posts (channel_not_found). Invite the Mushi Mushi bot to it, or pick another channel in Integrations.')
    for (const connected of [true, false]) {
      expect(slackGap({ projectId: P, connected, latest: dead }, NOW)).toMatchObject({
        status: 'gap',
        summary: expect.stringContaining('channel_not_found'),
      })
    }
    expect(slackGap({ projectId: P, connected: true, latest: row('down', 'Slack channel C1 cannot take posts (is_archived).') }, NOW).status).toBe('gap')
    // A stale channel row is not a current gap.
    expect(slackGap({ projectId: P, connected: false, latest: row('down', 'cannot take posts (channel_not_found)', daysAgo(2)) }, NOW).status).toBe('ok')
  })
})

describe('platform checks', () => {
  it('names only what is missing, never a value, and is audience platform with no app', () => {
    const env: Record<string, string> = { SLACK_CLIENT_ID: 'x', SLACK_SIGNING_SECRET: 'y', LINEAR_OAUTH_CLIENT_ID: 'a', LINEAR_OAUTH_CLIENT_SECRET: 'b' }
    const gaps = platformGaps((n) => !!env[n])
    const slack = gaps.find((g) => g.id === 'platform_slack_oauth')!
    expect(slack).toMatchObject({ status: 'gap', audience: 'platform', projectId: null, missing: ['SLACK_CLIENT_SECRET'] })
    expect(slack.summary).toBe('A server secret is not set, so "Add to Slack" for every app fails.')
    // Walk r8 #34: the line a person reads names no env var; the names stay in `missing` for the fix.
    expect(slack.summary).not.toMatch(/[A-Z]+_[A-Z_]+/)
    expect(gaps.find((g) => g.id === 'platform_linear_oauth')!.status).toBe('ok')
    expect(JSON.stringify(gaps)).not.toMatch(/"x"|"y"|"a"|"b"/)
  })
})

describe('lists', () => {
  const g = (id: string, status: SetupGap['status'], audience: SetupGap['audience'] = 'app_owner'): SetupGap => ({ id, projectId: null, audience, status, title: id, summary: id, fixHref: '/' })

  it('an app page never gets platform lines', () => {
    const all = [g('a', 'gap'), g('platform_slack_oauth', 'gap', 'platform'), g('b', 'ok')]
    expect(forAudience(all, 'app_owner').map((x) => x.id)).toEqual(['a', 'b'])
    expect(forAudience(all, 'platform').map((x) => x.id)).toEqual(['platform_slack_oauth'])
  })

  it('sorts gaps, then unknown, then ok, stable within each; counts each', () => {
    const list = [g('ok1', 'ok'), g('u1', 'unknown'), g('gap1', 'gap'), g('ok2', 'ok'), g('gap2', 'gap')]
    expect(sortGaps(list).map((x) => x.id)).toEqual(['gap1', 'gap2', 'u1', 'ok1', 'ok2'])
    expect(countByStatus(list)).toEqual({ ok: 2, gap: 2, unknown: 1 })
  })
})

describe('createTtlCache', () => {
  it('keeps an entry for 10 minutes, then forgets it; evicts the oldest past the cap', () => {
    const c = createTtlCache<number>(SETUP_GAPS_CACHE_MS, 2)
    c.set('a', 1, 0)
    expect(c.get('a', SETUP_GAPS_CACHE_MS - 1)?.value).toBe(1)
    expect(c.get('a', SETUP_GAPS_CACHE_MS)).toBeNull()
    c.set('a', 1, 0)
    c.set('b', 2, 0)
    c.set('c', 3, 0)
    expect(c.get('a', 1)).toBeNull()
    expect(c.get('c', 1)?.value).toBe(3)
  })
})

describe('knownWorkflowsAbility', () => {
  it('answers from what the setup check last probed, per app and repo, until it expires; never guesses', () => {
    clearRepoAbilities()
    const P = '1000000a-0000-4000-8000-000000000000'
    expect(knownWorkflowsAbility(P, 'acme/app', 0)).toBeNull()
    rememberRepoAbilities(P, 'Acme/App', { contents: 'yes', pullRequests: 'yes', actions: 'yes', secrets: 'no', workflows: 'no' }, 0)
    expect(knownWorkflowsAbility(P, 'acme/app', 1000)).toBe('no')
    expect(knownWorkflowsAbility('1000000b-0000-4000-8000-000000000000', 'acme/app', 1000)).toBeNull()
    expect(knownWorkflowsAbility(P, 'acme/app', 10 * 60_000)).toBeNull()
  })
})

describe('llmBudgetGap (MUSHI-MUSHI-SERVER-3J, 2026-10-30)', () => {
  const resetsAt = '2026-11-01T00:00:00.000Z'
  it('is a gap with the spend, the budget, the reset day and a button to the budget field when the app is over it', () => {
    const gap = llmBudgetGap(P, { budgetUsd: 50, spendUsd: 50.02, over: true, resetsAt })
    expect(gap).toMatchObject({ id: 'llm_budget', status: 'gap', fixHref: '/settings#spend-limits', audience: 'app_owner' })
    expect(gap.summary).toContain('$50.02 of its $50.00')
    expect(gap.summary).toContain('2026-11-01')
  })
  it('passes under the budget and with no budget, and is unknown when the read failed', () => {
    expect(llmBudgetGap(P, { budgetUsd: 50, spendUsd: 12, over: false, resetsAt })).toMatchObject({ status: 'ok', summary: '$12.00 of $50.00 spent this month.' })
    expect(llmBudgetGap(P, { budgetUsd: null, spendUsd: 0, over: false, resetsAt }).status).toBe('ok')
    expect(llmBudgetGap(P, undefined).status).toBe('unknown')
  })

  it('says how much of the spend is an estimate for calls the price book could not price', () => {
    const gap = llmBudgetGap(P, { budgetUsd: 50, spendUsd: 12, over: false, resetsAt, unpricedEstimateUsd: 2.4, unpricedCalls: 3 })
    expect(gap.summary).toBe('$12.00 of $50.00 spent this month. That includes an estimated $2.40 for 3 calls not yet priced, counted at the most they could cost by the price book.')
  })
})
