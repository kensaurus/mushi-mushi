import { describe, expect, it } from 'vitest'
import { arrangeFeed, buildCoverageRows, freshness, lookRowCount, opsAppName, needsLookView, nestThreads, paymentsToday, slackChipShown, slackState, splitBodyCta, splitOpsColumns } from './opsView'
import type { OpsCoverageResponse, OpsEvent } from './opsTypes'

const NOW = Date.parse('2026-11-17T05:00:00Z')

const ev = (over: Partial<OpsEvent>): OpsEvent => ({
  id: 'e',
  organization_id: 'o',
  project_id: 'p1',
  category: 'alerts',
  severity: 'urgent',
  kind: 'deploy.failed',
  title: 't',
  body: null,
  facts: [],
  url: null,
  amount_minor: null,
  currency: null,
  thread_key: null,
  parent_id: null,
  occurred_at: '2026-11-17T04:00:00Z',
  source: 'app',
  slack_channel: null,
  slack_ts: null,
  slack_error: null,
  acked_by: null,
  acked_at: null,
  ...over,
})

describe('freshness', () => {
  it('darker and a fuller shape the more recent; hatched for never', () => {
    expect(freshness('2026-11-17T04:30:00Z', NOW)).toMatchObject({ bucket: 'hour', glyph: '●', className: 'ci-heat-6', label: '30m ago' })
    expect(freshness('2026-11-16T10:00:00Z', NOW)).toMatchObject({ bucket: 'day', glyph: '●' })
    expect(freshness('2026-11-13T10:00:00Z', NOW)).toMatchObject({ bucket: 'week', glyph: '◐', className: 'ci-heat-2' })
    expect(freshness('2026-10-01T10:00:00Z', NOW)).toMatchObject({ bucket: 'old', glyph: '○' })
    expect(freshness(null, NOW)).toMatchObject({ bucket: 'never', glyph: '–', className: 'ci-cell-0 ci-nodata', label: 'never' })
  })
})

describe('buildCoverageRows', () => {
  it('puts apps that never sent an event first, and marks muted apps', () => {
    const data: OpsCoverageResponse = {
      apps: [
        { id: 'p1', name: 'Glot.it', slug: 'glot-it', icon_url: null },
        { id: 'p2', name: 'yen-yen', slug: 'yen-yen', icon_url: null },
      ],
      coverage: [
        { project_id: 'p1', category: 'payments', last_at: '2026-11-17T04:00:00Z', count_7d: 3 },
        { project_id: 'p2', category: 'bugs', last_at: '2026-11-17T04:00:00Z', count_7d: 9 },
      ],
      today: { payments: {}, releases: 0, openAlerts: 0, since: '' },
      mutes: [{ project_id: 'p1', until: '2026-11-17T09:00:00Z' }],
      slack: { enabled: true },
    }
    const rows = buildCoverageRows(data, NOW)
    expect(rows.map((r) => [r.app.id, r.silent])).toEqual([
      ['p2', true],
      ['p1', false],
    ])
    expect(rows[1].mutedUntil).toBe('2026-11-17T09:00:00Z')
    expect(rows[1].cells.find((c) => c.column === 'payments')).toMatchObject({ count7d: 3 })
  })

  // Round 3: the public demo app gets no row, and names keep their own case.
  it('leaves out the demo app and keeps the app name as written', () => {
    const data: OpsCoverageResponse = {
      apps: [
        { id: 'p1', name: 'Help Her Take Photo', slug: 'hhtp', icon_url: null },
        { id: 'd', name: 'Mushi demo (sample data)', slug: 'mushi-demo', icon_url: null },
      ],
      coverage: [],
      today: { payments: {}, releases: 0, openAlerts: 0, since: '' },
      mutes: [],
      slack: { enabled: true },
    }
    const rows = buildCoverageRows(data, NOW)
    expect(rows.map((r) => r.app.id)).toEqual(['p1'])
    expect(opsAppName(rows[0].app)).toBe('Help Her Take Photo')
  })
})

describe('nestThreads', () => {
  it('nests replies under the parent on the page, oldest reply first', () => {
    const parent = ev({ id: 'a', occurred_at: '2026-11-17T01:00:00Z' })
    const r2 = ev({ id: 'c', parent_id: 'a', severity: 'resolved', occurred_at: '2026-11-17T03:00:00Z' })
    const r1 = ev({ id: 'b', parent_id: 'a', severity: 'warn', occurred_at: '2026-11-17T02:00:00Z' })
    const orphan = ev({ id: 'd', parent_id: 'gone' })
    const threads = nestThreads([r2, orphan, r1, parent])
    expect(threads.map((t) => [t.event.id, t.replies.map((r) => r.id)])).toEqual([
      ['d', []],
      ['a', ['b', 'c']],
    ])
  })
})

