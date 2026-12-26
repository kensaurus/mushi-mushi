import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { requireFeature, resolveActiveEntitlement } from '../../_shared/entitlements.ts';
import { logAudit } from '../../_shared/audit.ts';
import { requireAudit } from '../../_shared/audit-required.ts';
import { requireEeLicense } from '../../_shared/ee-gate.ts';
import { dbWriteError, dbError, resolveOwnedProject } from '../shared.ts';
import { auditAdminOrgIds, auditAdminProjectIds, liveProjectIds } from './audit-trail.ts';
import {
  AGENT_ACTOR_TYPES,
  AUDIT_FAIL_ACTIONS,
  AUDIT_WARN_ACTIONS,
  HUMAN_ACTOR_TYPES,
  auditSearchFilter,
  auditSearchTerms,
  outcomeActions,
  parseAuditActorKind,
  parseAuditOutcome,
  postgrestList,
} from '../../_shared/audit-signals.ts';
import { resolveUserDisplays } from '../../_shared/user-display.ts';
import { auditReportNames, type AuditSubjectRow } from '../../_shared/audit-report-titles.ts';
import { oidcRecordFields } from '../../_shared/sso-oidc-record.ts';
import { requireOrgRole } from '../../_shared/org-role.ts';
import { domainChallenge, normalizeSsoDomain, routableDomains, verifiedDomainsForOrg } from '../../_shared/sso-domains.ts';
import { ensureDomainChallenge } from '../../_shared/sso-domain-challenge.ts';

