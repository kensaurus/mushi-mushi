/**
 * FILE: DriftSnapshotStrip.tsx
 * PURPOSE: Schema changes status: did your API or database contract change
 *          since the last scan (PageStatus, P1). Before the first scan it is
 *          the page's one first step (PageFirstStep, P3).
 */

import { Btn, formatRelative, PageStatus, type PageFirstStepProps } from '../ui'
import type { DriftStats } from './DriftStatsTypes'
import { pluralizeWithCount } from '../../lib/format'
import { driftLinks } from '../../lib/statCardLinks'
import { SCHEMA_DRIFT_FINDINGS } from '../../lib/gateLabels'

/** The Full-stack audit's daily schema read (schema_drift), when it has run. */
interface DailySchemaRead {
  ranAt: string | null
  open: number
}

/**
 * The first step before this page's own scan. When Full-stack audit's daily
 * schema read has a result, that result leads, with its source named: the
 * page said "No baseline scan yet" while the audit listed changed tables
 * (console audit 2026-11-21).
 * @internal Exported for tests.
 */
export function driftFirstStep(dailyRead: DailySchemaRead | null | undefined, onFirstScan?: () => void): PageFirstStepProps {
  const firstScan: PageFirstStepProps['action'] = onFirstScan ? { label: 'Run first scan', onClick: onFirstScan } : { label: 'Run first scan', to: '/health?view=schema&tab=scanner' }
  if (!dailyRead) {
    return {
      title: 'No baseline scan yet',
      sentence: 'Run one scan of your API and database; later scans tell you what changed since.',
      action: firstScan,
    }
  }
  const when = dailyRead.ranAt ? ` (last read ${formatRelative(dailyRead.ranAt)})` : ''
  return {
    title:
      dailyRead.open > 0
        ? `${pluralizeWithCount(dailyRead.open, 'schema change')} from the daily schema read`
        : 'No open schema changes in the daily schema read',
    sentence: `Front to back check reads your Supabase schema every day${when}. This page also scans your API and database contract; that scan has not run yet.`,
    action: { label: dailyRead.open > 0 ? 'Open the schema findings' : 'Open the daily read', to: SCHEMA_DRIFT_FINDINGS },
    learnMore: { label: 'Or run this page\'s first scan', to: '/health?view=schema&tab=scanner' },
  }
}

interface Props {
  stats: DriftStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  statLabels?: Record<string, string>
  /** Opens the scanner: the first step on a project never scanned. Absent for who may not run a scan. */
  onFirstScan?: () => void
  /** Opens the list of changes: the one action while any wait. */
  onReview?: () => void
  /** Full-stack audit's daily schema read, shown before this page's own first scan. */
  dailyRead?: DailySchemaRead | null
  /** The overview tab: nothing stands under the strip, so a first scan's step takes the middle of the page. */
  alone?: boolean
}

function driftSentence(stats: DriftStats): string {
  if (stats.snapshotCount === 0) return 'Not scanned yet.'
  if (stats.openFindings === 0) return `No changes waiting for you; ${pluralizeWithCount(stats.snapshotCount, 'scan')} so far.`
  const critical = stats.criticalOpen > 0 ? `, ${stats.criticalOpen} serious` : ''
  return `${pluralizeWithCount(stats.openFindings, 'change')} to your API or database since the baseline${critical}.`
}

export function DriftSnapshotStrip({ stats, statsFetchedAt, statsValidating, statLabels, onFirstScan, onReview, dailyRead, alone = false }: Props) {
  // Without the scan, the daily read is still a step; with neither, the status line says it.
  const step = onFirstScan ? driftFirstStep(dailyRead, onFirstScan) : dailyRead ? { ...driftFirstStep(dailyRead), learnMore: undefined } : undefined
  const wholePage = alone && !dailyRead && step !== undefined && stats.snapshotCount === 0 && stats.openFindings === 0 && stats.criticalOpen === 0
  const empty = wholePage ? { ...step, placement: 'page' as const } : step
  const status = (
    <PageStatus
      ariaLabel="Database changes status"
      tone={stats.criticalOpen > 0 ? 'danger' : stats.openFindings > 0 ? 'warn' : 'ok'}
      sentence={driftSentence(stats)}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      action={
        onReview && stats.openFindings > 0 ? (
          <Btn kind="open" size="sm" variant="primary" onClick={onReview}>
            Review changes
          </Btn>
        ) : undefined
      }
      metrics={[
        {
          label: statLabels?.openFindings ?? 'Changes to review',
          value: stats.openFindings,
          tone: stats.openFindings > 0 ? 'warn' : 'neutral',
          hint: 'Routes, tables or columns that changed since the baseline scan and are not dismissed.',
          to: driftLinks.openFindings,
        },
        {
          label: statLabels?.critical ?? 'Serious',
          value: stats.criticalOpen,
          tone: stats.criticalOpen > 0 ? 'danger' : 'neutral',
          hint: 'Changes that can break a caller: a removed route, a dropped column, a table that lost its access rules.',
          to: driftLinks.critical,
        },
        {
          label: statLabels?.snapshots ?? 'Scans',
          value: stats.snapshotCount,
          hint: 'Scans of your API and database so far. Each one is compared with the one before.',
          to: driftLinks.snapshots,
        },
      ]}
      empty={empty}
    />
  )
  // The step that takes the whole page stands right under the top line, which draws its own rule.
  return wholePage ? <div data-first-section="">{status}</div> : status
}
