import { describe, expect, it } from 'vitest'
import type { PortfolioCard, PortfolioFindingsResponse } from '../../lib/portfolioTypes'
import {
  appProblemList,
  appUrgency,
  cardStatusChips,
  findingGroupTitle,
  kindLabel,
  needsALook,
  openReportsText,
  radarLabel,
  groupRadarDetectors,
  radarErrorSentence,
  radarStateMeta,
  releaseText,
  sdkLabel,
  sortPortfolioCards,
  splitPublicDemo,
} from './portfolioView'

const card = (over: Partial<PortfolioCard>): PortfolioCard => ({
  projectId: 'p',
  name: 'p',
  slug: null,
  kind: null,
  kindSource: 'unknown',
  worst: 'unknown',
  elements: {},
  error: null,
  openReports: 0,
  sdk: [],
  latestRelease: null,
  radar: { checkedAt: null, status: 'never_run', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 0 },
  spend: { llmUsd30d: 0, llmCalls30d: 0, partial: false, autofixCapUsd: null, monthlyLlmBudgetUsd: null, capsKnown: true },
  unreadable: [],
  ...over,
})

const SETUP_CHORE = {
  element: 'gates' as const,
  label: 'Automated checks',
  state: 'drift' as const,
  reason: '2 problems to fix: Mushi setup check (2). They and their fixes are under Risk checks on the Recipe page.',
}

describe('portfolioView', () => {
  it('puts the most urgent app first: broken, then the most open bugs, then a part to fix, then chores', () => {
    const out = sortPortfolioCards([
      card({ name: 'chore', worst: 'drift', needsLook: [SETUP_CHORE] }),
      card({ name: 'ci-red', worst: 'drift', needsLook: [{ element: 'ci', label: 'CI', state: 'drift', reason: 'CI failure on your latest commit.' }] }),
      card({ name: 'err', worst: 'error', error: 'could not be composed', needsLook: [] }),
      card({ name: 'bugs-few', worst: 'drift', openReports: 1, needsLook: [] }),
      card({ name: 'bugs-many', worst: 'drift', openReports: 5, needsLook: [] }),
    ])
    expect(out.map((c) => c.name)).toEqual(['err', 'bugs-many', 'bugs-few', 'ci-red', 'chore'])
  })

  it('never shows a radar that has not run as a pass', () => {
    expect(radarLabel(card({}).radar)).toMatchObject({ text: 'Risk checks: not run yet', tone: 'neutral' })
    expect(radarLabel({ checkedAt: '2026-10-02T00:00:00Z', status: 'pass', open: { error: 0, warn: 0, info: 2 }, unchecked: 0, errored: 0 }).text).toBe('No risks found')
    expect(radarLabel({ checkedAt: '2026-10-02T00:00:00Z', status: 'fail', open: { error: 1, warn: 2, info: 0 }, unchecked: 0, errored: 0 })).toMatchObject({ text: '3 risks to fix', tone: 'danger' })
    // A check that failed to run is never green.
    expect(radarLabel({ checkedAt: '2026-10-02T00:00:00Z', status: 'error', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 1 })).toMatchObject({ text: 'Risk checks failed', tone: 'danger' })
  })

  it("a Mushi Mushi setup chore is named as a chore, never as the app's top problem", () => {
    // Live 2026-10-27: every card read "Needs attention" with the same next
    // step, the no-spend-cap setup check, while the app had 33 open bugs.
    const c = card({
      worst: 'drift',
      radar: { checkedAt: '2026-10-02T00:00:00Z', status: 'pass', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 0 },
      needsLook: [SETUP_CHORE],
    })
    expect(radarLabel(c.radar).text).toBe('No risks found')
    expect(needsALook(c)).toBe(false)
    expect(appUrgency(c)).toMatchObject({ level: 'chores', chip: { text: 'Mushi Mushi setup' } })
    const withBugs = appUrgency({ ...c, openReports: 33 })
    expect(withBugs).toMatchObject({ level: 'bugs', chip: { text: 'Bugs to fix' }, next: { text: 'Fix the worst of 33 open bugs', to: '/reports' } })
    expect(withBugs.next?.text).not.toMatch(/setup/i)
  })

  it('"Need a look" never counts an app whose only gap is something not set up', () => {
    expect(needsALook(card({ worst: 'not_connected', needsLook: [] }))).toBe(false)
    expect(needsALook(card({ worst: 'ok', needsLook: [] }))).toBe(false)
    expect(needsALook(card({ worst: 'error', error: 'could not be composed', needsLook: [] }))).toBe(true)
    // An older server without the list: fall back to the headline.
    expect(needsALook(card({ worst: 'drift', needsLook: undefined }))).toBe(true)
  })

  it('titles a fix-once group from the rule catalog or the finding text, never the raw rule id', () => {
    expect(findingGroupTitle({ ruleId: 'key_unused_90d', title: 'No keys left unused for 90 days', sampleMessage: 'k', gateLabel: 'Hole check' })).toBe('No keys left unused for 90 days')
    const spend = findingGroupTitle({
      ruleId: 'spend_cap_unset',
      title: null,
      sampleMessage: "No monthly AI budget is set, so nothing limits this project's AI spend (triage, fixes and chat). Suggested: a $10 monthly AI budget.",
      gateLabel: 'Mushi Mushi setup check',
    })
    expect(spend).toBe("No monthly AI budget is set, so nothing limits this project's AI spend (triage, fixes and chat).")
    expect(spend).not.toContain('spend_cap_unset')
    expect(findingGroupTitle({ ruleId: 'x_y', title: null, sampleMessage: '', gateLabel: 'Code health' })).toBe('Code health problem')
  })

  it('labels the SDK by its worst package and says unknown when nothing reported', () => {
    expect(sdkLabel([]).text).toBe('SDK unknown')
    expect(sdkLabel([
      { projectId: 'p', package: '@mushi-mushi/react-native', version: '0.21.0', latest: '0.21.0', status: 'current', reason: '' },
      { projectId: 'p', package: '@mushi-mushi/web', version: '1.28.0', latest: '1.29.0', status: 'behind', reason: '' },
    ]).text).toBe('SDK 1.28.0 → 1.29.0')
  })

  it('marks an inferred kind as inferred', () => {
    expect(kindLabel({ kind: 'app', kindSource: 'inferred' })).toBe('App (inferred)')
    expect(kindLabel({ kind: 'site', kindSource: 'declared' })).toBe('Site')
    expect(kindLabel({ kind: null, kindSource: 'unknown' })).toBe('Kind unknown')
  })
})

