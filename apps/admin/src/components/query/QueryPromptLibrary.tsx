/**
 * FILE: apps/admin/src/components/query/QueryPromptLibrary.tsx
 * PURPOSE: Questions to start with, all of them in view by what they are about: the words put one in the
 *          field to change it, Run asks it as it is. They were behind five tabs, three at a time.
 */

import { Btn, Section } from '../ui'

interface PromptItem {
  prompt: string
  /** Why it is worded so; the tooltip of its words. */
  why: string
}
interface PromptCategory {
  id: string
  label: string
  prompts: PromptItem[]
}

const PROMPT_CATEGORIES: readonly PromptCategory[] = [
  {
    id: 'trends',
    label: 'Trends',
    prompts: [
      {
        prompt: 'How many P0/P1 reports landed this week vs last week?',
        why: 'Anchor the LLM on a concrete comparison so it picks the right time-bucket SQL.',
      },
      {
        prompt: 'How many critical bugs were reported this week?',
        why: 'Single-bucket count over the rolling 7d window — fastest to verify by eyeballing.',
      },
      {
        prompt: 'List components that regressed (fixed → reopened) in the last 30 days',
        why: 'Mention "regressed" so the LLM joins reports.fixed_at with later events.',
      },
    ],
  },
  {
    id: 'components',
    label: 'Components',
    prompts: [
      {
        prompt: 'Which component has the most bugs?',
        why: 'Single-column GROUP BY: easy to validate against your gut feel.',
      },
      {
        prompt: 'Top 5 components by report count this month',
        why: 'Pre-bound limit + window keeps the result set small + the LLM cheap.',
      },
      {
        prompt: 'Show reports that might be regressions',
        why: 'Lets the LLM lean on `is_regression` heuristics in the schema.',
      },
    ],
  },
  {
    id: 'reporters',
    label: 'Reporters',
    prompts: [
      {
        prompt: 'Which reporters have the highest agreement rate with the judge?',
        why: 'Anchor on a known metric (classification_agreed) so the SQL stays read-only.',
      },
      {
        prompt: 'List dismissed reports with low reputation reporters',
        why: 'Pairs status + reputation in one filter — good signal-to-noise sample.',
      },
    ],
  },
  {
    id: 'telemetry',
    label: 'Telemetry',
    prompts: [
      {
        prompt: 'Reports with screenshots but no console logs in the last 7 days',
        why: 'Pair two columns to test telemetry coverage end-to-end.',
      },
      {
        prompt: 'Average classifier latency by model over the last 14 days',
        why: 'Time window keeps the result set small + the LLM cheap.',
      },
    ],
  },
  {
    id: 'quality',
    label: 'Quality',
    prompts: [
      {
        prompt: 'Average judge score by week (last 4 weeks)',
        why: 'Bounded series — render the trend without paginating.',
      },
      {
        prompt: 'Which classifier model has the best agreement with the judge?',
        why: 'Direct head-to-head — cite a single metric so the SQL stays sharp.',
      },
    ],
  },
]

export function QueryPromptLibrary({ busy, onInsert, onRun }: {
  /** A question is being answered: another one waits. */
  busy: boolean
  onInsert: (prompt: string) => void
  onRun: (prompt: string) => void
}) {
  return (
    <Section title="Questions to start with">
      <div className="columns-1 gap-x-8 lg:columns-2">
        {PROMPT_CATEGORIES.map((c) => (
          <div key={c.id} className="mb-4 break-inside-avoid">
            <h3 className="border-b border-rule-subtle pb-1 text-sm font-semibold text-fg-secondary">{c.label}</h3>
            <ul className="divide-y divide-rule-subtle">
              {c.prompts.map((p) => (
                <li key={p.prompt} className="flex items-center gap-2 hover:bg-surface-overlay">
                  <button type="button" onClick={() => onInsert(p.prompt)} title={p.why} className="min-w-0 flex-1 py-2 text-left text-sm text-fg">
                    {p.prompt}
                  </button>
                  <Btn kind="run" size="sm" variant="link" disabled={busy} onClick={() => onRun(p.prompt)} aria-label={`Run prompt: ${p.prompt}`}>
                    Run
                  </Btn>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  )
}