export function registerSsoAuditRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // PHASE 4: ENTERPRISE — SSO, AUDIT, RETENTION, FINE-TUNING
  // ============================================================

  app.get('/v1/admin/sso/stats', jwtAuth, requireEeLicense('sso'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      ssoEntitlement: false,
      planId: 'hobby',
      planDisplayName: 'Hobby',
      totalConfigs: 0,
      registeredCount: 0,
      pendingCount: 0,
      failedCount: 0,
      manualRequiredCount: 0,
      disabledCount: 0,
      activeCount: 0,
      domainCount: 0,
      unverifiedDomainCount: 0,
      lastRegisteredAt: null as string | null,
      defaultAcsUrl: null as string | null,
      latestFailure: null as string | null,
      latestProviderName: null as string | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'upgrade_required'
        | 'registration_failed'
        | 'pending_setup'
        | 'domains_unverified'
        | 'no_providers'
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
    const ssoEntitlement = entitlement?.hasFeature('sso') ?? false;

    const { data: configs, error: configsErr } = await db
      .from('enterprise_sso_configs')
      .select(
        'provider_name, registration_status, is_active, domains, registered_at, registration_error, acs_url',
      )
      .eq('project_id', project.id);
    // A failed read is not "no providers".
    if (configsErr) return dbError(c, configsErr);

    const rows = configs ?? [];
    let registeredCount = 0;
    let pendingCount = 0;
    let failedCount = 0;
    let manualRequiredCount = 0;
    let disabledCount = 0;
    let activeCount = 0;
    let domainCount = 0;
    let lastRegisteredAt: string | null = null;
    let latestFailure: string | null = null;
    let latestProviderName: string | null = null;
    let acsFromConfig: string | null = null;

    for (const row of rows) {
      const status = row.registration_status as string;
      if (status === 'registered') registeredCount += 1;
      else if (status === 'pending') pendingCount += 1;
      else if (status === 'failed') failedCount += 1;
      else if (status === 'manual_required') manualRequiredCount += 1;
      else if (status === 'disabled') disabledCount += 1;
      if (row.is_active) activeCount += 1;
      domainCount += Array.isArray(row.domains) ? row.domains.length : 0;
      if (row.registered_at && (!lastRegisteredAt || row.registered_at > lastRegisteredAt)) {
        lastRegisteredAt = row.registered_at;
      }
      if (status === 'failed' && row.registration_error) {
        latestFailure = row.registration_error;
        latestProviderName = row.provider_name;
      }
      if (status === 'registered' && row.acs_url && !acsFromConfig) {
        acsFromConfig = row.acs_url;
      }
    }

    // Requested domains without a TXT proof do not route sign-in yet.
    let unverifiedDomainCount = 0;
    if (project.organization_id) {
      const { data: proofs, error: proofsErr } = await db
        .from('sso_domain_verifications')
        .select('status')
        .eq('organization_id', project.organization_id);
      if (!proofsErr) {
        unverifiedDomainCount = ((proofs ?? []) as Array<{ status: string }>).filter((p) => p.status !== 'verified').length;
      }
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? null;
    const defaultAcsUrl =
      acsFromConfig ?? (supabaseUrl ? `${supabaseUrl}/auth/v1/sso/saml/acs` : null);

    const projectName = project.name as string;
    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = '/sso';

    if (!ssoEntitlement) {
      topPriority = 'upgrade_required';
      topPriorityLabel = `${plan?.display_name ?? 'Hobby'} does not include SAML/OIDC — upgrade to Enterprise to enable corporate login.`;
      topPriorityTo = '/billing?tab=plans';
    } else if (failedCount > 0) {
      topPriority = 'registration_failed';
      topPriorityLabel =
        latestFailure ??
        `${failedCount} provider registration${failedCount === 1 ? '' : 's'} failed — fix metadata URL or IdP mapping.`;
    } else if (pendingCount > 0 || manualRequiredCount > 0) {
      topPriority = 'pending_setup';
      topPriorityLabel = `${pendingCount + manualRequiredCount} provider${pendingCount + manualRequiredCount === 1 ? '' : 's'} waiting — paste ACS URL + Entity ID into your IdP and test login.`;
    } else if (unverifiedDomainCount > 0) {
      topPriority = 'domains_unverified';
      topPriorityLabel = `${unverifiedDomainCount} sign-in domain${unverifiedDomainCount === 1 ? '' : 's'} not verified. Add the DNS TXT record shown below, then press Check.`;
    } else if (registeredCount === 0) {
      topPriority = 'no_providers';
      topPriorityLabel = 'Add your first SAML metadata URL below — OIDC can be saved for audit but needs support to go live.';
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${registeredCount} registered · ${activeCount} active · ${domainCount} domain${domainCount === 1 ? '' : 's'} mapped on ${projectName}.`;
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: project.id,
        projectName,
        ssoEntitlement,
        planId: plan?.id ?? 'hobby',
        planDisplayName: plan?.display_name ?? 'Hobby',
        totalConfigs: rows.length,
        registeredCount,
        pendingCount,
        failedCount,
        manualRequiredCount,
        disabledCount,
        activeCount,
        domainCount,
        unverifiedDomainCount,
        lastRegisteredAt,
        defaultAcsUrl,
        latestFailure,
        latestProviderName,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/sso', jwtAuth, requireEeLicense('sso'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { configs: [] } }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const { data, error } = await db
      .from('enterprise_sso_configs')
      .select(
        'id, project_id, provider_type, provider_name, metadata_url, entity_id, acs_url, is_active, sso_provider_id, registration_status, registration_error, registered_at, domains, created_at',
      )
      .eq('project_id', project.id)
      .limit(50);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { configs: data ?? [] } });
  });

  // Register a SAML/OIDC provider against the Supabase Auth Admin API and
  // persist a row that mirrors the canonical `auth.sso_providers` entry.
  //
  // SAML: ships the IdP metadata URL straight to GoTrue, which fetches +
  // caches it, then mints an ACS URL the user must configure on their IdP.
  // OIDC: stored in our table and surfaced to the UI; OIDC support in
  // supabase-go-true admin API is gated to enterprise tiers, so we record it
  // as 'pending' and let the operator wire it manually if their plan allows.
  //
  // Returns the canonical Auth provider ID + status so the UI can show the
  // admin which step they're on (config saved → registered → active).
  app.post('/v1/admin/sso', jwtAuth, requireEeLicense('sso'), requireFeature('sso'), async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json()) as {
      providerType: 'saml' | 'oidc';
      providerName: string;
      metadataUrl?: string;
      metadataXml?: string;
      entityId?: string;
      acsUrl?: string;
      domains?: string[];
      /** OIDC only; stored in metadata_url / entity_id (see sso-oidc-record.ts). */
      issuerUrl?: string;
      clientId?: string;
      clientSecret?: string;
    };
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const roleDenied = requireOrgRole(c, project.organization_role, 'set up single sign-on');
    if (roleDenied) return roleDenied;

    if (!['saml', 'oidc'].includes(body.providerType)) {
      return c.json(
        {
          ok: false,
          error: { code: 'BAD_PROVIDER', message: 'providerType must be saml or oidc' },
        },
        400,
      );
    }
    if (!body.providerName?.trim()) {
      return c.json(
        { ok: false, error: { code: 'MISSING_NAME', message: 'providerName is required' } },
        400,
      );
    }

    // Email domains route sign-in only once the team proves it controls them
    // with a DNS TXT record (ADR 0093). Every requested domain gets a
    // challenge; only verified ones go to Supabase Auth.
    const requestedDomains: string[] = [];
    for (const raw of Array.isArray(body.domains) ? body.domains : []) {
      const d = normalizeSsoDomain(raw);
      if (!d) {
        return c.json(
          { ok: false, error: { code: 'BAD_DOMAIN', message: `${String(raw).slice(0, 80)} is not a domain. Enter domains like example.com.` } },
          400,
        );
      }
      if (!requestedDomains.includes(d)) requestedDomains.push(d);
    }
    const orgId = project.organization_id ?? null;
    if (requestedDomains.length > 0 && !orgId) {
      return c.json({ ok: false, error: { code: 'NO_TEAM', message: 'This app is not in a team yet.' } }, 409);
    }
    const domainChallenges: Array<ReturnType<typeof domainChallenge> & { domain: string; status: string }> = [];
    for (const d of requestedDomains) {
      const challenge = await ensureDomainChallenge(db, orgId as string, d, userId);
      if (!challenge.ok) {
        const status = challenge.code === 'DOMAIN_CLAIMED' ? 409 : challenge.code === 'NOT_SET_UP' ? 503 : 500;
        return c.json({ ok: false, error: { code: challenge.code, message: challenge.message } }, status);
      }
      domainChallenges.push({ domain: d, status: challenge.row.status, ...domainChallenge(d, challenge.row.token) });
    }
    const verified = orgId ? await verifiedDomainsForOrg(db, orgId) : new Set<string>();
    const routedDomains = routableDomains(requestedDomains, verified);

    // OIDC keeps the issuer and client ID the admin typed (never the secret).
    let oidc: { metadata_url: string; entity_id: string } | null = null;
    if (body.providerType === 'oidc') {
      const record = oidcRecordFields(body);
      if (!record.ok) {
        return c.json({ ok: false, error: { code: record.code, message: record.message } }, 400);
      }
      oidc = { metadata_url: record.metadata_url, entity_id: record.entity_id };
    }

    // Audit first (ADR 0090): an SSO change is recorded before anything is
    // stored or registered. The rows below record how it ended.
    const configId = crypto.randomUUID();
    const refused = await requireAudit(c, db, {
      projectId: project.id,
      actorId: userId,
      action: 'settings.updated',
      resourceType: 'sso',
      resourceId: configId,
      metadata: {
        action: 'sso_requested',
        providerType: body.providerType,
        providerName: body.providerName,
        domains: body.domains ?? [],
      },
    });
    if (refused) return refused;

    // First persist a row in 'pending' so the UI sees state immediately even if
    // the GoTrue call fails. We update the row to 'registered' on success.
    const { data: configRow, error: insertErr } = await db
      .from('enterprise_sso_configs')
      .insert({
        id: configId,
        project_id: project.id,
        provider_type: body.providerType,
        provider_name: body.providerName,
        metadata_url: oidc ? oidc.metadata_url : body.metadataUrl ?? null,
        entity_id: oidc ? oidc.entity_id : body.entityId ?? null,
        acs_url: body.acsUrl ?? null,
        domains: requestedDomains,
        registration_status: 'pending',
      })
      .select('id')
      .single();

    if (insertErr || !configRow) {
      return dbWriteError(c, insertErr);
    }

    // SAML registration via GoTrue Admin API. We POST to /auth/v1/admin/sso/providers
    // with the metadata URL; GoTrue fetches + parses it server-side and
    // returns the canonical provider ID + ACS URL.
    if (body.providerType === 'saml') {
      if (!body.metadataUrl && !body.metadataXml) {
        await db
          .from('enterprise_sso_configs')
          .update({
            registration_status: 'failed',
            registration_error: 'SAML requires either metadataUrl or metadataXml',
          })
          .eq('id', configRow.id);
        return c.json(
          {
            ok: false,
            error: {
              code: 'MISSING_METADATA',
              message: 'SAML registration requires metadataUrl or metadataXml',
            },
          },
          400,
        );
      }

      try {
        const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
        const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
        const goTrueRes = await fetch(`${supabaseUrl}/auth/v1/admin/sso/providers`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
          },
          body: JSON.stringify({
            type: 'saml',
            metadata_url: body.metadataUrl,
            metadata_xml: body.metadataXml,
            domains: routedDomains,
            attribute_mapping: {
              keys: {
                email: { name: 'email' },
                name: { name: 'displayName' },
              },
            },
          }),
        });
        const text = await goTrueRes.text();
        if (!goTrueRes.ok) {
          await db
            .from('enterprise_sso_configs')
            .update({
              registration_status: 'failed',
              registration_error: `GoTrue ${goTrueRes.status}: ${text.slice(0, 500)}`,
            })
            .eq('id', configRow.id);
          await logAudit(db, project.id, userId, 'settings.updated', 'sso', configRow.id, {
            action: 'sso_register_failed',
            providerType: body.providerType,
            status: goTrueRes.status,
          });
          return c.json(
            { ok: false, error: { code: 'GOTRUE_ERROR', message: text.slice(0, 200) } },
            goTrueRes.status >= 500 ? 502 : 400,
          );
        }
        const provider = JSON.parse(text) as {
          id: string;
          saml?: { entity_id?: string; metadata_url?: string };
        };
        await db
          .from('enterprise_sso_configs')
          .update({
            sso_provider_id: provider.id,
            entity_id: provider.saml?.entity_id ?? body.entityId ?? null,
            acs_url: `${supabaseUrl}/auth/v1/sso/saml/acs`,
            registration_status: 'registered',
            registration_error: null,
            registered_at: new Date().toISOString(),
            is_active: true,
          })
          .eq('id', configRow.id);

        await logAudit(db, project.id, userId, 'settings.updated', 'sso', configRow.id, {
          action: 'sso_registered',
          providerType: 'saml',
          providerId: provider.id,
        });

        return c.json({
          ok: true,
          data: {
            id: configRow.id,
            providerId: provider.id,
            acsUrl: `${supabaseUrl}/auth/v1/sso/saml/acs`,
            entityId: provider.saml?.entity_id,
            status: 'registered',
            // Domains wait for their TXT record before they route sign-in.
            domains: domainChallenges,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await db
          .from('enterprise_sso_configs')
          .update({
            registration_status: 'failed',
            registration_error: msg.slice(0, 500),
          })
          .eq('id', configRow.id);
        return c.json({ ok: false, error: { code: 'NETWORK_ERROR', message: msg } }, 502);
      }
    }

    // OIDC: GoTrue's Admin SSO API only exposes SAML registration today —
    // OIDC providers must be wired up by Supabase support per-tenant. We
    // still persist the row + audit-log the request (so the operator's
    // change history is complete and so we have evidence to back up
    // their support ticket), but we deliberately mark the
    // registration_status as 'manual_required' (not 'pending', which
    // would imply Mushi will get to it on the next tick) and respond
    // with **202 Accepted** + a clear hint. 202 is the honest HTTP
    // status: we have received the request and stored it, but the work
    // is not complete and may require an out-of-band action.
    //
    // When the GoTrue OIDC admin endpoint ships, drop the env-var gate
    // below and inline the registration the same way SAML does.
    await db
      .from('enterprise_sso_configs')
      .update({
        registration_status: 'manual_required',
        registration_error:
          'OIDC requires manual provisioning by Supabase support. SAML 2.0 is fully self-service today.',
      })
      .eq('id', configRow.id);

    await logAudit(db, project.id, userId, 'settings.updated', 'sso', configRow.id, {
      action: 'sso_added',
      providerType: body.providerType,
      autoRegistered: false,
    });

    return c.json(
      {
        ok: true,
        data: {
          id: configRow.id,
          status: 'manual_required',
          domains: domainChallenges,
          hint: 'OIDC config saved for audit. Mushi Mushi cannot auto-register OIDC providers — open a Supabase support ticket and reference this config id, or switch to SAML 2.0 for self-service.',
        },
      },
      202,
    );
  });

  // Allow disconnecting an SSO provider. We deregister from GoTrue first,
  // then mark the config row 'disabled'. We never hard-delete rows because the
  // audit log + sso_state attempts reference them.
  app.delete('/v1/admin/sso/:id', jwtAuth, requireEeLicense('sso'), requireFeature('sso'), async (c) => {
    const userId = c.get('userId') as string;
    const configId = c.req.param('id')!;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const deleteDenied = requireOrgRole(c, project.organization_role, 'turn off single sign-on');
    if (deleteDenied) return deleteDenied;

    const { data: config } = await db
      .from('enterprise_sso_configs')
      .select('id, sso_provider_id')
      .eq('id', configId)
      .eq('project_id', project.id)
      .maybeSingle();
    if (!config) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);

    // Audit first (ADR 0090): the SSO provider is not removed without its record.
    const refused = await requireAudit(c, db, {
      projectId: project.id,
      actorId: userId,
      action: 'settings.deleted',
      resourceType: 'sso',
      resourceId: configId,
      metadata: { action: 'sso_disable_requested', providerId: config.sso_provider_id ?? null },
    });
    if (refused) return refused;

    if (config.sso_provider_id) {
      const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      const res = await fetch(
        `${supabaseUrl}/auth/v1/admin/sso/providers/${config.sso_provider_id}`,
        {
          method: 'DELETE',
          headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
        },
      );
      if (!res.ok && res.status !== 404) {
        const text = await res.text();
        return c.json(
          { ok: false, error: { code: 'GOTRUE_ERROR', message: text.slice(0, 200) } },
          502,
        );
      }
    }

    await db
      .from('enterprise_sso_configs')
      .update({
        is_active: false,
        registration_status: 'disabled',
      })
      .eq('id', configId);

    await logAudit(db, project.id, userId, 'settings.deleted', 'sso', configId, {
      action: 'sso_disabled',
    });
    return c.json({ ok: true });
  });

  // ADR 0090: the audit log is on for every plan and needs no license key;
  // only owners and admins read it.
  app.get('/v1/admin/audit/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      projectId: null as string | null,
      projectName: null as string | null,
      // Always true since ADR 0090 (every plan keeps an audit log). Kept so
      // older consoles don't show an upgrade prompt.
      auditLogEntitlement: true,
      planId: 'hobby',
      planDisplayName: 'Hobby',
      projectCount: 0,
      canReadAudit: false,
      totalEvents: 0,
      events24h: 0,
      events7d: 0,
      failCount24h: 0,
      warnCount24h: 0,
      humanCount24h: 0,
      agentCount24h: 0,
      systemCount24h: 0,
      activeProjectEvents24h: 0,
      latestEventAt: null as string | null,
      latestAction: null as string | null,
      latestActorEmail: null as string | null,
      topAction7d: null as string | null,
      topAction7dCount: 0,
      topAction7dSampleSize: 0,
      failActions: [...AUDIT_FAIL_ACTIONS] as string[],
      warnActions: [...AUDIT_WARN_ACTIONS] as string[],
    };

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const entitlement = await resolveActiveEntitlement(c);
    const plan = entitlement?.plan;

    // Owners and admins only (ADR 0090): members and viewers get the empty
    // card with canReadAudit false, and the console says who can see it.
    const { admin: projectIds } = await auditAdminProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: { ...empty, projectId: project.id, projectName: project.name ?? null } });
    }
    const now = Date.now();
    const since24h = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const since7d = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();

    // Exact head counts throughout: the banner, snapshot and actor-mix cards
    // link to the log filtered the same way, so the numbers must match the
    // "N matching" the log shows.
    const ACTOR_KNOWN = postgrestList([...HUMAN_ACTOR_TYPES, ...AGENT_ACTOR_TYPES]);
    const [
      { count: totalEvents },
      { count: events24h },
      { count: events7d },
      { count: activeProjectEvents24h },
      { data: recentRows },
      { count: failCount24h },
      { count: warnCount24h },
      { data: topRows },
      { count: humanCount24h },
      { count: agentCount24h },
      { count: systemCount24h },
    ] = await Promise.all([
      db.from('audit_logs').select('id', { count: 'exact', head: true }).in('project_id', projectIds),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .gte('created_at', since24h),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .gte('created_at', since7d),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', project.id)
        .gte('created_at', since24h),
      db
        .from('audit_logs')
        .select('action, actor_email, created_at')
        .in('project_id', projectIds)
        .order('created_at', { ascending: false })
        .limit(1),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .gte('created_at', since24h)
        .in('action', [...AUDIT_FAIL_ACTIONS]),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .gte('created_at', since24h)
        .in('action', [...AUDIT_WARN_ACTIONS]),
      // Most-frequent action: the newest rows up to PostgREST's row cap. The
      // sample size goes back with the count so the UI never presents a
      // sampled number as the week's total.
      db
        .from('audit_logs')
        .select('action')
        .in('project_id', projectIds)
        .gte('created_at', since7d)
        .order('created_at', { ascending: false })
        .limit(1000),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .gte('created_at', since24h)
        .in('actor_type', [...HUMAN_ACTOR_TYPES]),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .gte('created_at', since24h)
        .in('actor_type', [...AGENT_ACTOR_TYPES]),
      db
        .from('audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .gte('created_at', since24h)
        .not('actor_type', 'in', ACTOR_KNOWN),
    ]);

    const actionCounts = new Map<string, number>();
    for (const row of topRows ?? []) {
      const action = row.action as string;
      actionCounts.set(action, (actionCounts.get(action) ?? 0) + 1);
    }
    let topAction7d: string | null = null;
    let topAction7dCount = 0;
    for (const [action, count] of actionCounts) {
      if (count > topAction7dCount) {
        topAction7d = action;
        topAction7dCount = count;
      }
    }

    const latest = recentRows?.[0];

    return c.json({
      ok: true,
      data: {
        projectId: project.id,
        projectName: project.name,
        auditLogEntitlement: true,
        planId: plan?.id ?? 'hobby',
        planDisplayName: plan?.display_name ?? 'Hobby',
        projectCount: projectIds.length,
        canReadAudit: true,
        totalEvents: totalEvents ?? 0,
        events24h: events24h ?? 0,
        events7d: events7d ?? 0,
        failCount24h: failCount24h ?? 0,
        warnCount24h: warnCount24h ?? 0,
        humanCount24h: humanCount24h ?? 0,
        agentCount24h: agentCount24h ?? 0,
        systemCount24h: systemCount24h ?? 0,
        activeProjectEvents24h: activeProjectEvents24h ?? 0,
        latestEventAt: (latest?.created_at as string | undefined) ?? null,
        latestAction: (latest?.action as string | undefined) ?? null,
        latestActorEmail: (latest?.actor_email as string | undefined) ?? null,
        topAction7d,
        topAction7dCount,
        topAction7dSampleSize: topRows?.length ?? 0,
        failActions: [...AUDIT_FAIL_ACTIONS],
        warnActions: [...AUDIT_WARN_ACTIONS],
      },
    });
  });

  app.get('/v1/admin/audit', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // ADR 0090: owners and admins read every row of their projects. Members
    // and viewers read only their own actions (actor_id = the caller); the
    // scope is applied here, so no query parameter widens it.
    const { readable, admin: projectIds } = await auditAdminProjectIds(c, db, userId);
    const ownOnlyProjectIds = readable.filter((id) => !projectIds.includes(id));
    const scope: 'all' | 'own' = projectIds.length === 0 && ownOnlyProjectIds.length > 0 ? 'own' : 'all';
    // ?project=deleted: rows of projects that no longer exist, in orgs where
    // the caller is an owner or admin. They are kept after a project delete.
    const deletedOnly = c.req.query('project') === 'deleted';
    let deletedScope: { orgIds: string[]; live: string[] } | null = null;
    if (deletedOnly) {
      const orgIds = await auditAdminOrgIds(db, userId);
      deletedScope = { orgIds, live: await liveProjectIds(db, orgIds) };
    }

    const action = c.req.query('action');
    const resourceType = c.req.query('resource_type');
    const actor = c.req.query('actor');
    // actor_type is derived from actor_id shape so the FE can split human vs
    // agent vs system bots (cron / webhook / migration). .
    // Mapping:
    //   human  -> actor_id is a uuid (auth.users.id) AND actor_email is set
    //   agent  -> actor_id starts with 'agent_' or actor_email like 'agent-%@'
    //   system -> actor_id is null OR starts with 'cron_' / 'system_' / 'webhook_'
    const actorType = parseAuditActorKind(c.req.query('actor_type'));
    const outcome = parseAuditOutcome(c.req.query('outcome'));
    const since = c.req.query('since');
    const searchFilter = auditSearchFilter(auditSearchTerms(c.req.query('q')));
    const limit = Math.min(Number(c.req.query('limit') ?? 50), 200);
    const offset = Math.max(Number(c.req.query('offset') ?? 0), 0);

    let query = db
      .from('audit_logs')
      .select(
        'id, project_id, project_name, chain_seq, actor_id, actor_email, actor_type, action, resource_type, resource_id, metadata, created_at',
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (deletedScope) {
      query = query.in('organization_id', deletedScope.orgIds);
      if (deletedScope.live.length > 0) query = query.not('project_id', 'in', postgrestList(deletedScope.live));
    } else if (ownOnlyProjectIds.length === 0) {
      query = query.in('project_id', projectIds);
    } else if (projectIds.length === 0) {
      query = query.in('project_id', ownOnlyProjectIds).eq('actor_id', userId);
    } else {
      // Admin on some projects, member on others: every row of the first,
      // the caller's own rows of the second.
      query = query.in('project_id', readable).or(`project_id.in.${postgrestList(projectIds)},actor_id.eq.${userId}`);
    }

    if (action) query = query.eq('action', action);
    if (resourceType) query = query.eq('resource_type', resourceType);
    if (actor) query = query.ilike('actor_email', `%${actor}%`);
    if (since) query = query.gte('created_at', since);
    if (outcome) query = query.in('action', [...outcomeActions(outcome)]);
    if (searchFilter) query = query.or(searchFilter);
    // Same groupings as the stats route's actor-mix counts (audit-signals.ts).
    if (actorType === 'human') {
      query = query.in('actor_type', [...HUMAN_ACTOR_TYPES]);
    } else if (actorType === 'agent') {
      query = query.in('actor_type', [...AGENT_ACTOR_TYPES]);
    } else if (actorType === 'system') {
      query = query.not('actor_type', 'in', postgrestList([...HUMAN_ACTOR_TYPES, ...AGENT_ACTOR_TYPES]));
    }

    const { data, count, error } = await query;
    // A failed query used to come back as an empty page, which the console
    // shows as "No entries match these filters".
    if (error) return dbError(c, error);
    // Name the actor. Console and MCP actions log a user id with no email, so
    // the activity feed showed raw UUIDs labelled "Agent" (2026-10-04 audit).
    const rows = (data ?? []) as Array<{ actor_id: string | null; actor_email: string | null } & AuditSubjectRow>;
    const [people, reports] = await Promise.all([
      resolveUserDisplays(
        db as unknown as Parameters<typeof resolveUserDisplays>[0],
        rows.filter((r) => !r.actor_email).map((r) => r.actor_id),
      ),
      // Name the report too: titles only from projects whose reports the caller may open.
      auditReportNames(db, rows, readable),
    ]);
    const logs = rows.map((r, i) => {
      const person = r.actor_id ? people.get(r.actor_id) : undefined;
      // actor_email stays the stored value (the ?actor= filter matches it);
      // the looked-up email rides alongside for display only.
      return {
        ...r,
        actor_name: person?.name ?? null,
        actor_display_email: r.actor_email ?? person?.email ?? null,
        ...reports[i],
      };
    });
    return c.json({ ok: true, data: { logs, count: count ?? 0, scope } });
  });

}