describe('radarStateMeta', () => {
  it('reads an unknown or unrecognised state as not checked, never as a pass', () => {
    expect(radarStateMeta('unknown')).toEqual({ label: 'Not checked', tone: 'neutral' })
    expect(radarStateMeta('weird')).toEqual({ label: 'Not checked', tone: 'neutral' })
    expect(radarStateMeta('ok').label).toBe('Nothing found')
  })

  it('labels a radar run with nothing declared as nothing to check', () => {
    expect(radarLabel({ checkedAt: '2026-10-02T00:00:00Z', status: 'nothing_to_check', open: { error: 0, warn: 0, info: 0 }, unchecked: 6, errored: 0 }).text).toBe('Risk checks: nothing to check')
  })

  it('a column the server could not read never reads as $0, "Not set", "None yet" or a pass', () => {
    const unread = card({
      spend: { llmUsd30d: null, llmCalls30d: null, partial: false, autofixCapUsd: null, monthlyLlmBudgetUsd: null, capsKnown: false },
      unreadable: ['gate_runs', 'reports', 'sdk', 'spend', 'caps', 'releases', 'kind'],
      openReports: 3,
      radar: { checkedAt: '2026-10-02T00:00:00Z', status: 'pass', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 0 },
    })
    expect(releaseText(unread)).toBe('Could not read')
    expect(openReportsText(unread)).toBe('3+')
    expect(kindLabel(unread)).toBe('Kind: could not read')
    expect(sdkLabel(unread.sdk, unread.unreadable).text).toBe('SDK: could not read')
    expect(radarLabel(unread.radar, unread.unreadable).tone).not.toBe('ok')

    const read = card({ spend: { llmUsd30d: 1.5, llmCalls30d: 3, partial: true, autofixCapUsd: 2, monthlyLlmBudgetUsd: null, capsKnown: true } })
    expect(releaseText(read)).toBe('None yet')
    expect(openReportsText(read)).toBe('0')
  })

  it('library updates are not called bugs, and an app with only updates is not "Bugs to fix"', () => {
    const mixed = card({ openReports: 11, libraryUpdates: 8 })
    expect(openReportsText(mixed)).toBe('3')
    expect(appUrgency(mixed).short).toBe('3 open bugs')
    const updates = card({ openReports: 8, libraryUpdates: 8 })
    expect(appUrgency(updates)).toMatchObject({ level: 'behind', short: '8 library updates', next: { to: '/reports?status=open&source=update' } })
    expect(cardStatusChips(updates)[0]).toMatchObject({ text: '0 bugs', tone: 'ok', hint: 'No open bug reports. Also 8 library updates to make.' })
  })
})

