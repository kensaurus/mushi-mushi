/**
 * FILE: apps/admin/src/components/tester/TesterVisuals.tsx
 * PURPOSE: How Bounties works and what points are worth, in a few lines each. The join page and the
 *          guide show the same two panels.
 */

import { Section } from '../ui'

const STEPS = [
  { label: 'Browse', hint: 'Pick an app' },
  { label: 'Join', hint: 'One tap' },
  { label: 'Report', hint: 'Real bugs' },
  { label: 'Earn', hint: 'Get points' },
  { label: 'Redeem', hint: 'Not open yet' },
] as const

export function TesterHowItWorks() {
  return (
    <Section title="How it works">
      <ol aria-label="How Bounties works" className="space-y-1.5 text-sm">
        {STEPS.map((step, i) => (
          <li key={step.label} className="flex gap-2">
            <span className="w-5 shrink-0 tabular-nums text-fg-secondary">{i + 1}.</span>
            <span className="w-16 shrink-0 font-medium text-fg">{step.label}</span>
            <span className="min-w-0 text-fg-secondary">{step.hint}</span>
          </li>
        ))}
      </ol>
    </Section>
  )
}

const WORTH = [
  { what: 'Gift cards', worth: '1,000 pts → $10' },
  { what: 'Mushi Mushi credit', worth: '1,000 pts → $13 credit', note: '1.3× bonus' },
  { what: 'Typical bug', worth: '500–2,500 pts per acceptance' },
] as const

export function TesterPointsWorth() {
  return (
    <Section title="What points are worth">
      <dl className="divide-y divide-rule-subtle text-sm">
        {WORTH.map((row) => (
          <div key={row.what} className="py-2 first:pt-0 last:pb-0">
            <dt className="text-fg-secondary">{row.what}</dt>
            <dd className="font-medium tabular-nums text-fg">
              {row.worth}
              {'note' in row ? <span className="font-normal text-fg-secondary"> · {row.note}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}