describe('slackState and money', () => {
  it('names each Slack state with a shape', () => {
    expect(slackState({ slack_ts: '1.1', slack_channel: 'C1', slack_error: null })).toMatchObject({ glyph: '✓', label: 'In Slack' })
    expect(slackState({ slack_ts: null, slack_channel: 'C1', slack_error: 'channel_not_found' })).toMatchObject({ glyph: '✕', detail: 'channel_not_found' })
    expect(slackState({ slack_ts: null, slack_channel: null, slack_error: 'muted until 2026-11-18 05:00 UTC' })).toMatchObject({ label: 'Muted' })
    expect(slackState({ slack_ts: null, slack_channel: null, slack_error: null })).toMatchObject({ glyph: '–', label: 'Stored only' })
  })
  it('sums today per currency', () => {
    expect(paymentsToday({ JPY: 12000, USD: 4000 })).toBe('¥12,000 · $40.00')
    expect(paymentsToday({})).toBe('none yet')
  })
})

describe('needsLookView', () => {
  // Scorecard 2026-12-03 C7: one release failure was a row plus three identical follow-ups, each
  // with its own Acknowledge, and the heading counted four. It is one row, x4, acknowledged at once.
  it('folds follow-ups that repeat their opening event into it, and counts the row once', () => {
    const base = { category: 'releases' as const, kind: 'release.failed', title: 'Mobile release stopped at the checks', body: 'Commit: 1d87412' }
    const events = [
      ev({ ...base, id: 'r0', thread_key: 'k', occurred_at: '2026-11-17T00:00:00Z' }),
      ev({ ...base, id: 'r1', parent_id: 'r0', occurred_at: '2026-11-17T00:10:00Z' }),
      ev({ ...base, id: 'r2', parent_id: 'r0', occurred_at: '2026-11-17T01:00:00Z' }),
      ev({ ...base, id: 'other', parent_id: 'r0', title: 'Release retried', occurred_at: '2026-11-17T01:30:00Z' }),
    ]
    const view = needsLookView(events)
    expect(view.failures).toHaveLength(1)
    expect(view.failures[0]).toMatchObject({ ids: ['r0', 'r1', 'r2'], latestAt: '2026-11-17T01:00:00Z' })
    expect(view.failures[0]!.thread.replies.map((r) => r.id)).toEqual(['other'])
    expect(view.count).toBe(2)
  })

  it('splits failures from warnings, worst first, and its count is exactly the rows listed', () => {
    const events = [
      ev({ id: 'w', severity: 'warn', title: 'Error: Word not found', occurred_at: '2026-11-17T04:40:00Z' }),
      ev({ id: 'u1', category: 'releases', title: 'Production deploy failed', occurred_at: '2026-11-17T04:30:00Z' }),
      ev({ id: 'u2', category: 'releases', title: 'Release failed', occurred_at: '2026-11-17T03:30:00Z' }),
      ev({ id: 'acked', acked_at: '2026-11-17T04:45:00Z' }),
      ev({ id: 'closed', thread_key: 'k', occurred_at: '2026-11-17T01:00:00Z' }),
      ev({ id: 'fix', parent_id: 'closed', severity: 'resolved', occurred_at: '2026-11-17T02:00:00Z' }),
      ev({ id: 'i', severity: 'info' }),
    ]
    const view = needsLookView(events)
    expect(view.failures.map((i) => i.thread.event.id)).toEqual(['u1', 'u2'])
    expect(view.warnings.map((i) => i.thread.event.id)).toEqual(['w'])
    expect(view.count).toBe(3)
  })

  // Scorecard 2026-12-02: an open "A live call was rejected" sat above a resolved row with the same
  // title; they were two incidents (provider:13 ended, provider:14 open), and nothing said so.
  it('names when the last incident like an open one ended, so the two are not read as one', () => {
    const title = 'A live call was rejected: bad key'
    const kind = 'provider.incident'
    const events = [
      ev({ id: 'open', kind, title, thread_key: 'provider:14', occurred_at: '2026-11-17T04:00:00Z' }),
      ev({ id: 'end13', kind: 'provider.recovered', parent_id: 'old', severity: 'resolved', title: 'No more failed calls', occurred_at: '2026-11-16T22:15:00Z' }),
      ev({ id: 'old', kind, title, thread_key: 'provider:13', occurred_at: '2026-11-16T16:00:00Z' }),
      ev({ id: 'end12', kind: 'provider.recovered', parent_id: 'older', severity: 'resolved', title: 'No more failed calls', occurred_at: '2026-11-15T22:15:00Z' }),
      ev({ id: 'older', kind, title, thread_key: 'provider:12', occurred_at: '2026-11-15T16:00:00Z' }),
      // Another app's incident with the same title is not this one's history.
      ev({ id: 'other', project_id: 'p2', kind, title, occurred_at: '2026-11-16T23:00:00Z' }),
      ev({ id: 'endOther', project_id: 'p2', kind: 'provider.recovered', parent_id: 'other', severity: 'resolved', title: 'No more failed calls', occurred_at: '2026-11-17T03:00:00Z' }),
    ]
    const view = needsLookView(events)
    expect(view.failures.map((i) => [i.thread.event.id, i.lastEndedAt])).toEqual([['open', '2026-11-16T22:15:00Z']])
    expect(needsLookView([events[0]!]).failures[0]!.lastEndedAt).toBeNull()
  })

  it('counts an unacknowledged reply under the heading of its own severity', () => {
    const opener = ev({ id: 'w', severity: 'warn', title: 'Review waiting', occurred_at: '2026-11-17T03:00:00Z' })
    const reply = ev({ id: 'u', parent_id: 'w', severity: 'urgent', title: 'Submission failed', occurred_at: '2026-11-17T04:00:00Z' })
    // The reply's severity differs from the opener, and it still counts.
    expect(lookRowCount([{ kind: 'thread', thread: { event: opener, replies: [reply] }, ids: ['w'] }])).toBe(2)
    const view = needsLookView([opener, reply])
    expect(view.failures.map((i) => i.thread.event.id)).toEqual(['u'])
    expect(view.failures[0]!.thread.replies).toEqual([])
    expect(view.warnings.map((i) => i.thread.event.id)).toEqual(['w'])
    expect(view.warnings[0]!.thread.replies).toEqual([])
    expect(lookRowCount(view.failures)).toBe(1)
    expect(lookRowCount(view.warnings)).toBe(1)
    expect(view.count).toBe(2)
  })

  it('counts each failed build listed in one thread, not the thread once', () => {
    const events = [
      ev({ id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed', facts: [{ label: 'Build', value: '100' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T03:00:00Z' }),
      ev({ id: 'b2', parent_id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed', facts: [{ label: 'Build', value: '101' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T04:00:00Z' }),
    ]
    const view = needsLookView(events)
    // One thread, two builds, each still its own row with its own acknowledge.
    expect(view.failures.map((i) => i.thread.event.id)).toEqual(['b1'])
    expect(view.failures[0].thread.replies.map((r) => r.id)).toEqual(['b2'])
    expect(view.count).toBe(2)
  })

  it('counts a failed follow-up and not a recovery or an already acknowledged reply', () => {
    const events = [
      ev({ id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed', facts: [{ label: 'Build', value: '100' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T02:00:00Z' }),
      ev({ id: 'b2', parent_id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed', facts: [{ label: 'Build', value: '101' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T03:00:00Z' }),
      ev({ id: 'seen', parent_id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed', acked_at: '2026-11-17T03:40:00Z', thread_key: 'appstore:bundle', occurred_at: '2026-11-17T03:20:00Z' }),
      ev({ id: 'up', parent_id: 'b1', severity: 'info', kind: 'app_store.submission_recovered', title: 'App Store submission recovered', thread_key: 'appstore:bundle', occurred_at: '2026-11-17T04:00:00Z' }),
    ]
    const view = needsLookView(events)
    // The thread stays one thread. The recovery and the seen reply are still listed.
    expect(view.failures.map((i) => i.thread.event.id)).toEqual(['b1'])
    expect(view.failures[0]!.thread.replies.map((r) => r.id)).toEqual(['b2', 'seen', 'up'])
    expect(lookRowCount(view.failures)).toBe(2)
    expect(view.warnings).toEqual([])
    expect(view.count).toBe(2)
  })
})

describe('splitOpsColumns', () => {
  const rows = (cats: string[]) =>
    buildCoverageRows(
      {
        apps: [{ id: 'p1', name: 'a', slug: null, icon_url: null }],
        coverage: cats.map((c) => ({ project_id: 'p1', category: c as 'releases', last_at: '2026-11-17T04:00:00Z', count_7d: 1 })),
        today: { payments: {}, releases: 0, openAlerts: 0, since: '' },
        mutes: [],
        slack: { enabled: true },
      },
      NOW,
    )
  it('hides a column no app has sent, and keeps the grid when nothing has data', () => {
    expect(splitOpsColumns(rows(['releases', 'bugs']))).toEqual({ shown: ['releases', 'bugs'], empty: ['payments', 'alerts'] })
    expect(splitOpsColumns(rows([])).empty).toEqual([])
    expect(splitOpsColumns(rows([])).shown).toHaveLength(4)
  })
})

describe('splitBodyCta and slackChipShown', () => {
  it('turns a closing "Open the run…" sentence into a link only when there is a URL', () => {
    expect(splitBodyCta('main failed at build. Open the run to see which step failed.', 'https://x')).toEqual({ text: 'main failed at build.', cta: 'Open the run to see which step failed' })
    expect(splitBodyCta('Open the run to see which step failed.', 'https://x')).toEqual({ text: null, cta: 'Open the run to see which step failed' })
    expect(splitBodyCta('Open the run to see which step failed.', null)).toEqual({ text: 'Open the run to see which step failed.', cta: null })
    expect(splitBodyCta('Plain body.', 'https://x')).toEqual({ text: 'Plain body.', cta: null })
  })
  it('draws the Slack chip only when it adds something', () => {
    const ok = slackState({ slack_ts: '1', slack_channel: 'C', slack_error: null })
    const stored = slackState({ slack_ts: null, slack_channel: null, slack_error: null })
    const failed = slackState({ slack_ts: null, slack_channel: 'C', slack_error: 'channel_not_found' })
    expect(slackChipShown(ok, true)).toBe(false)
    expect(slackChipShown(stored, false)).toBe(false)
    expect(slackChipShown(stored, true)).toBe(true)
    expect(slackChipShown(failed, false)).toBe(true)
  })
})

describe('alarms that read the same', () => {
  // REGRESSION (2027-01-01): one error that Sentry split into several issues stood in the list once per issue.
  const same = (id: string, at: string, over: Partial<OpsEvent> = {}) =>
    ev({ id, severity: 'warn', kind: 'sentry.new_issue', title: 'Request failed', url: `https://sentry.example/${id}`, thread_key: `sentry:${id}`, occurred_at: at, ...over })

  it('are one row that keeps every alarm, and count once', () => {
    const view = needsLookView([same('a', '2026-11-15T04:00:00Z'), same('b', '2026-11-17T04:00:00Z'), same('c', '2026-11-16T04:00:00Z')])
    expect(view.warnings).toHaveLength(1)
    expect(view.warnings[0]!.ids).toEqual(['b', 'c', 'a'])
    expect(view.warnings[0]!.alike!.map((e) => e.id)).toEqual(['c', 'a'])
    expect(view.count).toBe(1)
  })

  it('fold when they differ only by facts the row does not show', () => {
    const view = needsLookView([
      same('a', '2026-11-17T04:00:00Z', { facts: [{ label: 'Level', value: 'error' }, { label: 'Environment', value: 'not set' }] }),
      same('b', '2026-11-17T03:00:00Z'),
    ])
    expect(view.warnings.map((i) => i.ids)).toEqual([['a', 'b']])
  })

  it('stay one row in the feed once they are acknowledged', () => {
    const at = '2026-11-17T05:00:00Z'
    const { pinned, items } = arrangeFeed([same('a', '2026-11-17T04:00:00Z', { acked_at: at }), same('b', '2026-11-17T03:00:00Z', { acked_at: at })])
    expect(pinned).toEqual([])
    expect(items).toHaveLength(1)
  })

  it('stay apart when the app, the severity, the text, the place or a follow-up differs', () => {
    const view = needsLookView([
      same('a', '2026-11-17T04:00:00Z'),
      same('b', '2026-11-17T03:00:00Z', { project_id: 'p2' }),
      same('c', '2026-11-17T02:00:00Z', { body: 'in checkout()' }),
      same('d', '2026-11-17T01:00:00Z', { severity: 'urgent' }),
      same('e', '2026-11-17T00:00:00Z', { acked_at: '2026-11-17T00:30:00Z' }),
      same('f', '2026-11-16T04:00:00Z', { facts: [{ label: 'Environment', value: 'production' }] }),
      same('g', '2026-11-16T03:00:00Z', { facts: [{ label: 'Environment', value: 'preview' }] }),
    ])
    expect([...view.failures, ...view.warnings].map((i) => i.ids)).toEqual([['d'], ['a'], ['b'], ['c'], ['f'], ['g']])
  })
})
