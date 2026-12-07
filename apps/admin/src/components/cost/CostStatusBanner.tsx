/**
 * FILE: apps/admin/src/components/cost/CostStatusBanner.tsx
 * PURPOSE: LLM spend health — telemetry gaps, spikes, BYOK, failed calls.
 */

import { Btn, RelativeTime } from '../ui'
import { usePageCopy } from '../../lib/copy'
import { OperationChip } from '../OperationChip'
import { StatusBannerShell } from '../StatusBannerShell'
import type { CostStats, CostTabId } from './types'
import { formatSpendUsd as fmtUsd, usesPlatformKeysOnly } from '../../lib/costView'

interface Props {
  stats: CostStats
  onTab?: (tab: CostTabId) => void
  /** Opens the raw log filtered to the failed calls the banner counts. */
  onViewFailures?: () => void
}

export function CostStatusBanner({ stats, onTab, onViewFailures }: Props) {
  const copy = usePageCopy('/cost')
  const actions = copy?.actionLabels ?? {}

  if (!stats.projectId) {
    return (
      <StatusBannerShell
        tone="warn"
        title={'Pick a project first'}
        subtitle={
          'AI spend is tracked per app — choose one in the header.'
        }
      />
    )
  }

  if (stats.totalCalls === 0) {
    return (
      <StatusBannerShell
        tone="info"
        title={'No AI calls logged yet'}
        subtitle={
          'Send a test bug or run classify — each step logs tokens and cost here.'
        }
        action={
          <Btn kind="open" to="/health" size="sm" variant="ghost">{actions.health ?? 'Run Health test'}</Btn>
        }
      />
    )
  }

  if (stats.spendSpike24h) {
    return (
      <StatusBannerShell
        tone="warn"
        title={
          `Spend jumped to ${fmtUsd(stats.spend24hUsd)} in 24h`
        }
        subtitle={
          <>
            {stats.calls24h} calls in 24h
            {stats.topOperation ? (
              <> · top driver: <OperationChip operation={stats.topOperation} maxWidthClass="max-w-32" /></>
            ) : null}
            {' — check the raw log.'}
          </>
        }
        action={
          onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => onTab('log')}>
              {actions.log ?? 'Inspect log'}
            </Btn>
          ) : null
        }
      />
    )
  }

  if (stats.failedCalls24h > 0) {
    return (
      <StatusBannerShell
        tone="danger"
        title={
          `${stats.failedCalls24h} AI call${stats.failedCalls24h === 1 ? '' : 's'} failed in 24h`
        }
        subtitle={
          'Failed calls may still cost tokens — open the raw log to investigate.'
        }
        action={
          onViewFailures || onTab ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => (onViewFailures ? onViewFailures() : onTab?.('log'))}>
              {actions.failures ?? 'View failures'}
            </Btn>
          ) : null
        }
      />
    )
  }

  // Calls that ran on your own key mean a key is set; the legacy
  // byokAnthropicConfigured flag only sees an Anthropic key (review 2026-11-18).
  if (usesPlatformKeysOnly(stats)) {
    return (
      <StatusBannerShell
        tone="warn"
        title={
          'Using Mushi Mushi platform keys'
        }
        subtitle={`${fmtUsd(stats.spend24hUsd)} in 24h on platform keys — add your own AI key in Settings to control billing.`}
        action={
          <Btn kind="open" to="/settings?tab=byok" size="sm" variant="ghost">{actions.byok ?? 'Add BYOK'}</Btn>
        }
      />
    )
  }

  if (stats.ledgerCount > 0 && stats.invocationCount === 0) {
    return (
      <StatusBannerShell
        tone="info"
        title={'Legacy cost rows only'}
        subtitle="New telemetry writes to llm_invocations. Legacy rows are merged into totals until fully migrated."
      />
    )
  }

  return (
    <StatusBannerShell
      tone="ok"
      // A state, not a sentence: the green mark says "on", the words say what (2026-11-19).
      title={'Tracking'}
      // The spend, call and key counts are the tiles right below: the banner
      // only adds what they don't say (review 2026-11-18).
      subtitle={
        stats.lastCallAt ? (
          <>Last call&nbsp;<RelativeTime value={stats.lastCallAt} /></>
        ) : null
      }
      // No "View breakdown" button: the Breakdown tab sits right below (2026-11-19).
    />
  )
}