describe('groupRadarDetectors', () => {
  it('lists Found then Check failed first and splits off not-checked and passing checks', () => {
    const d = (ruleId: string, state: string) => ({ ruleId, state })
    const out = groupRadarDetectors([d('a', 'ok'), d('b', 'error'), d('c', 'unknown'), d('d', 'finding'), d('e', 'weird')])
    expect(out.problems.map((x) => x.ruleId)).toEqual(['d', 'b'])
    expect(out.notChecked.map((x) => x.ruleId)).toEqual(['c', 'e'])
    expect(out.passing.map((x) => x.ruleId)).toEqual(['a'])
  })
})

describe('radarErrorSentence', () => {
  it('says when the last run failed and never echoes the raw error', () => {
    const text = radarErrorSentence('2026-10-01T00:00:00Z', () => '3 days ago')
    expect(text).toContain('(3 days ago) could not finish')
    expect(text).not.toContain('is not a function')
    expect(radarErrorSentence(null, () => 'x')).toMatch(/^The last run could not finish/)
  })
})

describe('cardStatusChips (chips instead of prose)', () => {
  it('gives each chip a short label, a meaning tone, the full sentence and the page that fixes it', () => {
    const chips = cardStatusChips(card({ openReports: 3, latestRelease: { version: '1.4.0', publishedAt: null } }))
    expect(chips.map((c) => [c.key, c.text, c.to])).toEqual([
      ['bugs', '3 bugs', '/reports'],
      ['checks', 'Checks: not run yet', '/recipe'],
      ['sdk', 'SDK unknown', '/connect'],
      ['release', 'v1.4.0', '/releases'],
    ])
    expect(chips[0].tone).toBe('warn')
    expect(chips[1].hint).toMatch(/not a pass/)
  })

  it('reads a healthy app as ok, never as a warning', () => {
    expect(cardStatusChips(card({ openReports: 0 }))[0]).toMatchObject({ text: '0 bugs', tone: 'ok' })
  })

  it('never shows a cut-short count as exact', () => {
    expect(cardStatusChips(card({ openReports: 50, unreadable: ['reports'] }))[0].text).toBe('50+ bugs')
  })
})

describe('appUrgency', () => {
  it('names a failing part and sends the user to the page that fixes it', () => {
    const u = appUrgency(card({ worst: 'error', needsLook: [{ element: 'ci', label: 'CI', state: 'error', reason: 'Mushi Mushi could not read your CI builds.' }] }))
    expect(u).toMatchObject({ level: 'broken', chip: { text: 'CI failing', tone: 'danger' }, next: { to: '/ci' } })
    // Acronyms keep their case inside the status sentence.
    expect(u.short).toBe('CI failing')
    expect(appUrgency(card({ worst: 'error', needsLook: [{ element: 'design', label: 'Design system', state: 'error', reason: 'x' }] })).short).toBe('design system failing')
  })

  it('offers the worst part to fix and counts the rest', () => {
    const u = appUrgency(
      card({
        worst: 'drift',
        needsLook: [
          { element: 'env', state: 'drift', label: 'Env', reason: 'Missing from GitHub: VITE_MUSHI_API_KEY' },
          { element: 'ci', state: 'drift', label: 'CI', reason: 'A macOS job runs on every push' },
        ],
      }),
    )
    expect(u.next).toEqual({ text: 'Env: Missing from GitHub: VITE_MUSHI_API_KEY', to: '/recipe', more: 1 })
  })

  it('an SDK update is a chore, and a clear app says so only once it was checked', () => {
    const behind = [{ projectId: 'p', package: '@mushi-mushi/web', version: '1.0.0', latest: '1.1.0', status: 'behind', reason: 'behind' }]
    expect(appUrgency(card({ needsLook: [], sdk: behind as never }))).toMatchObject({ level: 'behind', chip: { text: 'SDK update' }, next: { to: '/connect' } })
    expect(appUrgency(card({ needsLook: [] }))).toMatchObject({ chip: { text: 'Not checked yet' }, next: null })
    const checked = { checkedAt: '2026-10-02T00:00:00Z', status: 'pass' as const, open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 0 }
    expect(appUrgency(card({ needsLook: [], radar: checked }))).toMatchObject({ level: 'clear', chip: { text: 'All clear' }, next: null })
  })

  it('an older server without the problem list still flags a drifting app', () => {
    expect(appUrgency(card({ worst: 'drift', needsLook: undefined }))).toMatchObject({ level: 'fix', chip: { text: 'Needs a look' } })
  })
})

