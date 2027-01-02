import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { adminOrApiKey } from '../../_shared/auth.ts';
import { getPlan, listPlans } from '../../_shared/plans.ts';
import { annualDiscountPct, annualPricesByPlan } from '../../_shared/plan-annual-prices.ts';
import { countPeriodUsage, llmCostByProjectSince, llmCostSince } from '../../_shared/billing-usage-counts.ts';
import {
  countOrgUsage,
  orgCustomer,
  organizationIdForProject,
  orgProjectIds,
  planIdForOrganization,
  resolveProjectBilling,
} from '../../_shared/org-billing.ts';
import { log } from '../../_shared/logger.ts';
import { diagnosisOverageBillable, usageWindow } from '../../_shared/billing-rules.ts';
import { diagnosesStopped } from '../../_shared/quota.ts';
import { projectHasOwnLlmKey } from '../../_shared/byok.ts';
import { historyLoss, type HistoryLoss } from '../../_shared/retention-policy.ts';
import { assertTargetProjectAccess, callerProjectIds, callerReachableProjectIds, dbError, isOneAppKey, memberTeams, requireProjectAdmin, requireTeamAdmin } from '../shared.ts';
import { readRows } from '../../_shared/paged-read.ts';

/** Stripe price IDs of the annual (flat-rate, no overage) base prices. */
function annualBasePriceIds(): Set<string> {
  return new Set(
    [Deno.env.get('STRIPE_PRICE_INDIE_ANNUAL'), Deno.env.get('STRIPE_PRICE_PRO_ANNUAL')].filter(
      (v): v is string => !!v,
    ),
  );
}

