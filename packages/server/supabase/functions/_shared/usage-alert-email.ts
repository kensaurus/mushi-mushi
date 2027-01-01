/**
 * FILE: packages/server/supabase/functions/_shared/usage-alert-email.ts
 * PURPOSE: The usage-alerts emails (diagnosis quota at 50 / 80 / 100 % and
 *          the monthly AI budget alerts) on the KENSAURUS email kit
 *          (`renderMail`, yen-yen ADR 0100) as kind `transactional`: an
 *          account notice, so no unsubscribe, with the kit's legal footer and
 *          its "More from KENSAURUS" row. From a self-hosted server they say
 *          the same, with one footer line that names no company.
 *
 * No Deno globals of its own, so src/__tests__/usage-alert-email.test.ts
 * imports it directly. usage-alerts/index.ts passes in its console URL.
 */
import { renderOwnServerMail } from './email-doc-kit.ts'
import { mailServer } from './instance-mode.ts'
import { renderMail, type MailBlock } from './kensaurus-spine/mail.ts'

export interface AlertEmail {
  subject: string
  html: string
  text: string
}

export interface QuotaAlertInput {
  /** The console base (MUSHI_CONSOLE_URL or this install's own), no trailing slash. */
  consoleUrl: string
  projectName: string
  diagnosesUsed: number
  diagnosesLimit: number
  pct: number
  planName: string
  spendCapUsd: number | null
  projectId: string
  alertTier: 50 | 80 | 100
  /** Paid, but extra diagnoses can't be charged (annual, or a plan with no extra rate): they stop at the limit. */
  noOverage?: boolean
  /** No paid subscription and no extra rate: diagnoses stop at the limit and nothing is charged. */
  isFree?: boolean
}

export function buildQuotaAlertEmail(opts: QuotaAlertInput): AlertEmail {
  const isOver = opts.alertTier >= 100
  const used = opts.diagnosesUsed.toLocaleString()
  const limit = opts.diagnosesLimit.toLocaleString()
  const billingUrl = `${opts.consoleUrl}/billing?project=${opts.projectId}`

  const subject = isOver
    ? `${opts.projectName} has used all of this month's diagnoses`
    : `${opts.projectName} has used ${opts.pct}% of this month's diagnoses`

  // Free and annual plans stop at the limit (_shared/quota.ts) and count the
  // calendar month; a monthly paid plan goes on, each extra diagnosis charged,
  // until its spend cap, and counts its own billing period (usageWindow).
  const capIsZero = !opts.isFree && !opts.noOverage && opts.spendCapUsd === 0
  const stopsAtLimit = opts.isFree || opts.noOverage || capIsZero
  const restart = capIsZero ? 'your next billing period starts' : 'the next month starts'
  const status = stopsAtLimit
    ? isOver
      ? `New reports are still saved, but Mushi Mushi will not diagnose them until ${restart} or you change your ${capIsZero ? 'cap' : 'plan'}.`
      : 'There is still room, so you do not have to do anything now. When all of them are used, new reports are still saved, but not diagnosed until ' + `${restart}.`
    : isOver
      ? 'Mushi Mushi keeps diagnosing new reports. From here on, each extra diagnosis is charged.'
      : 'There is still room, so you do not have to do anything now. When all of them are used, each extra diagnosis is charged.'

  const capNote = opts.isFree
    ? 'Nothing is charged on the free plan.'
    : opts.noOverage
      ? 'Your plan includes a fixed number of diagnoses each month, so nothing is charged above your plan price. For more diagnoses, use Change plan in Billing.'
      : opts.spendCapUsd === 0
        ? 'Your cap for the extra cost is $0, so nothing is charged above your plan price: diagnoses pause until your next billing period starts. You can change the cap in Billing.'
        : opts.spendCapUsd
        ? `The extra cost stops at your cap of $${opts.spendCapUsd} a month. After that, diagnoses pause until your next billing period starts. You can change the cap in Billing.`
        : 'You have not set a cap for the extra cost. You can set one in Billing.'

  const heading = isOver ? 'All diagnoses used' : `${opts.pct}% of your diagnoses used`
  const summary = `Your team has used ${used} of ${limit} diagnoses this month (${opts.pct}%).`
  const button = isOver ? 'Open Billing' : 'See usage'
  const why = `You get this because you are an owner of the team ${opts.projectName}.`

  if (mailServer() === 'self-hosted') {
    const mail = renderOwnServerMail(
      {
        preheader: summary,
        heading,
        blocks: [...[summary, status, capNote].map((text) => ({ kind: 'p' as const, text })), { kind: 'button', label: button, url: billingUrl }],
        footer: [why],
      },
      subject,
    )
    return { subject: mail.subject, html: mail.html, text: mail.text }
  }

  const blocks: MailBlock[] = [
    { type: 'heading', text: heading },
    { type: 'facts', items: [`${used} of ${limit} diagnoses`, `${opts.pct}% of this month's allowance`], id: 'usage' },
    { type: 'paragraph', text: summary },
    { type: 'paragraph', text: status },
    { type: 'paragraph', text: capNote },
    { type: 'button', label: button, url: billingUrl, id: 'billing' },
    { type: 'note', text: why },
  ]

  const mail = renderMail({
    app: 'mushi-mushi',
    lang: 'en',
    kind: 'transactional',
    campaign: `usage-alert-${opts.alertTier}`,
    subject,
    preheader: summary,
    eyebrow: `${opts.projectName} · ${opts.planName} plan`,
    blocks,
  })
  return { subject: mail.subject, html: mail.html, text: mail.text }
}

/** The AI budget alert (_shared/llm-budget-alerts.ts writes the words): one paragraph per blank line. The notices
 *  about sign-in keys, removed keys, safety stops and ended legal holds use it too. */
export function buildBudgetAlertEmail(subject: string, text: string): AlertEmail {
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  if (mailServer() === 'self-hosted') {
    const mail = renderOwnServerMail(
      {
        preheader: paragraphs[0] ?? subject,
        heading: subject,
        blocks: paragraphs.map((p) => ({ kind: 'p' as const, text: p })),
        footer: ['Your Mushi Mushi server sent this email.'],
      },
      subject,
    )
    return { subject: mail.subject, html: mail.html, text: mail.text }
  }
  const mail = renderMail({
    app: 'mushi-mushi',
    lang: 'en',
    kind: 'transactional',
    campaign: 'llm-budget-alert',
    subject,
    preheader: paragraphs[0] ?? subject,
    blocks: paragraphs.map((p): MailBlock => ({ type: 'paragraph', text: p })),
  })
  return { subject: mail.subject, html: mail.html, text: mail.text }
}
