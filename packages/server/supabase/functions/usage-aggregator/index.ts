// ============================================================
// Usage aggregator (cron, hourly).
//
// For every metered `usage_events.event_name` we know about, this:
//   1. Reads unsynced rows grouped by (project_id, day_utc) via
//      `billing_usage_unsynced_summary(event_name)`.
//   2. Looks up the Stripe customer of each project's team. A plan belongs
//      to the organization, so every app in a team meters to the team's one
//      customer and Stripe's graduated overage tier (included units at $0)
//      applies to the team's total, not to each app.
//   3. POSTs ONE Stripe Meter Event per (event, project, completed UTC
//      day) — the `identifier` is `mushi:<event>:<project_id>:<day>` so
//      retries are idempotent across this cron and Stripe's own dedup.
//      The current day waits until it closes; days past Stripe's 35-day
//      window are marked skipped (see `meterDayDisposition`).
//   4. Marks the underlying rows as synced.
//
// We map our internal `usage_events.event_name` → the Stripe meter event
// names provisioned by `scripts/stripe-bootstrap.mjs`. Internal names stay
// short; Stripe-side names are namespaced (`mushi_*`) so they don't clash
// with other products on the same account.
//
// Triggered by Supabase pg_cron every hour:
//
//   select cron.schedule(
//     'mushi-usage-aggregator',
//     '@hourly',
//     $$ select net.http_post(
//          url:='https://<project-ref>.functions.supabase.co/usage-aggregator',
//          headers:='{"Authorization": "Bearer <service-role>"}'::jsonb
//        ) $$
//   );
// ============================================================
import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { withSentry } from '../_shared/sentry.ts'
import { recordMeterEvent, stripeFromEnv } from '../_shared/stripe.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { meterDayDisposition } from '../_shared/billing-rules.ts'

const ulog = log.child('usage-aggregator')

interface SummaryRow {
  project_id: string
  day_utc: string
  total: number
}

interface MeteredEvent {
  /** Internal `usage_events.event_name`. */
  internal: 'reports_ingested' | 'fixes_succeeded' | 'diagnoses'
  /** Stripe Billing Meter `event_name` configured via stripe-bootstrap.mjs. */
  stripe: string
}

const meterIdentifier = (event: string, projectId: string, day: string) =>
  `mushi:${event}:${projectId}:${day}`

