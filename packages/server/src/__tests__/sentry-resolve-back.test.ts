/**
 * FILE: sentry-resolve-back.test.ts
 * PURPOSE: Pin the Sentry half of the fix loop for Sentry-sourced reports:
 *          the `Fixes <SHORT-ID>` commit trailer, the API resolve on merge,
 *          and that every failure is recorded instead of swallowed.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const rb = await import('../../supabase/functions/_shared/sentry-resolve-back.ts')
const api = await import('../../supabase/functions/_shared/sentry-api.ts')
const gh = await import('../../supabase/functions/_shared/github-pr.ts')

interface Row {
  [k: string]: unknown
}

interface State {
  links: Row[]
  report: Row | null
  fixEvents: Row[]
  stamped: string[]
  /** What each update wrote, in order (stamped holds the row ids). */
  updates?: Row[]
  fixEventError?: { code: string; message: string } | null
  /** The database refuses to save a link. */
  linkSaveError?: { message: string } | null
  /** project_settings row (the project's Sentry project slugs). */
  settings?: Row | null
}

function makeDb(state: State) {
  function table(name: string) {
    const filters: Record<string, unknown> = {}
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => {
        filters[col] = v
        return q
      },
      is: () => q,
      maybeSingle: () =>
        Promise.resolve({ data: name === 'reports' ? state.report : name === 'project_settings' ? (state.settings ?? null) : null }),
      then: (resolve: (v: unknown) => void) => resolve({ data: name === 'report_external_issues' ? state.links : [], error: null }),
      insert: (row: Row) => {
        if (name === 'fix_events') state.fixEvents.push(row)
        return Promise.resolve({ error: name === 'fix_events' ? (state.fixEventError ?? null) : null })
      },
      update: (row: Row) => ({
        eq: (_c: string, id: string) => {
          state.stamped.push(id)
          ;(state.updates ??= []).push(row)
          return Promise.resolve({ error: state.linkSaveError ?? null })
        },
      }),
    }
    return q
  }
  return { from: (name: string) => table(name) } as never
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const creds = async () => ({ token: 't', orgSlug: 'sakuramoto' })
const noCreds = async () => null
const input = { projectId: 'p1', reportId: 'r1', fixAttemptId: 'f1', prUrl: 'https://github.com/o/r/pull/9' }

describe('sentryFixesTrailers', () => {
  it('emits one Fixes line per valid short id', () => {
    expect(rb.sentryFixesTrailers(['HELP-HER-TAKE-PHOTO-2', 'HELP-HER-TAKE-PHOTO-2', 'bad id', '4501'])).toEqual([
      'Fixes HELP-HER-TAKE-PHOTO-2',
    ])
  })
})

describe('formatFixCommitMessage trailers', () => {
  it('appends trailers, then the report id, as the message footer', () => {
    const msg = gh.formatFixCommitMessage('serialize non-Error objects', 'abc', 'bug', ['Fixes WEB-12'])
    expect(msg.split('\n')).toEqual(['fix(mushi): serialize non-Error objects', '', 'Fixes WEB-12', 'Mushi-Report: abc'])
    expect(gh.formatFixCommitMessage('x', undefined, 'bug')).not.toContain('\n')
  })
})

describe('formatFixCommitMessage body (plan Q7)', () => {
  it('puts what changed between the header and the trailers, wrapped at 72', () => {
    const why = 'The price came back from the API as a string, so the cart summed "12" + "3" into "123". It is parsed as a number before the sum. Root: cause wording.'
    const msg = gh.formatFixCommitMessage('sum prices as numbers', 'abc', 'bug', ['Fixes WEB-12'], why)
    const [header, body, trailers] = msg.split('\n\n')
    expect(header).toBe('fix(mushi): sum prices as numbers')
    expect(body!.split('\n').every((l) => l.length <= 73)).toBe(true)
    expect(body).toContain('parsed as a number')
    expect(trailers).toBe('Fixes WEB-12\nMushi-Report: abc')
  })
})

