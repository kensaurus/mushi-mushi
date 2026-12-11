/**
 * FILE: apps/admin/src/lib/costStatTooltips.ts
 * PURPOSE: Human-readable StatCard tooltips for the LLM Cost "At a glance" strip.
 *          Plain words only: no table or column names (walk r8 #33: "Sums cost_usd on every
 *          llm_invocations row", "Legacy llm_cost_usd rows").
 */

import type { MetricTooltipData } from '../components/ui'
import type { CostStats } from '../components/cost/types'
import { formatSpendUsd as fmtUsd } from './costView'

export function totalLoggedTooltip(stats: CostStats): MetricTooltipData {
  const takeaway =
    stats.totalCalls === 0
      ? `Your lifetime AI bill is ${fmtUsd(stats.totalSpendUsd)} across ${stats.invocationCount.toLocaleString()} invocation${stats.invocationCount === 1 ? '' : 's'}. Zero usually means no classify, fix, judge, or inventory agents have logged a call yet.`
      : `Your lifetime AI bill is ${fmtUsd(stats.totalSpendUsd)} across ${stats.invocationCount.toLocaleString()} invocation${stats.invocationCount === 1 ? '' : 's'}. Open Breakdown to see which operation or model drove most of this spend.`

  return {
    sections: [
      {
        label: 'Shows',
        kind: 'shows',
        body: 'All-time estimated LLM spend for the active project, in USD.',
      },
      {
        label: 'Counted from',
        kind: 'counted',
        body: 'Adds up the cost Mushi Mushi records for every AI call it makes for this app. When a call has no cost recorded, it is estimated from the words sent and received and the model\'s price. Older cost records, from before each call was logged, are in the same total.',
      },
      {
        label: 'Takeaway',
        kind: 'takeaway',
        body: takeaway,
      },
    ],
    ...(stats.ledgerCount > 0
      ? {
          callout: {
            tone: 'info' as const,
            text: `${stats.ledgerCount.toLocaleString()} older cost record${stats.ledgerCount === 1 ? '' : 's'}, from before each call was logged, ${stats.ledgerCount === 1 ? 'is' : 'are'} included so past spend is not lost.`,
          },
        }
      : {}),
  }
}

export function totalLoggedDetail(stats: CostStats): string {
  const legacy = stats.ledgerCount > 0 ? ` + ${stats.ledgerCount.toLocaleString()} older record${stats.ledgerCount === 1 ? '' : 's'}` : ''
  return `${stats.invocationCount.toLocaleString()} AI call${stats.invocationCount === 1 ? '' : 's'}${legacy}`
}

export function spend24hTooltip(stats: CostStats): MetricTooltipData {
  const takeaway =
    stats.calls24h === 0
      ? 'Your near-term burn rate is zero — normal on a quiet project. Agents only log cost when they actually call a model.'
      : `Your near-term burn rate: ${stats.calls24h.toLocaleString()} call${stats.calls24h === 1 ? '' : 's'} averaged ${fmtUsd(stats.avgCostPerCall24h)} each. Compare to This month and the daily chart to tell a one-off spike from steady usage.`

  return {
    sections: [
      {
        label: 'Shows',
        body: 'Estimated LLM spend in the rolling last 24 hours (UTC), plus how many calls ran in that window.',
      },
      {
        label: 'Counted from',
        body: 'Every AI call made in the last 24 hours adds its recorded cost (or its estimate). Older cost records in the same window are included.',
      },
      {
        label: 'Takeaway',
        body: takeaway,
      },
    ],
    ...(stats.spendSpike24h
      ? {
          callout: {
            tone: 'warn' as const,
            text: `Spend spike: last 24h (${fmtUsd(stats.spend24hUsd)}) is at least 3× the prior 24h (${fmtUsd(stats.prior24hSpendUsd)}) and above $0.05. Check Raw log for a runaway cron or retry loop.`,
          },
        }
      : {}),
  }
}

export function spendMonthTooltip(stats: CostStats): MetricTooltipData {
  return {
    sections: [
      {
        label: 'Shows',
        body: 'LLM spend since the first day of the current UTC calendar month.',
      },
      {
        label: 'Counted from',
        body: 'Sums invocation and legacy ledger costs where the timestamp is on or after month start (UTC midnight on the 1st). The 7d and 30d figures under the card use rolling windows, not calendar boundaries.',
      },
      {
        label: 'Takeaway',
        body: `Month-to-date: ${fmtUsd(stats.spendMonthUsd)}. Rolling 7d is ${fmtUsd(stats.spend7dUsd)}; rolling 30d is ${fmtUsd(stats.spend30dUsd)}. Pair with Billing → LLM COGS for plan-level usage, or Breakdown to find the agent step driving the month.`,
      },
    ],
  }
}

