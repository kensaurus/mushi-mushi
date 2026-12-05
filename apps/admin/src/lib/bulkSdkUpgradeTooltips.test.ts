import { describe, expect, it } from 'vitest'
import {
  buildFreshnessTooltip,
  buildPrJobTooltip,
  catalogPrSignalsConflict,
  freshnessChipLabel,
  liveBehindRepoLine,
  prJobChipLabel,
} from './bulkSdkUpgradeTooltips'
import type { BulkUpgradeProject } from '../components/projects/BulkSdkUpgradePanel'

const baseProject: BulkUpgradeProject = {
  id: 'p1',
  name: 'mushi-mushi',
  slug: 'mushi-mushi',
  sdk_package: '@mushi-mushi/web',
  sdk_version: '1.14.1',
  sdk_latest_version: '1.16.0',
  sdk_status: 'outdated',
  sdk_observation_source: 'repo_scan',
  hasRepo: true,
}

describe('catalogPrSignalsConflict', () => {
  it('flags monorepo mismatch when catalog behind but no PR', () => {
    expect(catalogPrSignalsConflict(baseProject, 'completed_no_pr')).toBe(true)
  })

  it('does not flag when upgrade opened a PR', () => {
    expect(catalogPrSignalsConflict(baseProject, 'completed')).toBe(false)
  })
})

describe('freshnessChipLabel', () => {
  it('prefixes catalog chip with version arrow', () => {
    expect(freshnessChipLabel(baseProject)).toEqual({
      prefix: 'Catalog',
      text: 'v1.14.1 → v1.16.0',
    })
  })
})

describe('prJobChipLabel', () => {
  it('labels completed PR rows as PR ready', () => {
    expect(prJobChipLabel('completed')).toBe('PR ready')
  })

  it('renames completed_no_pr to No PR needed', () => {
    expect(prJobChipLabel('completed_no_pr')).toBe('No PR needed')
  })
})

describe('buildFreshnessTooltip', () => {
  it('includes observation metadata', () => {
    const tip = buildFreshnessTooltip(baseProject, 'completed_no_pr')
    const meta = tip.sections.find((s) => s.label === 'Metadata')
    expect(meta?.body).toContain('Package: @mushi-mushi/web')
    expect(meta?.body).toContain('Observation: Repo declared')
    // P9: the true reason, not a monorepo guess.
    expect(tip.callout?.text).toBe(liveBehindRepoLine(baseProject))
    expect(tip.callout?.text).not.toMatch(/workspace/)
  })
})

describe('buildPrJobTooltip', () => {
  it('explains follow-up when PR opened', () => {
    const tip = buildPrJobTooltip({
      status: 'completed',
      prUrl: 'https://github.com/org/repo/pull/1',
      plan: [{ package: '@mushi-mushi/web', from: '1.14.0', to: '1.16.0' }],
      releaseStatus: 'ready_to_merge',
    })
    expect(tip.sections.some((s) => s.label === 'After the PR opens')).toBe(true)
    expect(tip.callout?.text).toMatch(/CI passed/)
  })
})

describe('P12: a merged or closed upgrade PR says so', () => {
  it('labels a merged PR Merged and a closed one PR closed', () => {
    expect(prJobChipLabel('completed', 'merged')).toBe('Merged')
    expect(prJobChipLabel('completed', 'closed')).toBe('PR closed')
    expect(prJobChipLabel('completed', 'open')).toBe('PR ready')
  })

  it('a merged PR tooltip has nothing left to do on the PR', () => {
    const tip = buildPrJobTooltip({ status: 'completed', prUrl: 'https://github.com/o/r/pull/2', prOutcome: 'merged', releaseStatus: 'deploying' })
    expect(tip.sections[0].label).toBe('Merged')
    expect(tip.callout?.text).toMatch(/Nothing left to do/)
  })
})

describe('P9: repo current, live app behind', () => {
  it('says to ship a release, naming the live and latest versions', () => {
    const line = liveBehindRepoLine(baseProject)
    expect(line).toBe('Repo needs no bump, but your live app still sends v1.14.1. Ship a release of the app so users get v1.16.0.')
  })

  it('the No PR tooltip leads with the server reason', () => {
    const reason = 'The repo already declares the latest: @mushi-mushi/web 1.16.0 (package.json).'
    const tip = buildPrJobTooltip({ status: 'completed_no_pr', error: reason, project: baseProject })
    expect(tip.sections[0].body).toBe(reason)
    expect(tip.callout?.text).toBe(liveBehindRepoLine(baseProject))
  })
})