describe('formatFixCommitMessage passes config-conventional commitlint', () => {
  // glot.it rejected `bugfix(mushi): Serialize …` (2026-10-03): wrong type,
  // sentence-case subject, header over the limit.
  it('uses a standard type per category', () => {
    expect(gh.formatFixCommitMessage('a', undefined, 'bug')).toMatch(/^fix\(mushi\): /)
    expect(gh.formatFixCommitMessage('a', undefined, 'visual')).toMatch(/^fix\(mushi\): /)
    expect(gh.formatFixCommitMessage('a', undefined, 'slow')).toMatch(/^perf\(mushi\): /)
    expect(gh.formatFixCommitMessage('a', undefined, 'feature')).toMatch(/^feat\(mushi\): /)
    expect(gh.formatFixCommitMessage('a', undefined, 'other')).toMatch(/^chore\(mushi\): /)
  })
  it('lower-cases the subject, drops a trailing period and keeps the header within 72 characters', () => {
    const header = gh.formatFixCommitMessage('Serialize non-Error values so fetch_patterns_failed logs a readable message instead of an object.', 'r1', 'bug').split('\n')[0]
    expect(header.startsWith('fix(mushi): serialize')).toBe(true)
    expect(header.length).toBeLessThanOrEqual(72)
    expect(header.endsWith('.')).toBe(false)
    expect(header.endsWith(' ')).toBe(false)
  })
})

