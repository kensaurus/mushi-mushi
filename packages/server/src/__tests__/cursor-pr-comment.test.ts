/**
 * FILE: cursor-pr-comment.test.ts
 * PURPOSE: A @cursor comment on a pull request Mushi started does not add a
 *          commit through Cursor's own follow-up. Mushi continues that pull
 *          request on the same branch, or says why, and does not close it.
 */

import { describe, expect, it } from 'vitest'
import { handleGithubCursorComment } from '../../supabase/functions/_shared/cursor-pr-comment.ts'

const P = '2000000c-0000-4000-8000-000000000001'
const F = '2000000c-0000-4000-8000-000000000002'
const R = '2000000c-0000-4000-8000-000000000003'
const OWNER = '2000000c-0000-4000-8000-000000000004'
const KEY = '2000000c-0000-4000-8000-000000000005'
const PR = 'https://github.com/kensaurus/mushi-mushi/pull/1415'
const WORDS = 'keep the Playwright server pinned'

const fix = (over: Record<string, unknown> = {}) => ({
  id: F,
  project_id: P,
  report_id: R,
  agent: 'cursor_cloud',
  pr_state: 'open',
  merged_at: null,
  commit_sha: 'abc123def456',
  external_agent_ref: { key_id: KEY, key_source: 'pool' },
  pr_url: PR,
  ...over,
})

function comment(body: string, over: Record<string, unknown> = {}) {
  return {
    action: 'created',
    issue: { html_url: PR, pull_request: { url: 'https://api.github.com/repos/kensaurus/mushi-mushi/pulls/1415' } },
    comment: { body, user: { type: 'User' } },
    ...over,
  }
}

function harness(opts: {
  body?: string
  payload?: Record<string, unknown>
  row?: Record<string, unknown> | null
  continues?: boolean
  owner?: string | null
  rpc?: { data?: string | null; error?: { code?: string; message: string } | null }
} = {}) {
  const replies: string[] = []
  const asks: Array<Record<string, unknown>> = []
  let kicked = 0
  const row = opts.row === undefined ? fix() : opts.row
  const db = {
    from(table: string) {
      const data = table === 'fix_attempts' ? row : table === 'projects' ? { owner_id: opts.owner === undefined ? OWNER : opts.owner } : null
      const q = {
        select: () => q,
        in: () => q,
        eq: () => q,
        is: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data, error: null }),
      }
      return q
    },
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      asks.push(args)
      return opts.rpc ?? { data: 'ask-1', error: null }
    },
  }
  const run = () => handleGithubCursorComment(db, opts.payload ?? comment(opts.body ?? `@cursor ${WORDS}`), {
    continues: async () => opts.continues ?? false,
    kick: async () => { kicked += 1 },
    reply: async (_prUrl, _projectId, text) => { replies.push(text) },
  })
  return { run, replies, asks, kicked: () => kicked }
}

describe('a @cursor comment on a Mushi pull request', () => {
  // mushi-report: eb263195-1962-473a-803b-19bdfb5039af
  it('continues the same pull request when the app allows it, and the GitHub reply does not quote the comment', async () => {
    const h = harness({ continues: true })
    expect(await h.run()).toBe('asked')
    expect(h.asks).toHaveLength(1)
    expect(h.asks[0]).toMatchObject({
      p_project_id: P,
      p_fix_id: F,
      p_report_ids: [R],
      p_pr_url: PR,
      p_runner: 'cursor_cloud',
      p_asked_by: OWNER,
      p_key_id: KEY,
      p_key_kind: 'pool',
    })
    expect(h.asks[0]!.p_body).toBe(WORDS)
    expect(h.kicked()).toBe(1)
    expect(h.replies).toHaveLength(1)
    expect(h.replies[0]).toContain('stays open')
    expect(h.replies[0]).not.toContain('Playwright')
    expect(h.replies[0]).not.toMatch(/clos(e|ed|ing)/i)
  })

  // mushi-report: eb263195-1962-473a-803b-19bdfb5039af
  it('says why a comment cannot continue the pull request, and leaves it open', async () => {
    const off = harness({ continues: false })
    expect(await off.run()).toBe('replied')
    expect(off.asks).toEqual([])
    expect(off.kicked()).toBe(0)
    expect(off.replies[0]).toContain('does not add a commit')
    expect(off.replies[0]).toContain('stays open')
    expect(off.replies[0]).toContain('Start over')
    expect(off.replies[0]).not.toContain('Playwright')

    const closed = harness({ row: fix({ pr_state: 'closed' }), continues: true })
    expect(await closed.run()).toBe('replied')
    expect(closed.asks).toEqual([])
    expect(closed.replies[0]).toContain('not open')

    const other = harness({ row: fix({ agent: 'claude_code' }), continues: true })
    expect(await other.run()).toBe('replied')
    expect(other.asks).toEqual([])
    expect(other.replies[0]).toContain('not opened by a Cursor run')
    expect(other.replies[0]).toContain('stays open')
  })

  it('does not answer a comment that is not a new @cursor note on a Mushi pull request', async () => {
    const bot = harness({ payload: comment(`@cursor ${WORDS}`, { comment: { body: `@cursor ${WORDS}`, user: { type: 'Bot' } } }) })
    expect(await bot.run()).toBe('ignored')
    expect(bot.replies).toEqual([])
    const plain = harness({ body: 'please look at this' })
    expect(await plain.run()).toBe('ignored')
    const stranger = harness({ row: null })
    expect(await stranger.run()).toBe('ignored')
    expect(stranger.replies).toEqual([])
  })

  it('does not start a second ask, and does not start one from a comment that is too long', async () => {
    const busy = harness({ continues: true, rpc: { data: null, error: { code: '23505', message: 'duplicate' } } })
    expect(await busy.run()).toBe('replied')
    expect(busy.kicked()).toBe(0)
    expect(busy.replies[0]).toContain('already being made')
    expect(busy.replies[0]).toContain('stays open')

    const huge = harness({ continues: true, body: `@cursor ${'x'.repeat(8001)}` })
    expect(await huge.run()).toBe('replied')
    expect(huge.asks).toEqual([])
    expect(huge.replies[0]).toContain('8000')
    expect(huge.replies[0]).not.toContain('xxx')
  })
})