export function topDriverTooltip(stats: CostStats): MetricTooltipData {
  if (!stats.topOperation) {
    return {
      sections: [
        {
          label: 'Shows',
          body: 'The edge-function step that consumed the most LLM spend in the last 30 days.',
        },
        {
          label: 'Counted from',
          body: 'Groups AI calls by the step that made them (for example classify-report:triage, the triage step of classifying a report). The step with the highest total cost wins.',
        },
        {
          label: 'Takeaway',
          body: 'Nothing logged yet. Run classify, fix-worker, judge-batch, or another agent once — this chip will name the priciest step so you know where to tune prompts or add caching.',
        },
      ],
    }
  }

  const fn = stats.topOperation.split(':')[0]
  const modelLine = stats.topModel
    ? `Top model in window: ${stats.topModel} (${fmtUsd(stats.topModelUsd)}).`
    : 'No model breakdown yet for this window.'

  return {
    sections: [
      {
        label: 'Shows',
        body: `The single costliest operation in the last 30 days — ${stats.topOperation} at ${fmtUsd(stats.topOperationUsd)}.`,
      },
      {
        label: 'Counted from',
        body: 'Each AI call records the step that made it. Costs add up per step; the card shows the step\'s name before the colon.',
      },
      {
        label: 'Takeaway',
        body: `If spend feels high, start with ${fn} — your biggest lever. ${modelLine} Open Breakdown for the full ranked list.`,
      },
    ],
  }
}

export function operationsTooltip(stats: CostStats): MetricTooltipData {
  const takeaway =
    stats.operationsCount === 0
      ? 'Zero until the first agent call — each edge function that hits an LLM adds one operation.'
      : `${stats.operationsCount} different step${stats.operationsCount === 1 ? '' : 's'} ran in 30 days.${stats.topOperation ? ` Top spender: ${stats.topOperation}.` : ''} A sudden jump often means a new cron or agent was enabled.`

  return {
    sections: [
      {
        label: 'Shows',
        body: 'How many distinct AI pipeline steps logged spend in the last 30 days.',
      },
      {
        label: 'Counted from',
        body: 'The different steps that made an AI call in the last 30 days, older cost records included (for example fix-worker:draft-pr).',
      },
      {
        label: 'Takeaway',
        body: takeaway,
      },
    ],
  }
}

export function keySourceTooltip(stats: CostStats): MetricTooltipData {
  const platform = stats.platformKeyCalls24h
  const byok = stats.byokCalls24h
  // The calls that ran say whether your own key is in use; the legacy
  // byokAnthropicConfigured flag only sees an Anthropic key (review 2026-11-18).
  const ownKeyInUse = byok > 0

  const takeaway = ownKeyInUse
    ? `Last 24h: ${byok.toLocaleString()} call${byok === 1 ? '' : 's'} on your own key, ${platform.toLocaleString()} on platform keys.`
    : `${platform.toLocaleString()} recent call${platform === 1 ? '' : 's'} used Mushi Mushi platform keys (${fmtUsd(stats.spend24hUsd)} in 24h). Add your key in Settings → LLM keys to control billing.`

  let callout: MetricTooltipData['callout']
  if (platform > 0 && !ownKeyInUse) {
    callout = {
      tone: 'warn',
      text: 'Platform-key spend hits Mushi Mushi metering, not your Anthropic invoice directly.',
    }
  } else if (byok > 0) {
    callout = {
      tone: 'ok',
      text: 'Recent calls are routing through your own key where agents support BYOK.',
    }
  }

  return {
    sections: [
      {
        label: 'Shows',
        body: 'Which API keys billed your LLM calls in the last 24 hours — your own (BYOK) or Mushi Mushi platform keys.',
      },
      {
        label: 'Counted from',
        body: 'Each AI call records which key paid for it. Calls in the last 24 hours on your own key count as yours; all others count as Mushi Mushi\'s keys. Older cost records do not say which key paid and are left out.',
      },
      {
        label: 'Takeaway',
        body: takeaway,
      },
    ],
    ...(callout ? { callout } : {}),
  }
}