describe('sentryShortIdsForReport', () => {
  let state: State
  beforeEach(() => {
    state = { links: [], report: null, fixEvents: [], stamped: [] }
  })

  it('uses the stored short id when it belongs to the link', async () => {
    state.links = [{ id: 'l1', external_id: '4501' }]
    state.report = { custom_metadata: { sentryIssueId: '4501', sentryShortId: 'GLOT-IT-C4' } }
    expect(await rb.sentryShortIdsForReport(makeDb(state), 'p1', 'r1', { credentials: noCreds })).toEqual(['GLOT-IT-C4'])
  })

  it('asks Sentry for links ingested without a short id', async () => {
    state.links = [{ id: 'l1', external_id: '4501' }]
    state.report = { custom_metadata: { sentryIssueId: '4501', sentryShortId: null } }
    const fetchImpl = async () => json({ id: '4501', shortId: 'THE-WANTING-MIND-2P' })
    expect(await rb.sentryShortIdsForReport(makeDb(state), 'p1', 'r1', { credentials: creds, fetchImpl })).toEqual([
      'THE-WANTING-MIND-2P',
    ])
  })

  it('gives up on a slow Sentry lookup instead of holding the PR', async () => {
    state.links = [{ id: 'l1', external_id: '4501' }]
    state.report = { custom_metadata: {} }
    const fetchImpl = () => new Promise<Response>(() => {})
    const started = Date.now()
    expect(await rb.sentryShortIdsForReport(makeDb(state), 'p1', 'r1', { credentials: creds, fetchImpl, timeoutMs: 30 })).toEqual([])
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('returns nothing for a report with no Sentry link', async () => {
    expect(await rb.sentryShortIdsForReport(makeDb(state), 'p1', 'r1', { credentials: creds })).toEqual([])
  })
})

describe('resolveLinkedSentryIssues', () => {
  let state: State
  beforeEach(() => {
    state = { links: [{ id: 'l1', external_id: '4501' }], report: null, fixEvents: [], stamped: [] }
  })

  it('resolves in next release, stamps resolved_at, comments, and records an ok event', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url: url.replace(api.SENTRY_API_BASE, ''), body: String(init?.body ?? '') })
      return json({})
    }
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl })
    expect(result.resolved).toEqual(['4501'])
    expect(calls[0]).toEqual({ url: '/organizations/sakuramoto/issues/4501/', body: '{"status":"resolvedInNextRelease"}' })
    expect(calls[1].url).toBe('/organizations/sakuramoto/issues/4501/comments/')
    expect(calls[1].body).toContain(input.prUrl)
    expect(state.stamped).toEqual(['l1'])
    expect(state.fixEvents[0]).toMatchObject({ kind: 'pr_state_changed', status: 'ok', dedupe_key: 'sentry_resolve:4501' })
  })

  it('resolves a report marked fixed by hand: no fix attempt, the note becomes the Sentry comment', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url: url.replace(api.SENTRY_API_BASE, ''), body: String(init?.body ?? '') })
      return json({})
    }
    const manual = { projectId: input.projectId, reportId: input.reportId, fixAttemptId: null, prUrl: null, note: 'marked fixed in Mushi by a console user.' }
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), manual, { credentials: creds, fetchImpl })
    expect(result.resolved).toEqual(['4501'])
    expect(state.stamped).toEqual(['l1'])
    expect(calls[1].url).toBe('/organizations/sakuramoto/issues/4501/comments/')
    expect(calls[1].body).toContain('marked fixed in Mushi by a console user.')
    expect(state.fixEvents).toEqual([])
  })

  it('falls back to plain resolved when the project has no releases', async () => {
    const bodies: string[] = []
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''))
      return bodies.length === 1 ? json({ detail: 'No release data present in the system.' }, 400) : json({})
    }
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl })
    expect(result.resolved).toEqual(['4501'])
    expect(bodies[1]).toBe('{"status":"resolved"}')
  })

  it('keeps the issue resolved when only the comment fails', async () => {
    const fetchImpl = async (url: string) => (url.endsWith('/comments/') ? json({}, 404) : json({}))
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl })
    expect(result.resolved).toEqual(['4501'])
    expect(state.stamped).toEqual(['l1'])
  })

  it('records a visible failure and does not stamp resolved_at when Sentry refuses', async () => {
    const fetchImpl = async () => json({ detail: 'You do not have permission' }, 403)
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl })
    expect(result.resolved).toEqual([])
    expect(result.failed[0].issueId).toBe('4501')
    expect(state.stamped).toEqual([])
    expect(state.fixEvents[0]).toMatchObject({ status: 'fail', dedupe_key: 'sentry_resolve_fail:4501' })
    expect(String(state.fixEvents[0].detail)).toContain('event:write')
  })

  // 2026-11-24: marking GLOT-IT-F1's report fixed (a metric-alert issue) raised
  // two Sentry errors and a "not resolved, fix the token" event.
  it('closes a metric-alert issue Sentry will not resolve by hand, without a failure', async () => {
    const fetchImpl = async () => json({ detail: 'Cannot manually resolve one or more issues.' }, 400)
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl })
    expect(result.failed).toEqual([])
    expect(result.resolved).toEqual([])
    expect(result.selfResolving).toEqual(['4501'])
    expect(state.stamped).toEqual(['l1'])
    expect(state.fixEvents).toEqual([])
  })

  it('a resolve of an issue Sentry has already resolved and locked is settled, not a failure', async () => {
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl: async () => json(LOCKED, 400) })
    expect(result).toMatchObject({ resolved: [], failed: [], selfResolving: ['4501'] })
    expect(state.stamped).toEqual(['l1'])
    expect(state.fixEvents).toEqual([])
  })

  it('a redelivered failure hits the dedupe key instead of throwing or stacking', async () => {
    state.fixEventError = { code: '23505', message: 'duplicate key value violates unique constraint' }
    const fetchImpl = async () => json({ detail: 'nope' }, 403)
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl })
    expect(result.failed).toHaveLength(1)
    expect(state.fixEvents[0].dedupe_key).toBe('sentry_resolve_fail:4501')
  })

  it('records a visible failure when the project has no Sentry credentials', async () => {
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: noCreds })
    expect(result.skipped).toBe('no_credentials')
    expect(state.fixEvents[0]).toMatchObject({ status: 'fail', dedupe_key: 'sentry_resolve_fail:4501' })
    expect(state.stamped).toEqual([])
  })

  it('leaves non-numeric sentry links alone', async () => {
    state.links = [{ id: 'l9', external_id: 'evt-abc123' }]
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl: async () => json({}) })
    expect(result.skipped).toBe('no_links')
    expect(state.stamped).toEqual([])
  })

  it('is a no-op without open Sentry links', async () => {
    state.links = []
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds })
    expect(result.skipped).toBe('no_links')
    expect(state.fixEvents).toEqual([])
  })
})

