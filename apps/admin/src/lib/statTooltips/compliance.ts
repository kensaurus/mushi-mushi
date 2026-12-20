/**
 * FILE: apps/admin/src/lib/statTooltips/compliance.ts
 * PURPOSE: Human-readable StatCard tooltips for the Compliance snapshot strip.
 */

import type { MetricTooltipData } from '../../components/ui'
import type { ComplianceStats } from '../../components/compliance/types'
import { metricTip } from '../metricTooltipBuilder'
import { dataLocation } from '../dataLocation'

export function controlsTooltip(stats: ComplianceStats): MetricTooltipData {
  const takeaway =
    stats.controlsFail > 0
      ? `${stats.controlsFail} control${stats.controlsFail === 1 ? '' : 's'} failing · ${stats.controlsWarn} warning${stats.controlsWarn === 1 ? '' : 's'}. Open Evidence tab for SOC2 checklist detail.`
      : stats.controlsWarn > 0
        ? `${stats.controlsPass}/${stats.controlsTotal} controls pass with ${stats.controlsWarn} warning${stats.controlsWarn === 1 ? '' : 's'}.`
        : stats.controlsTotal > 0
          ? `All ${stats.controlsPass} evaluated controls pass — maintain evidence freshness.`
          : stats.soc2Entitlement
            ? 'No controls evaluated yet — generate evidence pack on Evidence tab.'
            : 'SOC 2 evidence collection (not a certification) needs the Enterprise plan.'

  return metricTip(
    'SOC2 control evaluation pass count vs total, with fail and warn breakdown.',
    'controlsPass / controlsTotal from compliance_controls evaluation. controlsFail and controlsWarn count non-pass statuses.',
    takeaway,
    stats.controlsFail > 0
      ? { tone: 'warn', text: `${stats.controlsFail} failing control${stats.controlsFail === 1 ? '' : 's'} — remediate before audit.` }
      : stats.controlsWarn > 0
        ? { tone: 'info', text: `${stats.controlsWarn} warning${stats.controlsWarn === 1 ? '' : 's'} — review Evidence tab.` }
        : undefined,
  )
}

export function controlsDetail(stats: ComplianceStats): string {
  return `${stats.controlsFail} fail · ${stats.controlsWarn} warn`
}

export function openDsarsTooltip(stats: ComplianceStats): MetricTooltipData {
  const takeaway =
    stats.overdueDsars > 0
      ? `${stats.overdueDsars} overdue DSAR${stats.overdueDsars === 1 ? '' : 's'} · ${stats.atRiskDsars} at risk · ${stats.openDsars} open total.`
      : stats.openDsars > 0
        ? `${stats.openDsars} open data-subject request${stats.openDsars === 1 ? '' : 's'}${stats.atRiskDsars > 0 ? ` (${stats.atRiskDsars} approaching deadline).` : '.'}`
        : 'No open DSARs — privacy queue is clear.'

  return metricTip(
    'Open data-subject access requests (DSARs) and overdue/at-risk counts.',
    'openDsars = dsar_requests with status open. overdueDsars past SLA; atRiskDsars within warning window before SLA.',
    takeaway,
    stats.overdueDsars > 0
      ? { tone: 'warn', text: `${stats.overdueDsars} overdue DSAR${stats.overdueDsars === 1 ? '' : 's'} — legal SLA breach risk.` }
      : stats.atRiskDsars > 0
        ? { tone: 'info', text: `${stats.atRiskDsars} DSAR${stats.atRiskDsars === 1 ? '' : 's'} at risk of missing deadline.` }
        : undefined,
  )
}

export function openDsarsDetail(stats: ComplianceStats): string {
  return `${stats.overdueDsars} overdue · ${stats.atRiskDsars} at risk`
}

export function legalHoldsTooltip(stats: ComplianceStats): MetricTooltipData {
  const takeaway =
    stats.legalHoldCount > 0
      ? `${stats.legalHoldCount} active legal hold${stats.legalHoldCount === 1 ? '' : 's'} · ${stats.policiesCount} retention polic${stats.policiesCount === 1 ? 'y' : 'ies'} configured.`
      : stats.policiesCount > 0
        ? `No legal holds · ${stats.policiesCount} retention polic${stats.policiesCount === 1 ? 'y' : 'ies'} active.`
        : 'No legal holds or retention policies — configure on Retention tab.'

  return metricTip(
    'Active legal holds blocking data deletion, and count of retention policies.',
    'legalHoldCount from legal_holds where active. policiesCount from data_retention_policies for the cluster/project.',
    takeaway,
    stats.legalHoldCount > 0
      ? { tone: 'info', text: `${stats.legalHoldCount} legal hold${stats.legalHoldCount === 1 ? '' : 's'} — deletion blocked for affected users.` }
      : undefined,
  )
}

export function legalHoldsDetail(stats: ComplianceStats): string {
  return `${stats.policiesCount} retention polic${stats.policiesCount === 1 ? 'y' : 'ies'}`
}

// Where the data is stored. The old per-project region pin moved no data, so
// it is not shown as if it did (DPA review G-09).
export function clusterRegionTooltip(_stats: ComplianceStats): MetricTooltipData {
  const where = dataLocation()
  return metricTip(
    'Where this project’s reports, screenshots and logs are stored.',
    'Mushi Mushi Cloud runs one database and one file store. A self-hosted instance uses its own.',
    where.long,
  )
}

export function clusterRegionDetail(_stats: ComplianceStats): string {
  return 'Data storage location'
}