describe('splitPublicDemo', () => {
  // Owner, 2026-11-17: "All 10 apps need you" counted the docs demo.
  it('keeps the public demo out of the cards and the "need you" count', () => {
    const demo = card({ projectId: 'demo', name: 'Mushi demo (sample data)', slug: 'mushi-demo', openReports: 6, needsLook: [] })
    const mine = card({ projectId: 'mine', name: 'yen-yen', slug: 'yen-yen', openReports: 29, needsLook: [] })
    const lookalike = card({ projectId: 'demo-app', name: 'demo-app', slug: 'demo-app', openReports: 1, needsLook: [] })
    const { apps, demo: demos } = splitPublicDemo([demo, mine, lookalike])
    expect(demos.map((c) => c.projectId)).toEqual(['demo'])
    expect(apps.map((c) => c.projectId)).toEqual(['mine', 'demo-app'])
    expect(apps.filter(needsALook)).toHaveLength(2)
  })

  it('matches the demo by its "(sample data)" name when the slug differs', () => {
    expect(splitPublicDemo([card({ name: 'Mushi demo (sample data)', slug: 'renamed' })]).demo).toHaveLength(1)
  })
})

describe('sortPortfolioCards order toggle', () => {
  // Owner's walkthrough, 2026-11-17: "which app is worst" needed one look.
  const apps = [
    card({ projectId: 'b', name: 'beta', openReports: 0, needsLook: [] }),
    card({ projectId: 'a', name: 'alpha', openReports: 3, needsLook: [] }),
    card({ projectId: 'c', name: 'gamma', openReports: 40, needsLook: [] }),
  ]
  it('worst first by default: the most open bugs lead', () => {
    expect(sortPortfolioCards(apps).map((c) => c.name)).toEqual(['gamma', 'alpha', 'beta'])
  })
  it('or by name', () => {
    expect(sortPortfolioCards(apps, 'name').map((c) => c.name)).toEqual(['alpha', 'beta', 'gamma'])
  })
})

describe('appProblemList', () => {
  const findings = (over: Partial<PortfolioFindingsResponse>): PortfolioFindingsResponse => ({
    organizationId: 'o',
    generatedAt: '',
    groups: [],
    sdkSkew: [],
    holes: [],
    crossProject: [],
    readErrors: [],
    ...over,
  })

  it('keeps problems open in two or more apps and leaves a single-app problem out', () => {
    const rows = appProblemList(
      findings({
        groups: [
          { ruleId: 'spend_cap_unset', title: null, gate: 'radar', severity: 'warn', projectIds: ['a', 'b'], findingCount: 2, sampleMessage: 'No budget.', suggestedFix: 'Set one.' },
          // The same app twice is still one app.
          { ruleId: 'index_stale', title: null, gate: 'radar', severity: 'warn', projectIds: ['a', 'a'], findingCount: 2, sampleMessage: 'Stale.', suggestedFix: 'Re-index.' },
        ],
        crossProject: [
          { id: '1', ruleId: 'recipe_incomplete', severity: 'info', projectIds: ['a'], resourceKey: null, message: 'alpha (app) has no version probe.', suggestedFix: 'Publish a version.json.' },
          { id: '2', ruleId: 'auth_redirect_missing', severity: 'error', projectIds: ['a', 'b'], resourceKey: null, message: 'Login redirect missing.', suggestedFix: null },
        ],
        sdkSkew: [
          { projectId: 'a', package: '@mushi-mushi/web', version: '1.0.0', latest: '1.1.0', status: 'behind', reason: 'On 1.0.0; 1.1.0 is out.' },
          { projectId: 'b', package: '@mushi-mushi/web', version: '1.0.0', latest: '1.1.0', status: 'behind', reason: 'On 1.0.0; 1.1.0 is out.' },
          { projectId: 'c', package: null, version: null, latest: null, status: 'unknown', reason: 'No Mushi Mushi SDK has reported from this project yet.' },
        ],
        holes: [
          { projectId: 'a', integration: 'sentry', siblingsWith: 2, reason: '' },
          { projectId: 'b', integration: 'github', siblingsWith: 2, reason: '' },
        ],
      }),
      (id) => ({ a: 'alpha', b: 'beta', c: 'gamma' }[id] ?? id),
    )
    expect(rows.map((r) => r.title)).toEqual([
      'Login redirect missing',
      '@mushi-mushi/web behind → 1.1.0',
      'No Mushi Mushi spend cap',
    ])
    expect(rows.every((r) => new Set(r.projectIds).size >= 2)).toBe(true)
  })
})

describe('radarBadge (2026-11-18)', () => {
  it('a serious finding is red Error, like Front to back check; the rest amber Warning', async () => {
    const { radarBadge } = await import('./portfolioView')
    expect(radarBadge({ state: 'finding', findings: [{ severity: 'error' }] })).toEqual({ label: 'Error', tone: 'danger' })
    expect(radarBadge({ state: 'finding', findings: [{ severity: 'warn' }, { severity: 'info' }] })).toEqual({ label: 'Warning', tone: 'warn' })
    expect(radarBadge({ state: 'error', findings: [] }).label).toBe('Check failed')
    expect(radarBadge({ state: 'unknown', findings: [] }).label).toBe('Not checked')
  })
})
