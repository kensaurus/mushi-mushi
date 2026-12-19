/**
 * `_shared/portfolio.ts` — the pure portfolio rules (Plan 019 Phase P1):
 * semver "latest" per package, SDK skew per package (never across packages),
 * repeated-finding groups, integration holes and the inferred kind.
 */
import { describe, expect, it } from 'vitest'
import {
  cardProblems,
  compareSemver,
  groupRepeatedFindings,
  inferKind,
  integrationHoles,
  latestSdkVersions,
  mapBounded,
  sdkSkew,
  type IntegrationKey,
} from '../../supabase/functions/_shared/portfolio.ts'

describe('semver', () => {
  it('orders numerically, not as strings, and puts a pre-release below its release', () => {
    expect(compareSemver('1.10.0', '1.9.3')).toBeGreaterThan(0)
    expect(compareSemver('1.29.0-beta.1', '1.29.0')).toBeLessThan(0)
    expect(compareSemver('v2.0', '2.0.0')).toBe(0)
    expect(compareSemver('not-a-version', '0.0.1')).toBeLessThan(0)
  })

  it('latest is the highest non-deprecated stable version per package, not the newest row', () => {
    const latest = latestSdkVersions([
      { package: '@mushi-mushi/web', version: '1.29.0', deprecated: false },
      { package: '@mushi-mushi/web', version: '1.9.9', deprecated: false },
      { package: '@mushi-mushi/web', version: '1.30.0', deprecated: true },
      { package: '@mushi-mushi/web', version: '1.31.0-beta.0', deprecated: false },
      { package: '@mushi-mushi/react-native', version: '0.21.0', deprecated: null },
    ])
    expect(latest.get('@mushi-mushi/web')).toBe('1.29.0')
    expect(latest.get('@mushi-mushi/react-native')).toBe('0.21.0')
  })
})

describe('sdkSkew', () => {
  const latest = new Map([['@mushi-mushi/web', '1.29.0'], ['@mushi-mushi/react-native', '0.21.0']])

  it('compares each package to its own latest and marks a project with no observation unknown', () => {
    const out = sdkSkew(['p1', 'p2', 'demo'], [
      { project_id: 'p1', sdk_package: '@mushi-mushi/web', sdk_version: '1.28.2' },
      { project_id: 'p1', sdk_package: '@mushi-mushi/react-native', sdk_version: '0.21.0' },
      { project_id: 'p2', sdk_package: '@mushi-mushi/web', sdk_version: '1.29.0' },
    ], latest)
    expect(out.filter((e) => e.projectId === 'p1').map((e) => [e.package, e.status])).toEqual([
      ['@mushi-mushi/web', 'behind'],
      ['@mushi-mushi/react-native', 'current'],
    ])
    expect(out.find((e) => e.projectId === 'p2')?.status).toBe('current')
    const demo = out.filter((e) => e.projectId === 'demo')
    expect(demo).toHaveLength(1)
    expect(demo[0]).toMatchObject({ package: null, status: 'unknown' })
  })

  // Console review 2026-12-18 G4: the day after a weekly release most apps read "behind".
  it('says a release came out this week instead of flagging the app, when the check says so', () => {
    const obs = [{ project_id: 'p1', sdk_package: '@mushi-mushi/web', sdk_version: '1.28.2' }]
    const fresh = sdkSkew(['p1'], obs, latest, () => true)[0]!
    expect(fresh).toMatchObject({ status: 'behind', fresh: true })
    expect(fresh.reason).toBe('On 1.28.2; 1.29.0 came out this week.')
    expect(sdkSkew(['p1'], obs, latest)[0]).not.toHaveProperty('fresh')
  })

  it('never reports current for an unreadable version or a package missing from the catalog', () => {
    const out = sdkSkew(['p'], [
      { project_id: 'p', sdk_package: '@mushi-mushi/web', sdk_version: null },
      { project_id: 'p', sdk_package: '@mushi-mushi/vue', sdk_version: '1.0.0' },
    ], latest)
    expect(out.map((e) => e.status)).toEqual(['unknown', 'unknown'])
  })
})

describe('cardProblems', () => {
  const el = (key: string, state: string, reason = `${key} reason`) => ({ key, label: `${key} label`, lane: 'build', state, reason, lastCheckedAt: null, facts: {}, findingsCount: 0, links: [] })
  const keys = ['schema', 'design', 'routes', 'gates', 'ci', 'deploy', 'env', 'integrations'] as const

  it('names every element that makes the headline worse than ok, worst first, and skips "not set up"', () => {
    const elements = {
      schema: el('schema', 'not_connected'), design: el('design', 'ok'), routes: el('routes', 'unknown'),
      gates: el('gates', 'drift', '1 problem to fix: Mushi Mushi setup check (1). Open each one for its fix.'),
      ci: el('ci', 'error'), deploy: el('deploy', 'ok'), env: el('env', 'ok'), integrations: el('integrations', 'not_connected'),
    }
    const out = cardProblems(elements as never, keys)
    expect(out.map((p) => [p.element, p.state])).toEqual([['ci', 'error'], ['gates', 'drift'], ['routes', 'unknown']])
    expect(out[1]).toEqual({ element: 'gates', label: 'gates label', state: 'drift', reason: '1 problem to fix: Mushi Mushi setup check (1). Open each one for its fix.' })
  })

  it('is empty when nothing is wrong, so an ok card names no problem', () => {
    const elements = Object.fromEntries(keys.map((k) => [k, el(k, 'ok')]))
    expect(cardProblems(elements as never, keys)).toEqual([])
  })
})

