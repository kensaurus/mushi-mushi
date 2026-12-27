import { describe, expect, it } from 'vitest'
import {
  anomaliesNavBadge,
  billingNavBadge,
  checkSectionAttention,
  codeHealthNavBadge,
  contentQualityNavBadge,
  iterateNavBadge,
  lessonsNavBadge,
  onboardingNavBadge,
  qaCoverageNavBadge,
  rewardsNavBadge,
  fullstackAuditNavBadge,
  dashboardNavBadge,
  mcpNavBadge,
  costsNavBadge,
  settingsNavBadge,
  doSectionAttention,
  startSectionAttention,
  planSectionAttention,
  actSectionAttention,
  usersNavBadge,
  integrationsNavBadge,
  workersNavBadge,
  storageNavBadge,
} from './extendedNavMeta'
import { EMPTY_NAV_STAT_SLICES, type NavStatSlices } from './extendedNavMeta'

describe('integrationsNavBadge', () => {
  it('uses the banner attention count, not how many integrations are saved', () => {
    const badge = integrationsNavBadge({
      platformDown: 0,
      platformConnected: 3,
      platformTotal: 3,
      routingPaused: 0,
      platformAttention: 2,
    })
    expect(badge?.mode).toBe('attention')
    expect(badge?.count).toBe(2)
  })

  it('a failing connection still outranks attention', () => {
    const badge = integrationsNavBadge({
      platformDown: 1,
      platformConnected: 3,
      platformTotal: 3,
      routingPaused: 0,
      platformAttention: 2,
    })
    expect(badge?.count).toBe(1)
    expect(badge?.tone).toBe('danger')
  })

  it('shows connected inventory when nothing needs attention', () => {
    const badge = integrationsNavBadge({
      platformDown: 0,
      platformConnected: 3,
      platformTotal: 3,
      routingPaused: 0,
      platformAttention: 0,
    })
    expect(badge?.mode).toBe('inventory')
    expect(badge?.count).toBe(3)
  })

  it('uses the attention count when platform integrations are not all configured', () => {
    // Nothing saved: the not-configured count is 3. The banner's number is
    // platformAttention, and that is the badge.
    const noneSaved = integrationsNavBadge({
      platformDown: 0,
      platformConnected: 0,
      platformTotal: 3,
      routingPaused: 0,
      platformAttention: 2,
    })
    expect(noneSaved?.mode).toBe('attention')
    expect(noneSaved?.count).toBe(2)
    expect(noneSaved?.label).toBe('2 connections need attention')

    // Some saved, some not (platformConnected < platformTotal): still attention,
    // not (platformTotal - platformConnected).
    const partlySaved = integrationsNavBadge({
      platformDown: 0,
      platformConnected: 1,
      platformTotal: 3,
      routingPaused: 0,
      platformAttention: 2,
    })
    expect(partlySaved?.count).toBe(2)
    expect(partlySaved?.label).toBe('2 connections need attention')
  })

  it('shows no badge when nothing is connected: integrations are optional', () => {
    const badge = integrationsNavBadge({
      platformDown: 0,
      platformConnected: 0,
      platformTotal: 3,
      routingPaused: 0,
      platformAttention: 0,
    })
    expect(badge).toBeNull()
  })

  it('a tracker somebody paused is a choice, not a warning', () => {
    const badge = integrationsNavBadge({ platformDown: 0, platformConnected: 2, platformTotal: 3, routingPaused: 1, platformAttention: 0 })
    expect(badge?.mode).toBe('inventory')
  })
})

describe('qaCoverageNavBadge', () => {
  it('prioritizes failing stories over inventory', () => {
    const badge = qaCoverageNavBadge({
      totalStories: 12,
      failingStories: 3,
      pendingRuns: 0,
      topPriority: 'failing',
    })
    expect(badge?.mode).toBe('attention')
    expect(badge?.count).toBe(3)
  })
})

