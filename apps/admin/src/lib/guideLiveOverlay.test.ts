import { describe, expect, it } from 'vitest'
import {
  anomaliesMethodOverlay,
  codeHealthMetricOverlay,
  complianceConceptOverlay,
  driftSeverityOverlay,
  exploreTabOverlay,
  fixesStageOverlay,
  healthProbeOverlay,
  projectsHealthOverlay,
  promptLabStageOverlay,
  qaProviderOverlay,
} from './guideLiveOverlay'

describe('guideLiveOverlay', () => {
  it('fixes dispatch shows failed count', () => {
    const overlay = fixesStageOverlay('dispatch', {
      failed: 2,
      inProgress: 0,
      prsOpen: 0,
      prsCiPassing: 0,
      prsCiFailed: 0,
      topPriority: 'failed',
      topPriorityLabel: 'Retry failed fixes',
      topPriorityTo: '/fixes',
    })
    expect(overlay.metric).toBe('2 failed')
    expect(overlay.posture).toBe('danger')
  })

  it('healthProbeOverlay flags LLM errors', () => {
    const overlay = healthProbeOverlay('llm', {
      errorRatePct: 8,
      cronErrorCount: 0,
      cronStaleCount: 0,
      cronWarnCount: 0,
      redCount: 0,
      topPriority: 'llm_errors',
    })
    expect(overlay.posture).toBe('danger')
    expect(overlay.metric).toBe('8% errors')
  })

  it('projectsHealthOverlay shows no heartbeat', () => {
    const overlay = projectsHealthOverlay('sdk', {
      projectsWithReports: 1,
      sdkConnectedCount: 0,
      projectCount: 1,
      activeProjectHasReports: true,
      activeProjectSdkConnected: false,
      topPriority: 'no_sdk_heartbeat',
    })
    expect(overlay.posture).toBe('open')
    expect(overlay.metric).toBe('No heartbeat')
  })

  it('projectsHealthOverlay is not ok while one app has no SDK heartbeat', () => {
    const live = { projectsWithReports: 8, projectCount: 8, activeProjectHasReports: true, activeProjectSdkConnected: true, topPriority: 'sdk_missing' }
    expect(projectsHealthOverlay('sdk', { ...live, sdkConnectedCount: 7 })).toEqual({ posture: 'warn', metric: '7/8 live' })
    expect(projectsHealthOverlay('sdk', { ...live, sdkConnectedCount: 8 }).posture).toBe('ok')
  })

  it('driftSeverityOverlay counts critical findings', () => {
    const overlay = driftSeverityOverlay('critical', {
      criticalOpen: 2,
      warnOpen: 0,
      infoOpen: 1,
      topPriority: 'critical_findings',
    })
    expect(overlay.posture).toBe('danger')
    expect(overlay.metric).toBe('2 open')
  })

  it('codeHealthMetricOverlay flags god-file errors', () => {
    const overlay = codeHealthMetricOverlay('god_file', {
      errorCount: 1,
      warnCount: 2,
      hasRun: true,
      topPriority: 'errors',
    })
    expect(overlay.posture).toBe('danger')
    expect(overlay.metric).toBe('1 error')
  })

  it('codeHealthMetricOverlay pluralizes warning count', () => {
    const overlay = codeHealthMetricOverlay('god_file', {
      errorCount: 0,
      warnCount: 1,
      hasRun: true,
      topPriority: 'warnings',
    })
    expect(overlay.posture).toBe('warn')
    expect(overlay.metric).toBe('1 warning')
  })

  it('anomaliesMethodOverlay shows open anomalies', () => {
    const overlay = anomaliesMethodOverlay('zscore', {
      openAnomalies: 4,
      metricPointCount: 100,
      topPriority: 'open_anomalies',
    })
    expect(overlay.posture).toBe('warn')
    expect(overlay.metric).toBe('4 open')
  })

  it('anomaliesMethodOverlay pluralizes single metric point', () => {
    const overlay = anomaliesMethodOverlay('ingest', {
      openAnomalies: 0,
      metricPointCount: 1,
      topPriority: 'no_data',
    })
    expect(overlay.posture).toBe('ok')
    expect(overlay.metric).toBe('1 point')
  })

  it('exploreTabOverlay shows indexing state', () => {
    const overlay = exploreTabOverlay('index', {
      indexedFiles: 0,
      symbolCount: 0,
      topPriority: 'indexing',
      codebaseIndexEnabled: true,
    })
    expect(overlay.posture).toBe('info')
    expect(overlay.metric).toBe('Indexing…')
  })

  it('exploreTabOverlay: Ask is not offered while the index is off', () => {
    const off = { indexedFiles: 2, symbolCount: 9, topPriority: 'partial', codebaseIndexEnabled: true, codeIndexUse: 'off' as const }
    const tabs = (stats: Parameters<typeof exploreTabOverlay>[1]) => ['index', 'ask', 'tour', 'search'].map((tab) => exploreTabOverlay(tab, stats).metric)
    expect(tabs(off)).toEqual(['Disabled', 'Index is off', 'Index is off', '9 symbols'])
    // An older server says only what the setting is.
    expect(tabs({ ...off, codebaseIndexEnabled: false, codeIndexUse: undefined })).toEqual(['Disabled', 'Index is off', 'Index is off', '9 symbols'])
    // Files sent with mushi index are read, and a repo added by hand is too.
    for (const codeIndexUse of ['upload', 'repo'] as const) {
      expect(tabs({ ...off, codebaseIndexEnabled: false, codeIndexUse })).toEqual(['2 files', '9 symbols', 'Ready', '9 symbols'])
    }
    expect(tabs({ ...off, codeIndexUse: 'unknown' })).toEqual(['Not checked', '9 symbols', 'Ready', '9 symbols'])
  })

  it('qaProviderOverlay highlights failing stories on firecrawl', () => {
    const overlay = qaProviderOverlay('firecrawl_actions', {
      failingStories: 2,
      totalStories: 5,
      topPriority: 'failing',
    })
    expect(overlay.posture).toBe('warn')
    expect(overlay.metric).toBe('2 failing')
  })

  it('complianceConceptOverlay flags failing controls', () => {
    const overlay = complianceConceptOverlay('soc2', {
      controlsFail: 2,
      overdueDsars: 0,
      topPriority: 'failing_controls',
    })
    expect(overlay.posture).toBe('danger')
    expect(overlay.metric).toBe('2 failing')
  })

  it('promptLabStageOverlay shows dataset size', () => {
    const overlay = promptLabStageOverlay('judge', {
      datasetTotal: 42,
      candidatePrompts: 0,
      abTestingCount: 0,
      promoteReadyCount: 0,
      topPriority: 'healthy',
    })
    expect(overlay.posture).toBe('ok')
    expect(overlay.metric).toBe('42 examples')
  })
})
