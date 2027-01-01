import { storeStorageSecrets } from '../../_shared/storage-secrets.ts';
import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts'

import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { currentRegion } from '../../_shared/region.ts';
import { getStorageAdapter, getStorageAdapterForHealthCheck, invalidateStorageCache } from '../../_shared/storage.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { logAudit } from '../../_shared/audit.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { holdReviewDateOk } from '../../_shared/legal-hold.ts';
import { requireEeLicense } from '../../_shared/ee-gate.ts';
import { logAntiGamingEvent } from '../../_shared/telemetry.ts';
import {
  createBillingPortalSession,
  createCheckoutSession,
  createCustomer,
  listInvoices,
  stripeFromEnv,
  type CheckoutLineItem,
} from '../../_shared/stripe.ts';
import { getPlan } from '../../_shared/plans.ts';
import { orgCustomer, organizationIdForProject, resolveProjectBilling } from '../../_shared/org-billing.ts';
import { withIdempotency } from '../../_shared/idempotency.ts';
import { notifyOperator } from '../../_shared/operator-notify.ts';
import { askSupport, ownSupportEmail, SERVER_PERSON, SUPPORT_URL } from '../../_shared/support.ts';
import { blocksNewCheckout, isSalesLedPlan, retiredPlanCheckoutError, salesLedCheckoutError } from '../../_shared/billing-rules.ts';
import {
  assertTargetProjectAccess,
  callerCanAccessProject,
  dbError,
  enumerateAccessibleProjectIds,
  memberTeams,
  ownedProjectIds,
  requireTeamAdmin,
  requireProjectAdmin,
  resolveOwnedProject,
} from '../shared.ts';
import { isProjectStorageSecretRef, storageSecretPrefix } from '../../_shared/vault-ref.ts';
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts';
import { requireSuperAdmin } from '../../_shared/super-admin.ts';
import { resolveActiveEntitlement } from '../../_shared/entitlements.ts';
import { resolveProjectRetention } from '../../_shared/retention-policy.ts';
import { latestEvidenceByControl } from '../../_shared/soc2-controls.ts';
import { antiGamingListScope, requestedOwnedProject } from '../../_shared/anti-gaming-scope.ts';
import { canManageDataGovernance, manageableProjectIds } from '../../_shared/data-governance-role.ts';
import { readReporterUpdateFunnel, type FunnelNotificationRow, type ReporterUpdateFunnel } from '../../_shared/reporter-update-funnel.ts';
import { projectOrgRow } from '../../_shared/project-org.ts';
import { clientIpOf } from '../../_shared/edge-proxy.ts';
import { asRead } from '../../_shared/request-write-scope.ts';
import { tracesPending, tracesWaitingText } from '../../_shared/trace-deletions.ts';

const SUPPORT_CATEGORIES = ['billing', 'bug', 'feature', 'other'] as const;

/** Reporter updates stats: the newest rows read for the funnel and the by-type split. */
const STATS_SAMPLE = 500;
type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

interface ContactBody {
  project_id?: string | null;
  subject?: string;
  body?: string;
  category?: string;
}

const RATE_LIMIT_PER_HOUR = 5;

/**
 * Retention windows, legal hold and residency pins decide what the nightly
 * sweep deletes and where data lives, so only org owners and admins (or a
 * project's direct owner) may change them. Members and viewers keep read
 * access. Returns the 403 to send, or null when the caller may write.
 */
async function requireDataGovernanceRole(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
  what: string,
): Promise<Response | null> {
  const access = await callerCanAccessProject(c, db, userId, projectId);
  if (!access.allowed) {
    return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not your project' } }, 403);
  }
  if (canManageDataGovernance(access.role)) return null;
  return c.json(
    {
      ok: false,
      error: {
        code: 'FORBIDDEN',
        message: `Only team owners and admins can change ${what}. Ask one of them to make this change.`,
      },
    },
    403,
  );
}

/**
 * The apps of the chosen team, or only the app the console names when it is one of them: the sidebar
 * counts have already looked that one up, so the red number costs no read of its own (shell-read-budget).
 */
async function antiGamingApps(c: Context, db: ReturnType<typeof getServiceClient>, userId: string): Promise<string[]> {
  if (c.req.query('project_id') || c.req.header('x-mushi-project-id')) {
    const named = await resolveOwnedProject(c, db, userId);
    if ('project' in named) return [named.project.id];
  }
  return enumerateAccessibleProjectIds(c, db, userId);
}

/**
 * Two project lists here (2026-12-24). enumerateAccessibleProjectIds: what a page lists, counts or adds up
 * covers the apps of the team the console has chosen. ownedProjectIds: whether the caller may act on one
 * named app or row, or an answer about the person in every team (their support tickets).
 */
