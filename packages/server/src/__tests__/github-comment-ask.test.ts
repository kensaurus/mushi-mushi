/**
 * "@cursor" on a Mushi fix's pull request, from GitHub (the report: a Cursor pull request could not be
 * continued from GitHub). The commenter's permission is checked before any paid work. Each refusal leaves
 * no ask and replies once; the write user's comment stores one ask with the commenter and the original payer.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  COMMENT_ASKS_PER_REPO_PER_HOUR,
  handleCommentAsk,
  PAYER_REFUSAL,
  PERMISSION_REFUSAL,
  type CommentAskDeps,
  type CommentFix,
  type IssueCommentPayload,
} from '../../supabase/functions/_shared/github-comment-ask.ts'

const PROJECT = '67a6453c-375d-41d7-833a-b33471159442'
const FIX_ID = '89506af5-57fc-437b-b45b-04ca68abc549'
const PR_URL = 'https://github.com/kensaurus/mushi-mushi/pull/1415'
const DELIVERY = 'd3c1a2b4-0000-4000-8000-000000000001'
const NOW = new Date('2026-12-15T12:00:00Z')

function payload(over: Partial<IssueCommentPayload> = {}): IssueCommentPayload {
  return {
    action: 'created',
    issue: { number: 1415, pull_request: { url: 'x' } },
    comment: { id: 9001, body: '@cursor please make these changes on this branch: keep the Playwright server pinned.', user: { login: 'reviewer', id: 42, type: 'User' } },
    repository: { full_name: 'kensaurus/mushi-mushi', owner: { login: 'kensaurus', type: 'User' } },
    installation: { id: 777 },
    ...over,
  }
}

const fix: CommentFix = {
  id: FIX_ID,
  project_id: PROJECT,
  report_id: 'eb263195-1962-473a-803b-19bdfb5039af',
  reportIds: ['eb263195-1962-473a-803b-19bdfb5039af', '078fccc7-1c3a-488b-b8f2-253c499594f7'],
  pr_url: PR_URL,
  pr_number: 1415,
  pr_state: 'open',
  merged_at: null,
  external_agent_ref: { key_id: 'key-main', key_source: 'pool' },
  repo_id: null,
}

type Calls = Record<string, unknown[][]>

function deps(over: Partial<CommentAskDeps> = {}): CommentAskDeps & { calls: Calls } {
  const calls: Calls = {}
  const track = <T extends (...a: never[]) => unknown>(name: string, fn: T): T =>
    ((...args: unknown[]) => {
      ;(calls[name] ??= []).push(args)
      return fn(...(args as never[]))
    }) as unknown as T
  const base: CommentAskDeps = {
    projectFor: async () => PROJECT,
    fixFor: async () => fix,
    claim: async () => true,
    settle: async () => {},
    collaboratorRole: async () => 'write',
    orgAdmin: async () => false,
    flagOn: async () => true,
    recentAsks: async () => 0,
    payerFor: async () => ({ ok: true, payer: { keyId: 'key-main', kind: 'pool' } }),
    readPull: async () => ({ open: true, headSha: 'abc1234', headRepoId: 1, baseRepoId: 1, mergeable: true }),
    createAsk: async () => ({ ok: true, askId: 'ask-1' }),
    kick: async () => {},
    reply: async () => {},
    ...over,
  }
  const wrapped = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, track(k, v as never)])) as unknown as CommentAskDeps
  return Object.assign(wrapped, { calls })
}

const called = (d: { calls: Calls }, name: string) => (d.calls[name] ?? []).length

describe('a GitHub comment that asks Cursor for changes', () => {
  it('a write user stores one ask with the commenter, the comment and the original payer, and kicks the worker', async () => {
    const d = deps()
    const out = await handleCommentAsk(payload(), DELIVERY, d, NOW)
    expect(out).toEqual({ outcome: 'queued', reason: '', askId: 'ask-1' })
    expect(called(d, 'createAsk')).toBe(1)
    const input = (d.calls.createAsk![0] as [Parameters<CommentAskDeps['createAsk']>[0]])[0]
    expect(input).toMatchObject({
      projectId: PROJECT,
      prUrl: PR_URL,
      headSha: 'abc1234',
      reportIds: fix.reportIds,
      payer: { keyId: 'key-main', kind: 'pool' },
      requestedBy: { login: 'reviewer', userId: 42, commentId: 9001 },
    })
    expect(input.body).toContain('keep the Playwright server pinned.')
    expect(called(d, 'kick')).toBe(1)
    expect(called(d, 'reply')).toBe(0)
    expect(d.calls.settle).toEqual([[DELIVERY, 'queued', '', 'ask-1']])
  })

  it('an organization admin with a read role may ask, through the active admin membership', async () => {
    const d = deps({ collaboratorRole: async () => 'read', orgAdmin: async () => true })
    const org = payload({ repository: { full_name: 'acme/app', owner: { login: 'acme', type: 'Organization' } } })
    expect((await handleCommentAsk(org, DELIVERY, d, NOW)).outcome).toBe('queued')
    expect(called(d, 'orgAdmin')).toBe(1)
  })

  it('a read-only user is refused with the permission line, and no ask is stored', async () => {
    const d = deps({ collaboratorRole: async () => 'read', orgAdmin: async () => false })
    const org = payload({ repository: { full_name: 'acme/app', owner: { login: 'acme', type: 'Organization' } } })
    const out = await handleCommentAsk(org, DELIVERY, d, NOW)
    expect(out.outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
    expect(called(d, 'kick')).toBe(0)
    expect(d.calls.reply).toEqual([['acme', 'app', 1415, PERMISSION_REFUSAL]])
  })

  it('an outside contributor (no collaborator permission, 404) is refused and never pays', async () => {
    const d = deps({ collaboratorRole: async () => 'none' })
    expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
    expect(called(d, 'payerFor')).toBe(0)
    expect(called(d, 'createAsk')).toBe(0)
  })

  it('a bot account starts no work and gets no reply, by type or by a [bot] login', async () => {
    for (const user of [{ login: 'cursor-bot', id: 5, type: 'Bot' }, { login: 'cursor[bot]', id: 6, type: 'User' }]) {
      const d = deps()
      const out = await handleCommentAsk(payload({ comment: { id: 9002, body: '@cursor do it', user } }), DELIVERY, d, NOW)
      expect(out.outcome).toBe('ignored')
      expect(called(d, 'claim')).toBe(0)
      expect(called(d, 'reply')).toBe(0)
      expect(called(d, 'createAsk')).toBe(0)
    }
  })

  it('a failed permission call is refused, not guessed', async () => {
    const d = deps({ collaboratorRole: async () => 'failed' })
    expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
    expect(d.calls.reply?.[0]?.[3]).toBe(PERMISSION_REFUSAL)
  })

  it('a redelivered webhook, or the same comment again, starts nothing and gets no second reply', async () => {
    const d = deps({ claim: async () => false })
    const out = await handleCommentAsk(payload(), DELIVERY, d, NOW)
    expect(out.outcome).toBe('duplicate')
    expect(called(d, 'collaboratorRole')).toBe(0)
    expect(called(d, 'createAsk')).toBe(0)
    expect(called(d, 'reply')).toBe(0)
  })

  it('an edited or deleted comment never starts work', async () => {
    for (const action of ['edited', 'deleted']) {
      const d = deps()
      expect((await handleCommentAsk(payload({ action }), DELIVERY, d, NOW)).outcome).toBe('ignored')
      expect(called(d, 'claim')).toBe(0)
      expect(called(d, 'createAsk')).toBe(0)
    }
  })

  it('a payer that cannot pay now is refused: the comment never picks another account', async () => {
    const d = deps({ payerFor: async () => ({ ok: false }) })
    const out = await handleCommentAsk(payload(), DELIVERY, d, NOW)
    expect(out.outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
    expect(d.calls.reply?.[0]?.[3]).toBe(PAYER_REFUSAL)
    expect(PAYER_REFUSAL).toContain('Use Ask for changes in the Mushi Mushi console')
  })

  it('a fix that no account paid for is refused the same way', async () => {
    const d = deps({ fixFor: async () => ({ ...fix, external_agent_ref: null }) })
    expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
  })

  it('a comment without @cursor is ignored before anything is stored', async () => {
    const d = deps()
    expect((await handleCommentAsk(payload({ comment: { id: 9003, body: 'looks good', user: { login: 'reviewer', id: 42, type: 'User' } } }), DELIVERY, d, NOW)).outcome).toBe('ignored')
    expect(called(d, 'claim')).toBe(0)
  })

  it('a comment on an issue, or on a pull request Mushi did not start, starts nothing', async () => {
    const issue = deps()
    expect((await handleCommentAsk(payload({ issue: { number: 3 } }), DELIVERY, issue, NOW)).outcome).toBe('ignored')
    const other = deps({ fixFor: async () => null })
    expect((await handleCommentAsk(payload(), DELIVERY, other, NOW)).outcome).toBe('ignored')
    expect(called(other, 'claim')).toBe(0)
  })

  it('a comment longer than the limit is refused, never cut', async () => {
    const d = deps()
    const out = await handleCommentAsk(payload({ comment: { id: 9004, body: `@cursor ${'x'.repeat(8000)}`, user: { login: 'reviewer', id: 42, type: 'User' } } }), DELIVERY, d, NOW)
    expect(out.outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
  })

  it('the app that does not continue pull requests yet refuses, and stores nothing', async () => {
    const d = deps({ flagOn: async () => false })
    expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
  })

  it('a repository at its hourly limit is refused', async () => {
    const d = deps({ recentAsks: async () => COMMENT_ASKS_PER_REPO_PER_HOUR })
    expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
  })

  it('a pull request that is closed, in a fork or in conflict is refused before anything is stored', async () => {
    const cases: Array<Partial<Awaited<ReturnType<NonNullable<CommentAskDeps['readPull']>>>>> = [
      { open: false },
      { headRepoId: 2, baseRepoId: 1 },
      { mergeable: false },
    ]
    for (const live of cases) {
      const d = deps({ readPull: async () => ({ open: true, headSha: 'abc', headRepoId: 1, baseRepoId: 1, mergeable: true, ...live }) })
      expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
      expect(called(d, 'createAsk')).toBe(0)
    }
  })

  it('a second active ask on the pull request is refused, not queued twice', async () => {
    const d = deps({ createAsk: async () => ({ ok: false, duplicate: true }) })
    expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
    expect(called(d, 'kick')).toBe(0)
  })

  it('a failed database read of the hourly count refuses rather than guessing', async () => {
    const d = deps({ recentAsks: async () => null })
    expect((await handleCommentAsk(payload(), DELIVERY, d, NOW)).outcome).toBe('refused')
    expect(called(d, 'createAsk')).toBe(0)
  })

  it('the reply is short and never quotes the comment', async () => {
    const reply = vi.fn(async (_owner: string, _repo: string, _n: number, _body: string) => {})
    const d = deps({ collaboratorRole: async () => 'read', orgAdmin: async () => false, reply })
    await handleCommentAsk(payload({ repository: { full_name: 'acme/app', owner: { login: 'acme', type: 'Organization' } } }), DELIVERY, d, NOW)
    const text = reply.mock.calls[0]![3]
    expect(text).toBe(PERMISSION_REFUSAL)
    expect(text).not.toContain('keep the Playwright server pinned')
  })
})