export function registerBillingRoutes(app: Hono<{ Variables: Variables }>): void {
  // =================================================================================
  // GET /v1/admin/billing/stats
  // Workspace health summary for billing banner + KPI strip (active project focus).
  // Accepts both JWT (admin console) and API key (mcp:read) so MCP get_usage
  // and `mushi usage` CLI work without a browser session.
  // =================================================================================
  app.get('/v1/admin/billing/stats', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIdHint =
      c.req.header('x-mushi-project-id') ?? c.req.header('X-Mushi-Project-Id') ?? null;

    const empty = {
      projectId: null as string | null,
      projectName: null as string | null,
      organizationId: null as string | null,
      billingMode: null as 'stripe' | 'complimentary' | null,
      planId: 'hobby',
      planDisplayName: 'Hobby',
      subscriptionStatus: null as string | null,
      isComplimentary: false,
      hasStripeCustomer: false,
      paymentOk: false,
      cancelAtPeriodEnd: false,
      reportsUsed: 0,
      reportsLimit: null as number | null,
      usagePct: null as number | null,
      overQuota: false,
      approachingQuota: false,
      fixesAttempted: 0,
      fixesSucceeded: 0,
      llmCostUsdMonth: 0,
      periodEnd: null as string | null,
      quotaResetsAt: null as string | null,
      renewsAt: null as string | null,
      billingInterval: null as 'monthly' | 'annual' | null,
      projectCount: 0,
      freeLimitReports: 1000,
      pastDueProjects: 0,
      unpaidProjects: 0,
    };

    const projectIdsForUser = await callerProjectIds(c, db, userId);
    if (projectIdsForUser.length === 0) {
      const plans = await listPlans();
      const hobby = plans.find((pl) => pl.id === 'hobby');
      return c.json({
        ok: true,
        data: {
          ...empty,
          freeLimitReports:
            hobby?.included_reports_per_month ??
            Number(Deno.env.get('MUSHI_FREE_REPORTS_PER_MONTH') ?? '1000'),
        },
      });
    }

    const { data: projects } = await db
      .from('projects')
      .select('id, name, organization_id')
      .in('id', projectIdsForUser)
      .order('created_at', { ascending: true });

    const projectRows = projects ?? [];
    const activeProject =
      projectIdHint && projectRows.some((p) => p.id === projectIdHint)
        ? projectRows.find((p) => p.id === projectIdHint)!
        : projectRows[0] ?? null;

    const periodStart = new Date();
    periodStart.setUTCDate(1);
    periodStart.setUTCHours(0, 0, 0, 0);
    const periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

    // Team billing is for the team's members (review r5): someone given one app of a team they are
    // not on sees that app, not the team's plan, customer, usage or banners.
    const teams = await memberTeams(db, userId);
    const orgIds = Array.from(
      new Set(projectRows.map((p) => p.organization_id).filter((x): x is string => Boolean(x) && teams.has(x))),
    );
    if (activeProject?.organization_id && !teams.has(activeProject.organization_id)) {
      return c.json({ ok: true, data: { ...empty, projectId: activeProject.id, projectName: activeProject.name, projectCount: projectRows.length } });
    }

    // The plan, the subscription, the customer and the quota are the team's
    // (the active app's organization): one Studio plan covers every app in
    // the team and its diagnoses are pooled (docs/VISION.md §2.2).
    let billing: Awaited<ReturnType<typeof resolveProjectBilling>> | null = null;
    let cust: Awaited<ReturnType<typeof orgCustomer>> = null;
    try {
      billing = activeProject ? await resolveProjectBilling(db, activeProject.id, { includeProjectIds: true }) : null;
      cust = billing?.organizationId ? await orgCustomer(db, billing.organizationId) : null;
    } catch (err) {
      log.error('billing/stats: team billing read failed', { err: err instanceof Error ? err.message : String(err) });
      return c.json(
        { ok: false, error: { code: 'DB_ERROR', message: "Could not read this team's plan. Retry in a moment." } },
        500,
      );
    }

    const [
      { data: subs },
      usageCounts,
      llmCostUsdRaw,
      plans,
    ] = await Promise.all([
      // Past-due / unpaid banners: any team the caller can see.
      orgIds.length > 0
        ? db.from('billing_subscriptions').select('organization_id, status').in('organization_id', orgIds)
        : Promise.resolve({ data: [] as Array<{ organization_id: string; status: string }> }),
      // Count-only, across the active app's team. The old read pulled every
      // usage_events row for every project unbounded: PostgREST capped it at
      // 1000 rows, so a busy month under-reported. Counting rows matches the
      // quota gate (quota.ts).
      // The same window the gate counts (usageWindow): the team's Stripe period when it pays for
      // metered overage, else the calendar month.
      billing ? countPeriodUsage(db, billing.projectIds, usageWindow(billing.liveSub).start.toISOString()) : Promise.resolve(null),
      activeProject
        ? llmCostSince(db, activeProject.id, periodStart.toISOString())
        : Promise.resolve(0),
      listPlans(),
    ]);

    let pastDueProjects = 0;
    let unpaidProjects = 0;
    for (const s of (subs ?? []) as Array<{ status: string }>) {
      if (s.status === 'past_due') pastDueProjects += 1;
      if (s.status === 'unpaid') unpaidProjects += 1;
    }

    if (usageCounts instanceof Error) {
      log.error('billing/stats: usage counts failed', { err: usageCounts.message });
      return c.json(
        { ok: false, error: { code: 'DB_ERROR', message: "Could not count this month's usage. Retry in a moment." } },
        500,
      );
    }

    const llmCostUsdMonth = Math.round(llmCostUsdRaw * 10000) / 10000;

    const hobby = plans.find((pl) => pl.id === 'hobby');
    const freeCloud = plans.find((pl) => pl.id === 'free_cloud');
    const freeLimitReports =
      hobby?.included_reports_per_month ??
      Number(Deno.env.get('MUSHI_FREE_REPORTS_PER_MONTH') ?? '1000');
    const freeLimitDiagnoses = freeCloud?.included_diagnoses_per_month ?? 300;

    if (!activeProject || !billing) {
      return c.json({
        ok: true,
        data: { ...empty, projectCount: projectRows.length, freeLimitReports, freeLimitDiagnoses, pastDueProjects, unpaidProjects },
      });
    }

    const sub = billing.liveSub;
    const u = usageCounts ?? { reports: 0, fixes: 0, fixesSucceeded: 0, diagnoses: 0 };
    const isComplimentary = billing.billingMode === 'complimentary';
    const subPlanActive = sub !== null;
    const plan = billing.plan;
    const limit = plan.included_reports_per_month;
    const diagnosesLimit = plan.included_diagnoses_per_month ?? null;
    const usagePct = limit ? Math.round((u.reports / limit) * 100) : null;
    const diagnosesUsagePct = diagnosesLimit ? Math.round((u.diagnoses / diagnosesLimit) * 100) : null;
    const overQuota =
      limit !== null &&
      u.reports >= limit &&
      !plan.overage_price_lookup_key;
    const approachingQuota = usagePct != null && usagePct >= 80 && !overQuota;
    // Annual subscriptions carry no overage item: diagnoses stop at the limit.
    const diagnosisOverage =
      !!plan.overage_unit_amount_decimal_diagnoses && diagnosisOverageBillable(sub);
    // ADR 0063: with no paid subscription, a project on its own AI key is never stopped at
    // the free cap (byokLiftsFreeCap in classify-report), so it is never "over quota" here.
    const hasOwnKey = !subPlanActive && (await projectHasOwnLlmKey(db, activeProject.id));
    const byokUncapped = !isComplimentary && hasOwnKey;
    // Effective spend cap: the team's override (on its subscription), then the plan default.
    const monthlySpendCapUsd = sub?.monthly_spend_cap_usd_override ?? plan.monthly_spend_cap_usd ?? null;
    // The gate's own answer, given plans included: true exactly when the next diagnosis is refused.
    const overDiagnosisQuota = diagnosesStopped(
      {
        plan,
        used: u.diagnoses,
        hasSubscription: subPlanActive,
        spendCapUsd: monthlySpendCapUsd,
        periodResetsAt: usageWindow(sub).end.toISOString(),
        overageBillable: diagnosisOverageBillable(sub),
      },
      hasOwnKey,
    );
    const approachingDiagnosisQuota = diagnosesUsagePct != null && diagnosesUsagePct >= 80 && !overDiagnosisQuota;

    const subscriptionStatus = subPlanActive
      ? sub!.status
      : plan.id === 'free_cloud' || plan.id === 'hobby'
        ? 'free'
        : 'active';

    const periodEndIso = subPlanActive && sub?.current_period_end
      ? sub.current_period_end
      : periodEnd.toISOString();
    // An annual plan renews once a year but its included diagnoses reset with the gate's calendar
    // month (quota.ts periodWindow): "resets in 320 days" was the renewal (2026-12-18).
    const billingInterval: 'monthly' | 'annual' | null = subPlanActive
      ? annualBasePriceIds().has((sub as { stripe_price_id?: string | null }).stripe_price_id ?? '') ? 'annual' : 'monthly'
      : null;

    return c.json({
      ok: true,
      data: {
        projectId: activeProject.id,
        projectName: activeProject.name,
        organizationId: activeProject.organization_id ?? null,
        billingMode: billing.billingMode,
        planId: plan.id,
        planDisplayName: plan.display_name,
        subscriptionStatus,
        isComplimentary,
        hasStripeCustomer: Boolean(cust?.stripe_customer_id),
        paymentOk: Boolean(cust?.default_payment_ok),
        cancelAtPeriodEnd: Boolean(sub?.cancel_at_period_end),
        reportsUsed: u.reports,
        reportsLimit: limit,
        usagePct,
        overQuota,
        approachingQuota,
        // Phase 2 — diagnoses metering fields.
        diagnosesUsed: u.diagnoses,
        diagnosesLimit,
        diagnosesUsagePct,
        overDiagnosisQuota,
        approachingDiagnosisQuota,
        byokUncapped,
        monthlySpendCapUsd,
        overageRateDiagnoses: diagnosisOverage ? (plan.overage_unit_amount_decimal_diagnoses ?? null) : null,
        fixesAttempted: u.fixes,
        fixesSucceeded: u.fixesSucceeded,
        llmCostUsdMonth,
        periodEnd: periodEndIso,
        quotaResetsAt: usageWindow(sub).end.toISOString(),
        renewsAt: subPlanActive ? sub?.current_period_end ?? null : null,
        billingInterval,
        projectCount: projectRows.length,
        // What the plan's app limit counts: the whole team's apps, though this answer is about one of them.
        teamApps: isOneAppKey(c) ? null : billing.projectIds.length,
        freeLimitReports,
        freeLimitDiagnoses,
        pastDueProjects,
        unpaidProjects,
      },
    });
  });

  app.get('/v1/admin/billing', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const projectIdsForUser = await callerProjectIds(c, db, userId);
    // Always send the plan catalog so the FE can render the upgrade modal
    // without a second round-trip — even when the user owns 0 projects. It
    // does not depend on the project read, so both run at once.
    const [{ data: projects }, planRows, annualPrices] = await Promise.all([
      projectIdsForUser.length > 0
        ? db
            .from('projects')
            .select('id, name, organization_id')
            .in('id', projectIdsForUser)
            .order('created_at', { ascending: true })
        : Promise.resolve({ data: [] as Array<{ id: string; name: string; organization_id: string | null }> }),
      listPlans(),
      annualPricesByPlan(),
    ]);
    // The annual price is the Stripe Price object checkout charges; the
    // saving is derived from it, never a constant (cost catalog, 2026-11-25).
    // Only plans on sale: the console offered the retired Starter ($19) and Hobby because this
    // list held every row (2026-12-18). A team's own plan, retired or not, is `tier` below
    // (getPlan); the Free lookups further down read every row.
    const plans = planRows.filter((pl) => pl.active).map((pl) => {
      const annual = annualPrices[pl.id] ?? null;
      return { ...pl, annual_price_usd: annual, annual_discount_pct: annualDiscountPct(Number(pl.monthly_price_usd), annual) };
    });

    if (!projects || projects.length === 0) {
      return c.json({ ok: true, data: { projects: [], plans } });
    }

    const periodStart = new Date();
    periodStart.setUTCDate(1);
    periodStart.setUTCHours(0, 0, 0, 0);

    // 30-day rolling window for the per-project sparkline. Anchored at midnight
    // UTC of "today minus 29 days" so each rendered bucket is a complete UTC
    // calendar day and the array is always exactly 30 entries long. We pick 30
    // (rather than the calendar month) because the FE sparkline needs a stable
    // domain — month-bounded series collapse to two points on day 2 of a new
    // billing period, which makes the chart useless precisely when the user
    // most wants to verify "what did I do over the last few weeks?".
    const thirtyAgo = new Date();
    thirtyAgo.setUTCHours(0, 0, 0, 0);
    thirtyAgo.setUTCDate(thirtyAgo.getUTCDate() - 29);

    const projectIds = projects.map((p) => p.id);
    // ?view=plan: the plan badge's answer (useActivePlan): plan, usage and quota, without the
    // Billing page's Stripe customer, 30-day series, LLM cost and alert email (MB-089).
    const planView = c.req.query('view') === 'plan';
    // A key made for one app reads its plan and usage, not who pays or their Stripe records.
    const oneAppKey = isOneAppKey(c);
    const none = Promise.resolve({ data: [] as never[], error: null });
    // Team billing (plan, customer, LLM cost, settings) only for teams the caller is on (review r5).
    const teams = await memberTeams(db, userId);
    const orgIds = Array.from(
      new Set(projects.map((p) => p.organization_id).filter((x): x is string => Boolean(x) && teams.has(x))),
    );
    const [
      { data: subs },
      { data: customers },
      { data: usage },
      { data: usageSeries },
      { data: llmCosts },
      { data: orgs },
      { data: projectSettings },
    ] = await Promise.all([
      db
        .from('billing_subscriptions')
        .select(
          'project_id, organization_id, status, plan_id, stripe_price_id, stripe_subscription_id, current_period_start, current_period_end, cancel_at_period_end, overage_subscription_item_id, monthly_spend_cap_usd_override',
        )
        // A plan belongs to the team: read it by organization, so every app
        // in the team shows the plan, whichever app it was bought from.
        .in('organization_id', orgIds),
      planView ? none : db
        .from('billing_customers')
        .select('project_id, organization_id, stripe_customer_id, default_payment_ok, email, updated_at')
        .in('organization_id', orgIds)
        .order('updated_at', { ascending: false }),
      readRows('usage_events', (count) => db
        .from('usage_events')
        .select('project_id, event_name, quantity, occurred_at', { count })
        .in('project_id', projectIds)
        .gte('occurred_at', periodStart.toISOString())),
      // 30-day daily rollup of `reports_ingested` per project — drives the
      // sparkline on each /billing card. Pre-aggregated server-side via the
      // `billing_reports_ingested_daily_rollup` RPC (migration
      // 20260508000100) so chatty projects don't ship tens of thousands of
      // raw rows just to produce 30 daily totals. Returns at most
      // `projectIds.length × 30` rows regardless of underlying volume.
      planView ? none : db.rpc('billing_reports_ingested_daily_rollup', {
        p_project_ids: projectIds,
        p_since: thirtyAgo.toISOString(),
      }) as unknown as Promise<{
        data:
          | { project_id: string; day_utc: string; total: number | string }[]
          | null
        error: { message: string } | null
      }>,
      // §2: real LLM cost (COGS) for the current billing month so the
      // Billing page can show "$ spent on LLM this month" alongside report
      // quota. Reads the persisted cost_usd column written by telemetry.ts.
      planView ? none : llmCostByProjectSince(db, projectIds, periodStart.toISOString()),
      // Org-level billing posture and plan: the plan resolves per team
      // (_shared/org-billing.ts planIdForOrganization: complimentary → its
      // plan; else the live subscription; else organizations.plan_id; else
      // Free).
      orgIds.length > 0
        ? db
            .from('organizations')
            .select('id, plan_id, billing_mode')
            .in('id', orgIds)
        : Promise.resolve({ data: [] as { id: string; plan_id: string; billing_mode: string }[] }),
      planView ? none : db
        .from('project_settings')
        .select('project_id, alert_email')
        .in('project_id', projectIds),
    ]);

    // One subscription per team: a live one wins over an ended one, then the
    // most recent period (a team may have a canceled sub + a fresh active one).
    const isLive = (status: string | null | undefined) => ['active', 'trialing', 'past_due'].includes(status ?? '');
    const subByOrg = new Map<string, any>();
    for (const s of subs ?? []) {
      const cur = subByOrg.get(s.organization_id);
      const better =
        !cur ||
        (isLive(s.status) && !isLive(cur.status)) ||
        (isLive(s.status) === isLive(cur.status) &&
          new Date(s.current_period_end ?? 0) > new Date(cur.current_period_end ?? 0));
      if (better) subByOrg.set(s.organization_id, s);
    }
    // One Stripe customer per team (newest row first from the query).
    const customerByOrg = new Map<string, any>();
    for (const cu of customers ?? []) {
      if (!customerByOrg.has(cu.organization_id)) customerByOrg.set(cu.organization_id, cu);
    }

    // Diagnoses are pooled per team: count every app in the team, including
    // apps this caller cannot see, exactly (head counts, shadow rows out),
    // as the quota gate does.
    // A given (complimentary) plan is counted over the calendar month, a leftover subscription or
    // not, as the gate does (org-billing.ts: such a team has no live subscription).
    const givenOrgs = new Set((orgs ?? []).filter((o) => o.billing_mode === 'complimentary').map((o) => o.id));
    const teamDiagnosesByOrg = new Map<string, number>();
    // What a paying team loses if it cancels: on Free, older reports are deleted once the paid period ends.
    const cancelLossByOrg = new Map<string, HistoryLoss>();
    const freeDays = planRows.find((pl) => pl.id === 'free_cloud')?.retention_days;
    try {
      await Promise.all(
        orgIds.map(async (orgId) => {
          const ids = await orgProjectIds(db, orgId);
          const live = subByOrg.get(orgId);
          const window = usageWindow(live && isLive(live.status) && !givenOrgs.has(orgId) ? live : null);
          const r = await countOrgUsage(db, ids, 'diagnoses', { startIso: window.start.toISOString() }, { excludeShadow: true });
          if (r.error) throw new Error(r.error.message);
          teamDiagnosesByOrg.set(orgId, r.count);
          if (!planView && freeDays && live && isLive(live.status) && !givenOrgs.has(orgId)) {
            const ends = new Date(live.current_period_end ?? Date.now());
            const current = await getPlan(live.plan_id);
            if (current.retention_days > freeDays) {
              cancelLossByOrg.set(orgId, await historyLoss(db, ids, current.retention_days, freeDays, ends.getTime() > Date.now() ? ends : new Date()));
            }
          }
        }),
      );
    } catch (err) {
      log.error('billing: team diagnosis count failed', { err: err instanceof Error ? err.message : String(err) });
      return c.json(
        { ok: false, error: { code: 'DB_ERROR', message: "Could not count this month's diagnoses. Retry in a moment." } },
        500,
      );
    }

    // org_id → { plan_id, billing_mode } so the per-project loop can decide
    // whether to honour the org-level complimentary tier.
    const orgById = new Map<string, { plan_id: string; billing_mode: string }>();
    for (const o of orgs ?? []) orgById.set(o.id, { plan_id: o.plan_id, billing_mode: o.billing_mode });

    const settingsByProject = new Map<string, { alert_email: string | null }>();
    for (const s of projectSettings ?? []) {
      settingsByProject.set(s.project_id, { alert_email: s.alert_email ?? null });
    }

    const usageByProject = new Map<
      string,
      { reports: number; fixes: number; fixesSucceeded: number; tokens: number; diagnoses: number }
    >();
    for (const u of usage ?? []) {
      const cur = usageByProject.get(u.project_id) ?? {
        reports: 0,
        fixes: 0,
        fixesSucceeded: 0,
        tokens: 0,
        diagnoses: 0,
      };
      if (u.event_name === 'reports_ingested') cur.reports += Number(u.quantity);
      else if (u.event_name === 'fixes_attempted') cur.fixes += Number(u.quantity);
      else if (u.event_name === 'fixes_succeeded') cur.fixesSucceeded += Number(u.quantity);
      else if (u.event_name === 'classifier_tokens') cur.tokens += Number(u.quantity);
      else if (u.event_name === 'diagnoses') {
        const meta = (u as unknown as { metadata?: Record<string, unknown> }).metadata;
        if (!meta || meta['shadow'] !== 'true') cur.diagnoses += Number(u.quantity);
      }
      usageByProject.set(u.project_id, cur);
    }

    const llmCostByProject = new Map<string, number>();
    for (const c of llmCosts ?? []) {
      const cur = llmCostByProject.get(c.project_id) ?? 0;
      llmCostByProject.set(c.project_id, cur + Number(c.cost_usd));
    }

    // Materialise the 30-day reports series per project. We pre-seed every
    // project with a zero-filled 30-entry array (oldest → newest) so the FE
    // can always render a stable sparkline domain — missing days become
    // explicit zero columns rather than gaps that distort the trend line.
    //
    // The wire shape from `billing_reports_ingested_daily_rollup` is
    // already pre-aggregated server-side: one row per (project_id, day_utc)
    // with SUM(quantity) as `total`. So this loop is a flat O(n_rolled_rows)
    // join, capped at projectIds.length × 30, regardless of how chatty the
    // underlying projects are. Pre-RPC this loop iterated every raw event.
    const dayKeys: string[] = [];
    for (let i = 0; i < 30; i++) {
      const d = new Date(thirtyAgo);
      d.setUTCDate(thirtyAgo.getUTCDate() + i);
      dayKeys.push(d.toISOString().slice(0, 10));
    }
    const seriesByProject = new Map<string, Map<string, number>>();
    for (const pid of projectIds) {
      const m = new Map<string, number>();
      for (const k of dayKeys) m.set(k, 0);
      seriesByProject.set(pid, m);
    }
    for (const row of usageSeries ?? []) {
      const bucket = seriesByProject.get(row.project_id);
      if (!bucket) continue;
      // `day_utc` is a Postgres `date` cast. supabase-js serialises it as
      // 'YYYY-MM-DD' which already matches our pre-seeded `dayKeys`. We
      // still .slice(0, 10) defensively so a future driver upgrade that
      // returns 'YYYY-MM-DDT00:00:00+00:00' doesn't silently miss every
      // bucket.
      const dayKey = String(row.day_utc).slice(0, 10);
      // Defensive: a stray row from an earlier rollover (timezone edge,
      // long-tail event near the boundary) gets dropped instead of
      // crashing the loop. Bucket only the 30 known keys.
      const cur = bucket.get(dayKey);
      if (cur === undefined) continue;
      bucket.set(dayKey, cur + Number(row.total));
    }

    // Synthetic period end for complimentary orgs — line up with the calendar
    // month the rest of the billing UI uses so "Period ends in 3 weeks"
    // reads sanely without ever referencing a Stripe period.
    const periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
    const periodEndIso = periodEnd.toISOString();

    const items = await Promise.all(
      projects.map(async (p) => {
        const sub = p.organization_id ? subByOrg.get(p.organization_id) ?? null : null;
        const cust = p.organization_id ? customerByOrg.get(p.organization_id) ?? null : null;
        const teamDiagnoses = p.organization_id ? teamDiagnosesByOrg.get(p.organization_id) ?? 0 : 0;
        const u = usageByProject.get(p.id) ?? {
          reports: 0,
          fixes: 0,
          fixesSucceeded: 0,
          tokens: 0,
          diagnoses: 0,
        };
        const orgInfo = p.organization_id ? orgById.get(p.organization_id) ?? null : null;
        const isComplimentary = orgInfo?.billing_mode === 'complimentary';

        // The team's plan, by the rule every gate shares (org-billing.ts).
        const subPlanActive = !isComplimentary && isLive(sub?.status);
        const plan = await getPlan(
          planIdForOrganization({
            billingMode: orgInfo?.billing_mode,
            orgPlanId: orgInfo?.plan_id,
            liveSub: subPlanActive ? sub : null,
          }),
        );
        const limit = plan.included_reports_per_month;
        const diagnosesLimit = plan.included_diagnoses_per_month ?? null;
        // ADR 0063: see /stats — a free project on its own AI key is not capped.
        const hasOwnKey = !subPlanActive && (await projectHasOwnLlmKey(db, p.id));
        const byokUncapped = !isComplimentary && hasOwnKey;
        const liveSub = subPlanActive ? (sub as Parameters<typeof usageWindow>[0]) : null;
        const teamWindow = usageWindow(liveSub);

        // Effective spend cap, as the gate reads it: the live subscription's override, then the
        // plan default. An ended or leftover subscription's cap no longer counts.
        const spendCapUsd =
          (liveSub as { monthly_spend_cap_usd_override?: number | null } | null)?.monthly_spend_cap_usd_override ??
          plan.monthly_spend_cap_usd ??
          null;

        // For complimentary orgs without a real Stripe subscription, synthesize
        // a subscription view so the FE shows "Pro · active" (or whichever
        // tier the org is comp'd at) with a coherent period window. The
        // synthetic sub deliberately lacks Stripe ids so callers can detect
        // it and skip Stripe API calls.
        const effectiveSub = subPlanActive
          ? sub
          : isComplimentary && plan.id !== 'free_cloud' && plan.id !== 'hobby'
            ? {
                project_id: p.id,
                organization_id: p.organization_id ?? null,
                status: 'active',
                plan_id: plan.id,
                stripe_price_id: null,
                stripe_subscription_id: null,
                current_period_start: periodStart.toISOString(),
                current_period_end: periodEndIso,
                cancel_at_period_end: false,
                overage_subscription_item_id: null,
                synthetic: true,
              }
            : sub;

        return {
          project_id: p.id,
          organization_id: p.organization_id ?? null,
          project_name: p.name,
          // Both kept for FE backwards-compat: legacy `plan: 'free' | <price-id>` and the new tier object.
          plan: (plan.id === 'free_cloud' || plan.id === 'hobby') ? 'free' : (sub?.stripe_price_id ?? plan.id),
          tier: {
            id: plan.id,
            display_name: plan.display_name,
            monthly_price_usd: plan.monthly_price_usd,
            included_reports_per_month: plan.included_reports_per_month,
            overage_unit_amount_decimal: plan.overage_unit_amount_decimal,
            // Phase 2 — diagnoses metering fields.
            included_diagnoses_per_month: diagnosesLimit,
            overage_unit_amount_decimal_diagnoses: plan.overage_unit_amount_decimal_diagnoses ?? null,
            monthly_spend_cap_usd: spendCapUsd,
            retention_days: plan.retention_days,
            feature_flags: plan.feature_flags,
          },
          // `billing_interval` lets the console offer monthly ↔ annual in
          // Change plan. Annual base prices are the two *_ANNUAL env prices.
          subscription: effectiveSub
            ? {
                ...effectiveSub,
                // The team's subscription hangs on one of its apps, not always this one.
                ...(oneAppKey ? { project_id: p.id, stripe_subscription_id: null, overage_subscription_item_id: null } : {}),
                billing_interval: annualBasePriceIds().has(
                  (effectiveSub as { stripe_price_id?: string | null }).stripe_price_id ?? '',
                )
                  ? 'annual'
                  : 'monthly',
              }
            : effectiveSub,
          customer: oneAppKey ? null : cust,
          cancel_history_loss: p.organization_id ? cancelLossByOrg.get(p.organization_id) ?? null : null,
          // Surfaces the org-level posture so the FE can render the
          // "Complimentary account" badge and hide checkout/manage CTAs.
          billing_mode: orgInfo?.billing_mode ?? 'stripe',
          // Where the team's allowance window starts (usageWindow), for the card's pace and reset.
          period_start: teamWindow.start.toISOString(),
          usage: u,
          // Last 30 daily buckets of `reports_ingested` for this project,
          // oldest → newest. Drives the sparkline + "X reports / Y active days"
          // caption in the FE so the user can sanity-check a surprising
          // headline number ("why am I at 60k?") against the actual time
          // distribution. Always exactly 30 entries; days with no events
          // appear as `reports: 0` rather than gaps.
          usage_series: {
            days: dayKeys.map((day) => ({
              day,
              reports: seriesByProject.get(p.id)?.get(day) ?? 0,
            })),
          },
          // §2: actual LLM dollars spent this billing month, summed from
          // the persisted `llm_invocations.cost_usd` column. Rounded to four
          // decimals so a $0.0001 Haiku call is still visible.
          llm_cost_usd_this_month: Math.round((llmCostByProject.get(p.id) ?? 0) * 10000) / 10000,
          limit_reports: limit,
          // No exception for a given (complimentary) plan, because the ingest gate has none
          // (decideQuota). Every plan has unlimited reports today, so this is false for all.
          over_quota:
            limit !== null &&
            u.reports >= limit &&
            !plan.overage_price_lookup_key,
          // Share of the report limit, for a plan that has one.
          usage_pct: limit ? Math.round((u.reports / limit) * 100) : null,
          // Phase 2 — diagnoses metering fields. The quota is the team's:
          // `diagnoses_used` is every app in the team this month (pooled), while
          // `usage.diagnoses` stays this app's own share.
          diagnoses_used: teamDiagnoses,
          limit_diagnoses: diagnosesLimit,
          diagnoses_usage_pct: diagnosesLimit ? Math.round((teamDiagnoses / diagnosesLimit) * 100) : null,
          byok_uncapped: byokUncapped,
          // The gate's own answer: true exactly when the team's next diagnosis is refused, at the
          // allowance without overage or at the spend cap.
          over_diagnosis_quota: diagnosesStopped(
            {
              plan,
              used: teamDiagnoses,
              hasSubscription: subPlanActive,
              spendCapUsd,
              periodResetsAt: teamWindow.end.toISOString(),
              overageBillable: diagnosisOverageBillable(liveSub),
            },
            hasOwnKey,
          ),
          spend_cap_usd: spendCapUsd,
          alert_email: oneAppKey ? null : settingsByProject.get(p.id)?.alert_email ?? null,
        };
      }),
    );

    // Free Cloud quota for the legacy `free_limit_reports_per_month` key still
    // used by older FE builds. Pick the catalog value, fall back to env.
    const hobbyOrFreeCloud = planRows.find((pl) => pl.id === 'free_cloud') ?? planRows.find((pl) => pl.id === 'hobby');
    const freeLimit =
      hobbyOrFreeCloud?.included_reports_per_month ??
      Number(Deno.env.get('MUSHI_FREE_REPORTS_PER_MONTH') ?? '1000');
    const freeLimitDiagnoses = planRows.find((pl) => pl.id === 'free_cloud')?.included_diagnoses_per_month ?? 300;

    return c.json({
      ok: true,
      data: { projects: items, plans, free_limit_reports_per_month: freeLimit, free_limit_diagnoses_per_month: freeLimitDiagnoses },
    });
  });

  // =================================================================================
  // PUT /v1/admin/billing/spend-cap
  // Set or clear the team's monthly spend cap (USD). It is stored on the team's
  // subscription (billing_subscriptions.monthly_spend_cap_usd_override; one
  // subscription per team), so setting it from any app's card caps the whole
  // team's overage. It overrides the plan default in the diagnosis quota gate.
  // Accepts JWT and API keys with mcp:write scope so CLI `mushi billing cap` works.
  // =================================================================================
  app.put('/v1/admin/billing/spend-cap', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const body = await c.req.json().catch(() => null);

    if (!body || typeof body !== 'object') {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }
    const projectId = (body as Record<string, unknown>).project_id;
    const capRaw = (body as Record<string, unknown>).spend_cap_usd;

    if (typeof projectId !== 'string') {
      return c.json({ ok: false, error: 'project_id required' }, 400);
    }
    if (capRaw !== null && (typeof capRaw !== 'number' || capRaw < 0 || capRaw > 100000)) {
      return c.json({ ok: false, error: 'spend_cap_usd must be a number 0–100000 or null to clear' }, 400);
    }

    // Verify caller owns this project.
    const projectIdsForUser = await callerReachableProjectIds(c, db, userId);
    if (!projectIdsForUser.includes(projectId)) {
      return c.json({ ok: false, error: 'Not found' }, 404);
    }
    const capAccess = await assertTargetProjectAccess(c, db, userId, projectId);
    if (!capAccess.ok) return capAccess.response;
    const capForbidden = requireProjectAdmin(
      c,
      { organization_role: capAccess.role },
      'Only organization owners and admins can change the spend cap.',
    );
    if (capForbidden) return capForbidden;

    let capOrg: string | null;
    try {
      capOrg = await organizationIdForProject(db, projectId);
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) });
    }
    const capNotTeamAdmin = await requireTeamAdmin(c, db, userId, capOrg);
    if (capNotTeamAdmin) return capNotTeamAdmin;

    // The team's live subscription(s). `.select()` returns the rows touched,
    // so a team with no paid plan is caught without a second read.
    const { data: capped, error } = capOrg
      ? await db
          .from('billing_subscriptions')
          .update({ monthly_spend_cap_usd_override: capRaw ?? null })
          .eq('organization_id', capOrg)
          .in('status', ['active', 'trialing', 'past_due'])
          .select('stripe_subscription_id')
      : { data: [] as Array<{ stripe_subscription_id: string }>, error: null };

    if (error) return dbError(c, error);

    if ((capped?.length ?? 0) === 0) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NO_SUBSCRIPTION',
            message:
              'This team has no paid plan. The spend cap applies to metered ' +
              'billing on paid plans (Builder / Studio). Upgrade first, then set a cap.',
          },
        },
        409,
      );
    }

    return c.json({ ok: true, spend_cap_usd: capRaw ?? null });
  });

  // =================================================================================
  // PUT /v1/admin/billing/alert-email
  // Override the email address that receives 50% / 80% / 100% diagnosis alerts.
  // Accepts JWT and API keys with mcp:write scope.
  // =================================================================================
  app.put('/v1/admin/billing/alert-email', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const body = await c.req.json().catch(() => null);

    if (!body || typeof body !== 'object') {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }
    const projectId = (body as Record<string, unknown>).project_id;
    const emailRaw = (body as Record<string, unknown>).alert_email;

    if (typeof projectId !== 'string') {
      return c.json({ ok: false, error: 'project_id required' }, 400);
    }
    if (emailRaw !== null && typeof emailRaw !== 'string') {
      return c.json({ ok: false, error: 'alert_email must be a string or null' }, 400);
    }
    const trimmed = typeof emailRaw === 'string' ? emailRaw.trim() : '';
    if (trimmed.length > 320) {
      return c.json({ ok: false, error: 'alert_email too long' }, 400);
    }
    if (trimmed.length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return c.json({ ok: false, error: 'Invalid email address' }, 400);
    }

    const projectIdsForUser = await callerReachableProjectIds(c, db, userId);
    if (!projectIdsForUser.includes(projectId)) {
      return c.json({ ok: false, error: 'Not found' }, 404);
    }
    const emailAccess = await assertTargetProjectAccess(c, db, userId, projectId);
    if (!emailAccess.ok) return emailAccess.response;
    const emailForbidden = requireProjectAdmin(
      c,
      { organization_role: emailAccess.role },
      'Only organization owners and admins can change where quota alerts go.',
    );
    if (emailForbidden) return emailForbidden;
    // Quota alerts are the team's (one pooled quota): its owners and admins choose where they go.
    const emailNotTeamAdmin = await requireTeamAdmin(c, db, userId, await organizationIdForProject(db, projectId));
    if (emailNotTeamAdmin) return emailNotTeamAdmin;

    const { error } = await db
      .from('project_settings')
      .upsert(
        { project_id: projectId, alert_email: trimmed.length > 0 ? trimmed : null },
        { onConflict: 'project_id' },
      );

    if (error) return dbError(c, error);

    return c.json({ ok: true, alert_email: trimmed.length > 0 ? trimmed : null });
  });

}
