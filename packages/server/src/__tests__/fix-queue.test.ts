/**
 * FILE: packages/server/src/__tests__/fix-queue.test.ts
 * PURPOSE: The Fixes queue's sections and its "needs you" count (ADR 0075,
 *          batch 2). Regression guard for "things that need you" reading
 *          52 / 76 / 4 / 39 on Home, Fixes and To-do: one helper decides
 *          which bugs need a person, from the bug's one server status.
 */
import { describe, expect, it } from 'vitest'

import { buildFixQueue, fixQueueSectionOf, sentryQuiet, withSentryQuiet, type FixQueueRow } from '../../supabase/functions/_shared/fix-queue.ts'

function row(id: string, state: string, at: string, merged_at: string | null = null): FixQueueRow {
  return {
    report_id: id,
    title: `Bug ${id}`,
    bug_state: { state, label: state, line: '', action: { kind: 'none', label: '' }, fix_offered: true },
    attempt: { id: `a-${id}`, merged_at, created_at: at },
    at,
  }
}

const SINCE = '2026-11-01T00:00:00Z'

describe('fixQueueSectionOf', () => {
  it('puts a PR to review, a failed fix and a decision under Needs you', () => {
    expect(fixQueueSectionOf('ready_to_review')).toBe('needs_you')
    expect(fixQueueSectionOf('fix_failed')).toBe('needs_you')
    expect(fixQueueSectionOf('needs_you')).toBe('needs_you')
  })

  it('keeps machine guesses, new and closed bugs out of the queue', () => {
    expect(fixQueueSectionOf('diagnosed')).toBeNull()
    expect(fixQueueSectionOf('new')).toBeNull()
    expect(fixQueueSectionOf('closed')).toBeNull()
    expect(fixQueueSectionOf(undefined)).toBeNull()
    expect(fixQueueSectionOf('made_up')).toBeNull()
  })

  it('sorts drafting under Working and merged or live under Done', () => {
    expect(fixQueueSectionOf('drafting')).toBe('working')
    expect(fixQueueSectionOf('merged')).toBe('done')
    expect(fixQueueSectionOf('live')).toBe('done')
  })
})