describe('wiring (source shape)', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const fn = (p: string) => readFileSync(resolve(here, '../../supabase/functions', p), 'utf8')

  it('finalizeFixMerge resolves in the background, Sentry first, then resolveExternalIssue', () => {
    const src = fn('_shared/fix-merge.ts')
    const keepAliveAt = src.indexOf('void keepAlive(')
    const sentryAt = src.indexOf('await resolveLinkedSentryIssues(')
    const externalAt = src.indexOf('await resolveExternalIssue(attempt.report_id')
    expect(keepAliveAt).toBeGreaterThan(-1)
    expect(sentryAt).toBeGreaterThan(keepAliveAt)
    expect(externalAt).toBeGreaterThan(sentryAt)
    // Nothing else may call resolveExternalIssue outside that chain.
    expect(src.match(/resolveExternalIssue\(/g)).toHaveLength(1)
  })

  it('fix-worker passes the Fixes trailers into the PR commit', () => {
    const src = fn('fix-worker/index.ts')
    // Since ADR 0075 §6 the fix is one commit (commitFixToBranch); the trailers end its message.
    expect(src).toMatch(/formatFixCommitMessage\([\s\S]{0,400}?sentryFixesTrailers\(\s*await sentryShortIdsForReport\(/)
  })
})

/** Sentry's answer for an issue it resolved itself. */
const LOCKED = { detail: 'Cannot manually change the status of one or more resolved issues.', code: 'issue_resolved_status_locked' }

describe('archive on close (not-a-bug reasons)', () => {
  let state: State
  beforeEach(() => {
    state = { links: [{ id: 'l1', external_id: '4501' }], report: null, fixEvents: [], stamped: [] }
  })
  const closed = { projectId: 'p1', reportId: 'r1', closedReason: 'working_as_intended' }

  it('archives for "works as intended", "won\'t fix" and a false alarm, nothing else', () => {
    expect(rb.sentryCloseAction('working_as_intended')).toBe('archive')
    expect(rb.sentryCloseAction('wont_fix')).toBe('archive')
    expect(rb.sentryCloseAction('false_alarm')).toBe('archive')
    for (const r of ['not_reproducible', 'duplicate', 'spam', '', null, undefined, 'toString']) {
      expect(rb.sentryCloseAction(r)).toBeNull()
    }
  })

  it('archives until escalating, comments why, and stamps archived_at, never resolved_at', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url: url.replace(api.SENTRY_API_BASE, ''), body: String(init?.body ?? '') })
      return json({})
    }
    const result = await rb.archiveLinkedSentryIssues(makeDb(state), closed, { credentials: creds, fetchImpl })
    expect(result).toEqual({ archived: ['4501'], failed: [] })
    expect(calls[0]).toEqual({
      url: '/organizations/sakuramoto/issues/4501/',
      body: '{"status":"ignored","substatus":"archived_until_escalating"}',
    })
    expect(calls[1].url).toBe('/organizations/sakuramoto/issues/4501/comments/')
    expect(calls[1].body).toContain('works as intended')
    // The report page tells an archived issue from an open one (2026-10-30).
    expect(state.stamped).toEqual(['l1'])
    expect(Object.keys(state.updates![0])).toEqual(['archived_at'])
  })

  it('a person may archive for any close reason, and an archived issue is not archived twice', async () => {
    const calls: string[] = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push(`${url.replace(api.SENTRY_API_BASE, '')} ${String(init?.body ?? '')}`)
      return json({})
    }
    const byPerson = { ...closed, closedReason: 'not_reproducible', byPerson: true }
    const result = await rb.archiveLinkedSentryIssues(makeDb(state), byPerson, { credentials: creds, fetchImpl })
    expect(result).toEqual({ archived: ['4501'], failed: [] })
    expect(calls[1]).toContain('not reproducible')
    expect(calls[1]).toContain('console user')

    state.links = [{ id: 'l1', external_id: '4501', archived_at: '2026-10-30T00:00:00Z' }]
    const again = await rb.archiveLinkedSentryIssues(makeDb(state), byPerson, { credentials: creds, fetchImpl })
    expect(again.skipped).toBe('no_links')
  })

  it('a resolve clears an earlier archive', async () => {
    state.links = [{ id: 'l1', external_id: '4501', archived_at: '2026-10-30T00:00:00Z' }]
    const fetchImpl = async () => json({})
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), { ...input, fixAttemptId: null, prUrl: null }, { credentials: creds, fetchImpl })
    expect(result.resolved).toEqual(['4501'])
    expect(state.updates![0]).toMatchObject({ archived_at: null })
    expect(state.updates![0].resolved_at).toEqual(expect.any(String))
  })

  it('does nothing for other close reasons', async () => {
    let called = false
    const fetchImpl = async () => {
      called = true
      return json({})
    }
    const result = await rb.archiveLinkedSentryIssues(makeDb(state), { ...closed, closedReason: 'not_reproducible' }, { credentials: creds, fetchImpl })
    expect(result.skipped).toBe('not_archivable')
    expect(called).toBe(false)
  })

  // 2026-12-22: closing one report raised "Sentry archive failed" and "Sentry archive on close failed".
  it('an issue Sentry has already resolved and locked is stamped resolved, with no failure and no comment', async () => {
    const calls: string[] = []
    const fetchImpl = async (url: string) => {
      calls.push(url)
      return json(LOCKED, 400)
    }
    const result = await rb.archiveLinkedSentryIssues(makeDb(state), closed, { credentials: creds, fetchImpl })
    expect(result).toEqual({ archived: [], failed: [], alreadyResolved: ['4501'] })
    expect(state.stamped).toEqual(['l1'])
    expect(Object.keys(state.updates![0])).toEqual(['resolved_at'])
    expect(calls).toHaveLength(1)
  })

  // The link is still open here when the save fails, so it must not count as closed.
  describe.each([
    ['resolved and locked', LOCKED, 400],
    ['a metric alert', { detail: 'Cannot manually resolve one or more issues.' }, 400],
    ['gone', { detail: 'not found' }, 404],
  ])('Sentry says %s, but the link cannot be saved', (_name, body, status) => {
    const deps = { credentials: creds, fetchImpl: async () => json(body, status) }
    const failed = [{ issueId: '4501', error: 'link not saved: connection lost' }]
    beforeEach(() => {
      state.linkSaveError = { message: 'connection lost' }
    })

    it('a resolve is a failure', async () => {
      expect(await rb.resolveLinkedSentryIssues(makeDb(state), input, deps)).toEqual({ resolved: [], failed })
    })

    it('an archive is a failure', async () => {
      expect(await rb.archiveLinkedSentryIssues(makeDb(state), closed, deps)).toEqual({ archived: [], failed })
    })
  })

  it('any other 400 is still a failure', async () => {
    const result = await rb.archiveLinkedSentryIssues(makeDb(state), closed, { credentials: creds, fetchImpl: async () => json({ detail: 'Invalid substatus.' }, 400) })
    expect(result.failed).toHaveLength(1)
    expect(state.stamped).toEqual([])
  })

  it('reports a refusal instead of throwing, and skips without credentials', async () => {
    const refused = await rb.archiveLinkedSentryIssues(makeDb(state), closed, { credentials: creds, fetchImpl: async () => json({ detail: 'no' }, 403) })
    expect(refused.archived).toEqual([])
    expect(refused.failed).toHaveLength(1)
    const none = await rb.archiveLinkedSentryIssues(makeDb(state), closed, { credentials: noCreds })
    expect(none.skipped).toBe('no_credentials')
  })
})