describe('groupRepeatedFindings', () => {
  it('groups a rule open in 2+ projects, keeps the highest severity, and leaves out info and single-project rules', () => {
    const groups = groupRepeatedFindings([
      { project_id: 'a', gate: 'code_health', rule_id: 'god_file', severity: 'warn', message: 'a big' },
      { project_id: 'b', gate: 'code_health', rule_id: 'god_file', severity: 'error', message: 'b huge' },
      { project_id: 'b', gate: 'code_health', rule_id: 'god_file', severity: 'warn', message: 'b big' },
      { project_id: 'a', gate: 'crawl', rule_id: 'crawl-missing-in-app', severity: 'warn', message: 'x' },
      { project_id: 'a', gate: 'design_drift', rule_id: 'token_nonconformant', severity: 'info', message: 'i' },
      { project_id: 'b', gate: 'design_drift', rule_id: 'token_nonconformant', severity: 'info', message: 'i' },
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ ruleId: 'god_file', severity: 'error', projectIds: ['a', 'b'], findingCount: 3, sampleMessage: 'b huge' })
    expect(groups[0].suggestedFix).toContain('code_health')
    // No catalog title for god_file: the console shows the message, never the raw id.
    expect(groups[0]).toMatchObject({ title: null, gateLabel: 'Code health' })
  })

  it('carries the human title from the existing rule catalog and the gate in plain words', () => {
    const groups = groupRepeatedFindings([
      { project_id: 'a', gate: 'portfolio_radar', rule_id: 'key_unused_90d', severity: 'warn', message: 'k1' },
      { project_id: 'b', gate: 'portfolio_radar', rule_id: 'key_unused_90d', severity: 'warn', message: 'k2' },
      { project_id: 'a', gate: 'radar', rule_id: 'spend_cap_unset', severity: 'warn', message: 'No monthly AI budget is set.' },
      { project_id: 'b', gate: 'radar', rule_id: 'spend_cap_unset', severity: 'warn', message: 'No monthly AI budget is set.' },
    ])
    expect(groups.find((g) => g.ruleId === 'key_unused_90d')).toMatchObject({ title: 'No keys left unused for 90 days', gateLabel: 'Hole check' })
    expect(groups.find((g) => g.ruleId === 'spend_cap_unset')).toMatchObject({ title: null, gateLabel: 'Mushi Mushi setup check', sampleMessage: 'No monthly AI budget is set.' })
  })

  it('returns an empty list, not an error, when nothing repeats', () => {
    expect(groupRepeatedFindings([])).toEqual([])
  })
})

describe('integrationHoles', () => {
  const p = (...k: IntegrationKey[]) => new Set<IntegrationKey>(k)

  it('flags a project missing what most of its siblings have', () => {
    const holes = integrationHoles(new Map([
      ['a', p('sentry', 'github')],
      ['b', p('sentry', 'github')],
      ['c', p('sentry', 'github', 'linear')],
      ['d', p('github')],
    ]))
    expect(holes.map((h) => [h.projectId, h.integration])).toEqual([['d', 'sentry']])
    expect(holes[0].siblingsWith).toBe(3)
  })

  it('does not flag when only one sibling has it', () => {
    expect(integrationHoles(new Map([['a', p('linear')], ['b', p()], ['c', p()]]))).toEqual([])
  })
})

describe('inferKind', () => {
  it('prefers the declared kind, then a native SDK, then any SDK; nothing observed is unknown', () => {
    expect(inferKind('library', ['@mushi-mushi/react-native'])).toEqual({ kind: 'library', source: 'declared' })
    expect(inferKind(undefined, ['@mushi-mushi/react-native'])).toEqual({ kind: 'app', source: 'inferred' })
    expect(inferKind('bogus', ['@mushi-mushi/web'])).toEqual({ kind: 'site', source: 'inferred' })
    expect(inferKind(null, [])).toEqual({ kind: null, source: 'unknown' })
  })
})

describe('mapBounded', () => {
  it('keeps input order and never runs more than the limit at once', async () => {
    let inFlight = 0
    let peak = 0
    const out = await mapBounded([5, 1, 4, 2, 3], 2, async (n) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, n))
      inFlight--
      return n * 10
    })
    expect(out).toEqual([50, 10, 40, 20, 30])
    expect(peak).toBeLessThanOrEqual(2)
  })
})