describe('onboardingNavBadge', () => {
  it('shows remaining setup steps', () => {
    const badge = onboardingNavBadge({
      setupDone: false,
      requiredComplete: 2,
      requiredTotal: 4,
      sdkHostMismatch: false,
    })
    expect(badge?.count).toBe(2)
    // Same words as Home and the first-run screens, so the counts read as one checklist.
    expect(badge?.label).toBe('Set up · 2 of 4 done')
  })
})

describe('rewardsNavBadge', () => {
  it('shows contributor inventory when healthy', () => {
    const badge = rewardsNavBadge({
      openDisputesCount: 0,
      webhooksFailing: 0,
      activeContributors30d: 8,
      topPriority: 'healthy',
    })
    expect(badge?.mode).toBe('inventory')
    expect(badge?.count).toBe(8)
  })
})

describe('billingNavBadge', () => {
  it('surfaces past-due as attention only', () => {
    const badge = billingNavBadge({
      pastDueProjects: 1,
      overQuota: false,
      approachingQuota: false,
      unpaidProjects: 0,
    })
    expect(badge?.mode).toBe('attention')
  })
})

describe('checkSectionAttention', () => {
  it('aggregates QA and drift attention', () => {
    const result = checkSectionAttention({
      ...EMPTY_NAV_STAT_SLICES,
      qaCoverage: {
        totalStories: 5,
        failingStories: 2,
        pendingRuns: 0,
        topPriority: 'failing',
      },
      drift: {
        openFindings: 1,
        criticalOpen: 0,
        topPriority: 'warn_findings',
      },
    })
    expect(result?.count).toBe(3)
  })
})

describe('lessonsNavBadge', () => {
  it('shows ready-to-promote as attention', () => {
    expect(
      lessonsNavBadge({
        activeLessons: 4,
        readyToPromote: 2,
        criticalLessons: 0,
        topPriority: 'candidates_ready',
      })?.count,
    ).toBe(2)
  })
})

describe('iterateNavBadge', () => {
  it('shows in-flight runs with ok tone', () => {
    const badge = iterateNavBadge({
      total: 5,
      failed: 0,
      queued: 1,
      running: 1,
      topPriority: 'active_runs',
    })
    expect(badge?.mode).toBe('attention')
    expect(badge?.count).toBe(2)
    expect(badge?.tone).toBe('ok')
  })
})

describe('anomaliesNavBadge', () => {
  it('prioritizes release regressions', () => {
    const badge = anomaliesNavBadge({
      openAnomalies: 4,
      releaseRegressionOpen: 1,
      topPriority: 'open_critical',
    })
    expect(badge?.count).toBe(1)
    expect(badge?.tone).toBe('danger')
  })
})

describe('contentQualityNavBadge', () => {
  it('prioritizes failed regen over open inventory', () => {
    const badge = contentQualityNavBadge({
      openCount: 5,
      inReviewCount: 1,
      regeneratingCount: 0,
      userFlagOpenCount: 0,
      failedRegenCount: 2,
      needsAttentionCount: 6,
      topPriority: 'regen_failed',
    })
    expect(badge?.mode).toBe('attention')
    expect(badge?.count).toBe(2)
    expect(badge?.tone).toBe('danger')
  })
})

describe('codeHealthNavBadge', () => {
  it('surfaces errors before warnings', () => {
    const badge = codeHealthNavBadge({
      errorCount: 3,
      warnCount: 2,
      godFileCount: 5,
      hasRun: true,
      topPriority: 'errors',
    })
    expect(badge?.count).toBe(3)
    expect(badge?.tone).toBe('danger')
  })
})

describe('checkSectionAttention, content checks', () => {
  it('rolls up content QA attention under 4 · Verify, where Wrong or weak texts lives', () => {
    const result = checkSectionAttention({
      ...EMPTY_NAV_STAT_SLICES,
      contentQuality: {
        openCount: 4,
        inReviewCount: 0,
        regeneratingCount: 0,
        userFlagOpenCount: 0,
        failedRegenCount: 0,
        needsAttentionCount: 4,
        topPriority: 'open_issues',
      },
    })
    expect(result?.count).toBe(4)
    expect(result?.tone).toBe('warn')
  })
})

