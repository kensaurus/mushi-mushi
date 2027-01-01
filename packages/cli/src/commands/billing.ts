/**
 * FILE: packages/cli/src/commands/billing.ts
 * PURPOSE: `mushi usage` and `mushi billing` command group — diagnoses quota,
 *          spend cap management, and billing page deeplink.
 *
 * COMMANDS:
 *   mushi usage              Show diagnoses used / limit / cap for this billing period
 *   mushi billing            Show full billing summary
 *   mushi billing cap <usd>  Set a monthly spend cap (0 to clear)
 *
 * DEPENDENCIES:
 *   - ./cli-shared.ts  — apiCall, die, requireConfig, fmtDate, pad
 *   - commander        — Command
 */
import type { Command } from 'commander'
import { apiCall, die, requireConfig, type ApiOk } from '../cli-shared.js'
import { MushiCliError } from '../errors.js'
import { printErrLine, printLine } from '../print.js'

/** Plan ids keep their 2025 names; people see Free / Builder / Studio (2026-10-28). */
const PLAN_NAMES: Readonly<Record<string, string>> = {
  free_cloud: 'Free',
  hobby: 'Free',
  starter: 'Builder',
  indie: 'Builder',
  pro: 'Studio',
  enterprise: 'Enterprise',
}

/** @internal Exported for tests only. */
export function planLabel(planId: string | null | undefined): string {
  if (!planId) return '—'
  return PLAN_NAMES[planId] ?? planId
}

/** GET /v1/admin/billing/stats: only the fields these commands print. */
interface BillingStats {
  planId: string
  subscriptionStatus: string | null
  isComplimentary: boolean
  cancelAtPeriodEnd: boolean
  periodEnd: string | null
  /** When the included diagnoses start again. An annual plan resets monthly and renews once a year. */
  quotaResetsAt: string | null
  renewsAt: string | null
  diagnosesUsed: number
  diagnosesLimit: number | null
  diagnosesUsagePct: number | null
  overDiagnosisQuota: boolean
  approachingDiagnosisQuota: boolean
  monthlySpendCapUsd: number | null
  /** USD per diagnosis; null when nothing is billed past the included ones. */
  overageRateDiagnoses: number | null
}

/**
 * The plan of the configured project's team. An account key reaches several teams, so the
 * project is named; without it the server answers for the first one.
 */
async function readStats(): Promise<BillingStats> {
  const config = requireConfig()
  const qs = config.projectId ? `?${new URLSearchParams({ project_id: config.projectId })}` : ''
  const result = await apiCall<Partial<BillingStats>>(`/v1/admin/billing/stats${qs}`, config)
  if (!result.ok) die(result)
  // Without access to the team's plan the server leaves the diagnosis fields out.
  if (typeof result.data.diagnosesUsed !== 'number') {
    throw new MushiCliError(
      'E_API_ERROR',
      `This key can't see the plan of project ${config.projectId ?? '(none configured)'}.`,
      'check the project with `npx mushi-mushi whoami`; members of its team can see the plan',
    )
  }
  return result.data as BillingStats
}

/** Why diagnoses are paused, and what helps. With paid overage only the spend cap stops them. */
function pausedLine(s: BillingStats): string {
  if (s.isComplimentary) {
    return `Diagnoses paused until ${s.quotaResetsAt?.slice(0, 10) ?? 'the next period'}: this plan's limit is reached.`
  }
  const upgrade = 'upgrade at https://mushi.kensaur.us/billing'
  if (s.overageRateDiagnoses != null && s.monthlySpendCapUsd != null) {
    return `Diagnoses paused: the spend cap of $${s.monthlySpendCapUsd}/mo is reached. Raise the spend cap: npx mushi-mushi billing cap <usd>, or ${upgrade}`
  }
  return `Diagnoses paused — ${upgrade}`
}

