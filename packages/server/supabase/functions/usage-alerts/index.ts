/**
 * FILE: supabase/functions/usage-alerts/index.ts
 * PURPOSE: Cron edge function that fires 50%, 80%, and 100% diagnosis quota alerts
 *          to team owners (a plan's diagnoses are shared by every app in the
 *          team). Guards the "anti-Cursor $7,225" predictability
 *          promise: users always see a warning before the spend cap kicks in.
 *
 * OVERVIEW:
 * - Runs hourly via pg_cron (every hour, top of hour).
 * - Finds the teams with diagnoses this month, then counts each team's
 *   diagnoses across its apps against the team's plan (_shared/org-billing.ts).
 *   Complimentary teams are skipped.
 * - Fires a Resend email + operator Slack notification at 50%, 80%, and 100%
 *   thresholds (once each per billing month).
 * - Deduplication: checks `project_settings.last_usage_alert_50_at`,
 *   `last_usage_alert_80_at`, and `last_usage_alert_100_at` on one app per
 *   team (lowest id).
 * - Then the monthly AI budget alerts, the default monthly AI spend alert for
 *   apps without a budget (`monthly_llm_alert_usd`, alert only), and the
 *   safety sweep (ADR 0092, _shared/safety-sweep.ts): evaluate safety stops
 *   for active apps, notify stops nobody was told about yet, and send daily
 *   behaviour drift alerts. Each step is caught on its own.
 * - Starts the diagnosis of reports that waited for the plan limit, once their
 *   team has room (_shared/diagnosis-limit-release.ts).
 * - Once a day, first of all: paid subscriptions that still have no plan
 *   (_shared/payment-exceptions.ts). Silent when there are none.
 *
 * DEPENDENCIES:
 * - _shared/db.ts, _shared/plans.ts, _shared/auth.ts, _shared/sentry.ts
 * - _shared/operator-notify.ts (operator Slack ping)
 * - Resend (RESEND_API_KEY + RESEND_FROM_EMAIL env vars)
 *
 * ENVIRONMENT:
 * - RESEND_API_KEY           — Resend API key for transactional email
 * - RESEND_FROM_EMAIL        — verified sender address (required; no default — see _shared/email.ts)
 * - MUSHI_CONSOLE_URL        — link in emails (default: this install's console, _shared/console-page-url.ts)
 */

import { getServiceClient } from '../_shared/db.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withSentry } from '../_shared/sentry.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { countOrgUsage, resolveOrgBilling } from '../_shared/org-billing.ts'
import { diagnosisOverageBillable, usageWindow } from '../_shared/billing-rules.ts'
import { notifyOperator } from '../_shared/operator-notify.ts'
import { releaseHeldReports } from '../_shared/diagnosis-limit-release.ts'
import { reportOpenPaymentExceptions } from '../_shared/payment-exceptions.ts'
import { sendTransactionalEmail } from '../_shared/email.ts'
import { runLlmBudgetAlerts, runLlmSpendAlerts } from '../_shared/llm-budget-alerts.ts'
import { safetyNotifyDeps } from '../_shared/safety-notify.ts'
import { runSafetySweep } from '../_shared/safety-sweep.ts'
import { sendBotMessage } from '../_shared/slack.ts'
import { consolePageUrl } from '../_shared/console-page-url.ts'
import { buildBudgetAlertEmail, buildQuotaAlertEmail, type AlertEmail } from '../_shared/usage-alert-email.ts'
import { readRows } from '../_shared/paged-read.ts'

const aLog = log.child('usage-alerts')

// Links in alert emails go to this install's own console: MUSHI_CONSOLE_URL when
// set, else the same rule CLI sign-in uses (_shared/console-page-url.ts). The old
// default, app.mushi-mushi.dev, is not a console Mushi Mushi serves.
const CONSOLE_URL = (Deno.env.get('MUSHI_CONSOLE_URL') ?? consolePageUrl('')).replace(/\/+$/, '')