describe('reopening a report reopens its Sentry links (2D, 2026-10-09)', () => {
  it('clears resolved_at and archived_at only on closed sentry links of that report and project', async () => {
    const calls: Array<{ table: string; row: Row; filters: Array<[string, string, unknown]> }> = []
    // The read of which links were closed (to reopen them in Sentry) finds none here.
    const read = { eq: () => read, or: () => Promise.resolve({ data: [], error: null }) }
    const db = {
      from: (table: string) => ({
        select: () => read,
        update: (row: Row) => {
          const filters: Array<[string, string, unknown]> = []
          const q = {
            eq: (c: string, v: unknown) => (filters.push(['eq', c, v]), q),
            not: (c: string, op: string, v: unknown) => (filters.push(['not', `${c} ${op}`, v]), q),
            or: (expr: string) => (filters.push(['or', expr, null]), q),
            then: (resolve: (v: unknown) => void) => {
              calls.push({ table, row, filters })
              resolve({ error: null })
            },
          }
          return q
        },
      }),
    } as never
    await rb.reopenSentryLinks(db, 'p1', 'r1')
    expect(calls).toEqual([
      {
        table: 'report_external_issues',
        row: { resolved_at: null, archived_at: null },
        filters: [
          ['eq', 'report_id', 'r1'],
          ['eq', 'project_id', 'p1'],
          ['eq', 'system', 'sentry'],
          ['or', 'resolved_at.not.is.null,archived_at.not.is.null', null],
        ],
      },
    ])
  })

  it('throws when the update fails, so the caller can log it', async () => {
    const q: Record<string, unknown> = {}
    q.eq = () => q
    q.not = () => q
    q.or = () => q
    q.then = (resolve: (v: unknown) => void) => resolve({ error: { message: 'boom' } })
    const read = { eq: () => read, or: () => Promise.resolve({ data: [], error: null }) }
    const db = { from: () => ({ select: () => read, update: () => q }) } as never
    await expect(rb.reopenSentryLinks(db, 'p1', 'r1')).rejects.toThrow('boom')
  })

  it('the transition reopens links on every move from a done status to an open one, and only then', async () => {
    const rt = await import('../../supabase/functions/_shared/report-transition.ts')
    for (const done of ['fixed', 'resolved', 'verified', 'dismissed']) {
      expect(rt.reopensReport(done, 'reopened')).toBe(true)
      expect(rt.reopensReport(done, 'classified')).toBe(true)
      expect(rt.reopensReport(done, 'fixed')).toBe(false)
    }
    expect(rt.reopensReport('classified', 'fixed')).toBe(false)
    expect(rt.reopensReport('new', 'reopened')).toBe(false)
  })

  it('a Sentry alert that reopens a fixed report also reopens its links', () => {
    const ingest = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/functions/_shared/sentry-ingest.ts'), 'utf-8')
    const reopenBlock = ingest.slice(ingest.indexOf('await claimReopening(db, linked'), ingest.indexOf("outcome: 'reopened'"))
    // Through the shared steps of a status change (BL-431). Sentry reported the regression, so the issue is
    // already open there; report-two-at-once.test.ts proves the call itself.
    expect(reopenBlock).toContain('runStatusTransitionSideEffects(db, {')
    expect(reopenBlock).toContain('seenAgain: {')
  })
})

