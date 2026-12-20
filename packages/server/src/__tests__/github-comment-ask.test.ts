/**
 * "/mushi change" on a Mushi fix's pull request, from GitHub (the report: a Cursor pull request could not be
 * continued from GitHub). The commenter's permission is checked before any paid work. Each refusal leaves
 * no ask and replies once; the write user's comment admits one ask with the commenter and the original payer.
 * @cursor is not a command.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  AMBIGUOUS_REFUSAL,
  COMMENT_ASKS_PER_REPO_PER_HOUR,
  handleCommentAsk,
  mushiChangeRequest,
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
const REQUEST = 'please make these changes on this branch: keep the Playwright server pinned.'

function payload(over: Partial<IssueCommentPayload> = {}): IssueCommentPayload {
  return {
    action: 'created',
    issue: { number: 1415, pull_request: { url: 'x' } },
    comment: { id: 9001, body: `/mushi change ${REQUEST}`, user: { login: 'reviewer', id: 42, type: 'User' } },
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
    fixesFor: async () => [fix],
    prior: async () => null,
    claim: async () => 'inserted',
    settle: async () => {},
    collaboratorRole: async () => 'write',
    orgAdmin: async () => false,
    flagOn: async () => true,
    payerFor: async () => ({ ok: true, payer: { keyId: 'key-main', kind: 'pool' } }),
    readPull: async () => ({ open: true, headSha: 'abc1234', headRepoId: 1, baseRepoId: 1, mergeable: true }),
    admitCommentAsk: async () => ({ status: 'queued', askId: 'ask-1' }),
    kick: async () => {},
    reply: async () => {},
    ...over,
  }
  const wrapped = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, track(k, v as never)])) as unknown as CommentAskDeps
  return Object.assign(wrapped, { calls })
}

const called = (d: { calls: Calls }, name: string) => (d.calls[name] ?? []).length

describe('the /mushi change command', () => {
  it('reads the request after the command, in any case, including the following lines', () => {
    expect(mushiChangeRequest('/mushi change keep the pin')).toBe('keep the pin')
    expect(mushiChangeRequest('/MUSHI CHANGE keep the pin')).toBe('keep the pin')
    expect(mushiChangeRequest('/mushi   change\nkeep the pin')).toBe('keep the pin')
    expect(mushiChangeRequest('  /mushi change keep')).toBe('keep')
    expect(mushiChangeRequest('@cursor keep the pin')).toBeNull()
    expect(mushiChangeRequest('someone wrote "@cursor keep the pin"')).toBeNull()
    expect(mushiChangeRequest('cursor[bot] said @cursor')).toBeNull()
    expect(mushiChangeRequest('hello @cursoragent please')).toBeNull()
    expect(mushiChangeRequest('Look first\n/mushi change keep the pin')).toBeNull()
    expect(mushiChangeRequest('/mushi changelog keep')).toBeNull()
    expect(mushiChangeRequest('/mushi change')).toBe('')
  })
})

describe('a GitHub comment that asks Mushi for changes', () => {
  it('a write user admits one ask with the commenter, the comment and the original payer, and kicks the worker', async () => {
    const d = deps()
    const out = await handleCommentAsk(payload(), DELIVERY, d)
    expect(out).toEqual({ outcome: 'queued', reason: '', askId: 'ask-1' })
    expect(called(d, 'admitCommentAsk')).toBe(1)
    const input = (d.calls.admitCommentAsk![0] as [Parameters<CommentAskDeps['admitCommentAsk']>[0]])[0]
    expect(input).toMatchObject({
      projectId: PROJECT,
      prUrl: PR_URL,
      headSha: 'abc1234',
      reportIds: fix.reportIds,
      payer: { keyId: 'key-main', kind: 'pool' },
      commentId: 9001,
      login: 'reviewer',
      userId: 42,
    })
    expect(input.body).toBe(REQUEST)
    expect(input.body).not.toContain('/mushi change')
    expect(called(d, 'kick')).toBe(1)
    expect(called(d, 'reply')).toBe(0)
    expect(d.calls.settle).toEqual([[DELIVERY, 'queued', '', 'ask-1']])
  })

  it('the words name another account and the original payer is still the only one admitted', async () => {
    const d = deps()
    const body = '/mushi change use key-other, not the original account. keep the pin.'
    const out = await handleCommentAsk(payload({ comment: { id: 9001, body, user: { login: 'reviewer', id: 42, type: 'User' } } }), DELIVERY, d)
    expect(out.outcome).toBe('queued')
    const input = (d.calls.admitCommentAsk![0] as [Parameters<CommentAskDeps['admitCommentAsk']>[0]])[0]
    expect(input.payer).toEqual({ keyId: 'key-main', kind: 'pool' })
    expect(called(d, 'payerFor')).toBe(1)
  })

  it('a request longer than the old limits is kept whole, and one past the console limit is refused', async () => {
    const long = 'x'.repeat(5000)
    expect(long.length).toBeGreaterThan(4000)
    const kept = deps()
    const ok = await handleCommentAsk(payload({ comment: { id: 9001, body: `/mushi change ${long}`, user: { login: 'reviewer', id: 42, type: 'User' } } }), DELIVERY, kept)
    expect(ok.outcome).toBe('queued')
    expect((kept.calls.admitCommentAsk![0] as [Parameters<CommentAskDeps['admitCommentAsk']>[0]])[0].body).toBe(long)

    const over = deps()
    const refused = await handleCommentAsk(payload({ comment: { id: 9004, body: `/mushi change ${'x'.repeat(8001)}`, user: { login: 'reviewer', id: 42, type: 'User' } } }), DELIVERY, over)
    expect(refused.outcome).toBe('refused')
    expect(called(over, 'admitCommentAsk')).toBe(0)
  })

  it('an organization admin with a read role may ask, through the active admin membership', async () => {
    const d = deps({ collaboratorRole: async () => 'read', orgAdmin: async () => true })
    const org = payload({ repository: { full_name: 'acme/app', owner: { login: 'acme', type: 'Organization' } } })
    expect((await handleCommentAsk(org, DELIVERY, d)).outcome).toBe('queued')
    expect(called(d, 'orgAdmin')).toBe(1)
  })

  it('a rejected comment never reaches admission', async () => {
    const cases: Array<Partial<CommentAskDeps>> = [
      { collaboratorRole: async () => 'read', orgAdmin: async () => false },
      { collaboratorRole: async () => 'none' },
      { collaboratorRole: async () => 'failed' },
      { payerFor: async () => ({ ok: false }) },
    ]
    for (const over of cases) {
      const d = deps(over)
      const org = payload({ repository: { full_name: 'acme/app', owner: { login: 'acme', type: 'Organization' } } })
      expect((await handleCommentAsk(org, DELIVERY, d)).outcome).toBe('refused')
      expect(called(d, 'admitCommentAsk')).toBe(0)
      expect(called(d, 'kick')).toBe(0)
    }
  })

  it('a read-only user is refused with the permission line, and no ask is admitted', async () => {
    const d = deps({ collaboratorRole: async () => 'read', orgAdmin: async () => false })
    const org = payload({ repository: { full_name: 'acme/app', owner: { login: 'acme', type: 'Organization' } } })
    const out = await handleCommentAsk(org, DELIVERY, d)
    expect(out.outcome).toBe('refused')
    expect(called(d, 'admitCommentAsk')).toBe(0)
    expect(called(d, 'kick')).toBe(0)
    expect(d.calls.reply).toEqual([['acme', 'app', 1415, PERMISSION_REFUSAL]])
  })

  it('an outside contributor (no collaborator permission, 404) is refused and never pays', async () => {
    const d = deps({ collaboratorRole: async () => 'none' })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
    expect(called(d, 'payerFor')).toBe(0)
    expect(called(d, 'admitCommentAsk')).toBe(0)
  })

  it('a bot account starts no work and gets no reply, even when it writes the command', async () => {
    for (const user of [{ login: 'cursor-bot', id: 5, type: 'Bot' }, { login: 'cursor[bot]', id: 6, type: 'User' }]) {
      const d = deps()
      const out = await handleCommentAsk(payload({ comment: { id: 9002, body: '/mushi change do it', user } }), DELIVERY, d)
      expect(out.outcome).toBe('ignored')
      expect(called(d, 'claim')).toBe(0)
      expect(called(d, 'reply')).toBe(0)
      expect(called(d, 'admitCommentAsk')).toBe(0)
    }
  })

  it('a failed permission call is refused, not guessed', async () => {
    const d = deps({ collaboratorRole: async () => 'failed' })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
    expect(called(d, 'admitCommentAsk')).toBe(0)
    expect(d.calls.reply?.[0]?.[3]).toBe(PERMISSION_REFUSAL)
  })

  it('a redelivered webhook that already has an ask starts nothing and gets no second reply', async () => {
    const d = deps({ prior: async () => ({ outcome: 'queued', askId: 'ask-1' }) })
    const out = await handleCommentAsk(payload(), DELIVERY, d)
    expect(out.outcome).toBe('duplicate')
    expect(called(d, 'collaboratorRole')).toBe(0)
    expect(called(d, 'admitCommentAsk')).toBe(0)
    expect(called(d, 'reply')).toBe(0)
    expect(called(d, 'kick')).toBe(0)
  })

  it('a claim left received, or failed, before the ask existed is resumed and admitted once', async () => {
    for (const outcome of ['received', 'failed'] as const) {
      const d = deps({ prior: async () => ({ outcome, askId: null }) })
      expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('queued')
      expect(called(d, 'claim')).toBe(0)
      expect(called(d, 'admitCommentAsk')).toBe(1)
    }
  })

  it('a claim that loses the insert race and finds the ask already there does not admit again', async () => {
    let n = 0
    const d = deps({
      prior: async () => (n++ === 0 ? null : { outcome: 'queued' as const, askId: 'ask-1' }),
      claim: async () => 'conflict',
    })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('duplicate')
    expect(called(d, 'admitCommentAsk')).toBe(0)
    expect(called(d, 'reply')).toBe(0)
  })

  it('an edited or deleted comment never starts work', async () => {
    for (const action of ['edited', 'deleted']) {
      const d = deps()
      expect((await handleCommentAsk(payload({ action }), DELIVERY, d)).outcome).toBe('ignored')
      expect(called(d, 'claim')).toBe(0)
      expect(called(d, 'admitCommentAsk')).toBe(0)
    }
  })

  it('a payer that cannot pay now is refused: the comment never picks another account', async () => {
    const d = deps({ payerFor: async () => ({ ok: false }) })
    const out = await handleCommentAsk(payload(), DELIVERY, d)
    expect(out.outcome).toBe('refused')
    expect(called(d, 'admitCommentAsk')).toBe(0)
    expect(d.calls.reply?.[0]?.[3]).toBe(PAYER_REFUSAL)
    expect(PAYER_REFUSAL).toContain('Use Ask for changes in the Mushi Mushi console')
  })

  it('a fix that no account paid for is refused the same way', async () => {
    const d = deps({ fixesFor: async () => [{ ...fix, external_agent_ref: null }] })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
    expect(called(d, 'admitCommentAsk')).toBe(0)
  })

  it('a comment without the command, including @cursor, is ignored before anything is stored', async () => {
    for (const body of ['looks good', '@cursor please make these changes', '> @cursor do it', 'mail the @cursor team']) {
      const d = deps()
      expect((await handleCommentAsk(payload({ comment: { id: 9003, body, user: { login: 'reviewer', id: 42, type: 'User' } } }), DELIVERY, d)).outcome).toBe('ignored')
      expect(called(d, 'fixesFor')).toBe(0)
      expect(called(d, 'claim')).toBe(0)
    }
  })

  it('a comment on an issue, or on a pull request Mushi did not start, starts nothing', async () => {
    const issue = deps()
    expect((await handleCommentAsk(payload({ issue: { number: 3 } }), DELIVERY, issue)).outcome).toBe('ignored')
    const other = deps({ fixesFor: async () => [] })
    expect((await handleCommentAsk(payload(), DELIVERY, other)).outcome).toBe('ignored')
    expect(called(other, 'claim')).toBe(0)
  })

  it('two projects bound to the repository, both owning a fix, queue nothing', async () => {
    const d = deps({ fixesFor: async () => [fix, { ...fix, id: 'other-fix', project_id: 'other-project' }] })
    const out = await handleCommentAsk(payload(), DELIVERY, d)
    expect(out.outcome).toBe('refused')
    expect(called(d, 'admitCommentAsk')).toBe(0)
    expect(d.calls.reply?.[0]?.[3]).toBe(AMBIGUOUS_REFUSAL)
    expect((d.calls.claim?.[0] as [Parameters<CommentAskDeps['claim']>[0]])[0].projectId).toBeNull()
  })

  it('the app that does not continue pull requests yet refuses, and admits nothing', async () => {
    const d = deps({ flagOn: async () => false })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
    expect(called(d, 'admitCommentAsk')).toBe(0)
  })

  it('a repository at its hourly limit is refused, and the limit is five', async () => {
    expect(COMMENT_ASKS_PER_REPO_PER_HOUR).toBe(5)
    const d = deps({ admitCommentAsk: async () => ({ status: 'limited' }) })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
    expect(called(d, 'kick')).toBe(0)
  })

  it('a pull request that is closed, in a fork or in conflict is refused before the ask is admitted', async () => {
    const cases: Array<Partial<Awaited<ReturnType<NonNullable<CommentAskDeps['readPull']>>>>> = [
      { open: false },
      { headRepoId: 2, baseRepoId: 1 },
      { mergeable: false },
    ]
    for (const live of cases) {
      const d = deps({ readPull: async () => ({ open: true, headSha: 'abc', headRepoId: 1, baseRepoId: 1, mergeable: true, ...live }) })
      expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
      expect(called(d, 'admitCommentAsk')).toBe(0)
    }
  })

  it('a second active ask on the pull request is refused, not queued twice', async () => {
    const d = deps({ admitCommentAsk: async () => ({ status: 'busy' }) })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
    expect(called(d, 'kick')).toBe(0)
  })

  it('an admission that fails is refused rather than left half started', async () => {
    const d = deps({ admitCommentAsk: async () => ({ status: 'failed' }) })
    expect((await handleCommentAsk(payload(), DELIVERY, d)).outcome).toBe('refused')
    expect(called(d, 'kick')).toBe(0)
  })

  it('the reply is short and never quotes the comment', async () => {
    const reply = vi.fn(async (_owner: string, _repo: string, _n: number, _body: string) => {})
    const d = deps({ collaboratorRole: async () => 'read', orgAdmin: async () => false, reply })
    await handleCommentAsk(payload({ repository: { full_name: 'acme/app', owner: { login: 'acme', type: 'Organization' } } }), DELIVERY, d)
    const text = reply.mock.calls[0]![3]
    expect(text).toBe(PERMISSION_REFUSAL)
    expect(text).not.toContain('keep the Playwright server pinned')
  })
})