/**
 * Send a transactional email via the shared Resend sender. Fail-soft: a
 * missing RESEND_FROM_EMAIL / RESEND_API_KEY or a Resend error is logged and
 * the alert is skipped. The caller still stamps the once-per-month dedup
 * column (unchanged behavior), so the warning is the only signal — keep the
 * sender configured. The layout is in _shared/usage-alert-email.ts.
 */
async function sendEmail(to: string, build: () => AlertEmail): Promise<void> {
  let mail: AlertEmail
  try {
    mail = build()
  } catch (err) {
    // The kit refuses a non-https link.
    aLog.warn('usage alert email not built', { error: errorForLog(err) })
    return
  }
  const result = await sendTransactionalEmail({ to, subject: mail.subject, html: mail.html, text: mail.text })
  if (!result.ok) {
    aLog.warn('usage alert email skipped', { reason: result.reason, error: result.error, subject: mail.subject })
  }
}

Deno.serve(withSentry('usage-alerts', async (req) => {
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized

  const db = getServiceClient()

  await reportOpenPaymentExceptions(db, new Date()).catch((err) => {
    aLog.error('open payment exceptions not reported', { err: errorForLog(err) })
  })

  // Reports that waited for the plan limit or spend cap, started while their team has room. Before
  // the early return below: on the first of a month no team has a diagnosis yet.
  await releaseHeldReports(db).then(
    (started) => {
      if (started > 0) aLog.info('waiting reports sent to diagnosis', { started })
    },
    (err) => aLog.error('waiting reports were not started', { err: errorForLog(err) }),
  )

  // Monthly AI budget alerts next: the diagnosis check below returns early in
  // a month with no diagnoses, and the budget can still be spent by chat.
  const budget = await runLlmBudgetAlerts(db, {
    email: async (to, subject, text) => {
      await sendEmail(to, () => buildBudgetAlertEmail(subject, text))
    },
    slack: async (projectId, channel, text) => {
      const r = await sendBotMessage({ db, projectId, channel, text })
      if (!r.ok) throw new Error(`slack: ${r.error}`)
    },
    operator: async (a, text) => {
      await notifyOperator({
        category: 'alerts',
        title: a.tier === 100 ? 'AI budget reached' : `AI budget ${a.tier}% alert`,
        body: text,
        level: a.tier === 100 ? 'urgent' : 'warn',
        fields: [
          { label: 'Project', value: a.projectName },
          { label: 'Spend', value: `$${a.spendUsd.toFixed(2)} / $${a.budgetUsd.toFixed(0)}` },
        ],
        url: a.consoleUrl,
      })
    },
    ownerEmail: async (projectId) => {
      const { data: owner } = await db.from('project_members').select('user_id').eq('project_id', projectId).eq('role', 'owner').limit(1).maybeSingle()
      const uid = (owner as { user_id?: string } | null)?.user_id
      if (!uid) return null
      const { data } = await db.rpc('get_user_emails_by_ids', { p_user_ids: [uid] })
      return ((data ?? []) as Array<{ email?: string }>)[0]?.email ?? null
    },
  }, { consoleUrl: CONSOLE_URL }).catch((err) => {
    aLog.error('AI budget alerts failed', { err: errorForLog(err) })
    return { checked: 0, sent: 0, errors: 1 }
  })
  aLog.info('AI budget alerts', budget)

  // The default monthly spend alert for apps with no budget (ADR 0092): an alert, never a stop.
  const notify = safetyNotifyDeps(db)
  const spendAlerts = await runLlmSpendAlerts(db, {
    email: notify.email,
    slack: notify.slack,
    operator: async (a, text) => {
      await notifyOperator({ category: 'alerts', title: 'AI spend alert', body: text, level: 'warn', fields: [{ label: 'Project', value: a.projectName }], url: a.consoleUrl })
    },
    ownerEmail: notify.ownerEmail,
  }, { consoleUrl: CONSOLE_URL }).catch((err) => {
    aLog.error('AI spend alerts failed', { err: errorForLog(err) })
    return { checked: 0, sent: 0, errors: 1 }
  })
  aLog.info('AI spend alerts', spendAlerts)

  // Automatic safety stops (ADR 0092): evaluate active apps, send stops not
  // sent yet, and the daily behaviour-drift alerts.
  const safety = await runSafetySweep(db, notify).catch((err) => {
    aLog.error('safety sweep failed', { err: errorForLog(err) })
    return { evaluated: 0, tripped: 0, notified: 0, driftAlerts: 0, errors: 1 }
  })
  aLog.info('safety sweep', { ...safety })

  const now = new Date()
  // A team's window can start up to a month back (its Stripe period, usageWindow), so look 32 days
  // back to find the teams to check; the count itself is exact, per team and window, below.
  const lookBack = new Date(now.getTime() - 32 * 24 * 60 * 60 * 1000)

  const { data: diagUsage, error: usageError } = await readRows('usage_events', (count) => db
    .from('usage_events')
    .select('project_id', { count })
    .eq('event_name', 'diagnoses')
    .gte('occurred_at', lookBack.toISOString()))
  // Not "nobody used it": without these rows no team gets its alert.
  if (usageError) throw new Error(`usage_events: ${usageError.message}`)

  const activeProjectIds = Array.from(new Set((diagUsage ?? []).map((r) => (r as { project_id: string }).project_id)))
  if (activeProjectIds.length === 0) {
    aLog.info('no diagnoses this month — nothing to alert', {})
    return new Response(JSON.stringify({ ok: true, checked: 0, sent: 0 }), { status: 200 })
  }

  // A plan and its diagnoses belong to the team (organization): one alert per
  // team, on its pooled count, against the team's plan.
  const { data: activeProjects } = await db
    .from('projects')
    .select('organization_id')
    .in('id', activeProjectIds)
  const orgIds = Array.from(
    new Set(
      ((activeProjects ?? []) as Array<{ organization_id: string | null }>)
        .map((p) => p.organization_id)
        .filter((x): x is string => Boolean(x)),
    ),
  )
  const { data: orgRows } = orgIds.length > 0
    ? await db.from('organizations').select('id, name').in('id', orgIds)
    : { data: [] as Array<{ id: string; name: string | null }> }
  const orgNameById = new Map(((orgRows ?? []) as Array<{ id: string; name: string | null }>).map((o) => [o.id, o.name]))

  let sent = 0
  let checked = 0

  for (const orgId of orgIds) {
    let billing: Awaited<ReturnType<typeof resolveOrgBilling>>
    try {
      billing = await resolveOrgBilling(db, orgId, { includeProjectIds: true })
    } catch (err) {
      aLog.warn('team billing read failed; skipping', { orgId, err: errorForLog(err) })
      continue
    }
    // Mushi Mushi pays for complimentary teams; there is nothing to warn about.
    if (billing.billingMode === 'complimentary') continue
    const plan = billing.plan
    const sub = billing.liveSub
    const diagLimit = plan.included_diagnoses_per_month
    if (!diagLimit || diagLimit <= 0) continue // unlimited / enterprise

    // The gate's window: the team's Stripe period when it pays for metered overage, else the month.
    const window = usageWindow(sub, now)
    if (window.source === 'calendar_fallback') {
      aLog.warn('paid team has no current Stripe period stored; counting the calendar month', { orgId })
    }
    const { count: diagUsed, error: countErr } = await countOrgUsage(
      db,
      billing.projectIds,
      'diagnoses',
      { startIso: window.start.toISOString(), endIso: window.end.toISOString() },
      { excludeShadow: true },
    )
    if (countErr) {
      aLog.warn('team diagnosis count failed; skipping', { orgId, err: errorForLog(countErr) })
      continue
    }
    checked++

    const pct = Math.round((diagUsed / diagLimit) * 100)
    if (pct < 50) continue

    // The team's alert state and alert address live on one app: the oldest
    // in id order, so every run picks the same one.
    const projectId = [...billing.projectIds].sort()[0]
    if (!projectId) continue
    const [{ data: settingRows }, { data: owner }] = await Promise.all([
      db
        .from('project_settings')
        .select('project_id, last_usage_alert_50_at, last_usage_alert_80_at, last_usage_alert_100_at, alert_email')
        .in('project_id', billing.projectIds),
      db
        .from('organization_members')
        .select('user_id')
        .eq('organization_id', orgId)
        .eq('role', 'owner')
        .limit(1)
        .maybeSingle(),
    ])
    const rows = (settingRows ?? []) as Array<{
      project_id: string
      last_usage_alert_50_at: string | null
      last_usage_alert_80_at: string | null
      last_usage_alert_100_at: string | null
      alert_email: string | null
    }>
    const settings = rows.find((r) => r.project_id === projectId) ?? null

    const teamName = orgNameById.get(orgId) ?? 'Your team'
    const spendCap = sub?.monthly_spend_cap_usd_override ?? plan.monthly_spend_cap_usd ?? null

    const isOver = pct >= 100
    const alertTier: 50 | 80 | 100 = isOver ? 100 : pct >= 80 ? 80 : 50
    const lastAlertKey =
      alertTier === 100
        ? 'last_usage_alert_100_at'
        : alertTier === 80
          ? 'last_usage_alert_80_at'
          : 'last_usage_alert_50_at'
    const lastAlert = settings?.[lastAlertKey] ? new Date(settings[lastAlertKey]!).getTime() : null
    // One email per threshold per allowance window.
    const alreadySentThisWindow = lastAlert !== null && lastAlert >= window.start.getTime()

    if (alreadySentThisWindow) continue

    // An alert address set on any app's card counts for the team.
    let toEmail = settings?.alert_email ?? rows.find((r) => r.alert_email)?.alert_email ?? null
    const ownerId = (owner as { user_id?: string } | null)?.user_id
    if (!toEmail && ownerId) {
      try {
        const { data, error } = await db.rpc('get_user_emails_by_ids', { p_user_ids: [ownerId] })
        if (error) throw error
        toEmail = ((data ?? []) as Array<{ email?: string }>)[0]?.email ?? null
      } catch {
        try {
          const { data } = await db.auth.admin.getUserById(ownerId)
          toEmail = data?.user?.email ?? null
        } catch {
          // best-effort — no address, no email
        }
      }
    }

    // Build and send email.
    if (toEmail) {
      // The gate's own test for "stops at the limit" (_shared/quota.ts).
      const stops = !plan.overage_unit_amount_decimal_diagnoses || !diagnosisOverageBillable(sub)
      await sendEmail(toEmail, () => buildQuotaAlertEmail({
        consoleUrl: CONSOLE_URL,
        projectName: teamName,
        diagnosesUsed: diagUsed,
        diagnosesLimit: diagLimit,
        pct,
        planName: plan.display_name,
        spendCapUsd: spendCap,
        projectId,
        alertTier,
        isFree: stops && !sub,
        noOverage: stops && !!sub,
      }))
      aLog.info('usage alert sent', { orgId, pct, toEmail })
      sent++
    }

    // Also ping the operator via Slack (informational — no PII, just the team name).
    await notifyOperator({
      category: 'alerts',
      title:
        alertTier === 100
          ? 'Diagnosis quota reached'
          : alertTier === 80
            ? 'Diagnosis quota 80% alert'
            : 'Diagnosis quota 50% alert',
      body: `${teamName} is at ${pct}% of ${diagLimit.toLocaleString()} diagnoses/month (${plan.display_name}).`,
      level: isOver ? 'urgent' : 'warn',
      fields: [
        { label: 'Team', value: teamName },
        { label: 'Plan', value: plan.display_name },
        { label: 'Usage', value: `${diagUsed} / ${diagLimit} (${pct}%)` },
        { label: 'Spend cap', value: spendCap != null ? `$${spendCap}` : 'none set' },
      ],
      url: `${CONSOLE_URL}/billing?project=${projectId}`,
    })

    // Stamp the alert timestamp so we don't re-fire within the same month.
    await db
      .from('project_settings')
      .upsert({ project_id: projectId, [lastAlertKey]: now.toISOString() }, { onConflict: 'project_id' })
  }

  aLog.info('usage-alerts run complete', { checked, sent })
  return new Response(JSON.stringify({ ok: true, checked, sent }), { status: 200 })
}))