describe('fullstackAuditNavBadge', () => {
  it('surfaces failed gates as danger', () => {
    const badge = fullstackAuditNavBadge({
      errorCount: 0,
      warnCount: 1,
      failedGateCount: 2,
      topPriority: 'failures',
    })
    expect(badge?.tone).toBe('danger')
    expect(badge?.count).toBe(2)
  })

  it('flags a failed read instead of showing no badge', () => {
    const badge = fullstackAuditNavBadge({ errorCount: 0, warnCount: 0, failedGateCount: 0, topPriority: 'unknown' })
    expect(badge).toMatchObject({ tone: 'warn', label: expect.stringMatching(/could not read/) })
  })
})

describe('dashboardNavBadge', () => {
  it('does not repeat the counts Fixes and Integrations already show', () => {
    expect(dashboardNavBadge({ openBacklog: 0, fixesFailed: 48, fixesInProgress: 0, integrationIssues: 3, topPriority: 'integrations' })).toBeNull()
    // Fixes in progress are the Fixes item's badge; Home showed the same number (console sweep #30).
    expect(dashboardNavBadge({ openBacklog: 0, fixesFailed: 0, fixesInProgress: 48, integrationIssues: 0, topPriority: 'fixes' as never })).toBeNull()
  })

  it('shows the open backlog when that is the top priority', () => {
    const badge = dashboardNavBadge({ openBacklog: 7, fixesFailed: 48, fixesInProgress: 0, integrationIssues: 0, topPriority: 'backlog' })
    expect(badge?.count).toBe(7)
  })
})

describe('mcpNavBadge', () => {
  it('flags endpoint mismatch as danger', () => {
    const badge = mcpNavBadge({
      mcpReadKeyCount: 1,
      neverConnectedCount: 0,
      endpointMismatch: true,
      reportOnlyKeyCount: 0,
      topPriority: 'endpoint_mismatch',
    })
    expect(badge?.tone).toBe('danger')
  })
})

describe('costsNavBadge', () => {
  it('shows spend spike as attention', () => {
    const badge = costsNavBadge({
      spendSpike24h: true,
      failedCalls24h: 0,
      calls24h: 12,
      spend24hUsd: 1.5,
    })
    expect(badge?.mode).toBe('attention')
    expect(badge?.tone).toBe('warn')
  })
})

describe('settingsNavBadge', () => {
  const slice = (over: Partial<NavStatSlices['settings']> = {}) => ({
    byokKeysFailing: 0,
    byokKeysUntested: 0,
    byokKeysConfigured: 5,
    slackConfigured: true,
    githubRepoConfigured: true,
    ...over,
  })

  // The page banner says "everything that is set up is working"; a sidebar
  // number next to it was read as five problems to fix.
  it('shows nothing when every saved key is healthy', () => {
    expect(settingsNavBadge(slice())).toBeNull()
  })

  it('counts what the Settings banner counts when the server sends it (3 keys, not 1 failing)', () => {
    const badge = settingsNavBadge(slice({ byokKeysFailing: 1, byokKeysNeedingAction: 3 }))
    expect(badge?.count).toBe(3)
    expect(settingsNavBadge(slice({ byokKeysFailing: 0, byokKeysNeedingAction: 0 }))).toBeNull()
  })

  // 2026-11-24: "2 AI keys need you" in amber beside a page that said
  // "2 keys to tidy up — Nothing is broken".
  it('draws tidy-up only (replaced keys, second copies) as a grey count, not an alert', () => {
    expect(settingsNavBadge(slice({ byokKeysNeedingAction: 2 }))).toMatchObject({
      mode: 'inventory',
      count: 2,
      label: '2 old AI keys to tidy up; nothing is broken',
    })
  })

  it('asks for attention when a key expires soon, like the Settings banner', () => {
    const badge = settingsNavBadge(slice({ byokKeysExpiring: 1 }))
    expect(badge?.mode).toBe('attention')
    expect(badge?.tone).toBe('warn')
    expect(badge?.count).toBe(1)
    expect(badge?.label).toBe('1 BYOK key expiring soon')
  })

  it('still badges keys that need attention', () => {
    // Amber like the Settings page's own row (round-3 review, 2026-11-19).
    expect(settingsNavBadge(slice({ byokKeysFailing: 2 }))).toMatchObject({
      mode: 'attention',
      tone: 'warn',
      count: 2,
    })
    expect(settingsNavBadge(slice({ byokKeysUntested: 1 }))).toMatchObject({
      mode: 'attention',
      tone: 'warn',
      count: 1,
    })
  })
})