const handler = async (req: Request): Promise<Response> => {
  // Wave S (2026-04-23): previously this handler ran with zero auth before
  // touching `getServiceClient()` + Stripe. Anyone who guessed the function
  // URL could trigger a full aggregator pass, abuse Stripe metering, and
  // mark rows synced. We now require the same internal-caller auth as every
  // other cron-triggered internal function (fast-filter, classify-report,
  // judge-batch, intelligence-report). pg_cron passes
  // `MUSHI_INTERNAL_CALLER_SECRET`; in-runtime function-to-function calls
  // use the auto-injected service-role key.
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized

  const cfg = stripeFromEnv()
  if (!cfg.secretKey) {
    ulog.error('missing_stripe_secret_key')
    return new Response('misconfigured', { status: 500 })
  }

  // Internal → Stripe meter mapping. Add new entries here when we ship a
  // new metered SKU; the bootstrap script must create the matching meter.
  // Phase 2: 'diagnoses' is the new billing unit. 'reports_ingested' runs
  // in parallel for one billing cycle then retires as a free audit event.
  const meteredEvents: MeteredEvent[] = [
    { internal: 'reports_ingested', stripe: cfg.meterEventName },
    { internal: 'fixes_succeeded', stripe: cfg.fixesMeterEventName },
    { internal: 'diagnoses', stripe: cfg.diagnosesMeterEventName },
  ]

  const db = getServiceClient()
  const cron = await startCronRun(db, 'usage-aggregator', 'cron')

  let synced = 0
  let failed = 0
  let totalBatches = 0

  try {
    for (const me of meteredEvents) {
      const { data, error } = await db.rpc('billing_usage_unsynced_summary', {
        p_event_name: me.internal,
      })
      if (error) {
        ulog.error('summary_rpc_failed', { event: me.internal, error: errorForLog(error) })
        continue
      }
      const rows = (data ?? []) as SummaryRow[]
      totalBatches += rows.length
      if (rows.length === 0) continue

      // Wave S (2026-04-23, PERF): previously we issued one SELECT on
      // `billing_customers` per unsynced (project, day) summary row. A
      // backlog of 500 rows after a cron skip meant 500 round-trips before
      // a single Stripe call landed. Bulk-fetch once and index in-memory.
      const uniqueProjectIds = [...new Set(rows.map(r => r.project_id))]
      const { data: projectOrgs, error: projErr } = await db
        .from('projects')
        .select('id, organization_id')
        .in('id', uniqueProjectIds)
      if (projErr) {
        ulog.error('projects_batch_failed', { event: me.internal, error: errorForLog(projErr) })
        continue
      }
      const orgByProject = new Map<string, string>()
      for (const p of (projectOrgs ?? []) as Array<{ id: string; organization_id: string | null }>) {
        if (p.organization_id) orgByProject.set(p.id, p.organization_id)
      }
      const uniqueOrgIds = [...new Set(orgByProject.values())]
      const { data: customers, error: custBatchErr } = uniqueOrgIds.length > 0
        ? await db
            .from('billing_customers')
            .select('organization_id, stripe_customer_id, updated_at')
            .in('organization_id', uniqueOrgIds)
            .order('updated_at', { ascending: false })
        : { data: [], error: null }
      if (custBatchErr) {
        ulog.error('billing_customers_batch_failed', { event: me.internal, error: errorForLog(custBatchErr) })
        continue
      }
      // Newest row per team wins (one per team once the unique index lands).
      const customerByOrg = new Map<string, string>()
      for (const c of (customers ?? []) as Array<{ organization_id: string; stripe_customer_id: string | null }>) {
        if (c.stripe_customer_id && !customerByOrg.has(c.organization_id)) {
          customerByOrg.set(c.organization_id, c.stripe_customer_id)
        }
      }
      const customerByProject = new Map<string, string>()
      for (const [pid, orgId] of orgByProject) {
        const customerId = customerByOrg.get(orgId)
        if (customerId) customerByProject.set(pid, customerId)
      }

      // One line per meter, not one warn per project-day every hour (~2.6k
      // lines a day on 2026-11-28): an app on a team with no Stripe customer
      // is the normal free-plan state, not a fault.
      const noCustomer = new Set<string>()
      for (const row of rows) {
        const customerId = customerByProject.get(row.project_id)
        if (!customerId) {
          noCustomer.add(row.project_id)
          continue
        }

        const disposition = meterDayDisposition(row.day_utc, Date.now())
        // Today's rows wait for the day to close: pushing now would stamp a
        // future timestamp Stripe rejects, and later rows would reuse the
        // day's identifier.
        if (disposition === 'wait') continue
        if (disposition === 'expired') {
          // Stripe refuses events older than 35 days, so retrying every hour
          // would fail forever. Mark them handled and say so in the row.
          const { error: expErr } = await db
            .from('usage_events')
            .update({
              meter_synced_at: new Date().toISOString(),
              stripe_meter_event_id: `skipped:outside_meter_window:${row.day_utc}`,
            })
            .eq('project_id', row.project_id)
            .eq('event_name', me.internal)
            .is('meter_synced_at', null)
            .gte('occurred_at', `${row.day_utc}T00:00:00Z`)
            .lte('occurred_at', `${row.day_utc}T23:59:59Z`)
          if (expErr) failed++
          ulog.warn('meter_day_expired', { project_id: row.project_id, day_utc: row.day_utc, event: me.internal, units: row.total })
          continue
        }

        try {
          const result = await recordMeterEvent(cfg, {
            identifier: meterIdentifier(me.internal, row.project_id, row.day_utc),
            customer: customerId,
            value: row.total,
            timestamp: Math.floor(new Date(`${row.day_utc}T23:59:59Z`).getTime() / 1000),
            eventName: me.stripe,
          })

          const { error: updErr } = await db
            .from('usage_events')
            .update({
              meter_synced_at: new Date().toISOString(),
              stripe_meter_event_id: result.identifier,
            })
            .eq('project_id', row.project_id)
            .eq('event_name', me.internal)
            .is('meter_synced_at', null)
            .gte('occurred_at', `${row.day_utc}T00:00:00Z`)
            .lte('occurred_at', `${row.day_utc}T23:59:59Z`)
          if (updErr) throw new Error(updErr.message)
          synced++
        } catch (err) {
          failed++
          ulog.error('meter_push_failed', {
            project_id: row.project_id,
            day_utc: row.day_utc,
            event: me.internal,
            error: errorForLog(err),
          })
        }
      }
      if (noCustomer.size > 0) ulog.info('skipped_no_customer', { projects: noCustomer.size, event: me.internal })
    }

    await cron.finish({
      rowsAffected: synced,
      metadata: { synced, failed, batches: totalBatches },
    })
    return Response.json({ ok: true, synced, failed, batches: totalBatches })
  } catch (err) {
    await cron.fail(err)
    throw err
  }
}

Deno.serve(withSentry('usage-aggregator', handler))

declare const Deno: { serve(handler: (req: Request) => Response | Promise<Response>): void; env: { get(name: string): string | undefined } }
