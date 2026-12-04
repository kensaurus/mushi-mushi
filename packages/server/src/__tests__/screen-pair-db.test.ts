/**
 * FILE: packages/server/src/__tests__/screen-pair-db.test.ts
 * PURPOSE: A fix's screen pair is read from its own base/head captures of the
 *          exact head commit (ADR 0112): another fix's run, an older head or a
 *          plain website check never becomes its baseline. Pages that did not
 *          load or ask for a sign-in are flagged, not scored.
 */

import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { pageHealth, screenPairFor } from '../../supabase/functions/_shared/screen-pair-db.ts'

const P = 'p1'
const FIX = 'fix-1'
const HEAD = 'a'.repeat(40)

const run = (id: string, side: 'base' | 'head', over: Record<string, unknown> = {}, progress: Record<string, unknown> = {}) => ({
  id,
  project_id: P,
  kind: 'scorecard',
  status: 'done',
  started_at: '2026-12-04T10:00:00Z',
  current_progress: { kind: 'branch_capture', side, fix_attempt_id: FIX, head_sha: HEAD, pages: [{ path: '/' }, { path: '/settings' }], ...progress },
  ...over,
})
const facts = (title: string, text = 'Settings for your account and team members', controls = ['Save']) => ({ title, headings: [title], text, controls })
const surface = (run_id: string, path: string, score: number | null, hash: string, over: Record<string, unknown> = {}) => ({
  run_id, path, score, score_confirm: null, capture_hash: hash, facts: facts('Settings'), ...over,
})

describe('pageHealth', () => {
  it('reads error pages, empty bodies and sign-in walls; the sign-in page itself is fine', () => {
    expect(pageHealth(facts('Settings'))).toEqual({ broken: false, signInNeeded: false })
    expect(pageHealth(facts('404: This page could not be found'))).toMatchObject({ broken: true })
    expect(pageHealth(facts('Unhandled Runtime Error'))).toMatchObject({ broken: true })
    expect(pageHealth({ title: 'App', headings: [], text: '', controls: [] })).toMatchObject({ broken: true })
    expect(pageHealth(null)).toMatchObject({ broken: true })
    const wall = { title: 'Sign in to Acme', headings: ['Sign in'], text: 'Welcome back, sign in with your email', controls: ['Email', 'Password', 'Sign in'] }
    expect(pageHealth({ ...wall, path: '/settings' })).toEqual({ broken: false, signInNeeded: true })
    expect(pageHealth({ ...wall, path: '/login' })).toEqual({ broken: false, signInNeeded: false })
  })
})

describe('screenPairFor', () => {
  it('pairs the newest base and head of this fix at this exact head, page by page, with both judgments', async () => {
    const db = makeFakeDb({
      ux_runs: [
        run('b1', 'base'),
        run('h1', 'head'),
        // Another fix's head, an older head of this fix and a plain website check: none is read.
        // Newer than this fix's own head, so only the fix and head filters keep them out.
        run('x1', 'head', { started_at: '2026-12-04T12:00:00Z' }, { fix_attempt_id: 'fix-2' }),
        run('x2', 'head', { started_at: '2026-12-04T12:00:00Z' }, { head_sha: 'b'.repeat(40) }),
        { id: 'w1', project_id: P, kind: 'scorecard', status: 'done', started_at: '2026-12-04T11:00:00Z', current_progress: { kind: 'site_check' } },
      ],
      ux_surfaces: [
        surface('b1', '/', 8, 'same'),
        surface('h1', '/', 8, 'same'),
        surface('b1', '/settings', 7, 'b', { score_confirm: 7 }),
        surface('h1', '/settings', 5, 'h', { score_confirm: 4 }),
        surface('x1', '/settings', 1, 'x'),
        surface('x2', '/settings', 2, 'y'),
        surface('w1', '/settings', 9, 'w'),
      ],
    })
    const pair = await screenPairFor(db as never, P, FIX, HEAD)
    expect(pair).toEqual([
      { path: '/', base: { judgments: [8], shotHash: 'same', broken: false, signInNeeded: false }, head: { judgments: [8], shotHash: 'same', broken: false, signInNeeded: false } },
      { path: '/settings', base: { judgments: [7, 7], shotHash: 'b', broken: false, signInNeeded: false }, head: { judgments: [5, 4], shotHash: 'h', broken: false, signInNeeded: false } },
    ])
  })

  it('no capture of this head is null; a failed side and a page a side did not take are not compared', async () => {
    expect(await screenPairFor(makeFakeDb({ ux_runs: [], ux_surfaces: [] }) as never, P, FIX, HEAD)).toBeNull()
    const db = makeFakeDb({
      ux_runs: [run('b1', 'base', { status: 'failed' }), run('h1', 'head')],
      ux_surfaces: [surface('h1', '/', 8, 'h')],
    })
    const pair = await screenPairFor(db as never, P, FIX, HEAD)
    expect(pair?.map((p) => [p.path, p.base, p.head?.judgments ?? null])).toEqual([
      ['/', null, [8]],
      ['/settings', null, null],
    ])
  })
})
