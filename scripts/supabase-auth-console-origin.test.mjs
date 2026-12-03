/**
 * FILE: scripts/supabase-auth-console-origin.test.mjs
 * PURPOSE: What scripts/supabase-auth-console-origin.mjs (ADR 0091) changes in
 *          Supabase Auth at each release step.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CONSOLE_ORIGIN, CONSOLE_REDIRECT, parseAllowList, planAuthChange } from './supabase-auth-console-origin.mjs'

const LIVE = {
  site_url: 'https://kensaur.us/mushi-mushi/',
  uri_allow_list:
    'http://localhost:5173/mushi-mushi/,http://localhost:3000,https://kensaur.us/mushi-mushi/**,http://localhost:6464/**,http://127.0.0.1:6464/**',
}

describe('--apply (before the console deploy)', () => {
  it('adds the console origin and removes nothing', () => {
    const { patch } = planAuthChange(LIVE, 'apply')
    const next = parseAllowList(patch.uri_allow_list)
    assert.ok(next.includes(CONSOLE_REDIRECT))
    for (const e of parseAllowList(LIVE.uri_allow_list)) assert.ok(next.includes(e), `kept ${e}`)
    assert.equal(patch.site_url, undefined)
  })

  it('is idempotent', () => {
    const once = { ...LIVE, uri_allow_list: planAuthChange(LIVE, 'apply').patch.uri_allow_list }
    assert.deepEqual(planAuthChange(once, 'apply').patch, {})
  })
})

describe('--finalize (after the new origin serves the console)', () => {
  it('moves site_url and drops the old console entries', () => {
    const { patch } = planAuthChange(LIVE, 'finalize')
    assert.equal(patch.site_url, CONSOLE_ORIGIN)
    const next = parseAllowList(patch.uri_allow_list)
    assert.ok(next.includes(CONSOLE_REDIRECT))
    assert.ok(!next.some((e) => e.startsWith('https://kensaur.us/')), next.join(','))
  })

  it('leaves localhost entries to the owner and reports them', () => {
    const { patch, info } = planAuthChange(LIVE, 'finalize')
    assert.ok(parseAllowList(patch.uri_allow_list).includes('http://localhost:6464/**'))
    assert.match(info.join(' '), /owner decision/)
  })

  it('drops /admin variants and www, keeps unrelated kensaur.us apps', () => {
    const live = {
      site_url: CONSOLE_ORIGIN,
      uri_allow_list: 'https://www.kensaur.us/mushi-mushi/admin/**,https://kensaur.us/mushi-mushi/admin,https://kensaur.us/other-app/**',
    }
    const next = parseAllowList(planAuthChange(live, 'finalize').patch.uri_allow_list)
    assert.deepEqual(next, ['https://kensaur.us/other-app/**', CONSOLE_REDIRECT])
  })

  it('is idempotent once done', () => {
    const done = { site_url: CONSOLE_ORIGIN, uri_allow_list: `http://localhost:6464/**,${CONSOLE_REDIRECT}` }
    assert.deepEqual(planAuthChange(done, 'finalize').patch, {})
  })
})