describe('another app’s issue is never written to (ADR 0076)', () => {
  // glot.it held links to THE-WANTING-MIND-31 and HELP-HER-TAKE-PHOTO-W after
  // its webhook misfiled them (2026-12-01). With one org-wide token, a fix
  // merged in glot.it would have resolved TWM's issue.
  const foreign = { id: 'l9', external_id: '7874817615', sentry_project_slug: 'the-wanting-mind' }
  const own = { id: 'l1', external_id: '4501', sentry_project_slug: 'glot-it' }
  const settings = { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [] }

  it('resolve touches only the project’s own issue', async () => {
    const state: State = { links: [own, foreign], report: null, fixEvents: [], stamped: [], settings }
    const calls: string[] = []
    const fetchImpl = async (url: string) => (calls.push(url), json({}))
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl })
    expect(result.resolved).toEqual(['4501'])
    expect(calls.some((u) => u.includes('7874817615'))).toBe(false)
  })

  it('archive skips it too; a fix trailer never names it', async () => {
    const calls: string[] = []
    const fetchImpl = async (url: string) => (calls.push(url), json({}))
    const archiveState: State = { links: [foreign], report: null, fixEvents: [], stamped: [], settings }
    const archived = await rb.archiveLinkedSentryIssues(makeDb(archiveState), { projectId: 'p1', reportId: 'r1', closedReason: 'wont_fix' }, { credentials: creds, fetchImpl })
    expect(archived).toMatchObject({ archived: [], skipped: 'no_links' })
    expect(calls).toEqual([])
    const trailerState: State = {
      links: [foreign],
      report: { custom_metadata: { sentryIssueId: '7874817615', sentryShortId: 'THE-WANTING-MIND-31' } },
      fixEvents: [],
      stamped: [],
      settings,
    }
    expect(await rb.sentryShortIdsForReport(makeDb(trailerState), 'p1', 'r1', { credentials: creds, fetchImpl })).toEqual([])
  })
})
describe('Fixes trailer on links filed before the slug was stored (ADR 0076)', () => {
  // The glot.it rows misfiled on 2026-12-01 have no stored Sentry project and
  // a short id in custom_metadata, so no short-id lookup ever ran for them.
  const settings = { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [] }
  const legacy = { id: 'l9', external_id: '7874817615', sentry_project_slug: null }
  const report = { custom_metadata: { sentryIssueId: '7874817615', sentryShortId: 'THE-WANTING-MIND-31' } }

  it('looks the issue up and gives another app’s issue no trailer', async () => {
    const state: State = { links: [{ ...legacy }], report, fixEvents: [], stamped: [], settings }
    const fetchImpl = async () => json({ id: '7874817615', shortId: 'THE-WANTING-MIND-31', project: { slug: 'the-wanting-mind' } })
    expect(await rb.sentryShortIdsForReport(makeDb(state), 'p1', 'r1', { credentials: creds, fetchImpl })).toEqual([])
    expect(state.updates).toContainEqual({ sentry_project_slug: 'the-wanting-mind' })
  })

  it('gives no trailer when the Sentry project cannot be confirmed (no token)', async () => {
    const state: State = { links: [{ ...legacy }], report, fixEvents: [], stamped: [], settings }
    expect(await rb.sentryShortIdsForReport(makeDb(state), 'p1', 'r1', { credentials: noCreds })).toEqual([])
  })

  it('still gives the project’s own legacy issue its trailer', async () => {
    const own = { custom_metadata: { sentryIssueId: '4501', sentryShortId: 'GLOT-IT-7' } }
    const state: State = { links: [{ id: 'l1', external_id: '4501', sentry_project_slug: null }], report: own, fixEvents: [], stamped: [], settings }
    const fetchImpl = async () => json({ id: '4501', shortId: 'GLOT-IT-7', project: { slug: 'glot-it' } })
    expect(await rb.sentryShortIdsForReport(makeDb(state), 'p1', 'r1', { credentials: creds, fetchImpl })).toEqual(['GLOT-IT-7'])
  })
})
describe('fail closed when the Sentry project cannot be confirmed (ADR 0076)', () => {
  const settings = { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [] }
  const legacy = { id: 'l9', external_id: '7874817615', sentry_project_slug: null }
  function sentryDown() {
    const writes: string[] = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') return new Response('{"detail":"upstream"}', { status: 500 })
      writes.push(`${init?.method} ${url}`)
      return json({})
    }
    return { writes, fetchImpl }
  }

  it('a lookup that fails refuses the resolve: nothing is written, the link stays open for the next run', async () => {
    const s = sentryDown()
    const state: State = { links: [{ ...legacy }], report: null, fixEvents: [], stamped: [], settings }
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, { credentials: creds, fetchImpl: s.fetchImpl })
    expect(result).toMatchObject({ resolved: [], skipped: 'no_links' })
    expect(s.writes).toEqual([])
    expect(state.stamped).toEqual([])
  })

  it('and the archive', async () => {
    const s = sentryDown()
    const state: State = { links: [{ ...legacy }], report: null, fixEvents: [], stamped: [], settings }
    const result = await rb.archiveLinkedSentryIssues(makeDb(state), { projectId: 'p1', reportId: 'r1', closedReason: 'wont_fix' }, { credentials: creds, fetchImpl: s.fetchImpl })
    expect(result).toMatchObject({ archived: [], skipped: 'no_links' })
    expect(s.writes).toEqual([])
  })

  it('a 404 is "gone", not unknown: the resolve goes ahead, Sentry answers 404 and the link is stamped closed', async () => {
    const state: State = { links: [{ ...legacy }], report: null, fixEvents: [], stamped: [], settings }
    const result = await rb.resolveLinkedSentryIssues(makeDb(state), input, {
      credentials: creds,
      fetchImpl: async () => new Response('{"detail":"not found"}', { status: 404 }),
    })
    expect(result.gone).toEqual(['7874817615'])
    expect(state.stamped).toEqual(['l9'])
  })
})