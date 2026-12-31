// SPDX-License-Identifier: MIT
/**
 * The explorer's verb lists and its read-only POST rules (ADR 0137). The
 * network guard stays the boundary; these keep a click from starting a write
 * at all, in English and Japanese.
 */
import { describe, expect, it } from 'vitest'
import { exploreClickVerdict, graphqlWriteRefusal, isDestructiveLabel, isRequestAllowed, parseReadAllowRules } from './guard.js'

describe('what the explorer never clicks', () => {
  it.each([
    'Delete project',
    'Remove member',
    'Pay now',
    'Buy credits',
    'Upgrade to Pro',
    'Cancel subscription',
    'Close account',
    'Send invite',
    'Invite people',
    'Publish',
    'Share publicly',
    'Sign out',
    'Log out',
    'Logout',
    'Save changes',
    'Submit',
    'Transfer ownership',
    'Archive',
    'Reset password',
    'Revoke key',
    '削除する',
    'ログアウト',
    '送信',
    '購入する',
    '解約',
    '退会する',
    '保存',
    '招待する',
    '公開する',
  ])('%s', (label) => expect(exploreClickVerdict(label)).toBe('never'))

  it('refuses a refused verb even beside an opening one, and an empty name', () => {
    expect(exploreClickVerdict('Open delete dialog')).toBe('never')
    expect(exploreClickVerdict('設定を削除')).toBe('never')
    expect(exploreClickVerdict('   ')).toBe('never')
  })
})

describe('what the explorer opens first', () => {
  it.each(['Open', 'View details', 'Show more', 'Settings', 'Edit profile', 'Filter', 'Sort', 'Next', 'Back', 'More options', 'Notifications', '詳細', '設定', 'メニュー', '次へ', 'もっと見る'])('%s', (label) =>
    expect(exploreClickVerdict(label)).toBe('open'),
  )

  it('leaves a neutral name to the ranking (maybe), and refuses more than isDestructiveLabel does', () => {
    expect(exploreClickVerdict('Billing')).toBe('maybe')
    expect(exploreClickVerdict('Saved items')).toBe('maybe')
    // The audit, loop and scorecard rule is unchanged: "Upgrade" and Japanese are not in it.
    expect(isDestructiveLabel('Upgrade to Pro')).toBe(false)
    expect(isDestructiveLabel('保存')).toBe(false)
    expect(exploreClickVerdict('保存')).toBe('never')
    expect(isDestructiveLabel('Delete project')).toBe(true)
  })
})

describe('read-only POSTs a project may allow', () => {
  it('takes one named Supabase function or one GraphQL endpoint', () => {
    expect(parseReadAllowRules(['POST /rest/v1/rpc/get_stats', 'POST /graphql', 'POST /api/graphql', 'POST /rest/v1/rpc/get_stats'])).toEqual(['POST /rest/v1/rpc/get_stats', 'POST /graphql', 'POST /api/graphql'])
    expect(parseReadAllowRules(undefined)).toEqual([])
  })

  it.each(['POST /rest/v1/rpc/*', 'POST /api/items', '/graphql', 'DELETE /rest/v1/rpc/get_stats', 'POST /rest/v1/rpc/get stats', 'GET /graphql'])('refuses %s', (rule) => {
    expect(() => parseReadAllowRules([rule])).toThrow(/allowRead rule 1/)
  })

  it('refuses more than 20 rules and anything but a list', () => {
    expect(() => parseReadAllowRules(Array.from({ length: 21 }, (_, i) => `POST /rest/v1/rpc/f${i}`))).toThrow(/at most 20/)
    expect(() => parseReadAllowRules('POST /graphql')).toThrow(/list/)
  })

  it('still lets an allowed rule through the request rule, and refuses a GraphQL write by its body', () => {
    expect(isRequestAllowed('POST', 'https://x.supabase.co/rest/v1/rpc/get_stats', ['POST /rest/v1/rpc/get_stats'])).toBe(true)
    expect(graphqlWriteRefusal(JSON.stringify({ query: 'query Me { me { id } }' }))).toBeNull()
    expect(graphqlWriteRefusal(JSON.stringify({ query: '{ items { id } }' }))).toBeNull()
    expect(graphqlWriteRefusal(JSON.stringify({ query: 'mutation Del { deleteItem(id: 1) { id } }' }))).toBe('a GraphQL mutation')
    expect(graphqlWriteRefusal(JSON.stringify([{ query: '{ a }' }, { query: 'subscription S { x }' }]))).toBe('a GraphQL mutation')
    expect(graphqlWriteRefusal(JSON.stringify({ extensions: { persistedQuery: { sha256Hash: 'abc' } } }))).toMatch(/persisted/)
    // A keyword inside a string or a comment is not an operation.
    expect(graphqlWriteRefusal(JSON.stringify({ query: '# mutation here\n{ search(q: "mutation") { id } }' }))).toBeNull()
    // Not GraphQL: left to the allow rule.
    expect(graphqlWriteRefusal('{"p_id": 1}')).toBeNull()
    expect(graphqlWriteRefusal(null)).toBeNull()
  })
})