export function registerAdminOpsRoutes(app: Hono<{ Variables: Variables }>): void {
  // GET /v1/admin/anti-gaming/stats — AntiGamingStatusBanner posture data.
  app.get('/v1/admin/anti-gaming/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      hasIngest: false,
      trackedDevices: 0,
      flaggedDevices: 0,
      crossAccountDevices: 0,
      totalReports: 0,
      eventsLast24h: 0,
      velocityEvents24h: 0,
      multiAccountEvents24h: 0,
      manualFlags24h: 0,
      lastEventAt: null as string | null,
      topPriority: 'no_project' as
        | 'no_project' | 'cross_account' | 'flagged' | 'velocity' | 'waiting' | 'clean',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await enumerateAccessibleProjectIds(c, db, userId)
    if (projectIds.length === 0) return c.json({ ok: true, data: empty })

    // Describe the project the console has active. Falling back to the oldest
    // owned project only when none was sent (or it is not the caller's) — it
    // used to be the oldest always, so tiles disagreed with the device list.
    const requestedPid = requestedOwnedProject(
      projectIds,
      c.req.query('project_id'),
      c.req.header('x-mushi-project-id'),
    )
    const projectQuery = db.from('projects').select('id, name')
    const projectRes = requestedPid
      ? await projectQuery.eq('id', requestedPid).maybeSingle()
      : await projectQuery
          .in('id', projectIds)
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle()
    const pid = projectRes.data?.id ?? projectIds[0]
    const projectName = projectRes.data?.name ?? null

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

    const [devicesRes, events24hRes, lastEventRes, reportsRes] = await Promise.all([
      db.from('reporter_devices')
        .select('id, flagged_as_suspicious, cross_account_flagged, report_count')
        .eq('project_id', pid)
        .limit(1000),
      db.from('anti_gaming_events')
        .select('id, event_type')
        .eq('project_id', pid)
        .gte('created_at', since24h),
      db.from('anti_gaming_events')
        .select('created_at')
        .eq('project_id', pid)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db.from('reports')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid),
    ])

    const devices = devicesRes.data ?? []
    const events24h = events24hRes.data ?? []
    const flaggedDevices = devices.filter((d) => d.flagged_as_suspicious).length
    const crossAccountDevices = devices.filter((d) => d.cross_account_flagged).length
    const totalReports = reportsRes.count ?? 0
    const velocityEvents24h = events24h.filter((e) => e.event_type === 'velocity_anomaly').length
    const multiAccountEvents24h = events24h.filter((e) => e.event_type === 'multi_account').length
    const manualFlags24h = events24h.filter((e) => e.event_type === 'manual_flag').length
    const lastEventAt = lastEventRes.data?.created_at ?? null

    let topPriority: typeof empty.topPriority = 'clean'
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (crossAccountDevices > 0) {
      topPriority = 'cross_account'
      topPriorityLabel = `${crossAccountDevices} device${crossAccountDevices === 1 ? '' : 's'} flagged for cross-account abuse — review now.`
      topPriorityTo = '/anti-gaming?filter=flagged'
    } else if (flaggedDevices > 0) {
      topPriority = 'flagged'
      topPriorityLabel = `${flaggedDevices} suspicious device${flaggedDevices === 1 ? '' : 's'} flagged — review before unflagging.`
      topPriorityTo = '/anti-gaming?filter=flagged'
    } else if (velocityEvents24h > 0) {
      topPriority = 'velocity'
      topPriorityLabel = `${velocityEvents24h} velocity anomaly${velocityEvents24h === 1 ? '' : 'ies'} in the last 24h.`
      topPriorityTo = '/anti-gaming?tab=events'
    } else if (devices.length === 0) {
      topPriority = 'waiting'
      topPriorityLabel = 'No devices tracked yet — install the SDK to begin anti-gaming monitoring.'
      topPriorityTo = '/onboarding'
    } else {
      topPriorityLabel = `${devices.length} device${devices.length === 1 ? '' : 's'} tracked — no abuse patterns detected.`
      topPriorityTo = '/anti-gaming'
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName,
        projectCount: projectIds.length,
        hasIngest: totalReports > 0,
        trackedDevices: devices.length,
        flaggedDevices,
        crossAccountDevices,
        totalReports,
        eventsLast24h: events24h.length,
        velocityEvents24h,
        multiAccountEvents24h,
        manualFlags24h,
        lastEventAt,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  app.get('/v1/admin/anti-gaming/devices', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await antiGamingApps(c, db, userId);
    const flagged = c.req.query('flagged') === 'true';
    // count_only=1 powers the sidebar badge — the Layout only needs the
    // number of flagged devices, not the full row payload. Skipping the
    // 200-row select trims sidebar refresh cost from ~30 KB to a single
    // count() round-trip per project group.
    const countOnly = c.req.query('count_only') === '1';

    if (projectIds.length === 0) {
      return countOnly
        ? c.json({ ok: true, data: { count: 0 } })
        : c.json({ ok: true, data: { devices: [] } });
    }

    // The active project only, the same scope as the page's list and tiles.
    // nav-meta sends it in the X-Mushi-Project-Id header, not the query.
    const scope = antiGamingListScope(
      projectIds,
      c.req.query('project_id'),
      c.req.header('x-mushi-project-id'),
    );

    if (countOnly) {
      let cq = db
        .from('reporter_devices')
        .select('id', { count: 'exact', head: true })
        .in('project_id', scope);
      if (flagged) cq = cq.eq('flagged_as_suspicious', true);
      const { count, error: countErr } = await cq;
      if (countErr) return dbError(c, countErr);
      return c.json({ ok: true, data: { count: count ?? 0 } });
    }

    // The page sends the active project so the list matches the KPI tiles.
    let q = db
      .from('reporter_devices')
      .select('*')
      .in('project_id', scope)
      .order('updated_at', { ascending: false })
      .limit(200);
    if (flagged) q = q.eq('flagged_as_suspicious', true);
    const { data, error } = await q;
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { devices: data ?? [] } });
  });

  app.get('/v1/admin/anti-gaming/events', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { events: [] } });

    const eventType = c.req.query('event_type');
    const limit = Math.min(Number(c.req.query('limit') ?? 200), 500);

    let query = db
      .from('anti_gaming_events')
      .select('*')
      .in('project_id', antiGamingListScope(projectIds, c.req.query('project_id'), c.req.header('x-mushi-project-id')))
      .order('created_at', { ascending: false })
      .limit(limit);
    if (eventType) query = query.eq('event_type', eventType);

    const { data, error } = await query;
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { events: data ?? [] } });
  });

  app.post('/v1/admin/anti-gaming/devices/:id/flag', jwtAuth, async (c) => {
    const id = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const body = await c.req.json().catch(() => ({}));
    const reason = (body.reason as string | undefined)?.trim() ?? 'Manual flag from admin console';
    const db = getServiceClient();
    const projectIds = await ownedProjectIds(db, userId);
    if (projectIds.length === 0)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Device not found' } }, 404);

    const { data: device, error: fetchErr } = await db
      .from('reporter_devices')
      .select('project_id, device_fingerprint, reporter_tokens')
      .eq('id', id)
      .in('project_id', projectIds)
      .single();
    if (fetchErr || !device)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Device not found' } }, 404);

    const { error } = await db
      .from('reporter_devices')
      .update({ flagged_as_suspicious: true, flag_reason: reason })
      .eq('id', id);
    if (error) return dbError(c, error);

    await logAntiGamingEvent(db, {
      projectId: device.project_id,
      reporterTokenHash: device.reporter_tokens?.[0] ?? 'unknown',
      deviceFingerprint: device.device_fingerprint,
      eventType: 'manual_flag',
      reason,
    });
    return c.json({ ok: true, data: { id, flagged: true } });
  });

  app.post('/v1/admin/anti-gaming/devices/:id/unflag', jwtAuth, async (c) => {
    const id = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await ownedProjectIds(db, userId);
    if (projectIds.length === 0)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Device not found' } }, 404);

    const { data: device, error: fetchErr } = await db
      .from('reporter_devices')
      .select('project_id, device_fingerprint, reporter_tokens')
      .eq('id', id)
      .in('project_id', projectIds)
      .single();
    if (fetchErr || !device)
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Device not found' } }, 404);

    const { error } = await db
      .from('reporter_devices')
      // The tokens seen so far are reviewed: only new ones count toward the
      // next flag, so the device is not re-flagged by its very next report.
      .update({
        flagged_as_suspicious: false,
        flag_reason: null,
        cross_account_flagged: false,
        reviewed_token_count: (device.reporter_tokens ?? []).length,
      })
      .eq('id', id);
    if (error) return dbError(c, error);

    await logAntiGamingEvent(db, {
      projectId: device.project_id,
      reporterTokenHash: device.reporter_tokens?.[0] ?? 'unknown',
      deviceFingerprint: device.device_fingerprint,
      eventType: 'unflag',
      reason: 'Manual unflag from admin console',
    });
    return c.json({ ok: true, data: { id, unflagged: true } });
  });

  // "This is me" (live walk 2026-12-01): the owner's own script or test rig.
  // A trusted device is never flagged again, so it stops lighting the red dot
  // (anti-gaming.ts deviceTrusted). `{ trusted: false }` undoes it.
  app.post('/v1/admin/anti-gaming/devices/:id/trust', jwtAuth, async (c) => {
    const id = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const body = await c.req.json().catch(() => ({}));
    const trusted = body?.trusted !== false;
    const db = getServiceClient();
    const projectIds = await ownedProjectIds(db, userId);
    const { data: device } = projectIds.length
      ? await db.from('reporter_devices').select('project_id, device_fingerprint, reporter_tokens').eq('id', id).in('project_id', projectIds).maybeSingle()
      : { data: null };
    if (!device) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Device not found' } }, 404);
    const patch = trusted
      ? { trusted_at: new Date().toISOString(), trusted_by: userId, flagged_as_suspicious: false, cross_account_flagged: false, flag_reason: null, reviewed_token_count: (device.reporter_tokens ?? []).length }
      : { trusted_at: null, trusted_by: null, reviewed_token_count: (device.reporter_tokens ?? []).length };
    const { error } = await db.from('reporter_devices').update(patch).eq('id', id);
    if (error) return dbError(c, error);
    await logAntiGamingEvent(db, {
      projectId: device.project_id,
      reporterTokenHash: device.reporter_tokens?.[0] ?? 'unknown',
      deviceFingerprint: device.device_fingerprint,
      eventType: trusted ? 'unflag' : 'manual_flag',
      reason: trusted ? "Marked as the owner's own client: never flagged again" : "No longer marked as the owner's own client",
    });
    return c.json({ ok: true, data: { id, trusted } });
  });

  app.get('/v1/admin/notifications/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      total: 0,
      unread: 0,
      last24h: 0,
      lastNotificationAt: null as string | null,
      daysSinceLastNotification: null as number | null,
      byType: {} as Record<string, number>,
      notificationsEnabled: false,
      fixFailedCount: 0,
      /** Reports told / opened / replied over the same window; null when the replies could not be read. */
      funnel: null as ReporterUpdateFunnel | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'disabled'
        | 'unread_backlog'
        | 'no_messages'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    // The list below is the latest STATS_SAMPLE updates; Sent and Not opened
    // are exact counts (live walk 2026-12-01: "Total 500 · Unread 500" was
    // the row cap, not the total).
    const notifCount = () =>
      db.from('reporter_notifications').select('id', { count: 'exact', head: true }).eq('project_id', project.id);
    const [{ data: settings }, { data: rows, error }, totalRes, unreadRes, heldRes] = await Promise.all([
      db
        .from('project_settings')
        .select('reporter_notifications_enabled')
        .eq('project_id', project.id)
        .maybeSingle(),
      db
        .from('reporter_notifications')
        .select('notification_type, read_at, created_at, status, report_id')
        .eq('project_id', project.id)
        .order('created_at', { ascending: false })
        .limit(STATS_SAMPLE),
      notifCount(),
      // The same rule as the Sent tab's unread filter and Mark all read: sent and not opened.
      notifCount().is('read_at', null).eq('status', 'sent'),
      notifCount().eq('status', 'held'),
    ]);

    if (error) return dbError(c, error);

    const list = rows ?? [];
    const funnel = await readReporterUpdateFunnel(db, list as FunnelNotificationRow[]);
    const byType: Record<string, number> = {};
    let unread = 0;
    let held = 0;
    let last24h = 0;
    let fixFailedCount = 0;
    for (const row of list) {
      const t = row.notification_type as string;
      byType[t] = (byType[t] ?? 0) + 1;
      if (t === 'fix_failed') fixFailedCount += 1;
      // Held Outbox rows have not reached the reporter, so they are not an
      // unread backlog (which would wrongly suggest the SDK stopped polling).
      if (row.status === 'held') held += 1;
      else if (row.status !== 'discarded' && !row.read_at) unread += 1;
      if ((row.created_at as string) >= since24h) last24h += 1;
    }

    // Exact when the counts read; else the sample's own tally (never worse than before).
    const total = totalRes.error || totalRes.count == null ? list.length : totalRes.count;
    if (!unreadRes.error && unreadRes.count != null) unread = unreadRes.count;
    if (!heldRes.error && heldRes.count != null) held = heldRes.count;

    const lastNotificationAt = (list[0]?.created_at as string | undefined) ?? null;
    const daysSinceLastNotification = lastNotificationAt
      ? Math.floor((Date.now() - new Date(lastNotificationAt).getTime()) / (24 * 60 * 60 * 1000))
      : null;
    const notificationsEnabled = !!(settings as { reporter_notifications_enabled?: boolean } | null)
      ?.reporter_notifications_enabled;

    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (!notificationsEnabled) {
      topPriority = 'disabled';
      topPriorityLabel =
        'Answers to reporters are off, so people who report a bug never hear back in the widget. Turn them on in Setup.';
      topPriorityTo = '/notifications?tab=setup';
    } else if (unread > 0) {
      topPriority = 'unread_backlog';
      topPriorityLabel = `${unread} update${unread === 1 ? '' : 's'} not opened yet. Reporters see them the next time they open the widget.`;
      topPriorityTo = '/notifications?tab=inbox&show=unread';
    } else if (total === 0) {
      topPriority = 'no_messages';
      topPriorityLabel =
        'No updates sent to reporters yet. One goes out when a reported bug is diagnosed or fixed.';
      topPriorityTo = '/notifications?tab=setup';
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${total} sent · ${last24h} in 24h · all opened · last one ${daysSinceLastNotification === 0 ? 'today' : daysSinceLastNotification != null ? `${daysSinceLastNotification}d ago` : '—'}.`;
      topPriorityTo = '/notifications?tab=inbox';
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: project.id as string,
        projectName: (project.name as string | null) ?? null,
        total,
        /** True when byType, last24h and the funnel count only the latest STATS_SAMPLE updates. */
        sampled: total > list.length,
        sampleSize: STATS_SAMPLE,
        unread,
        held,
        last24h,
        lastNotificationAt,
        daysSinceLastNotification,
        byType,
        notificationsEnabled,
        fixFailedCount,
        funnel,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/notifications', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const type = c.req.query('type');
    const onlyUnread = c.req.query('unread') === '1';
    const countOnly = c.req.query('count_only') === '1';

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: countOnly ? { unread_count: 0 } : { notifications: [] },
        }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    if (countOnly) {
      let countQuery = db
        .from('reporter_notifications')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', project.id);
      if (type) countQuery = countQuery.eq('notification_type', type);
      if (onlyUnread) countQuery = countQuery.is('read_at', null).eq('status', 'sent');
      const { count, error } = await countQuery;
      if (error) return dbError(c, error);
      return c.json({ ok: true, data: { unread_count: count ?? 0 } });
    }

    const limit = Math.min(Number(c.req.query('limit') ?? 200), 500);
    let query = db
      .from('reporter_notifications')
      .select('*')
      .eq('project_id', project.id)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (type) query = query.eq('notification_type', type);
    // Unread = sent and not read, the same rule as the stats badge: held
    // Outbox rows have not reached the reporter, discarded ones never will.
    if (onlyUnread) query = query.is('read_at', null).eq('status', 'sent');

    const { data, error } = await query;
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { notifications: data ?? [] } });
  });

  app.post('/v1/admin/notifications/:id/read', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const notifId = c.req.param('id')!;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { error } = await db
      .from('reporter_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', notifId)
      .eq('project_id', project.id);
    if (error) return dbError(c, error);
    return c.json({ ok: true });
  });

  app.post('/v1/admin/notifications/read-all', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { error, count } = await db
      .from('reporter_notifications')
      .update({ read_at: new Date().toISOString() }, { count: 'exact' })
      .eq('project_id', project.id)
      .is('read_at', null)
      // Only sent rows: a held Outbox row must not be stamped read before it
      // is released, and the count must match the badge.
      .eq('status', 'sent');
    if (error) return dbError(c, error);
    await logAudit(db, project.id, userId, 'settings.updated', 'notifications', undefined, {
      marked_read: count ?? 0,
    });
    return c.json({ ok: true, data: { marked_read: count ?? 0 } });
  });

  // ============================================================
  // SOC 2 Type 1
  // ============================================================
  app.get('/v1/admin/compliance/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const GDPR_SLA_DAYS = 30;
    const OVERDUE_THRESHOLD_DAYS = GDPR_SLA_DAYS - 9;

    const empty = {
      projectId: null as string | null,
      projectName: null as string | null,
      soc2Entitlement: false,
      planId: 'hobby',
      planDisplayName: 'Hobby',
      projectCount: 0,
      controlsTotal: 0,
      controlsPass: 0,
      controlsWarn: 0,
      controlsFail: 0,
      openDsars: 0,
      overdueDsars: 0,
      atRiskDsars: 0,
      legalHoldCount: 0,
      policiesCount: 0,
      latestEvidenceAt: null as string | null,
      evidenceNeverGenerated: true,
      currentRegion: currentRegion(),
      activeProjectRegion: null as string | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'upgrade_required'
        | 'failing_controls'
        | 'dsar_overdue'
        | 'no_evidence'
        | 'at_risk'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const entitlement = await resolveActiveEntitlement(c);
    const plan = entitlement?.plan;
    const soc2Entitlement = entitlement?.hasFeature('soc2') ?? false;

    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);

    const [{ data: evidenceRows }, { data: dsarRows }, { data: policyRows }, { data: residencyRow }] =
      await Promise.all([
        db
          .from('soc2_evidence')
          .select('project_id, control, status, generated_at')
          .in('project_id', projectIds)
          .order('generated_at', { ascending: false })
          .limit(500),
        db
          .from('data_subject_requests')
          .select('status, created_at')
          .in('project_id', projectIds),
        db
          .from('project_retention_policies')
          .select('project_id, legal_hold')
          .in('project_id', projectIds),
        db
          .from('projects')
          .select('data_residency_region')
          .eq('id', project.id)
          .maybeSingle(),
      ]);

    // Ids relabelled on 2026-12-02 map onto their new id, so old and new rows
    // form one history per control.
    const latestByControl = latestEvidenceByControl(
      (evidenceRows ?? []) as Array<{ project_id: string; control: string; status: string; generated_at: string }>,
    );

    let controlsPass = 0;
    let controlsWarn = 0;
    let controlsFail = 0;
    let latestEvidenceAt: string | null = null;
    for (const ev of latestByControl) {
      if (ev.status === 'pass') controlsPass += 1;
      else if (ev.status === 'warn') controlsWarn += 1;
      else if (ev.status === 'fail') controlsFail += 1;
      if (!latestEvidenceAt || ev.generated_at > latestEvidenceAt) {
        latestEvidenceAt = ev.generated_at;
      }
    }

    const now = Date.now();
    const daysSince = (iso: string) =>
      Math.max(0, Math.floor((now - new Date(iso).getTime()) / (24 * 60 * 60 * 1000)));

    let openDsars = 0;
    let overdueDsars = 0;
    let atRiskDsars = 0;
    for (const d of dsarRows ?? []) {
      const status = d.status as string;
      if (status === 'completed' || status === 'rejected') continue;
      openDsars += 1;
      const age = daysSince(d.created_at as string);
      if (age >= OVERDUE_THRESHOLD_DAYS) overdueDsars += 1;
      else if (age >= 14) atRiskDsars += 1;
    }

    const policies = policyRows ?? [];
    const legalHoldCount = policies.filter((p) => p.legal_hold).length;

    const projectName = project.name as string;
    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = '/compliance';

    if (!soc2Entitlement) {
      topPriority = 'upgrade_required';
      topPriorityLabel = `${plan?.display_name ?? 'Hobby'} on ${projectName} does not include the compliance pack — upgrade for evidence vault and DSAR tooling.`;
      topPriorityTo = '/billing?tab=plans';
    } else if (controlsFail > 0) {
      topPriority = 'failing_controls';
      topPriorityLabel = `${controlsFail} control${controlsFail === 1 ? '' : 's'} failing evidence — remediate before your next audit.`;
      topPriorityTo = '/compliance?tab=evidence';
    } else if (overdueDsars > 0) {
      topPriority = 'dsar_overdue';
      topPriorityLabel = `${overdueDsars} DSAR${overdueDsars === 1 ? '' : 's'} past the 30-day SLA — assign owners on the DSARs tab.`;
      topPriorityTo = '/compliance?tab=dsars';
    } else if (latestByControl.length === 0) {
      topPriority = 'no_evidence';
      topPriorityLabel = 'No SOC 2 evidence generated yet — click Refresh evidence to run the nightly sweep.';
      topPriorityTo = '/compliance?tab=evidence';
    } else if (controlsWarn > 0 || atRiskDsars > 0) {
      topPriority = 'at_risk';
      topPriorityLabel = `${controlsWarn} control warning${controlsWarn === 1 ? '' : 's'}${atRiskDsars > 0 ? ` · ${atRiskDsars} DSAR${atRiskDsars === 1 ? '' : 's'} approaching SLA` : ''}.`;
      topPriorityTo = controlsWarn > 0 ? '/compliance?tab=evidence' : '/compliance?tab=dsars';
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${controlsPass}/${latestByControl.length} controls passing · ${openDsars} open DSAR${openDsars === 1 ? '' : 's'} on ${projectName}.`;
      topPriorityTo = '/compliance?tab=overview';
    }

    return c.json({
      ok: true,
      data: {
        projectId: project.id,
        projectName,
        soc2Entitlement,
        planId: plan?.id ?? 'hobby',
        planDisplayName: plan?.display_name ?? 'Hobby',
        projectCount: projectIds.length,
        controlsTotal: latestByControl.length,
        controlsPass,
        controlsWarn,
        controlsFail,
        openDsars,
        overdueDsars,
        atRiskDsars,
        legalHoldCount,
        policiesCount: policies.length,
        latestEvidenceAt,
        evidenceNeverGenerated: latestByControl.length === 0,
        currentRegion: currentRegion(),
        activeProjectRegion: (residencyRow?.data_residency_region as string | null) ?? null,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/compliance/retention', jwtAuth, requireEeLicense('retention'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { policies: [] } });

    const [{ data, error }, manageable] = await Promise.all([
      db.from('project_retention_policies').select('*').in('project_id', projectIds),
      manageableProjectIds(db, userId, projectIds),
    ]);
    if (error) return dbError(c, error);
    const policies = (data ?? []).map((row) => ({
      ...row,
      can_manage: manageable.has(row.project_id as string),
    }));
    return c.json({ ok: true, data: { policies } });
  });

  app.put('/v1/admin/compliance/retention/:projectId', jwtAuth, requireEeLicense('retention'), async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('projectId')!;
    const db = getServiceClient();
    const denied = await requireDataGovernanceRole(c, db, userId, projectId, 'retention or legal hold');
    if (denied) return denied;

    const body = await c.req.json().catch(() => ({}));
    const updates: Record<string, unknown> = { project_id: projectId };
    for (const k of [
      'reports_retention_days',
      'audit_retention_days',
      'llm_traces_retention_days',
      'byok_audit_retention_days',
      'legal_hold',
      'legal_hold_reason',
      'legal_hold_review_at',
    ]) {
      if (k in body) updates[k] = body[k];
    }
    // A legal hold needs a reason and a review date at most 6 months away
    // (legal review L1, rule 7). The database enforces the same rule.
    if (updates.legal_hold === true) {
      const reason = typeof updates.legal_hold_reason === 'string' ? updates.legal_hold_reason.trim() : '';
      const review = typeof updates.legal_hold_review_at === 'string' ? updates.legal_hold_review_at : '';
      if (!reason) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Say why this app is on legal hold.' } }, 400);
      }
      if (!holdReviewDateOk(review)) {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Pick a review date for the hold, at most 6 months from today.' } },
          400,
        );
      }
      updates.legal_hold_reason = reason.slice(0, 1000);
    } else if ('legal_hold_review_at' in updates) {
      // Extending a hold: the date changes, the hold stays on.
      if (!holdReviewDateOk(updates.legal_hold_review_at)) {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Pick a review date for the hold, at most 6 months from today.' } },
          400,
        );
      }
      const { data: current, error: holdErr } = await db
        .from('project_retention_policies')
        .select('legal_hold')
        .eq('project_id', projectId)
        .maybeSingle();
      if (holdErr) return dbError(c, holdErr);
      if (!current?.legal_hold || updates.legal_hold === false) {
        return c.json({ ok: false, error: { code: 'NOT_ON_HOLD', message: 'This app is not on legal hold, so there is no review date to change.' } }, 409);
      }
    }
    // Audit records are kept at least 365 days (ADR 0090); the retention
    // cron never prunes them sooner, so a shorter value is refused here.
    if ('audit_retention_days' in updates) {
      const days = Number(updates.audit_retention_days);
      if (!Number.isInteger(days) || days < 365) {
        return c.json(
          { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Audit log retention is at least 365 days. Choose 365 or more.' } },
          400,
        );
      }
    }

    // Audit first (ADR 0090): retention and legal hold decide what is deleted.
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'compliance.retention.updated',
      resourceType: 'project_retention_policies',
      resourceId: projectId,
      metadata: updates,
    });
    if (refused) return refused;

    const { error } = await db
      .from('project_retention_policies')
      .upsert(updates, { onConflict: 'project_id' });
    if (error) return dbError(c, error);
    return c.json({ ok: true });
  });

  // ----------------------------------------------------------------
  // /v1/admin/retention-status — "when does the next sweep run, and
  // what would it delete from my projects right now?"
  //
  // Why this exists: the daily retention-sweep edge function actually
  // honors `pricing_plans.retention_days` (M2 from the QA report).
  // Customers need a self-service way to see (a) the resolved window
  // per project, (b) the last successful sweep time, (c) a preview
  // of how many `reports` rows are currently older than their cutoff.
  // The Billing/Settings page renders this so the SOC 2 reviewer or
  // a compliance auditor can confirm "yes, my 90-day plan is being
  // enforced".
  //
  // Read shape:
  //   {
  //     projects: [{
  //       project_id, retention_days, plan_id, source: 'override'|'plan'|'fallback',
  //       legal_hold, expired_count, oldest_at, last_swept_at, last_deleted_count
  //     }],
  //     next_sweep_at: ISO timestamp,
  //     last_run: { started_at, finished_at, status, rows_affected } | null,
  //   }
  // ----------------------------------------------------------------
  app.get('/v1/admin/retention-status', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { projects: [], next_sweep_at: null, last_run: null } });
    }

    const { data: lastRun } = await db
      .from('cron_runs')
      .select('id, started_at, finished_at, status, rows_affected, metadata')
      .eq('job_name', 'retention-sweep')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const now = Date.now();
    const result = await Promise.all(
      projectIds.map(async (pid) => {
        // The same resolver the sweep uses, so this page can never show a
        // window the sweep does not honour (it showed 7 days for the pro org
        // while the sweep deleted on that 7-day window — both were wrong).
        const { retention_days, plan_id, source, legal_hold } = await resolveProjectRetention(db, pid);

        const cutoffIso = new Date(now - retention_days * 24 * 60 * 60 * 1000).toISOString();

        const [{ count: expiredCount }, { data: oldestRow }, { data: lastSweep }] =
          await Promise.all([
            db
              .from('reports')
              .select('id', { count: 'exact', head: true })
              .eq('project_id', pid)
              .lt('created_at', cutoffIso),
            db
              .from('reports')
              .select('created_at')
              .eq('project_id', pid)
              .order('created_at', { ascending: true })
              .limit(1)
              .maybeSingle(),
            db
              .from('audit_logs')
              .select('created_at, metadata')
              .eq('project_id', pid)
              .eq('action', 'retention.sweep')
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle(),
          ]);

        const lastSweepMeta = (lastSweep?.metadata ?? null) as Record<string, unknown> | null;

        return {
          project_id: pid,
          retention_days,
          plan_id,
          source,
          legal_hold,
          expired_count: expiredCount ?? 0,
          oldest_at: oldestRow?.created_at ?? null,
          last_swept_at: lastSweep?.created_at ?? null,
          last_deleted_count:
            typeof lastSweepMeta?.deleted_count === 'number'
              ? (lastSweepMeta.deleted_count as number)
              : null,
        };
      }),
    );

    // Cron runs daily at 03:00 UTC — compute the next firing in absolute time
    // so the Billing UI can render "next sweep in 3h 12m" without doing the
    // cron math client-side.
    const next = new Date();
    next.setUTCHours(3, 0, 0, 0);
    if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);

    return c.json({
      ok: true,
      data: {
        projects: result,
        next_sweep_at: next.toISOString(),
        last_run: lastRun ?? null,
      },
    });
  });

  app.get('/v1/admin/compliance/dsars', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { requests: [] } });

    const { data, error } = await db
      .from('data_subject_requests')
      .select('*')
      .in('project_id', projectIds)
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) return dbError(c, error);
    const requests = (data ?? []) as Array<{ id: string; status: string }>;
    // The requests still show when the count cannot be read; the PATCH below then refuses to complete one.
    const waiting = await tracesPending(db, requests.filter((r) => r.status === 'in_progress').map((r) => r.id)).catch((err) => {
      log.error('dsar_traces_pending_failed', { err: errorForLog(err) });
      return new Map<string, number>();
    });
    return c.json({ ok: true, data: { requests: requests.map((r) => (waiting.has(r.id) ? { ...r, traces_pending: waiting.get(r.id) } : r)) } });
  });

  app.post('/v1/admin/compliance/dsars', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const body = await c.req.json().catch(() => ({}));
    const projectId = body.projectId as string | undefined;
    const requestType = body.request_type as string | undefined;
    const subjectEmail = body.subject_email as string | undefined;
    if (!projectId || !requestType || !subjectEmail) {
      return c.json(
        {
          ok: false,
          error: { code: 'VALIDATION', message: 'projectId, request_type, subject_email required' },
        },
        400,
      );
    }
    const projectIds = await ownedProjectIds(db, userId);
    if (!projectIds.includes(projectId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not your project' } }, 403);
    }
    const { data, error } = await db
      .from('data_subject_requests')
      .insert({
        project_id: projectId,
        request_type: requestType,
        subject_email: subjectEmail,
        subject_id: body.subject_id ?? null,
        notes: body.notes ?? null,
      })
      .select('*')
      .single();
    if (error) return dbError(c, error);
    await logAudit(
      db,
      projectId,
      userId,
      'compliance.dsar.created',
      'data_subject_requests',
      data.id,
      { request_type: requestType, subject_email: subjectEmail },
    ).catch(() => {});
    return c.json({ ok: true, data: { request: data } });
  });

  app.patch('/v1/admin/compliance/dsars/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id')!;
    const db = getServiceClient();
    const projectIds = await ownedProjectIds(db, userId);
    if (projectIds.length === 0)
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'No projects' } }, 403);

    const body = await c.req.json().catch(() => ({}));
    const updates: Record<string, unknown> = {};
    for (const k of ['status', 'rejection_reason', 'evidence_url', 'notes']) {
      if (k in body) updates[k] = body[k];
    }
    if (body.status === 'completed') updates.fulfilled_at = new Date().toISOString();
    if (body.status === 'completed') updates.fulfilled_by = userId;

    if (body.status === 'completed') {
      const { data: own, error: ownErr } = await db.from('data_subject_requests').select('id').eq('id', id).in('project_id', projectIds).maybeSingle();
      if (ownErr) return dbError(c, ownErr);
      const waiting = own ? (await tracesPending(db, [id])).get(id) ?? 0 : 0;
      if (waiting > 0) {
        return c.json({ ok: false, error: { code: 'TRACES_PENDING', message: `${tracesWaitingText(waiting)}. This request completes by itself when that is done.` } }, 409);
      }
    }

    const { data: updated, error } = await db
      .from('data_subject_requests')
      .update(updates)
      .eq('id', id)
      .in('project_id', projectIds)
      .select('project_id')
      .single();
    if (error) return dbError(c, error);
    if (updated?.project_id) {
      await logAudit(
        db,
        updated.project_id,
        userId,
        'compliance.dsar.updated',
        'data_subject_requests',
        id,
        updates,
      ).catch(() => {});
    }
    return c.json({ ok: true });
  });

  app.get('/v1/admin/compliance/evidence', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { evidence: [] } });

    const { data, error } = await db
      .from('soc2_evidence')
      .select('*')
      .in('project_id', projectIds)
      .order('generated_at', { ascending: false })
      .limit(500);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { evidence: data ?? [] } });
  });

  app.post('/v1/admin/compliance/evidence/refresh', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // The audit row goes to an app of the chosen team.
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0)
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'No projects' } }, 403);

    const fnUrl =
      (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '') + '/functions/v1/soc2-evidence';
    try {
      const res = await fetch(fnUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ trigger: 'manual' }),
      });
      const txt = await res.text();
      if (!res.ok) {
        return c.json(
          { ok: false, error: { code: 'EDGE_FUNCTION_ERROR', message: txt.slice(0, 200) } },
          502,
        );
      }
      await logAudit(
        db,
        projectIds[0],
        userId,
        'compliance.soc2.evidence_refreshed',
        'soc2_evidence',
        undefined,
        { project_count: projectIds.length },
      ).catch(() => {});
      return c.json({ ok: true });
    } catch (err) {
      return c.json(
        { ok: false, error: { code: 'NETWORK_ERROR', message: (err as Error).message } },
        500,
      );
    }
  });

  // ============================================================
  // C7: Data residency admin endpoints
  // ============================================================

  // List residency-pinned regions for the caller's projects.
  app.get('/v1/admin/residency', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      // Keep both shapes for backward-compat with any client that read the
      // top-level fields, plus the canonical `data` envelope apiFetch expects.
      return c.json({
        ok: true,
        projects: [],
        currentRegion: currentRegion(),
        data: { projects: [], currentRegion: currentRegion() },
      });
    }

    const [{ data, error }, manageable] = await Promise.all([
      db
        .from('projects')
        .select('id, name, slug, data_residency_region, created_at')
        .in('id', projectIds),
      manageableProjectIds(db, userId, projectIds),
    ]);

    if (error) return dbError(c, error);
    const projects = (data ?? []).map((row) => ({ ...row, can_manage: manageable.has(row.id as string) }));
    return c.json({
      ok: true,
      projects,
      currentRegion: currentRegion(),
      data: { projects, currentRegion: currentRegion() },
    });
  });

  // Pin a project to a specific region. Pinning is one-way at runtime — flipping
  // regions on a project that already has data requires an export+restore on the
  // destination cluster (handled out-of-band by the support team for now).
  app.put('/v1/admin/residency/:projectId', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('projectId')!;
    const db = getServiceClient();
    const denied = await requireDataGovernanceRole(c, db, userId, projectId, 'data residency');
    if (denied) return denied;
    const body = await c.req.json().catch(() => ({}));
    const region = body.region as string | undefined;
    if (!region || !['us', 'eu', 'jp', 'self'].includes(region)) {
      return c.json(
        {
          ok: false,
          error: { code: 'INVALID_REGION', message: 'region must be one of us | eu | jp | self' },
        },
        400,
      );
    }

    // Refuse to repin a project that already lives elsewhere — would silently
    // orphan data. Surfaces a 409 so the UI can route the customer to support.
    const { data: existing } = await db
      .from('projects')
      .select('data_residency_region')
      .eq('id', projectId)
      .maybeSingle();
    if (existing?.data_residency_region && existing.data_residency_region !== region) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'REGION_LOCKED',
            message: `Project is pinned to ${existing.data_residency_region}. Contact support to migrate data between regions.`,
          },
        },
        409,
      );
    }

    const { error } = await db
      .from('projects')
      .update({ data_residency_region: region })
      .eq('id', projectId);
    if (error) return dbError(c, error);

    await logAudit(db, projectId, userId, 'settings.updated', 'project_residency', projectId, {
      region,
      previous: existing?.data_residency_region ?? null,
    }).catch(() => {});

    return c.json({ ok: true, region });
  });

  // ============================================================
  // C8: BYO Storage admin endpoints
  // ============================================================

  app.get('/v1/admin/storage/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      projectId: null as string | null,
      projectName: null as string | null,
      planId: 'hobby',
      planDisplayName: 'Hobby',
      projectCount: 0,
      configuredCount: 0,
      unconfiguredCount: 0,
      healthyCount: 0,
      degradedCount: 0,
      failingCount: 0,
      unknownCount: 0,
      neverProbedCount: 0,
      totalObjects: 0,
      activeProjectObjects: 0,
      activeProjectLastWrite: null as string | null,
      activeProjectHealthStatus: 'unknown' as string,
      activeProjectProvider: 'supabase' as string,
      activeProjectConfigured: false,
      lastHealthCheckAt: null as string | null,
      latestFailureError: null as string | null,
    };

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const entitlement = await resolveActiveEntitlement(c);
    const plan = entitlement?.plan;
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);

    const [{ data: settingsRows, error: settingsError }, usageRows] = await Promise.all([
      db
        .from('project_storage_settings')
        .select(
          'project_id, provider, health_status, last_health_check_at, last_health_error',
        )
        .in('project_id', projectIds),
      Promise.all(
        projectIds.map(async (pid) => {
          const [{ count }, { data: latest }] = await Promise.all([
            db
              .from('reports')
              .select('id', { count: 'exact', head: true })
              .eq('project_id', pid)
              .not('screenshot_path', 'is', null),
            db
              .from('reports')
              .select('created_at')
              .eq('project_id', pid)
              .not('screenshot_path', 'is', null)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle(),
          ]);
          return {
            project_id: pid,
            object_count: count ?? 0,
            last_write_at: latest?.created_at ?? null,
          };
        }),
      ),
    ]);

    // Not read is not "on the built-in storage".
    if (settingsError) return dbError(c, settingsError);

    const settings = settingsRows ?? [];
    const settingsByProject = new Map(settings.map((s) => [s.project_id, s]));
    let healthyCount = 0;
    let degradedCount = 0;
    let failingCount = 0;
    let unknownCount = 0;
    let neverProbedCount = 0;
    for (const row of settings) {
      // A failing or degraded result from a check over 7 days old counts as unchecked, so the
      // sidebar badge agrees with the page (console lib/storageView currentHealth; walk r9 #36).
      const s = row.health_status !== 'healthy' && Date.parse(row.last_health_check_at) < Date.now() - 6048e5 ? '' : row.health_status;
      if (s === 'healthy') healthyCount++;
      else if (s === 'degraded') degradedCount++;
      else if (s === 'failing') failingCount++;
      else unknownCount++;
      if (!row.last_health_check_at) neverProbedCount += 1;
    }

    const configuredCount = settings.length;
    const unconfiguredCount = Math.max(projectIds.length - configuredCount, 0);
    let totalObjects = 0;
    let activeProjectObjects = 0;
    let activeProjectLastWrite: string | null = null;
    for (const u of usageRows) {
      totalObjects += u.object_count;
      if (u.project_id === project.id) {
        activeProjectObjects = u.object_count;
        activeProjectLastWrite = u.last_write_at;
      }
    }

    const activeSetting = settingsByProject.get(project.id);
    const activeProjectConfigured = Boolean(activeSetting);
    const activeProjectHealthStatus = (activeSetting?.health_status as string) ?? 'unknown';
    const activeProjectProvider = (activeSetting?.provider as string) ?? 'supabase';

    return c.json({
      ok: true,
      data: {
        projectId: project.id,
        projectName: project.name,
        planId: plan?.id ?? 'hobby',
        planDisplayName: plan?.display_name ?? 'Hobby',
        projectCount: projectIds.length,
        configuredCount,
        unconfiguredCount,
        healthyCount,
        degradedCount,
        failingCount,
        unknownCount,
        neverProbedCount,
        totalObjects,
        activeProjectObjects,
        activeProjectLastWrite,
        activeProjectHealthStatus,
        activeProjectProvider,
        activeProjectConfigured,
        lastHealthCheckAt: (activeSetting?.last_health_check_at as string | undefined) ?? null,
        latestFailureError: (activeSetting?.last_health_error as string | undefined) ?? null,
      },
    });
  });

  app.get('/v1/admin/storage', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      // Keep both shapes for backward-compat: top-level `settings` for any old
      // client, and the canonical `data` envelope that apiFetch expects.
      return c.json({ ok: true, settings: [], data: { settings: [], usage: [] } });
    }
    const { data, error } = await db
      .from('project_storage_settings')
      .select('*')
      .in('project_id', projectIds);
    if (error) return dbError(c, error);
    return c.json({ ok: true, settings: data ?? [], data: { settings: data ?? [] } });
  });

  // Per-project storage usage rollup Counts uploaded
  // artefacts (reports.screenshot_path IS NOT NULL is the only artefact kind we
  // track today) and the last write timestamp. Object-bytes is intentionally
  // omitted until we land a `screenshot_size_bytes` column — counting objects is
  // already enough to spot runaway buckets and stale projects.
  app.get('/v1/admin/storage/usage', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { usage: [] } });

    const usage = await Promise.all(
      projectIds.map(async (pid) => {
        const [{ count, error: countError }, { data: latest, error: latestError }] = await Promise.all([
          db
            .from('reports')
            .select('id', { count: 'exact', head: true })
            .eq('project_id', pid)
            .not('screenshot_path', 'is', null),
          db
            .from('reports')
            .select('created_at')
            .eq('project_id', pid)
            .not('screenshot_path', 'is', null)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
        ]);
        return {
          failed: countError ?? latestError,
          row: { project_id: pid, object_count: count ?? 0, last_write_at: latest?.created_at ?? null },
        };
      }),
    );

    // A count that could not be read is not 0 screenshots.
    const failed = usage.find((u) => u.failed)?.failed;
    if (failed) return dbError(c, failed);

    return c.json({ ok: true, data: { usage: usage.map((u) => u.row) } });
  });

  app.put('/v1/admin/storage/:projectId', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('projectId')!;
    const db = getServiceClient();
    const resolved = await resolveOwnedProject(c, db, userId, { overrideProjectId: projectId });
    if ('response' in resolved) return resolved.response;
    const forbidden = requireProjectAdmin(c, resolved.project);
    if (forbidden) return forbidden;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

    // Secret references are read by name with the service role, so they must
    // name this project's own secrets. The endpoint receives SigV4-signed
    // requests carrying those keys, so it must be public https unless the
    // operator of a self-hosted install opts in.
    for (const k of ['access_key_vault_ref', 'secret_key_vault_ref', 'service_account_vault_ref']) {
      const v = body[k];
      if (v == null || v === '') continue;
      if (typeof v !== 'string' || !isProjectStorageSecretRef(v, projectId)) {
        return c.json({
          ok: false,
          error: {
            code: 'VAULT_REF_NOT_ALLOWED',
            message: `Paste the key itself, not a Vault name: Mushi Mushi stores it in Vault under ${storageSecretPrefix(projectId)}.`,
          },
        }, 400);
      }
    }
    if (typeof body.endpoint === 'string' && body.endpoint.trim() !== '') {
      const allowPrivate = Deno.env.get('MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT') === '1';
      const safe = assertSafeOutboundUrl(body.endpoint.trim(), { allowHttp: allowPrivate, allowPrivateHosts: allowPrivate });
      // Port 9000 is MinIO's own: in the operator's network the port rule does not apply.
      if (!safe.ok && !(allowPrivate && safe.reason === 'BLOCKED_PORT')) {
        return c.json({
          ok: false,
          error: { code: 'UNSAFE_URL', message: `endpoint must be a public https URL (${safe.reason}).` },
        }, 400);
      }
    }

    const allowed = [
      'provider',
      'bucket',
      'region',
      'endpoint',
      'path_prefix',
      'signed_url_ttl_secs',
      'use_signed_urls',
      'access_key_vault_ref',
      'secret_key_vault_ref',
      'service_account_vault_ref',
      'kms_key_id',
      'encryption_required',
    ];
    const patch: Record<string, unknown> = { project_id: projectId };
    for (const k of allowed) if (k in body) patch[k] = body[k];
    // Raw keys (access_key / secret_key / service_account_json) are stored in
    // Vault here; only the minted names reach the settings row.
    const stored = await storeStorageSecrets(db, projectId, body);
    if (!stored.ok) {
      return c.json({ ok: false, error: { code: stored.code, message: stored.message } }, stored.status);
    }
    Object.assign(patch, stored.refs);

    const { error } = await db
      .from('project_storage_settings')
      .upsert(patch, { onConflict: 'project_id' });
    if (error) return dbError(c, error);

    invalidateStorageCache(projectId);

    await logAudit(db, projectId, userId, 'settings.updated', 'storage_settings', projectId, {
      provider: patch.provider,
    }).catch(() => {});

    return c.json({ ok: true });
  });

  app.post('/v1/admin/storage/:projectId/health', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('projectId')!;
    const db = getServiceClient();
    const projectIds = await ownedProjectIds(db, userId);
    if (!projectIds.includes(projectId))
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);

    invalidateStorageCache(projectId);

    const tTotal = Date.now();
    const { adapter, prefixDebug } = await getStorageAdapterForHealthCheck(projectId);
    const probeResult = await adapter.healthCheck();
    const totalMs = Date.now() - tTotal;

    // Merge vault-resolution prefix steps with the adapter-level probe steps
    const fullDebug = [
      ...prefixDebug,
      ...probeResult.debug,
      { step: 'total', ok: probeResult.ok, ms: totalMs },
    ];

    const { error: persistErr } = await db
      .from('project_storage_settings')
      .update({
        health_status: probeResult.ok ? 'healthy' : 'failing',
        last_health_check_at: new Date().toISOString(),
        last_health_error: probeResult.ok ? null : (probeResult.error ?? null),
        last_health_debug: fullDebug,
      })
      .eq('project_id', projectId);
    // The probe result still goes back, but a reload would show the stale
    // stored health, so the failed write must be visible.
    if (persistErr) {
      log.error('storage health result not persisted', { projectId, code: persistErr.code, err: errorForLog(persistErr) });
    }

    // Outer `ok` reflects the probe outcome — callers check `res.ok` to know
    // whether the bucket is reachable, not just whether the HTTP request succeeded.
    return c.json(
      {
        ok: probeResult.ok,
        data: {
          healthy: probeResult.ok,
          error: probeResult.error ?? null,
          debug: fullDebug,
        },
      },
      probeResult.ok ? 200 : 424,
    );
  });

  // ----------------------------------------------------------------
  // D5: Cloud billing endpoints
  //   * GET    /v1/admin/billing             — current customer + subscription state
  //                                             (defined earlier — aggregate per-owner)
  //   * POST   /v1/admin/billing/checkout    — create Stripe Checkout Session, return URL
  //   * POST   /v1/admin/billing/portal      — create Billing Portal session, return URL
  //   * GET    /v1/admin/billing/invoices    — list recent invoices for a project
  // All require JWT auth + project ownership.
  // ----------------------------------------------------------------
  app.post('/v1/admin/billing/checkout', jwtAuth, async (c) => {
    return withIdempotency(c, async () => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => null)) as {
      project_id?: string;
      email?: string;
      /** 'indie' | 'pro' — defaults to 'indie'. */
      plan_id?: string;
      /** 'monthly' | 'annual' — defaults to 'monthly'. Annual uses flat-rate price; no overage. */
      billing_interval?: 'monthly' | 'annual';
    } | null;
    if (!body?.project_id || !body?.email) {
      return c.json({ ok: false, error: { code: 'INVALID_BODY', message: 'Checkout needs the project and your email. Reload the page and try again.' } }, 400);
    }
    const db = getServiceClient();
    const owned = await ownedProjectIds(db, userId);
    if (!owned.includes(body.project_id))
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only the people who own this project can change its plan.' } }, 403);
    // Buying a plan puts a card on file for the whole organization, so it
    // takes the same owner/admin role as the spend cap.
    const checkoutAccess = await assertTargetProjectAccess(c, db, userId, body.project_id);
    if (!checkoutAccess.ok) return checkoutAccess.response;
    const checkoutForbidden = requireProjectAdmin(
      c,
      { organization_role: checkoutAccess.role },
      'Only organization owners and admins can change this project’s plan.',
    );
    if (checkoutForbidden) return checkoutForbidden;
    const { data: projectRef } = await db
      .from('projects')
      .select('id, organization_id')
      .eq('id', body.project_id)
      .maybeSingle();
    const organizationId = projectRef?.organization_id ?? null;
    const notTeamAdmin = await requireTeamAdmin(c, db, userId, organizationId);
    if (notTeamAdmin) return notTeamAdmin;
    // A plan belongs to the team, so checkout needs one (projects.organization_id
    // is NOT NULL; a miss means the project row is gone).
    if (!organizationId) {
      return c.json({ ok: false, error: { code: 'NO_ORGANIZATION', message: 'This app is not in a team, so a plan cannot be bought for it. Reload the page and try again.' } }, 400);
    }

    // Refuse to push a complimentary org through Stripe Checkout — they're
    // already on a comp tier server-side, and creating a real Stripe customer
    // here would silently dual-bill them once a card is attached. The FE
    // hides the upgrade CTA for these orgs, so reaching this branch means
    // either a forged request or an out-of-date client.
    {
      const { data: orgPosture } = await db
        .from('organizations')
        .select('billing_mode, plan_id')
        .eq('id', organizationId)
        .maybeSingle();
      if (orgPosture?.billing_mode === 'complimentary') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'COMPLIMENTARY_ACCOUNT',
              message: `This organization is on a complimentary ${orgPosture.plan_id} plan — no checkout is needed. Contact an operator to convert it to self-serve billing.`,
            },
          },
          400,
        );
      }
    }

    const planId = body.plan_id ?? 'indie';
    const plan = await getPlan(planId);
    if (plan.id === 'hobby' || plan.id === 'free_cloud') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PLAN_NOT_PURCHASABLE',
            message: 'Free plan — no checkout needed.',
          },
        },
        400,
      );
    }
    // A retired plan (Starter) still resolves for old subscriptions but is never sold again.
    const retired = retiredPlanCheckoutError(plan);
    if (retired) return c.json({ ok: false, error: retired }, 400);
    // Checked before Stripe config so the answer is the same on every server.
    if (isSalesLedPlan(plan)) {
      return c.json({ ok: false, error: salesLedCheckoutError(plan.display_name) }, 400);
    }

    const cfg = stripeFromEnv();
    if (!cfg.secretKey) {
      return c.json({ ok: false, error: { code: 'STRIPE_NOT_CONFIGURED', message: 'Payments are not set up on this Mushi Mushi server yet, so plans cannot be bought here.' } }, 503);
    }

    if (!plan.base_price_lookup_key) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PLAN_NOT_CONFIGURED',
            message: `Plan ${plan.id} has no base_price_lookup_key — run scripts/stripe-bootstrap.mjs.`,
          },
        },
        503,
      );
    }

    // Resolve Stripe price IDs from env (set by stripe-bootstrap.mjs). We don't
    // hit Stripe's /prices/search on every request — env is faster and means
    // we fail closed if bootstrap hasn't been run.
    //
    // Env var naming (output by stripe-bootstrap.mjs):
    //   indie base:    STRIPE_PRICE_INDIE_BASE
    //   indie overage: STRIPE_PRICE_INDIE_DIAGNOSES_OVERAGE
    //   indie annual:  STRIPE_PRICE_INDIE_ANNUAL
    //   pro   base:    STRIPE_PRICE_PRO_BASE_V2  (v1 fallback: STRIPE_PRICE_PRO_BASE)
    //   pro   overage: STRIPE_PRICE_PRO_DIAGNOSES_OVERAGE
    //   pro   annual:  STRIPE_PRICE_PRO_ANNUAL
    const isAnnual = (body as Record<string, unknown>).billing_interval === 'annual';
    const priceMap: Record<string, { base?: string; overage?: string }> = {
      indie: {
        base: isAnnual
          ? Deno.env.get('STRIPE_PRICE_INDIE_ANNUAL')
          : Deno.env.get('STRIPE_PRICE_INDIE_BASE'),
        // Annual plans are flat-rate; no metered overage line item.
        overage: isAnnual ? undefined : Deno.env.get('STRIPE_PRICE_INDIE_DIAGNOSES_OVERAGE'),
      },
      pro: {
        // PRO v2 uses the v2 price ID; fall back to v1 for legacy deployments
        // that ran stripe-bootstrap.mjs before the v2 rename.
        base: isAnnual
          ? Deno.env.get('STRIPE_PRICE_PRO_ANNUAL')
          : (Deno.env.get('STRIPE_PRICE_PRO_BASE_V2') ?? Deno.env.get('STRIPE_PRICE_PRO_BASE')),
        overage: isAnnual
          ? undefined
          : (Deno.env.get('STRIPE_PRICE_PRO_DIAGNOSES_OVERAGE') ?? Deno.env.get('STRIPE_PRICE_PRO_OVERAGE')),
      },
      // No enterprise entry: Enterprise is sales-led (isSalesLedPlan above).
      // Legacy plan kept for existing subscribers migrating off starter.
      starter: {
        base: Deno.env.get('STRIPE_PRICE_STARTER_BASE') ?? cfg.defaultPriceId,
        overage: Deno.env.get('STRIPE_PRICE_STARTER_OVERAGE'),
      },
    };
    const prices = priceMap[plan.id] ?? {};
    if (!prices.base) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PLAN_NOT_CONFIGURED',
            message: `Set STRIPE_PRICE_${plan.id.toUpperCase()}_BASE.`,
          },
        },
        503,
      );
    }

    const lineItems: CheckoutLineItem[] = [{ price: prices.base, quantity: 1 }];
    if (prices.overage) lineItems.push({ price: prices.overage });

    // The plan belongs to the team: a second Checkout Session from ANY app in
    // a team that already pays would create a second Stripe subscription and
    // bill both. The portal cannot switch plans either: Stripe only lets
    // customers cancel, not update, a subscription with a metered price
    // (docs.stripe.com/customer-management, "Limitations").
    // Paying teams switch through POST /v1/admin/billing/change-plan
    // (routes/billing-change-plan.ts) instead.
    const { data: liveSubs, error: liveSubsErr } = await db
      .from('billing_subscriptions')
      .select('status, plan_id')
      .eq('organization_id', organizationId);
    if (liveSubsErr) return dbError(c, liveSubsErr);
    const liveSub = (liveSubs ?? []).find((s) => blocksNewCheckout(s.status));
    if (liveSub) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'ALREADY_SUBSCRIBED',
            message: `This team already has a paid plan (${liveSub.plan_id ?? 'unknown'}, ${liveSub.status}), and it covers every app in the team. To switch between Builder and Studio or between monthly and annual, use Change plan on the Billing page; the difference is prorated.`,
          },
        },
        409,
      );
    }

    // One Stripe customer per team: reuse the one any app in the team made.
    let existing: Awaited<ReturnType<typeof orgCustomer>>;
    try {
      existing = await orgCustomer(db, organizationId);
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) });
    }

    let customerId = existing?.stripe_customer_id;

    // Guard: test-fixture IDs (cus_test_*) must never block billing for real
    // projects in production. If the row in billing_customers holds a stale
    // fixture ID (e.g. seeded by a QA script), treat it as absent so Stripe
    // creates a real customer instead of surfacing a resource_missing 400.
    const isProd = (Deno.env.get('SUPABASE_ENV') ?? Deno.env.get('DENO_ENV') ?? 'production') === 'production';
    if (customerId && isProd && customerId.startsWith('cus_test_')) {
      log.warn('billing.stale_test_customer_id_ignored', {
        projectId: body.project_id,
        staleCustomerId: customerId,
      });
      customerId = undefined;
    }

    if (!customerId) {
      const customer = await createCustomer(cfg, {
        email: body.email,
        projectId: body.project_id,
        organizationId,
      });
      customerId = customer.id;
      if (existing) {
        // The team's row held a stale test-fixture id: replace it in place.
        await db
          .from('billing_customers')
          .update({ stripe_customer_id: customerId, email: body.email, default_payment_ok: false, updated_at: new Date().toISOString() })
          .eq('organization_id', organizationId)
          .eq('project_id', existing.project_id);
      } else {
        await db.from('billing_customers').upsert({
          project_id: body.project_id,
          organization_id: organizationId,
          stripe_customer_id: customerId,
          email: body.email,
          default_payment_ok: false,
        });
      }
    }

    let session: Awaited<ReturnType<typeof createCheckoutSession>>;
    try {
      session = await createCheckoutSession(cfg, {
        customer: customerId,
        projectId: body.project_id,
        organizationId,
        planId: plan.id,
        lineItems,
      });
    } catch (err) {
      // stripeFetch already logged Stripe's error body. Answer with a 502 the
      // console can show, instead of the generic 500 that hid the
      // automatic_tax rejection from every buyer until 2026-10-09.
      log.error('billing.checkout_session_failed', {
        projectId: body.project_id,
        planId: plan.id,
        err: errorForLog(err),
      });
      return c.json(
        {
          ok: false,
          error: {
            code: 'CHECKOUT_UNAVAILABLE',
            message: `Stripe could not open checkout for this plan. Nothing was charged. Try again in a minute, or ${askSupport()}.`,
          },
        },
        502,
      );
    }

    await logAudit(
      db,
      body.project_id,
      userId,
      'billing.checkout_started',
      'project',
      body.project_id,
      {
        stripe_customer_id: customerId,
        session_id: session.id,
        plan_id: plan.id,
        organization_id: organizationId,
        line_items: lineItems.length,
      },
    );

    // Wrap in `data` to match the admin-API envelope all other admin routes
    // use (`{ ok, data }`). The frontend reads `res.data.url`; returning `url`
    // at the top level previously caused the BillingPage checkout button to
    // silently no-op. .
    return c.json({ ok: true, data: { url: session.url, plan_id: plan.id } });
    }); // withIdempotency
  });

  app.post('/v1/admin/billing/portal', jwtAuth, async (c) => {
    return withIdempotency(c, async () => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => null)) as { project_id?: string } | null;
    if (!body?.project_id) return c.json({ ok: false, error: { code: 'INVALID_BODY', message: 'The request was missing the project. Reload the page and try again.' } }, 400);
    const db = getServiceClient();
    const owned = await ownedProjectIds(db, userId);
    if (!owned.includes(body.project_id))
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only the people who own this project can manage its billing.' } }, 403);
    // The portal can cancel the subscription and change the card, so it takes
    // the owner/admin role, like checkout and the spend cap.
    const portalAccess = await assertTargetProjectAccess(c, db, userId, body.project_id);
    if (!portalAccess.ok) return portalAccess.response;
    const portalForbidden = requireProjectAdmin(
      c,
      { organization_role: portalAccess.role },
      'Only organization owners and admins can manage this project’s billing.',
    );
    if (portalForbidden) return portalForbidden;

    // The team's Stripe customer (one per organization), whichever app bought.
    let customer: Awaited<ReturnType<typeof orgCustomer>> = null;
    try {
      const portalOrg = await organizationIdForProject(db, body.project_id);
      const notTeamAdmin = await requireTeamAdmin(c, db, userId, portalOrg);
      if (notTeamAdmin) return notTeamAdmin;
      customer = portalOrg ? await orgCustomer(db, portalOrg) : null;
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) });
    }
    if (!customer?.stripe_customer_id) {
      return c.json({ ok: false, error: { code: 'NO_STRIPE_CUSTOMER', message: 'This team has no billing account yet, so there is nothing to manage. Pick a plan to start one.' } }, 404);
    }

    const cfg = stripeFromEnv();
    const session = await createBillingPortalSession(cfg, customer.stripe_customer_id);
    // Wrap in `data` for envelope parity. .
    return c.json({ ok: true, data: { url: session.url } });
    }); // withIdempotency
  });

  // List Stripe invoices for a project. Wraps Stripe's /v1/invoices and
  // returns the trimmed view the UI needs (number, status, amount, links).
  // Returns an empty array — never an error — when Stripe isn't configured
  // or the project hasn't started billing yet, so the UI can render gracefully.
  app.get('/v1/admin/billing/invoices', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.query('project_id');
    if (!projectId) return c.json({ ok: false, error: { code: 'PROJECT_ID_REQUIRED', message: 'Say which project: pass project_id.' } }, 400);
    const db = getServiceClient();
    const owned = await ownedProjectIds(db, userId);
    if (!owned.includes(projectId)) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);

    // Short-circuit for complimentary orgs (Mushi staff / sponsored / beta):
    // they intentionally have no Stripe customer, so calling Stripe would
    // 400 with `resource_missing`. Surface a friendly note instead so the
    // BillingPage can render an "Invoices not applicable on a comp account"
    // empty state without a red error banner.
    const { data: project } = await projectOrgRow(db, projectId);
    // Invoices are the team's: for its members only (review r5).
    if (project?.organization_id && !(await memberTeams(db, userId)).has(project.organization_id)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: "Invoices are for the team's members." } }, 403);
    }
    if (project?.organization_id) {
      const { data: org } = await db
        .from('organizations')
        .select('billing_mode')
        .eq('id', project.organization_id)
        .maybeSingle();
      if (org?.billing_mode === 'complimentary') {
        return c.json({
          ok: true,
          data: {
            invoices: [],
            billing_mode: 'complimentary',
            note: 'Complimentary account — invoices are not issued for this org.',
          },
        });
      }
    }

    // Invoices are the team's: one Stripe customer per organization.
    let customer: Awaited<ReturnType<typeof orgCustomer>> = null;
    try {
      customer = project?.organization_id ? await orgCustomer(db, project.organization_id) : null;
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) });
    }
    if (!customer?.stripe_customer_id) {
      return c.json({ ok: true, data: { invoices: [] } });
    }

    const cfg = stripeFromEnv();
    if (!cfg.secretKey) {
      return c.json({ ok: true, data: { invoices: [] } });
    }

    try {
      const result = await listInvoices(cfg, customer.stripe_customer_id, 20);
      return c.json({ ok: true, data: { invoices: result.data } });
    } catch (err) {
      // Defense in depth: if Stripe says "no such customer" the local
      // billing_customers row is stale (cleanup task lagging, manual DB edit,
      // etc.). Returning 200 + empty list is better UX than the red 502
      // banner — the user can still see their plan + usage, and the
      // upstream Sentry breadcrumb tells operators to reconcile the row.
      const message = err instanceof Error ? err.message : 'unknown';
      const isMissingCustomer =
        /resource_missing|no such customer/i.test(message);
      if (isMissingCustomer) {
        return c.json({
          ok: true,
          data: {
            invoices: [],
            note: 'Stripe does not recognise the customer record for this project. An operator needs to reconcile billing_customers.',
            stale_customer_id: customer.stripe_customer_id,
          },
        });
      }
      return c.json(
        {
          ok: false,
          error: { code: 'STRIPE_ERROR', message },
        },
        502,
      );
    }
  });

  // ============================================================
  // Support inbox
  //
  // Goals:
  //   - Give paid customers a one-click "Talk to a human" channel from the
  //     admin console — no third-party support tool to integrate yet.
  //   - Operator gets a Slack/Discord push within seconds.
  //   - Searchable history per project (the audit log + `support_tickets`).
  //   - Cheap abuse defence: max 5 tickets/hour/user.
  //
  // Why a single payload-light endpoint vs an inbox UI? You ship faster, the
  // operator learns more from the first 10 customer conversations, and
  // adding categorised triage later (priority, owner, SLA) is one PR away.
  // ============================================================

  // Public-ish lookup: surface the support address so the marketing /admin
  // surfaces don't hardcode it. Auth-gated so we don't leak the SUPPORT_EMAIL
  // override that self-hosters set to a private inbox.
  app.get('/v1/admin/support/info', jwtAuth, (c) => {
    return c.json({
      ok: true,
      data: {
        // Null on a self-hosted server without a SUPPORT_EMAIL; the console then offers the discussions.
        email: ownSupportEmail(),
        url: SUPPORT_URL,
        // Indicates whether operator notifications are wired up. Self-hosters
        // who haven't set the webhook see a "delivered to email only" hint
        // in the UI instead of an unconditional "we'll Slack you" promise.
        operator_notifications_enabled: Boolean(
          Deno.env.get('OPERATOR_SLACK_WEBHOOK_URL') ??
          Deno.env.get('OPERATOR_DISCORD_WEBHOOK_URL'),
        ),
      },
    });
  });

  app.post('/v1/support/contact', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const userEmail = (c.get('userEmail') as string | undefined) ?? '';
    if (!userEmail) {
      return c.json({ ok: false, error: { code: 'EMAIL_REQUIRED', message: 'Your account has no email address.' } }, 400);
    }

    const body = (await c.req.json().catch(() => null)) as ContactBody | null;
    if (!body) return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON.' } }, 400);

    const subject = (body.subject ?? '').trim();
    const message = (body.body ?? '').trim();
    if (subject.length < 3 || subject.length > 200) {
      return c.json(
        { ok: false, error: { code: 'BAD_SUBJECT', message: 'Subject must be 3-200 chars.' } },
        400,
      );
    }
    if (message.length < 10 || message.length > 5000) {
      return c.json(
        { ok: false, error: { code: 'BAD_BODY', message: 'Body must be 10-5000 chars.' } },
        400,
      );
    }
    const category: SupportCategory = SUPPORT_CATEGORIES.includes(body.category as SupportCategory)
      ? (body.category as SupportCategory)
      : 'other';

    const db = getServiceClient();

    // A ticket changes nothing in the app it is about: whoever can read the app may write about it.
    let projectName: string | null = null;
    let planId: string | null = null;
    if (body.project_id) {
      const readable = await asRead(() => ownedProjectIds(db, userId));
      if (!readable.includes(body.project_id)) {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);
      }
      const { data: project } = await db
        .from('projects')
        .select('name')
        .eq('id', body.project_id)
        .maybeSingle();
      projectName = project?.name ?? null;

      // The team's paid plan, as ticket context; a read error leaves it blank.
      try {
        const billing = await resolveProjectBilling(db, body.project_id);
        planId = billing.liveSub || billing.billingMode === 'complimentary' ? billing.plan.id : null;
      } catch {
        planId = null;
      }
    }

    // Cheap rate limit. Counts COMPLETED inserts in the last 60 minutes.
    // Race-prone (two concurrent submits could both pass) but the worst case
    // is one extra ticket — acceptable for now.
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await db
      .from('support_tickets')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .gte('created_at', oneHourAgo);
    if ((count ?? 0) >= RATE_LIMIT_PER_HOUR) {
      c.header('Retry-After', '3600');
      return c.json(
        {
          ok: false,
          error: {
            code: 'RATE_LIMITED',
            message: `Limit is ${RATE_LIMIT_PER_HOUR} tickets/hour. ${ownSupportEmail() ? `Email ${ownSupportEmail()} for urgent issues` : `If it is urgent, ask ${SERVER_PERSON}`}.`,
          },
        },
        429,
      );
    }

    // The caller's IP as Cloudflare saw it, else the rightmost hop (never the one the caller wrote).
    const ipAddress = clientIpOf((n) => c.req.header(n));
    const userAgent = c.req.header('user-agent')?.slice(0, 500) ?? null;

    const { data: ticket, error: insertErr } = await db
      .from('support_tickets')
      .insert({
        project_id: body.project_id ?? null,
        user_id: userId,
        user_email: userEmail,
        subject,
        body: message,
        category,
        plan_id: planId,
        ip_address: ipAddress,
        user_agent: userAgent,
      })
      .select('id, created_at')
      .single();

    if (insertErr || !ticket) {
      log.error('support_ticket_insert_failed', { err: errorForLog(insertErr) });
      return dbError(c, insertErr ?? { message: 'support_ticket_insert_failed' });
    }

    // audit_logs is per-project (FK). Tickets without a project are still
    // captured in `support_tickets` itself — no need to fabricate a
    // placeholder project_id just to satisfy the audit row.
    if (body.project_id) {
      await logAudit(
        db,
        body.project_id,
        userId,
        'support.ticket_created',
        'support_ticket',
        ticket.id,
        {
          category,
          plan_id: planId,
          subject,
        },
        { email: userEmail, ip: ipAddress ?? undefined, userAgent: userAgent ?? undefined },
      );
    }

    // Best-effort operator notification. We DO await it (rather than fire-
    // and-forget) so we can stamp `notified_at` to support a backfill cron
    // for self-hosters who set the webhook later.
    const sentCount = await notifyOperator({
      title: planId ? `Paid customer support ticket (${planId})` : 'Support ticket',
      body: `*${subject}*\n\n${message.slice(0, 800)}${message.length > 800 ? '\n…[truncated]' : ''}`,
      level: planId ? 'urgent' : 'warn',
      fields: [
        { label: 'From', value: userEmail },
        { label: 'Category', value: category },
        {
          label: 'Project',
          value: projectName ?? (body.project_id ? body.project_id.slice(0, 8) : 'no project'),
        },
        { label: 'Plan', value: planId ?? 'free' },
      ],
      footer: `ticket: ${ticket.id}`,
      // Slack gets no sender and no ticket text (a shared workspace keeps 90 days); Discord gets the title and ticket id only.
      category: 'alerts',
      slack: {
        body: `${planId ? 'A paying customer' : 'Someone'} opened a support ticket about *${category}*. Read and answer it in the console.`,
        fields: [
          { label: 'Plan', value: planId ?? 'free' },
          { label: 'Project', value: projectName ?? (body.project_id ? body.project_id.slice(0, 8) : 'no project') },
        ],
      },
    });
    if (sentCount > 0) {
      await db
        .from('support_tickets')
        .update({ notified_at: new Date().toISOString() })
        .eq('id', ticket.id);
    }

    return c.json({
      ok: true,
      data: {
        ticket_id: ticket.id,
        created_at: ticket.created_at,
        delivered_to_operator: sentCount > 0,
        support_email: ownSupportEmail(),
      },
    });
  });

  // Lightweight posture for the My feedback shell — banner, KPI strip, tabs.
  app.get('/v1/admin/feedback/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      totalTickets: 0,
      activeTickets: 0,
      awaitingReply: 0,
      shippedTickets: 0,
      bugTickets: 0,
      featureTickets: 0,
      billingTickets: 0,
      resolvedTickets: 0,
      lastSubmittedAt: null as string | null,
      lastShippedAt: null as string | null,
      latestReplyAt: null as string | null,
      topTicketId: null as string | null,
      topTicketSubject: null as string | null,
      topTicketCategory: null as string | null,
      topPriority: 'first_submit' as 'reply' | 'active' | 'clear' | 'first_submit',
      topPriorityLabel: null as string | null,
    };

    const projectIds = await ownedProjectIds(db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty });
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const activeProject = resolvedProject.project;

    const { data, error } = await db
      .from('support_tickets')
      .select(
        'id, subject, category, status, admin_response, admin_responded_at, shipped_in_release_id, shipped_at, created_at, updated_at',
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (error) return dbError(c, error);

    const rows = data ?? [];
    let activeTickets = 0;
    let awaitingReply = 0;
    let shippedTickets = 0;
    let bugTickets = 0;
    let featureTickets = 0;
    let billingTickets = 0;
    let resolvedTickets = 0;
    let lastSubmittedAt: string | null = rows[0]?.created_at ?? null;
    let lastShippedAt: string | null = null;
    let latestReplyAt: string | null = null;
    let topReplyTicket: (typeof rows)[number] | null = null;

    for (const t of rows) {
      const status = String(t.status ?? '');
      const category = String(t.category ?? '');
      if (status === 'open' || status === 'in_progress') activeTickets += 1;
      if (category === 'bug') bugTickets += 1;
      else if (category === 'feature') featureTickets += 1;
      else if (category === 'billing') billingTickets += 1;
      if (status === 'resolved' || status === 'closed') resolvedTickets += 1;
      if (t.shipped_in_release_id) {
        shippedTickets += 1;
        const shippedAt = t.shipped_at ?? t.updated_at ?? t.created_at;
        if (shippedAt && (!lastShippedAt || new Date(String(shippedAt)).getTime() > new Date(lastShippedAt).getTime())) {
          lastShippedAt = String(shippedAt);
        }
      }
      const hasReply =
        (status === 'open' || status === 'in_progress') &&
        typeof t.admin_response === 'string' &&
        t.admin_response.trim().length > 0;
      if (hasReply) {
        awaitingReply += 1;
        const repliedAt = t.admin_responded_at ?? t.updated_at ?? t.created_at;
        if (
          repliedAt &&
          (!latestReplyAt || new Date(String(repliedAt)).getTime() > new Date(String(latestReplyAt)).getTime())
        ) {
          latestReplyAt = String(repliedAt);
          topReplyTicket = t;
        }
      }
    }

    let topPriority: 'reply' | 'active' | 'clear' | 'first_submit' = 'first_submit';
    let topPriorityLabel: string | null = null;
    let topTicketId: string | null = null;
    let topTicketSubject: string | null = null;
    let topTicketCategory: string | null = null;

    if (rows.length === 0) {
      topPriority = 'first_submit';
      topPriorityLabel = 'Send your first bug report or feature request';
    } else if (topReplyTicket) {
      topPriority = 'reply';
      topPriorityLabel = `Team replied on “${topReplyTicket.subject}”`;
      topTicketId = topReplyTicket.id;
      topTicketSubject = topReplyTicket.subject;
      topTicketCategory = topReplyTicket.category;
    } else if (activeTickets > 0) {
      topPriority = 'active';
      topPriorityLabel = `${activeTickets} submission${activeTickets === 1 ? '' : 's'} awaiting triage`;
      const firstActive = rows.find((t) => t.status === 'open' || t.status === 'in_progress') ?? null;
      if (firstActive) {
        topTicketId = firstActive.id;
        topTicketSubject = firstActive.subject;
        topTicketCategory = firstActive.category;
      }
    } else {
      topPriority = 'clear';
      topPriorityLabel =
        shippedTickets > 0
          ? `${shippedTickets} idea${shippedTickets === 1 ? '' : 's'} shipped in releases`
          : 'No active submissions — inbox clear';
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: activeProject.id,
        projectName: activeProject.name,
        projectCount: projectIds.length,
        totalTickets: rows.length,
        activeTickets,
        awaitingReply,
        shippedTickets,
        bugTickets,
        featureTickets,
        billingTickets,
        resolvedTickets,
        lastSubmittedAt,
        lastShippedAt,
        latestReplyAt,
        topTicketId,
        topTicketSubject,
        topTicketCategory,
        topPriority,
        topPriorityLabel,
      },
    });
  });

  // Lightweight counts for sidebar badge + dashboard strip.
  app.get('/v1/admin/support/tickets/summary', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const { data, error } = await db
      .from('support_tickets')
      .select('status, admin_response, shipped_in_release_id, category')
      .eq('user_id', userId);
    if (error) return dbError(c, error);
    const rows = data ?? [];
    const active = rows.filter((t) => t.status === 'open' || t.status === 'in_progress').length;
    const withReply = rows.filter(
      (t) =>
        (t.status === 'open' || t.status === 'in_progress') &&
        typeof t.admin_response === 'string' &&
        t.admin_response.trim().length > 0,
    ).length;
    const shipped = rows.filter((t) => t.shipped_in_release_id != null).length;
    const reopened = rows.filter((t) => t.status === 'reopened').length;
    const votes = rows.filter((t) => t.category === 'feature').length;
    return c.json({
      ok: true,
      data: { total: rows.length, active, with_reply: withReply, shipped, reopened, votes },
    });
  });

  // Tickets eligible to credit in a release draft (project-scoped).
  app.get('/v1/admin/projects/:projectId/support-tickets/linkable', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('projectId')!;
    if (!projectId) {
      return c.json({ ok: false, error: { code: 'PROJECT_ID_REQUIRED', message: 'Say which project: pass project_id.' } }, 400);
    }
    const db = getServiceClient();
    const owned = await ownedProjectIds(db, userId);
    if (!owned.includes(projectId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);
    }
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? '50')));
    const { data, error } = await db
      .from('support_tickets')
      .select('id, subject, category, status, user_email, created_at, shipped_in_release_id')
      .eq('project_id', projectId)
      .in('category', ['bug', 'feature'])
      .neq('status', 'cancelled')
      .is('shipped_in_release_id', null)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { tickets: data ?? [] } });
  });

  // List the caller's own tickets (across all projects they own). Used by
  // the BillingPage history section so paid users can see which questions
  // are still open. We include `body` and `admin_response` here (small
  // strings) so the detail modal opens without a second round trip — the
  // list is capped at 50 rows so the payload stays bounded.
  app.get('/v1/admin/support/tickets', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') ?? '20') || 20));
    // Paged so a user with more than one page of tickets can reach them all;
    // the tab badges count up to 200 rows (feedback/stats).
    const page = Math.max(0, Math.floor(Number(c.req.query('page') ?? '0') || 0));
    const category = (c.req.query('category') ?? '').trim();
    const shippedOnly = c.req.query('shipped') === '1';
    // `active` = open or in progress, filtered here rather than on one page
    // in the browser, which hid older open tickets.
    const activeOnly = c.req.query('status') === 'active';

    let query = db
      .from('support_tickets')
      .select(
        'id, project_id, subject, body, category, status, plan_id, admin_response, admin_responded_at, created_at, updated_at, resolved_at, cancelled_at, shipped_in_release_id, shipped_at, shipped_note, release:releases!support_tickets_shipped_in_release_id_fkey(id, version, title, status, published_at)',
        { count: 'exact' },
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(page * limit, page * limit + limit - 1);

    if (SUPPORT_CATEGORIES.includes(category as SupportCategory)) {
      query = query.eq('category', category);
    }
    if (shippedOnly) {
      query = query.not('shipped_in_release_id', 'is', null);
    }
    if (activeOnly) {
      query = query.in('status', ['open', 'in_progress']);
    }

    const { data, error, count } = await query;

    if (error) {
      return dbError(c, error);
    }
    return c.json({ ok: true, data: { tickets: data ?? [], total: count ?? (data ?? []).length, page, limit } });
  });

  // Detail fetch — used as a defensive fallback if a ticket id is opened
  // from a deep link or arrives via a future realtime payload that didn't
  // include `body`/`admin_response`. Same auth model as the list (caller
  // must own the ticket).
  app.get('/v1/admin/support/tickets/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const ticketId = c.req.param('id')!;
    if (!ticketId) {
      return c.json({ ok: false, error: { code: 'TICKET_ID_REQUIRED', message: 'Say which ticket.' } }, 400);
    }
    const db = getServiceClient();
    const { data, error } = await db
      .from('support_tickets')
      .select(
        'id, project_id, user_id, subject, body, category, status, plan_id, admin_response, admin_responded_at, created_at, updated_at, resolved_at, cancelled_at, shipped_in_release_id, shipped_at, shipped_note, release:releases!support_tickets_shipped_in_release_id_fkey(id, version, title, status, published_at)',
      )
      .eq('id', ticketId)
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!data) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
    }
    if (data.user_id !== userId) {
      // Don't leak existence — return 404 for "not yours" so a brute-force
      // probe can't enumerate ticket ids belonging to other tenants.
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
    }
    return c.json({ ok: true, data: { ticket: data } });
  });

  // Customer-side cancel. Allowed only while the ticket is still actionable
  // (open / in_progress). Once the operator has resolved or closed it the
  // record is read-only — flipping a "resolved" ticket back to "cancelled"
  // would falsify the history view used for SLA reporting.
  app.post('/v1/admin/support/tickets/:id/cancel', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const ticketId = c.req.param('id')!;
    if (!ticketId) {
      return c.json({ ok: false, error: { code: 'TICKET_ID_REQUIRED', message: 'Say which ticket.' } }, 400);
    }
    const db = getServiceClient();

    const { data: ticket, error: readErr } = await db
      .from('support_tickets')
      .select('id, user_id, project_id, status, subject')
      .eq('id', ticketId)
      .maybeSingle();
    if (readErr) return dbError(c, readErr);
    if (!ticket || ticket.user_id !== userId) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
    }

    if (ticket.status === 'cancelled') {
      // Idempotent — return success so a double-click doesn't surface as
      // a confusing error.
      return c.json({ ok: true, data: { ticket_id: ticket.id, status: 'cancelled' } });
    }
    if (ticket.status !== 'open' && ticket.status !== 'in_progress') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'TICKET_NOT_CANCELLABLE',
            message: `Tickets in '${ticket.status}' state can no longer be cancelled.`,
          },
        },
        409,
      );
    }

    const { error: updateErr } = await db
      .from('support_tickets')
      .update({ status: 'cancelled' })
      .eq('id', ticket.id);
    if (updateErr) return dbError(c, updateErr);

    if (ticket.project_id) {
      await logAudit(
        db,
        ticket.project_id,
        userId,
        'support.ticket_cancelled',
        'support_ticket',
        ticket.id,
        { subject: ticket.subject },
      );
    }

    return c.json({ ok: true, data: { ticket_id: ticket.id, status: 'cancelled' } });
  });

  // Operator triage — link ticket to a published release + optional customer note.
  app.patch('/v1/super-admin/support/tickets/:id', jwtAuth, requireSuperAdmin, async (c) => {
    const ticketId = c.req.param('id')!;
    if (!ticketId) {
      return c.json({ ok: false, error: { code: 'TICKET_ID_REQUIRED', message: 'Say which ticket.' } }, 400);
    }

    const body = (await c.req.json().catch(() => null)) as {
      status?: string;
      admin_response?: string;
      shipped_in_release_id?: string | null;
      shipped_note?: string | null;
      operator_notes?: string;
    } | null;
    if (!body) return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON.' } }, 400);

    const db = getServiceClient();
    const patch: Record<string, unknown> = {};

    const allowedStatuses = ['open', 'in_progress', 'resolved', 'closed', 'cancelled'];
    if (body.status && allowedStatuses.includes(body.status)) {
      patch.status = body.status;
    }
    if (typeof body.admin_response === 'string') {
      patch.admin_response = body.admin_response.trim() || null;
      patch.admin_responded_at = new Date().toISOString();
    }
    if (typeof body.operator_notes === 'string') {
      patch.operator_notes = body.operator_notes.trim() || null;
    }
    if (body.shipped_note !== undefined) {
      patch.shipped_note = body.shipped_note?.trim() || null;
    }

    if (body.shipped_in_release_id !== undefined) {
      if (body.shipped_in_release_id === null) {
        patch.shipped_in_release_id = null;
        patch.shipped_at = null;
      } else {
        const { data: release } = await db
          .from('releases')
          .select('id, status, published_at')
          .eq('id', body.shipped_in_release_id)
          .maybeSingle();
        if (!release) {
          return c.json({ ok: false, error: { code: 'RELEASE_NOT_FOUND', message: 'Release not found.' } }, 404);
        }
        if (release.status !== 'published') {
          return c.json(
            {
              ok: false,
              error: {
                code: 'RELEASE_NOT_PUBLISHED',
                message: 'Only published releases can be linked to shipped tickets.',
              },
            },
            409,
          );
        }
        patch.shipped_in_release_id = release.id;
        patch.shipped_at = release.published_at ?? new Date().toISOString();
        if (!patch.status) {
          patch.status = 'resolved';
        }
      }
    }

    if (Object.keys(patch).length === 0) {
      return c.json({ ok: false, error: { code: 'NO_CHANGES', message: 'Nothing to change.' } }, 400);
    }

    const { data, error } = await db
      .from('support_tickets')
      .update(patch)
      .eq('id', ticketId)
      .select(
        'id, status, admin_response, admin_responded_at, shipped_in_release_id, shipped_at, shipped_note',
      )
      .maybeSingle();

    if (error) return dbError(c, error);
    if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
    return c.json({ ok: true, data: { ticket: data } });
  });
}