describe('doSectionAttention', () => {
  it('aggregates repo CI failures', () => {
    const result = doSectionAttention({
      ...EMPTY_NAV_STAT_SLICES,
      repo: { prOpen: 0, ciFailed: 2, topPriority: 'ci_failing' },
    })
    expect(result?.count).toBe(2)
    expect(result?.tone).toBe('danger')
  })
})

describe('usersNavBadge', () => {
  it('shows 7d signups as inventory for operators', () => {
    const badge = usersNavBadge({ signups7d: 5, churn30d: 0 })
    expect(badge?.mode).toBe('inventory')
    expect(badge?.count).toBe(5)
  })
})

// ADR 0027: a section badge counts the pages that sit in that section, so a
// moved page takes its count with it and nothing is counted twice.
describe('section rollups follow the cycle', () => {
  const mcp = {
    mcpReadKeyCount: 1,
    neverConnectedCount: 0,
    endpointMismatch: true,
    reportOnlyKeyCount: 0,
    topPriority: 'endpoint_mismatch',
  }

  it('counts editor agents (MCP) under 1 · Connect, not 5 · Ship & watch', () => {
    const slices = { ...EMPTY_NAV_STAT_SLICES, mcp }
    expect(startSectionAttention(slices)).toMatchObject({ tone: 'danger', label: expect.stringMatching(/MCP/) })
    expect(actSectionAttention(slices)).toBeNull()
  })

  it('counts Home under 2 · Bugs and no longer under 1 · Connect', () => {
    const slices = {
      ...EMPTY_NAV_STAT_SLICES,
      dashboard: { openBacklog: 3, fixesFailed: 0, fixesInProgress: 0, integrationIssues: 0, topPriority: 'backlog' as const },
    }
    expect(planSectionAttention(slices)?.count).toBe(3)
    expect(startSectionAttention(slices)).toBeNull()
  })
})

describe('workersNavBadge (ADR 0048 amendment 2026-10-28)', () => {
  it('is red with a danger flag, amber otherwise, and names the worst one', () => {
    expect(workersNavBadge(null)).toBeNull()
    expect(workersNavBadge({ flags: 0, danger: 0, top: null })).toBeNull()
    expect(workersNavBadge({ flags: 3, danger: 1, top: 'glot: a run has held an agent space for 4 h' })).toEqual({
      mode: 'attention',
      count: 3,
      tone: 'danger',
      label: '3 local worker problems: glot: a run has held an agent space for 4 h',
    })
    expect(workersNavBadge({ flags: 1, danger: 0, top: null })).toMatchObject({ tone: 'warn', label: '1 local worker problem' })
  })
})

// Walk r9 #36: the open app's stored status ('failing', from a check 206 days old) lit the badge
// even when the server counted that old check as unchecked. The badge reads the counts only.
describe('storageNavBadge', () => {
  const slice = (over: Partial<NonNullable<NavStatSlices['storage']>>): NavStatSlices['storage'] => ({ failingCount: 0, degradedCount: 0, neverProbedCount: 0, activeProjectHealthStatus: 'unknown', ...over })
  it('shows nothing for an old failure the counts left out', () => {
    expect(storageNavBadge(slice({ activeProjectHealthStatus: 'failing' }))).toBeNull()
    expect(storageNavBadge(slice({ activeProjectHealthStatus: 'degraded' }))).toBeNull()
  })
  it('counts current failures and trouble', () => {
    expect(storageNavBadge(slice({ failingCount: 2, activeProjectHealthStatus: 'failing' }))).toMatchObject({ count: 2, tone: 'danger' })
    expect(storageNavBadge(slice({ degradedCount: 1 }))).toMatchObject({ count: 1, tone: 'warn' })
  })
})