export function registerBillingCommands(program: Command): void {
  // ─── mushi usage ──────────────────────────────────────────────────────────
  program
    .command('usage')
    .description('Show diagnoses used / limit / cap for the current billing period')
    .option('--json', 'Machine-readable JSON output')
    .addHelpText('after', `
Examples:
  npx mushi-mushi usage
  npx mushi-mushi usage --json`)
    .action(async (opts: { json?: boolean }) => {
      const s = await readStats()
      if (opts.json) {
        console.log(JSON.stringify(s, null, 2))
        return
      }
      const limitStr = s.diagnosesLimit != null ? String(s.diagnosesLimit) : 'unlimited'
      const pctStr = s.diagnosesUsagePct != null ? `${Math.round(s.diagnosesUsagePct)}%` : '—'
      const capStr = s.monthlySpendCapUsd != null ? `$${s.monthlySpendCapUsd}/mo` : 'none'
      const badge = s.overDiagnosisQuota ? ' ⚠ OVER LIMIT' : s.approachingDiagnosisQuota ? ' ⚠ approaching limit' : ''

      printLine(`\nDiagnoses this period: ${s.diagnosesUsed} / ${limitStr} (${pctStr})${badge}`)
      printLine(`Plan: ${planLabel(s.planId)}`)
      printLine(`Spend cap: ${capStr}`)
      const resets = s.quotaResetsAt?.slice(0, 10)
      const renews = s.renewsAt?.slice(0, 10)
      if (resets && renews && resets !== renews) {
        printLine(`Included diagnoses reset: ${resets}`)
        printLine(`Subscription ${s.cancelAtPeriodEnd ? 'ends' : 'renews'}: ${renews}`)
      } else {
        printLine(`Period ends: ${resets ?? s.periodEnd?.slice(0, 10) ?? '?'}`)
      }
      if (s.overDiagnosisQuota) {
        printLine(`\n  ${pausedLine(s)}`)
      } else if (s.approachingDiagnosisQuota) {
        printLine('\n  You\'re at 80%+ of your included diagnoses. Consider upgrading.')
      }
    })

  // ─── mushi billing ────────────────────────────────────────────────────────
  const billing = program
    .command('billing')
    .description('Show billing summary and manage spend cap')

  billing
    .command('status')
    .description('Show full billing summary (plan, usage, cap)')
    .option('--json', 'Machine-readable JSON output')
    .addHelpText('after', `
Examples:
  npx mushi-mushi billing status
  npx mushi-mushi billing status --json`)
    .action(async (opts: { json?: boolean }) => {
      const s = await readStats()
      if (opts.json) {
        console.log(JSON.stringify(s, null, 2))
        return
      }
      const limitStr = s.diagnosesLimit != null ? String(s.diagnosesLimit) : 'unlimited'
      const pctStr = s.diagnosesUsagePct != null ? `${Math.round(s.diagnosesUsagePct)}%` : '—'
      const capStr = s.monthlySpendCapUsd != null ? `$${s.monthlySpendCapUsd}/mo` : 'none'
      const overageStr = s.overageRateDiagnoses != null ? `$${s.overageRateDiagnoses}/diagnosis` : 'N/A'

      printLine(`\nPlan:        ${planLabel(s.planId)}`)
      printLine(`Status:      ${s.subscriptionStatus ?? 'free'}${s.cancelAtPeriodEnd ? ' (cancels at period end)' : ''}`)
      printLine(`Diagnoses:   ${s.diagnosesUsed} / ${limitStr} (${pctStr})`)
      printLine(`Overage:     ${overageStr}`)
      printLine(`Spend cap:   ${capStr}`)
      printLine(`Renews:      ${s.periodEnd ? s.periodEnd.slice(0, 10) : '?'}`)
    })

  billing
    .command('cap [usd]')
    .description('Show or set the monthly cap on extra diagnoses. 0 means no extra cost; "default" goes back to the plan\'s own cap')
    .addHelpText('after', `
Examples:
  npx mushi-mushi billing cap           # show current cap
  npx mushi-mushi billing cap 100       # at most $100 a month on top of the plan price
  npx mushi-mushi billing cap 0         # a fixed bill: diagnoses pause at the included amount
  npx mushi-mushi billing cap default   # back to the plan's own cap`)
    .action(async (usdArg?: string) => {
      if (usdArg === undefined) {
        // Show current cap.
        const cap = (await readStats()).monthlySpendCapUsd
        if (cap == null) {
          printLine('No spend cap set. Pass a dollar amount to set one, e.g.: npx mushi-mushi billing cap 100')
        } else {
          printLine(`Current spend cap: $${cap}/mo`)
        }
        return
      }
      const capUsd = usdArg.trim().toLowerCase() === 'default' ? null : /^\d+(\.\d+)?$/.test(usdArg.trim()) ? Number(usdArg) : NaN
      if (Number.isNaN(capUsd)) {
        printErrLine('Error: the spend cap must be an amount in dollars, such as 100 or 0, or "default" for the plan\'s own cap.')
        process.exit(2)
      }
      const config = requireConfig()
      const result = await apiCall('/v1/admin/billing/spend-cap', config, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project_id: config.projectId, spend_cap_usd: capUsd }),
      })
      if (!result.ok) die(result)
      // This route answers beside `ok`, without `data`.
      const cap = (result as ApiOk<unknown> & { spend_cap_usd?: number | null }).spend_cap_usd
      if (cap === 0) {
        printLine('✓ Spend cap set to $0. You pay only the plan price: diagnoses pause at the included amount.')
      } else if (cap == null) {
        printLine("✓ Your spend cap is removed. If the plan's default cap applies, `npx mushi-mushi billing cap` shows it.")
      } else {
        printLine(`✓ Spend cap set to $${cap}/mo. Diagnoses will pause gracefully once reached.`)
      }
    })
}