describe('buildFixQueue', () => {
  it('counts each bug once and orders Needs you: review, failed, decision', () => {
    const q = buildFixQueue(
      [
        row('d', 'needs_you', '2026-11-29T00:00:00Z'),
        row('f', 'fix_failed', '2026-11-28T00:00:00Z'),
        row('r', 'ready_to_review', '2026-11-20T00:00:00Z'),
        row('r', 'ready_to_review', '2026-11-20T00:00:00Z'),
        row('g', 'diagnosed', '2026-11-29T00:00:00Z'),
      ],
      { doneSince: SINCE },
    )
    expect(q.needs_you.map((r) => r.report_id)).toEqual(['r', 'f', 'd'])
    expect(q.counts.needs_you).toBe(3)
  })

  it('a bug Mushi stopped trying on needs you, after the fixes to review and the failed ones', () => {
    const at = '2026-12-20T00:00:00Z'
    const stopped = { ...row('stopped', 'diagnosed', at), severity: 'critical', stopped_trying: true }
    const q = buildFixQueue([stopped, row('untried', 'diagnosed', at), row('failed', 'fix_failed', at), row('pr', 'ready_to_review', at)], { doneSince: SINCE })
    expect(q.needs_you.map((r) => r.report_id)).toEqual(['pr', 'failed', 'stopped'])
    expect(q.counts.needs_you).toBe(3)
  })

  it('bugs whose shared pull request was closed are separate decisions again', () => {
    const at = '2026-12-20T00:00:00Z'
    const one = (id: string, into: string | null) => ({ ...row(id, 'diagnosed', at), stopped_trying: true, attempt: { id: `a-${id}`, created_at: at, combined_into: into } })
    const q = buildFixQueue([one('x', null), one('y', 'a-x')], { doneSince: SINCE })
    expect(q.counts.needs_you).toBe(2)
    expect(q.needs_you.every((r) => !r.combined)).toBe(true)
  })

  it('reports of one bug are one row, also when Mushi stopped trying on one of them; a serious report leads', () => {
    const at = '2026-12-20T00:00:00Z'
    const serious = { ...row('serious', 'diagnosed', at), attempt: null, severity: 'high', from_person: true, cause_known: true, group_id: 'g1' }
    const stopped = { ...row('stopped', 'diagnosed', '2026-12-21T00:00:00Z'), severity: 'high', stopped_trying: true, group_id: 'g1' }
    const q = buildFixQueue([stopped, serious], { doneSince: SINCE })
    expect(q.needs_you.map((r) => [r.report_id, r.repeats])).toEqual([['serious', 2]])
  })

  it('a serious bug with a known cause stands with the pull requests, the more severe one first', () => {
    const at = '2026-11-20T00:00:00Z'
    const bug = { ...row('serious', 'diagnosed', at), attempt: null, severity: 'critical', from_person: true, cause_known: true }
    const pr = { ...row('pr', 'ready_to_review', at), severity: 'medium', from_person: true }
    const failed = { ...row('failed', 'fix_failed', at), severity: 'critical', from_person: true }
    expect(buildFixQueue([failed, pr, bug], { doneSince: SINCE }).needs_you.map((r) => r.report_id)).toEqual(['serious', 'pr', 'failed'])
    // Thirty reports of one bug are one decision, and none while its fix is under way.
    const again = (id: string, at2: string) => ({ ...bug, report_id: id, at: at2, group_id: 'g' })
    const repeats = [again('r1', at), again('r2', '2026-11-21T00:00:00Z'), again('r3', at)]
    const one = buildFixQueue(repeats, { doneSince: SINCE })
    expect(one.needs_you.map((r) => [r.report_id, r.repeats])).toEqual([['r2', 3]])
    expect(one.counts.needs_you).toBe(1)
    expect(buildFixQueue([...repeats, { ...row('w', 'drafting', at), group_id: 'g' }], { doneSince: SINCE }).counts).toMatchObject({ needs_you: 0, working: 1 })
    // Without a fix to offer (a sample, or a look that comes first) it waits on Bugs.
    const noOffer = { ...bug, bug_state: { ...bug.bug_state, fix_offered: false } }
    expect(buildFixQueue([noOffer], { doneSince: SINCE }).counts.needs_you).toBe(0)
  })

  // ADR 0122 (lead 2026-12-05): a fix the side-by-side look could not settle waits for a person, however
  // long: the side-by-side sweep stops after 48 h, the queue does not.
  it('keeps a fix waiting on a person in Needs you days later; only Done has a window', () => {
    const q = buildFixQueue([row('old', 'ready_to_review', '2026-11-02T00:00:00Z')], { doneSince: '2026-11-25T00:00:00Z' })
    expect(q.needs_you.map((r) => r.report_id)).toEqual(['old'])
  })

  it('keeps Done to fixes merged since the window start', () => {
    const q = buildFixQueue(
      [
        row('new', 'merged', '2026-11-10T00:00:00Z', '2026-11-12T00:00:00Z'),
        row('old', 'merged', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z'),
        row('live', 'live', '2026-11-15T00:00:00Z', '2026-11-16T00:00:00Z'),
      ],
      { doneSince: SINCE },
    )
    expect(q.done.map((r) => r.report_id)).toEqual(['live', 'new'])
    expect(q.counts.done).toBe(2)
  })

  // Signal audit 2026-12-05: critical and high bugs people reported sat under newer screen-score drafts.
  it("puts a person's report above an automated one of the same severity and age", () => {
    const at = '2026-11-20T00:00:00Z'
    const person = { ...row('person', 'ready_to_review', at), severity: 'high', from_person: true }
    const scored = { ...row('scored', 'ready_to_review', at), severity: 'high', from_person: false }
    expect(buildFixQueue([scored, person], { doneSince: SINCE }).needs_you.map((r) => r.report_id)).toEqual(['person', 'scored'])
    expect(buildFixQueue([person, scored], { doneSince: SINCE }).needs_you.map((r) => r.report_id)).toEqual(['person', 'scored'])
  })

  it('a more severe bug comes first even when it is older; the state order still comes before both', () => {
    const q = buildFixQueue(
      [
        { ...row('newer-low', 'ready_to_review', '2026-11-29T00:00:00Z'), severity: 'low', from_person: false },
        { ...row('older-critical', 'ready_to_review', '2026-11-02T00:00:00Z'), severity: 'critical', from_person: true },
        { ...row('failed-critical', 'fix_failed', '2026-11-29T00:00:00Z'), severity: 'critical', from_person: true },
      ],
      { doneSince: SINCE },
    )
    expect(q.needs_you.map((r) => r.report_id)).toEqual(['older-critical', 'newer-low', 'failed-critical'])
  })

  describe('one row per combined pull request', () => {
    const at = '2026-11-20T00:00:00Z'
    const lead = { ...row('lead', 'ready_to_review', at), severity: 'medium', attempt: { id: 'a-lead', created_at: at, combined_into: null } }
    const members = ['m1', 'm2', 'm3', 'm4'].map((id, i) => ({
      ...row(id, 'ready_to_review', at),
      severity: i === 2 ? 'high' : 'low',
      from_person: i === 3,
      attempt: { id: `a-${id}`, created_at: at, combined_into: 'a-lead' },
    }))
    const single = { ...row('single', 'ready_to_review', '2026-11-25T00:00:00Z'), severity: 'medium' }

    it('5 reports in one PR are 1 Needs-you row with "5 fixes in this PR", counted once', () => {
      const q = buildFixQueue([lead, ...members, single], { doneSince: SINCE })
      expect(q.needs_you.map((r) => r.report_id)).toEqual(['lead', 'single'])
      expect(q.counts.needs_you).toBe(2)
      const pr = q.needs_you[0]!
      expect(pr.combined).toEqual({ count: 5, report_ids: ['lead', 'm1', 'm2', 'm3', 'm4'], line: '5 fixes in this PR' })
      // The row sorts as its most important bug: the high member, and a person's report.
      expect(pr.severity).toBe('high')
      expect(pr.from_person).toBe(true)
      expect(q.needs_you[1]!.combined ?? null).toBeNull()
    })

    it('stands for the PR even when the lead report is not in the queue', () => {
      const q = buildFixQueue(members, { doneSince: SINCE })
      expect(q.counts.needs_you).toBe(1)
      expect(q.needs_you[0]!.combined?.count).toBe(4)
    })
  })

  it('caps each list but never its count', () => {
    const rows = Array.from({ length: 5 }, (_, i) => row(`w${i}`, 'drafting', `2026-11-2${i}T00:00:00Z`))
    const q = buildFixQueue(rows, { doneSince: SINCE, limit: 2 })
    expect(q.working).toHaveLength(2)
    expect(q.working[0]!.report_id).toBe('w4')
    expect(q.counts.working).toBe(5)
  })
})

// Owner walk 2026-12-09 (F8): MUSHI-MUSHI-ADMIN-8 and SERVER-4E were archived in Sentry (by Mushi Mushi,
// after the agent's "not actionable") and stayed in Needs you as questions.
describe('withSentryQuiet', () => {
  const link = { archived_at: '2026-12-04T10:25:57Z', resolved_at: null, last_seen_at: '2026-12-04T09:01:43Z' }
  const asked = { state: 'needs_you', agent_verdict: 'not_actionable' }

  it('says it only for an agent\'s answer that waits for a person', () => {
    expect(withSentryQuiet(asked, [link])).toEqual({ ...asked, sentry_quiet: { state: 'archived', since: '2026-12-04T10:25:57Z' } })
    for (const state of [{ state: 'needs_you', agent_verdict: null }, { state: 'drafting', agent_verdict: 'not_actionable' }]) expect(withSentryQuiet(state, [link])).toBe(state)
  })

  it('says nothing once Sentry saw it again, or without a link', () => {
    expect(withSentryQuiet(asked, [{ ...link, last_seen_at: '2026-12-05T00:00:00Z' }])).toBe(asked)
    expect(withSentryQuiet(asked, [])).toBe(asked)
  })
})

describe('sentryQuiet', () => {
  const link = (archived_at: string | null, resolved_at: string | null, last_seen_at: string | null) => ({ archived_at, resolved_at, last_seen_at })

  it('archived and not seen since: quiet, archived', () => {
    expect(sentryQuiet([link('2026-12-04T10:25:57Z', null, '2026-12-04T09:01:43Z')])).toEqual({ state: 'archived', since: '2026-12-04T10:25:57Z' })
    expect(sentryQuiet([link('2026-12-04T10:25:57Z', null, null)])).toEqual({ state: 'archived', since: '2026-12-04T10:25:57Z' })
  })

  it('resolved only when every link is resolved; the latest close is the date', () => {
    expect(sentryQuiet([link(null, '2026-12-09T02:00:56Z', null), link(null, '2026-12-08T00:00:00Z', null)])).toEqual({ state: 'resolved', since: '2026-12-09T02:00:56Z' })
    expect(sentryQuiet([link(null, '2026-12-09T02:00:56Z', null), link('2026-12-03T09:13:14Z', null, null)])).toEqual({ state: 'archived', since: '2026-12-09T02:00:56Z' })
  })

  it('seen again after it was archived (it escalated), one link still open, or no link: not quiet', () => {
    expect(sentryQuiet([link('2026-12-04T10:25:57Z', null, '2026-12-06T00:00:00Z')])).toBeNull()
    expect(sentryQuiet([link('2026-12-04T10:25:57Z', null, null), link(null, null, null)])).toBeNull()
    expect(sentryQuiet([])).toBeNull()
  })
})
