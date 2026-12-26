/**
 * FILE: apps/admin/src/components/health/AiCallsSection.tsx
 * PURPOSE: Mushi Mushi health → AI calls: how many, how many failed, how fast; what they were for; and which
 *          models answered.
 */

import type { ComponentProps } from 'react'
import { HeroPulseHealth } from '../illustrations/HeroIllustrations'
import { InlineProof } from '../report-detail/ReportSurface'
import { EmptyState, Section } from '../ui'
import { AiCallFigures, aiCallsTitle } from './AiCallFigures'
import { FunctionCallsTable, ModelCallsTable } from './AiCallTables'
import type { HealthStats } from './HealthStatsTypes'
import type { LlmHealth } from './llmHealth'

interface AiCallsSectionProps {
  stats: HealthStats
  llm: LlmHealth
  window: string
  fnFilter: string
  onFilter: (fn: string) => void
  freshness: ComponentProps<typeof Section>['freshness']
}

export function AiCallsSection({ stats, llm, window, fnFilter, onFilter, freshness }: AiCallsSectionProps) {
  const byFunction = llm.byFunction ?? {}
  const byModel = llm.byModel ?? {}
  return (
    <>
      <Section title={aiCallsTitle(stats.totalCalls, window)} freshness={freshness}>
        <AiCallFigures stats={stats} llm={llm} />
        {llm.breakdownCalls != null && llm.breakdownCalls < llm.totalCalls && (
          <InlineProof className="mb-2">
            Covers the newest {llm.breakdownCalls.toLocaleString()} of {llm.totalCalls.toLocaleString()} calls in
            this window. The number in the heading counts every call.
          </InlineProof>
        )}
        {Object.keys(byFunction).length === 0 ? (
          <EmptyState
            icon={<HeroPulseHealth />}
            title={`No AI calls in the last ${window}`}
            description="Once your project starts classifying, fixing, or judging reports, every model call will land here with latency, cost, and a Langfuse trace deep-link."
            hints={[
              'Send a demo bug from the Dashboard to light up Classify and Fix in real time.',
              'Switch the time window above to look back further if your traffic is bursty.',
            ]}
          />
        ) : (
          <FunctionCallsTable
            byFunction={byFunction}
            filtered={fnFilter}
            onFilter={onFilter}
          />
        )}
      </Section>

      <Section title="Which models answered">
        {Object.keys(byModel).length === 0 ? (
          <EmptyState
            icon={<HeroPulseHealth accent="text-info" />}
            title={`No AI calls in the last ${window}`}
            description="When models start serving traffic, you'll see Haiku, Sonnet, and the judge each broken out with their own latency and cost."
          />
        ) : (
          <ModelCallsTable byModel={byModel} />
        )}
      </Section>
    </>
  )
}
