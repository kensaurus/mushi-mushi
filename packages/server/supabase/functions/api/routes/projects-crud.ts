import { readPublicPageStoreConfig, regeneratePublicSitemap, removeProjectPublicPage } from '../../_shared/public-page-store.ts';
import { deleteProjectFiles } from '../../_shared/project-files.ts';
import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { reportMessage } from '../../_shared/sentry.ts';
import { compareSemver, resolveSdkFreshnessStatus } from '../../_shared/sdk-version-compare.ts';
import {
  fetchLatestReportsBatch,
  fetchProjectSdkObservations,
  resolveProjectSdkIdentity,
} from '../../_shared/sdk-observation.ts';
import { ensureRepoDeclaredSdkObservation } from '../../_shared/sdk-repo-scan.ts';
import { apiKeyAuth, jwtAuth } from '../../_shared/auth.ts';
import { logAuditRequired, requireAudit } from '../../_shared/audit-required.ts';
import { emitProductEvent } from '../../_shared/product-events.ts';
import { dbError, enumerateAccessibleProjectIds } from '../shared.ts';
import { resolvePlanForScope } from '../../_shared/entitlements.ts';
import { appLimitDenial } from '../../_shared/plan-app-limit.ts';
import { moveBillingAnchors } from '../../_shared/org-billing.ts';
import { insertProjectWithFreeSlug } from '../../_shared/project-slug.ts';
import { SAMPLE_REPORT_OR_FILTER, seedSampleReport } from '../../_shared/sample-report.ts';
import { failedFixPreviews, loadRecentFixTruths } from '../../_shared/fix-report-truth-load.ts';
import { openBugsQuery, openCriticalByProject } from '../../_shared/open-bugs.ts';
import { projectCapabilities } from '../../_shared/project-capabilities.ts';
import { updateProjectNaming, type NamingChange } from '../../_shared/project-naming.ts';
import { PROJECT_NAME_MAX, readStoreNames, storeNameSuggestions, storeTitles } from '../../_shared/store-name.ts';
import { freshestHeartbeat, isSdkKey, loadProjectCounts } from '../../_shared/setup-signals.ts';

/**
 * Exact report count per project, one `head: true` count query each. Never
 * reads report rows, so PostgREST's max-rows cap cannot truncate the
 * answer. Throws on the first query error.
 */
async function countReportsPerProject(
  db: ReturnType<typeof getServiceClient>,
  projectIds: string[],
): Promise<Record<string, number>> {
  const entries = await Promise.all(
    projectIds.map(async (id) => {
      const { count, error } = await db
        .from('reports')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', id)
        // The labelled sample bug is not an ingested report (sample-report.ts).
        .or(SAMPLE_REPORT_OR_FILTER);
      if (error) throw error;
      return [id, count ?? 0] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/** The store-name fields of a projects-list row (ADR 0126). */
function storeNameFields(name: string | null, raw: unknown) {
  const names = readStoreNames(raw);
  return { store_names: storeTitles(names), store_name_suggestions: storeNameSuggestions(name, names) };
}

/** The repo-declared SDK scan on the projects list runs at most this often per app and worker. */
const REPO_SCAN_EVERY_MS = 6 * 3_600_000;
const repoScanAt = new Map<string, number>();

export function registerProjectsCrudRoutes(app: Hono<{ Variables: Variables }>): void {
  // Lenient UUID matcher (any 8-4-4-4-12 hex). The strict v1–v5 form in
  // shared.ts rejects seed/test rows like `a0000000-0000-0000-0000-000000000001`
  // because the version nibble is `0`. We need to delete those, so be
  // permissive at the boundary and let the DB enforce key shape.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  app.get('/v1/admin/projects', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // One Server-Timing entry per read part (as on /portfolio): this list ran at p90 3.8 s under
    // load on 2026-12-04, and the browser's network tab should name the slow part.
    const timing: string[] = [];
    const t0 = performance.now();
    const timed = <T,>(name: string, p: PromiseLike<T>): Promise<T> => {
      const ts = performance.now();
      return Promise.resolve(p).finally(() => timing.push(`${name};dur=${Math.round(performance.now() - ts)}`));
    };

    // Teams v1: a user can see every project in any organization they're a
    // member of, plus any legacy project they directly own (covers
    // pre-org-backfill rows). The previous `.eq('owner_id', userId)` filter
    // showed "0 projects" to every team member who wasn't also the owner —
    // so an invited collaborator hit /onboarding and couldn't reach the org's
    // real projects (verified in production: kensaurus@gmail.com saw 0 of
    // 3 projects despite being a confirmed member of the seed account's
    // org). `accessibleProjectIds` is the canonical helper already used by
    // /v1/admin/billing/* and the entitlements layer; the projects list is
    // the only owner-only filter that hadn't been migrated.
    // Must enumerate ALL accessible projects — not callerProjectIds, which
    // honours X-Mushi-Project-Id and would hide every other row once the
    // user picks a project in ProjectSwitcher (chicken-and-egg trap).
    const accessibleIds = await timed('access', enumerateAccessibleProjectIds(c, db, userId));
    if (accessibleIds.length === 0) return c.json({ ok: true, data: { projects: [] } });

    // Pull the projects + the user's role in each project's org so the FE can
    // gate destructive actions (delete project, manage members) on org role
    // without a second round-trip per row.
    const [{ data: projectRows }, { data: memberships }] = await timed('projects', Promise.all([
      db
        .from('projects')
        // `plan_tier` and `data_residency_region` are surfaced so the FE
        // can render plan / region badges next to each project — both are
        // already stored on the row but were never plumbed through, so
        // ProjectsPage had no way to show "this project is on Pro, EU".
        // Boost shipped 2026-05-07 along with the repo + codebase joins
        // below.
        .select('id, name, slug, created_at, organization_id, owner_id, plan_tier, data_residency_region, icon_url, store_names, name_follows_store')
        .in('id', accessibleIds)
        .order('created_at', { ascending: false }),
      db
        .from('organization_members')
        .select('organization_id, role')
        .eq('user_id', userId),
    ]));

    const roleByOrg = new Map<string, string>();
    for (const m of memberships ?? []) roleByOrg.set(m.organization_id, m.role);

    // owner_id stays server-side; it only feeds projectCapabilities below.
    const ownerById = new Map<string, string | null>();
    for (const p of projectRows ?? []) {
      ownerById.set(p.id, (p as { owner_id?: string | null }).owner_id ?? null);
    }

    const projects = (projectRows ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      created_at: p.created_at,
      organization_id: p.organization_id,
      plan_tier: (p as { plan_tier?: string | null }).plan_tier ?? null,
      data_residency_region:
        (p as { data_residency_region?: string | null }).data_residency_region ?? null,
      // The app's store icon for the switcher (_shared/app-icon.ts); null when none is known.
      icon_url: (p as { icon_url?: string | null }).icon_url ?? null,
      // The store titles last seen in the icon lookup (_shared/store-name.ts, ADR 0126): full titles
      // by store, the short names that differ from this name, and whether the name follows them.
      ...storeNameFields(p.name, (p as { store_names?: unknown }).store_names),
      name_follows_store: (p as { name_follows_store?: boolean | null }).name_follows_store === true,
      // null for legacy owned-but-not-in-org rows; FE treats that as 'owner'.
      organization_role: p.organization_id ? roleByOrg.get(p.organization_id) ?? null : null,
    }));

    const projectIds = projects.map((p) => p.id);

    // `latestReports` takes each project's own newest report (one LATERAL
    // LIMIT 1 per project in project_latest_reports, or one query per project
    // as the fallback). The previous single-query approach with a global
    // `limit(projectIds.length * 2)` would silently report `last_report_at: null`
    // for any project whose newest report was older than the top N rows of a
    // sibling project — see UX audit: glot.it showed "last report never" despite
    // having 31 reports because mushi-mushi (sister project) had pushed it past
    // the limit window.
    // PDCA bottleneck rollup is computed per-project so the projects list can
    // show "where this project is stuck" inline. previously
    // the only signal was last_report_at, which doesn't tell the user whether
    // they need to triage, ship a fix, or wire integrations.
    const oneHourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const fourteenDaysAgo = new Date(Date.now() - 14 * 86_400_000).toISOString();

    // 30-day rollup window for the severity breakdown surfaced on the
    // projects list. A month is enough to outweigh a single
    // late-night spike but short enough to reflect "the current state of
    // this project". Reusing this constant rather than re-deriving it
    // inline so the FE help-copy ("last 30 days") and the SQL filter
    // can never drift.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();

    const [
      projectCounts,
      allKeys,
      members,
      latestReports,
      sdkObservations,
      planBacklogs,
      checkPending,
      repos,
      severityRows,
      projectSettingsRows,
      { data: sdkCatalogRows },
      projectFixTruths,
      openCriticalRows,
    ] = await Promise.all([
        // Exact report and live indexed-file counts per project in one RPC
        // (console_project_counts). Reading the rows and counting them in JS
        // stopped at PostgREST's row cap (QA #136) and counted symbol chunks
        // and tombstones as files. Codebase index footprint matters: a
        // project with an attached repo but zero indexed files is one where
        // codebase-aware features (RAG-augmented triage, fix suggestions,
        // ontology mapping) silently degrade.
        timed('counts', loadProjectCounts(db, projectIds, { strict: true })),
        // Pull `last_seen_*` per-key alongside the existing identity columns so
        // ProjectsPage's SdkHealthSummary can render per-key connectivity
        // status without a second round-trip. The same heartbeat columns power
        // the dashboard onboarding checklist (see the dashboard route's
        // setup_steps[id=sdk_installed].diagnostic). Missing on /projects was a
        // discovery gap surfaced by the 2026-05-07 SDK integration audit:
        // "I generated a key 4 days ago, why am I seeing 0 reports?" — the
        // answer (`last_seen_at IS NULL`, key never connected) was already in
        // the row, just never exposed where users look.
        db
          .from('project_api_keys')
          .select(
            'id, project_id, key_prefix, created_at, is_active, scopes, label, last_seen_at, last_seen_origin, last_seen_user_agent, last_seen_endpoint_host',
          )
          .in('project_id', projectIds)
          .order('created_at', { ascending: false }),
        db.from('project_members').select('project_id, user_id, role').in('project_id', projectIds),
        // The newest report and the newest SDK-stamped report per project, in
        // one call (project_latest_reports) instead of two queries per project.
        timed('latest', fetchLatestReportsBatch(db, projectIds)),
        timed('sdk', fetchProjectSdkObservations(db, projectIds)),
        db
          .from('reports')
          .select('project_id')
          .in('project_id', projectIds)
          .eq('status', 'new')
          .lt('created_at', oneHourAgo),
        db
          .from('classification_evaluations')
          .select('report_id, project_id, classification_agreed, created_at')
          .in('project_id', projectIds)
          .gte('created_at', fourteenDaysAgo),
        // Repo connections for the "About this project" surface on
        // ProjectsPage. We pull every connected repo (a project can
        // legitimately wire up multiple) but the FE picks the primary
        // one for the row chip and shows the full list in the
        // configurator. `last_index_*` columns drive the freshness
        // badge so users notice when their codebase index has gone
        // stale (e.g. the OpenAI rate-limit case observed on glot-it
        // 2026-05-07: indexing failed and there was no surface that
        // told them).
        db
          .from('project_repos')
          .select(
            'id, project_id, repo_url, role, default_branch, is_primary, indexing_enabled, last_indexed_at, last_index_attempt_at, last_index_error, github_app_installation_id, created_at, index_swept_at, index_coverage_state, index_files_indexed, index_files_eligible',
          )
          .in('project_id', projectIds)
          .order('is_primary', { ascending: false })
          .order('created_at', { ascending: true }),
        // Severity breakdown over the last 30 days, plus signal data
        // for the new ProjectsPage chips: 7-day report trend (this
        // 7d vs prior 7d) and "Sentry connected" detection (≥1
        // report in 30d carries a Sentry trace id). All bucketed in
        // JS — Postgres-side `group by` would need a fresh RPC and
        // these series are tiny (≤ project_count × 30d × few KB).
        db
          .from('reports')
          .select('project_id, severity, created_at, sentry_trace_id')
          .in('project_id', projectIds)
          .or(SAMPLE_REPORT_OR_FILTER)
          .gte('created_at', thirtyDaysAgo),
        db
          .from('project_settings')
          .select('project_id, github_repo_url')
          .in('project_id', projectIds),
        // The latest-version catalogue and the fix truths used to run one
        // after the other once this batch finished; neither depends on it.
        db
          .from('sdk_versions')
          .select('package, version, deprecated, deprecation_message, released_at')
          .order('released_at', { ascending: false }),
        // Per REPORT from its current state (fix-report-truth.ts): a report a
        // merged PR fixed never counts as failed, however many earlier attempts
        // failed. Same 30-day report window as the dashboard and /fixes.
        timed('fixes', loadRecentFixTruths(db as unknown as Parameters<typeof loadRecentFixTruths>[0], projectIds)),
        // Open critical bugs, any age (_shared/open-bugs.ts): the sidebar badge and the
        // app switcher's "N critical" chip. They read severity_breakdown_30d.critical,
        // which counted fixed bugs too ("2 critical" with none open, 2026-12-01).
        openBugsQuery<{ eq: (c: string, v: string) => PromiseLike<{ data: unknown[] | null; error: unknown }> }>(db, projectIds, { columns: 'project_id, severity' }).eq('severity', 'critical'),
      ]);
    const openCritical = openCriticalByProject(
      openCriticalRows.error ? [] : ((openCriticalRows.data ?? []) as Array<{ project_id: string; severity: string | null }>),
    );

    const { latest: latestReportTimestamps, stamped: stampedSdkReports } = latestReports;

    const settingsGithubByProject: Record<string, string | null> = {};
    for (const s of projectSettingsRows.data ?? []) {
      settingsGithubByProject[s.project_id] =
        (s as { github_repo_url?: string | null }).github_repo_url ?? null;
    }

    const countMap: Record<string, number> = Object.fromEntries(
      projectIds.map((pid) => [pid, projectCounts.get(pid)?.reports ?? 0]),
    );

    const keyMap: Record<string, Array<Record<string, unknown>>> = {};
    for (const k of allKeys.data ?? []) {
      if (!keyMap[k.project_id]) keyMap[k.project_id] = [];
      keyMap[k.project_id].push({
        id: k.id,
        key_prefix: k.key_prefix,
        created_at: k.created_at,
        is_active: k.is_active,
        revoked: !k.is_active,
        scopes: (k as any).scopes ?? [],
        label: (k as any).label ?? null,
        // Heartbeat columns — the SDK populates these on every authenticated
        // request via apiKeyAuth. `null` on an active key === created but
        // never used; a stale timestamp + a `last_seen_endpoint_host` that
        // doesn't match this admin's host === SDK pointed at a different
        // backend. Both diagnostics are rendered by SdkHealthSummary.
        last_seen_at: (k as { last_seen_at?: string | null }).last_seen_at ?? null,
        last_seen_origin: (k as { last_seen_origin?: string | null }).last_seen_origin ?? null,
        last_seen_user_agent:
          (k as { last_seen_user_agent?: string | null }).last_seen_user_agent ?? null,
        last_seen_endpoint_host:
          (k as { last_seen_endpoint_host?: string | null }).last_seen_endpoint_host ?? null,
      });
    }

    const memberMap: Record<string, Array<{ user_id: string; role: string }>> = {};
    for (const m of members.data ?? []) {
      if (!memberMap[m.project_id]) memberMap[m.project_id] = [];
      memberMap[m.project_id].push({ user_id: m.user_id, role: m.role });
    }

    const lastReportMap: Record<string, string> = {};
    for (const r of latestReportTimestamps) {
      if (r.created_at) lastReportMap[r.project_id] = r.created_at;
    }

    const observationByProject = new Map(sdkObservations.map((o) => [o.project_id, o]));
    const stampedByProject = new Map(stampedSdkReports.map((r) => [r.project_id, r]));
    const resolvedSdkByProject: Record<string, ReturnType<typeof resolveProjectSdkIdentity>> = {};
    for (const pid of projectIds) {
      resolvedSdkByProject[pid] = resolveProjectSdkIdentity(
        observationByProject.get(pid),
        stampedByProject.get(pid),
      );
    }

    // Latest published version per @mushi-mushi/* package. Sourced from the
    // `sdk_versions` catalogue (populated by the publish workflow — see
    // `20260429000000_sdk_versions.sql`). One row per package, picking the
    // most recently released version. The FE compares each project's
    // last-seen `sdk_version` against this map to render "Up to date /
    // Outdated / Deprecated" feedback in the project row.
    //
    // Done as a single query (not per-project) because the catalogue is
    // tiny (one row per package) and shared across every row — a project
    // running @mushi-mushi/web@0.7 is "outdated" the same way regardless of
    // which org owns it.
    interface LatestSdk {
      version: string;
      deprecated: boolean;
      deprecation_message: string | null;
      released_at: string;
    }
    const latestSdkVersions: Record<string, LatestSdk> = {};
    for (const row of sdkCatalogRows ?? []) {
      // Multiple catalogue rows per package (history). Pick the highest
      // semver — released_at alone can lie when migrations backfill old rows.
      const existing = latestSdkVersions[row.package];
      const candidate: LatestSdk = {
        version: row.version,
        deprecated: !!row.deprecated,
        deprecation_message:
          (row as { deprecation_message?: string | null }).deprecation_message ?? null,
        released_at: row.released_at,
      };
      if (!existing || compareSemver(candidate.version, existing.version) > 0) {
        latestSdkVersions[row.package] = candidate;
      }
    }

    const planBacklogMap: Record<string, number> = {};
    for (const r of planBacklogs.data ?? []) {
      planBacklogMap[r.project_id] = (planBacklogMap[r.project_id] ?? 0) + 1;
    }

    const fixInflightMap: Record<string, number> = {};
    const fixFailedMap: Record<string, number> = {};
    for (const t of projectFixTruths.truths.values()) {
      const pid = projectFixTruths.reports.get(t.reportId)?.project_id;
      if (!pid) continue;
      if (t.state === 'failed') fixFailedMap[pid] = (fixFailedMap[pid] ?? 0) + 1;
      else if (t.state === 'in_flight') fixInflightMap[pid] = (fixInflightMap[pid] ?? 0) + 1;
    }

    const checkDisagreeMap: Record<string, number> = {};
    for (const e of checkPending.data ?? []) {
      if (e.classification_agreed === false) {
        checkDisagreeMap[e.project_id] = (checkDisagreeMap[e.project_id] ?? 0) + 1;
      }
    }

    // Repo rollups. The first row per project is the "primary" repo
    // (Postgres ordering guarantees `is_primary DESC, created_at ASC`).
    // Everything else is exposed as the `repos[]` list so the FE can
    // surface "+2 more" without a second round-trip when a project has
    // a monorepo + sister repos.
    interface RepoRow {
      id: string;
      project_id: string;
      repo_url: string | null;
      role: string | null;
      default_branch: string | null;
      is_primary: boolean | null;
      indexing_enabled: boolean | null;
      last_indexed_at: string | null;
      last_index_attempt_at: string | null;
      last_index_error: string | null;
      github_app_installation_id: number | null;
      created_at: string;
      /** Since 20261003160000: last sweep (complete or partial) and its coverage. */
      index_swept_at?: string | null;
      index_coverage_state?: string | null;
      index_files_indexed?: number | null;
      index_files_eligible?: number | null;
    }
    const reposByProject: Record<string, RepoRow[]> = {};
    for (const r of (repos.data ?? []) as RepoRow[]) {
      if (!reposByProject[r.project_id]) reposByProject[r.project_id] = [];
      reposByProject[r.project_id].push(r);
    }

    // Repo-scan fallback: dogfood monorepos (workspace:*) and projects that
    // heartbeat without stamped reports never land in project_sdk_observations
    // via the report/heartbeat writers alone.
    const scanNow = Date.now();
    const repoScanTargets = projectIds.filter((pid) => {
      if (resolvedSdkByProject[pid]?.sdk_version) return false;
      // At most once per REPO_SCAN_EVERY_MS per worker: every list load re-ran ~15 GitHub calls per
      // such app in the background, on the same worker that answers the next console request.
      const last = repoScanAt.get(pid);
      if (last && scanNow - last < REPO_SCAN_EVERY_MS) return false;
      const primary = reposByProject[pid]?.[0];
      return Boolean(primary?.repo_url || settingsGithubByProject[pid]);
    });
    // Run in the BACKGROUND, concurrency-capped. Each scan issues ~15 sequential
    // GitHub Contents API calls; awaiting them inline blocked the whole list
    // response and risked the edge-function timeout + GitHub rate limit as the
    // project count grew. Results land in project_sdk_observations and surface
    // on the next list load (same fire-and-forget pattern as the report/heartbeat
    // observation writers).
    if (repoScanTargets.length > 0) {
      for (const pid of repoScanTargets) repoScanAt.set(pid, scanNow);
      const runScans = async () => {
        const CONCURRENCY = 3;
        for (let i = 0; i < repoScanTargets.length; i += CONCURRENCY) {
          const batch = repoScanTargets.slice(i, i + CONCURRENCY);
          await Promise.all(
            batch.map(async (pid) => {
              const primary = reposByProject[pid]?.[0];
              const repoUrl = primary?.repo_url ?? settingsGithubByProject[pid] ?? null;
              await ensureRepoDeclaredSdkObservation(db, pid, repoUrl).catch(() => {});
            }),
          );
        }
      };
      const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } })
        .EdgeRuntime;
      if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(runScans());
      else void runScans();
    }

    const codebaseFileCount: Record<string, number> = Object.fromEntries(
      projectIds.map((pid) => [pid, projectCounts.get(pid)?.indexedFiles ?? 0]),
    );

    // Severity breakdown over `thirtyDaysAgo`. We accept any string for
    // `severity` since the column is plain text — the FE collapses
    // unknown values into an "other" bucket so a misclassified report
    // never breaks the chip row.
    //
    // Same loop folds in two adjacent signals so we don't pay for
    // re-iteration on a list that can carry 5–10K rows on a busy
    // project: (a) Sentry-connected detection — true when ≥1 report
    // in 30d carries a `sentry_trace_id`; (b) 7-day vs prior-7-day
    // count for the trend arrow on the project row.
    interface SeverityRow {
      project_id: string;
      severity: string | null;
      created_at?: string | null;
      sentry_trace_id?: string | null;
    }
    const severityByProject: Record<string, Record<string, number>> = {};
    const sentryConnectedCount: Record<string, number> = {};
    const last7Count: Record<string, number> = {};
    const prev7Count: Record<string, number> = {};
    const sevenDaysAgoMs = Date.now() - 7 * 86_400_000;
    const fourteenDaysAgoMs = Date.now() - 14 * 86_400_000;
    for (const r of (severityRows.data ?? []) as SeverityRow[]) {
      const sev = (r.severity ?? 'unknown').toLowerCase();
      if (!severityByProject[r.project_id]) severityByProject[r.project_id] = {};
      severityByProject[r.project_id][sev] =
        (severityByProject[r.project_id][sev] ?? 0) + 1;
      if (r.sentry_trace_id) {
        sentryConnectedCount[r.project_id] =
          (sentryConnectedCount[r.project_id] ?? 0) + 1;
      }
      if (r.created_at) {
        const tsMs = new Date(r.created_at).getTime();
        if (tsMs >= sevenDaysAgoMs) {
          last7Count[r.project_id] = (last7Count[r.project_id] ?? 0) + 1;
        } else if (tsMs >= fourteenDaysAgoMs) {
          prev7Count[r.project_id] = (prev7Count[r.project_id] ?? 0) + 1;
        }
      }
    }

    const enriched = (projects ?? []).map((p) => {
      const keys = keyMap[p.id] ?? [];
      const planCount = planBacklogMap[p.id] ?? 0;
      const doInflight = fixInflightMap[p.id] ?? 0;
      const doFailed = fixFailedMap[p.id] ?? 0;
      const disagreements = checkDisagreeMap[p.id] ?? 0;
      // Pick the single most-urgent stage so the FE can render one bottleneck
      // pill per row without a chart. Mirrors the dashboard focusStage logic
      // but scoped per-project.
      let bottleneckStage: 'plan' | 'do' | 'check' | 'act' | null = null;
      let bottleneckLabel: string | null = null;
      let bottleneckCount: number | null = null;
      if (doFailed > 0) {
        bottleneckStage = 'do';
        bottleneckCount = doFailed;
        bottleneckLabel = `${doFailed} ${doFailed === 1 ? 'report' : 'reports'} still unfixed after an auto-fix attempt`;
      } else if (planCount > 5) {
        bottleneckStage = 'plan';
        bottleneckCount = planCount;
        bottleneckLabel = `${planCount} reports waiting > 1h to triage`;
      } else if (disagreements > 3) {
        bottleneckStage = 'check';
        bottleneckCount = disagreements;
        bottleneckLabel = `${disagreements} judge ${disagreements === 1 ? 'disagrees' : 'disagree'} with classifier`;
      } else if (doInflight > 0) {
        bottleneckStage = 'do';
        bottleneckCount = doInflight;
        bottleneckLabel = `${doInflight} ${doInflight === 1 ? 'fix in flight' : 'fixes in flight'}`;
      } else if (planCount > 0) {
        bottleneckStage = 'plan';
        bottleneckCount = planCount;
        bottleneckLabel = `${planCount} ${planCount === 1 ? 'report waiting' : 'reports waiting'} > 1h`;
      }
      // SDK freshness — only meaningful when at least one report has
      // landed (otherwise we have no version to compare against). The FE
      // treats `sdk_status: 'unknown'` as "no data yet, don't paint a
      // badge" so projects in their first 60 seconds don't blink red
      // before the first ingest arrives.
      const resolvedSdk = resolvedSdkByProject[p.id] ?? {
        sdk_package: null,
        sdk_version: null,
        sdk_observation_source: null,
      };
      const sdkPackage = resolvedSdk.sdk_package;
      const sdkVersion = resolvedSdk.sdk_version;
      const latestForPackage = sdkPackage ? latestSdkVersions[sdkPackage] ?? null : null;
      const sdkStatus = resolveSdkFreshnessStatus({
        sdkPackage,
        sdkVersion,
        catalogVersion: latestForPackage?.version ?? null,
        catalogDeprecated: !!latestForPackage?.deprecated,
      });
      // Repos for "About this project" surface. Primary first, others
      // trailing. We expose `github_app_connected` as a boolean rather
      // than the installation id so the FE can render a "Connected via
      // GitHub App" badge without leaking the integer (which is mostly
      // identifying for the install but not useful in the row chip).
      const projectRepos = reposByProject[p.id] ?? [];
      const repos = projectRepos.map((r) => ({
        id: r.id,
        repo_url: r.repo_url,
        role: r.role,
        default_branch: r.default_branch,
        is_primary: !!r.is_primary,
        indexing_enabled: !!r.indexing_enabled,
        last_indexed_at: r.last_indexed_at,
        last_index_attempt_at: r.last_index_attempt_at,
        last_index_error: r.last_index_error,
        github_app_connected: r.github_app_installation_id != null,
        index_swept_at: r.index_swept_at ?? null,
        index_coverage_state: r.index_coverage_state ?? null,
        index_files_indexed: r.index_files_indexed ?? null,
        index_files_eligible: r.index_files_eligible ?? null,
      }));
      const settingsGithubUrl = settingsGithubByProject[p.id] ?? null;
      const primaryRepo =
        repos[0] ??
        (settingsGithubUrl
          ? {
              id: 'settings-fallback',
              repo_url: settingsGithubUrl,
              role: 'primary',
              default_branch: null,
              is_primary: true,
              indexing_enabled: false,
              last_indexed_at: null,
              last_index_attempt_at: null,
              last_index_error: null,
              github_app_connected: true,
              index_swept_at: null,
              index_coverage_state: null,
              index_files_indexed: null,
              index_files_eligible: null,
            }
          : null);

      const indexedFileCount = codebaseFileCount[p.id] ?? 0;

      // Severity buckets — rolled up to the four canonical buckets
      // we use everywhere else (critical / major / minor / trivial)
      // plus an `other` catch-all so misclassified rows don't get
      // dropped silently.
      const sevRaw = severityByProject[p.id] ?? {};
      const severity_breakdown_30d = {
        critical: sevRaw['critical'] ?? 0,
        major: sevRaw['major'] ?? 0,
        minor: sevRaw['minor'] ?? 0,
        trivial: sevRaw['trivial'] ?? 0,
        other:
          Object.entries(sevRaw)
            .filter(([k]) => !['critical', 'major', 'minor', 'trivial'].includes(k))
            .reduce((acc, [, v]) => acc + v, 0),
        total: Object.values(sevRaw).reduce((acc, v) => acc + v, 0),
      };

      const last7d = last7Count[p.id] ?? 0;
      const prev7d = prev7Count[p.id] ?? 0;
      // Trend: relative delta in count from last 7d vs the prior 7d.
      // We expose direction + magnitude separately so the FE can pick
      // a chip style without re-deriving thresholds. `flat` covers the
      // small-noise case where both counts are tiny (≤1 each) — the
      // signal isn't meaningful below that floor.
      const trendDelta = last7d - prev7d;
      let trendDirection: 'up' | 'down' | 'flat' = 'flat';
      if (last7d <= 1 && prev7d <= 1) {
        trendDirection = 'flat';
      } else if (trendDelta > 0) {
        trendDirection = 'up';
      } else if (trendDelta < 0) {
        trendDirection = 'down';
      }
      const sentryReports = sentryConnectedCount[p.id] ?? 0;
      const capabilities = projectCapabilities({
        userId,
        ownerId: ownerById.get(p.id) ?? null,
        organizationId: p.organization_id ?? null,
        orgRole: p.organization_role,
        projectRole:
          (memberMap[p.id] ?? []).find((m) => m.user_id === userId)?.role ?? null,
      });
      return {
        ...p,
        ...capabilities,
        report_count: countMap[p.id] ?? 0,
        api_keys: keys,
        active_key_count: keys.filter((k) => k.is_active).length,
        member_count: (memberMap[p.id] ?? []).length,
        members: memberMap[p.id] ?? [],
        last_report_at: lastReportMap[p.id] ?? null,
        pdca_bottleneck: bottleneckStage,
        pdca_bottleneck_label: bottleneckLabel,
        pdca_bottleneck_count: bottleneckCount,
        failed_fixes_preview: failedFixPreviews(projectFixTruths, { projectId: p.id, limit: 3 }),
        sdk_package: sdkPackage,
        sdk_version: sdkVersion,
        sdk_observation_source: resolvedSdk.sdk_observation_source,
        sdk_latest_version: latestForPackage?.version ?? null,
        sdk_deprecation_message: latestForPackage?.deprecation_message ?? null,
        sdk_status: sdkStatus,
        primary_repo: primaryRepo,
        repos,
        indexed_file_count: indexedFileCount,
        severity_breakdown_30d,
        // Null when the read failed: the console then shows no critical chip rather than a wrong 0.
        open_critical: openCriticalRows.error ? null : (openCritical.get(p.id) ?? 0),
        // 2026-05-07 SDK observability boost — surfaced on the projects
        // list so the user can see "Sentry is wired up" + "trend is
        // accelerating" without opening a single project.
        sentry_connected: sentryReports > 0,
        sentry_connected_reports_30d: sentryReports,
        trend_7d: {
          last7d,
          prev7d,
          delta: trendDelta,
          direction: trendDirection,
        },
      };
    });

    // The host that *this* admin response was served from. The frontend
    // compares it to each key's `last_seen_endpoint_host` to detect the
    // common mis-config "SDK is talking to a different backend" — usually
    // a stale `NEXT_PUBLIC_MUSHI_API_ENDPOINT` left over from local dev,
    // or a CI build that baked in a staging endpoint. Mirrors the dashboard
    // route's adminHost capture (~line 513).
    const adminHost = (() => {
      try {
        return new URL(c.req.url).host || null;
      } catch {
        return null;
      }
    })();

    // Surface the latest-known SDK version per package alongside the
    // enriched projects so the FE can render outdated-SDK feedback even
    // for project rows that haven't ingested a report yet (the "install
    // snippet" already shows a version — let the badge agree with the
    // catalog instead of the SDK's own bundled metadata).
    c.header('Server-Timing', [...timing, `total;dur=${Math.round(performance.now() - t0)}`].join(', '));
    c.header('Timing-Allow-Origin', '*');
    return c.json({
      ok: true,
      data: { projects: enriched, admin_host: adminHost, latest_sdk_versions: latestSdkVersions },
    });
  });

  app.get('/v1/admin/projects/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const accessibleIds = await enumerateAccessibleProjectIds(c, db, userId);
    const activeProjectHint =
      c.req.header('x-mushi-project-id') ?? c.req.header('X-Mushi-Project-Id') ?? null;

    const empty = {
      projectCount: 0,
      activeKeyCount: 0,
      projectsWithReports: 0,
      sdkConnectedCount: 0,
      /** Projects with no SDK-key heartbeat (first 5 by name), so a banner can name them. */
      sdkMissingProjects: [] as Array<{ id: string; name: string; createdAt: string | null }>,
      sdkMissingCount: 0,
      neverIngestedCount: 0,
      reportsLast24h: 0,
      reportsLast30d: 0,
      activeProjectId: activeProjectHint,
      activeProjectName: null as string | null,
      activeProjectHasReports: false,
      activeProjectSdkConnected: false,
      staleKeyCount: 0,
      topPriority: 'no_projects' as
        | 'no_projects'
        | 'never_ingested'
        | 'no_sdk_heartbeat'
        | 'sdk_missing'
        | 'partial_ingest'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    if (accessibleIds.length === 0) {
      return c.json({ ok: true, data: empty });
    }

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const [
      { data: keyRows, error: keyErr },
      { data: reportProjectRows, error: reportProjErr },
      { count: reports24h, error: r24Err },
      { count: reports30d, error: r30Err },
      { data: activeProjectRow },
    ] = await Promise.all([
      db
        .from('project_api_keys')
        .select('project_id, is_active, last_seen_at, scopes')
        .in('project_id', accessibleIds),
      // Which projects have at least one report: one exact head count per
      // project. Reading every report row stopped at PostgREST's row cap, so
      // a busy project could push the others into "never ingested" (QA #136).
      countReportsPerProject(db, accessibleIds).then(
        (counts) => ({ data: Object.keys(counts).filter((id) => counts[id] > 0), error: null }),
        (error: unknown) => ({ data: null, error: error as { message: string } }),
      ),
      db
        .from('reports')
        .select('id', { count: 'exact', head: true })
        .in('project_id', accessibleIds)
        .or(SAMPLE_REPORT_OR_FILTER)
        .gte('created_at', since24h),
      db
        .from('reports')
        .select('id', { count: 'exact', head: true })
        .in('project_id', accessibleIds)
        .or(SAMPLE_REPORT_OR_FILTER)
        .gte('created_at', since30d),
      activeProjectHint && accessibleIds.includes(activeProjectHint)
        ? db.from('projects').select('name').eq('id', activeProjectHint).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    if (keyErr) return dbError(c, keyErr);
    if (reportProjErr) return dbError(c, reportProjErr);
    if (r24Err) return dbError(c, r24Err);
    if (r30Err) return dbError(c, r30Err);

    const activeKeyCount = (keyRows ?? []).filter((k) => k.is_active !== false).length;
    // "SDK connected" means an SDK key (report:write, no MCP scope) has a
    // heartbeat: a CLI or MCP key's calls are not the app's SDK.
    const sdkKeysByProject = new Map<string, Array<{ last_seen_at?: string | null }>>();
    let staleKeyCount = 0;
    for (const k of keyRows ?? []) {
      const row = k as { project_id: string; is_active?: boolean; last_seen_at?: string | null; scopes?: string[] | null };
      if (row.is_active !== false && !row.last_seen_at) staleKeyCount += 1;
      if (row.is_active === false || !isSdkKey(row.scopes)) continue;
      sdkKeysByProject.set(row.project_id, [...(sdkKeysByProject.get(row.project_id) ?? []), row]);
    }
    const sdkConnectedProjects = new Set<string>(
      accessibleIds.filter((id) => freshestHeartbeat(sdkKeysByProject.get(id) ?? []) !== null),
    );
    // The public demo app (sample data, never ships an SDK) is not "missing" one.
    const { data: demoRow } = await db.from('mushi_runtime_config').select('value').eq('key', 'demo_project_id').maybeSingle();
    const demoProjectId = (demoRow as { value?: unknown } | null)?.value;
    const sdkMissingIds = accessibleIds.filter((id) => !sdkConnectedProjects.has(id) && id !== demoProjectId);
    const { data: missingRows } = sdkMissingIds.length > 0
      ? await db.from('projects').select('id, name, created_at').in('id', sdkMissingIds).order('name').limit(5)
      : { data: [] };
    // createdAt lets the console tell a just-made app (setup left) from a broken one.
    const sdkMissingProjects = ((missingRows ?? []) as Array<{ id: string; name: string; created_at?: string }>).map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at ?? null }));
    const projectsWithReportsSet = new Set<string>(reportProjectRows ?? []);

    const projectCount = accessibleIds.length;
    const projectsWithReports = projectsWithReportsSet.size;
    const sdkConnectedCount = sdkConnectedProjects.size;
    const neverIngestedCount = Math.max(0, projectCount - projectsWithReports);

    const activeProjectId =
      activeProjectHint && accessibleIds.includes(activeProjectHint) ? activeProjectHint : null;
    const activeProjectName = (activeProjectRow as { name?: string } | null)?.name ?? null;
    const activeProjectHasReports = activeProjectId
      ? projectsWithReportsSet.has(activeProjectId)
      : false;
    const activeProjectSdkConnected = activeProjectId
      ? sdkConnectedProjects.has(activeProjectId)
      : false;

    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (projectCount === 0) {
      topPriority = 'no_projects';
      topPriorityLabel = 'Create a project, mint an API key, and send a test report to prove ingest.';
      topPriorityTo = '/projects?tab=create';
    } else if (projectsWithReports === 0) {
      topPriority = 'never_ingested';
      topPriorityLabel = `${projectCount} project${projectCount === 1 ? '' : 's'} exist but none have ingested a report — mint a key and use Test report on a project card.`;
      topPriorityTo = '/projects?tab=list';
    } else if (sdkConnectedCount === 0) {
      topPriority = 'no_sdk_heartbeat';
      topPriorityLabel = 'Reports are landing but no API key shows a SDK heartbeat — expand a project card and compare endpoint host vs this admin.';
      topPriorityTo = '/projects?tab=list';
    } else if (sdkMissingIds.length > 0) {
      // Not "all ingesting" while an app has never sent an SDK heartbeat: name it and open its fixes.
      const names = sdkMissingProjects.map((p) => p.name);
      const more = sdkMissingIds.length - names.length;
      topPriority = 'sdk_missing';
      topPriorityLabel = `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''} ${sdkMissingIds.length === 1 ? 'has' : 'have'} no SDK heartbeat · ${sdkConnectedCount}/${projectCount} connected.`;
      topPriorityTo = sdkMissingProjects[0] ? `/connect?project=${encodeURIComponent(sdkMissingProjects[0].id)}#connect-sdk-health` : '/projects?tab=list';
    } else if (neverIngestedCount > 0) {
      topPriority = 'partial_ingest';
      topPriorityLabel = `${neverIngestedCount} project${neverIngestedCount === 1 ? '' : 's'} never ingested · ${projectsWithReports}/${projectCount} receiving reports · ${sdkConnectedCount} with SDK heartbeat.`;
      topPriorityTo = '/projects?tab=list';
    } else {
      topPriority = 'healthy';
      // neverIngestedCount is 0 here: every app has received a report. That is
      // not "currently ingesting".
      topPriorityLabel = `${projectCount} project${projectCount === 1 ? ' has' : 's have'} received a report · ${activeKeyCount} active key${activeKeyCount === 1 ? '' : 's'} · ${reports24h ?? 0} report${(reports24h ?? 0) === 1 ? '' : 's'} in 24h.`;
      topPriorityTo = '/reports';
    }

    return c.json({
      ok: true,
      data: {
        projectCount,
        activeKeyCount,
        projectsWithReports,
        sdkConnectedCount,
        sdkMissingProjects,
        sdkMissingCount: sdkMissingIds.length,
        neverIngestedCount,
        reportsLast24h: reports24h ?? 0,
        reportsLast30d: reports30d ?? 0,
        activeProjectId,
        activeProjectName,
        activeProjectHasReports,
        activeProjectSdkConnected,
        staleKeyCount,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.post('/v1/admin/projects', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const { name } = (await c.req.json()) as { name: string };
    const db = getServiceClient();

    if (!name?.trim()) {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Name required' } },
        400,
      );
    }

    // Teams v1 added a NOT NULL `organization_id` to `projects`, but this
    // POST kept inserting with only `owner_id`. Result: every "Create
    // project" call returned 500 in production (verified 2026-04-28: kept
    // logging `code 23502 — null value in column "organization_id"`).
    // Resolve the active org from the same `X-Mushi-Org-Id` header the FE
    // already sends for every other org-scoped call. Fall back to the
    // user's oldest owner or admin membership (created_at order, owner not
    // ranked above admin) when no header is set so that legacy SDK calls keep
    // working.
    const orgIdHint = c.req.header('x-mushi-org-id') ?? c.req.header('X-Mushi-Org-Id') ?? null;
    if (orgIdHint && !UUID_RE.test(orgIdHint)) {
      return c.json(
        {
          ok: false,
          error: { code: 'INVALID_ORGANIZATION_ID', message: 'X-Mushi-Org-Id must be a UUID' },
        },
        400,
      );
    }

    const { data: memberships, error: membershipsErr } = await db
      .from('organization_members')
      .select('organization_id, role, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });
    // A failed read is not "no memberships": that would answer 403 or fall
    // into the personal-org bootstrap below.
    if (membershipsErr) return dbError(c, membershipsErr);

    const memberOrgs = memberships ?? [];
    let organizationId: string | null = null;
    if (orgIdHint) {
      const match = memberOrgs.find((m) => m.organization_id === orgIdHint);
      if (!match) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You are not a member of the requested organization',
            },
          },
          403,
        );
      }
      // Only owners and admins can create projects in an org. Members and
      // viewers get a clear 403 instead of a confusing DB error.
      if (match.role !== 'owner' && match.role !== 'admin') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only org owners or admins can create projects',
            },
          },
          403,
        );
      }
      organizationId = match.organization_id;
    } else {
      // No hint: pick the user's oldest org where they're owner/admin so
      // the new project lands somewhere they can manage.
      const writable = memberOrgs.find((m) => m.role === 'owner' || m.role === 'admin');
      organizationId = writable?.organization_id ?? null;
    }

    // Lazy bootstrap: a brand-new signup may have arrived before the
    // `on_auth_user_created_personal_org` trigger could materialise
    // their personal workspace (or the trigger may have failed — the
    // 20260520300000_personal_org_on_signup migration intentionally
    // swallows exceptions so a bad trigger run never blocks signup).
    // Rather than dead-end the user on "NO_ORGANIZATION" with no
    // recovery path in the UI, materialise the personal org on the
    // fly via the same idempotent helper the trigger uses, then
    // continue. Only triggers when (a) the caller didn't pass an
    // explicit org hint AND (b) they have zero writable memberships
    // — never silently widens scope of an explicit choice.
    if (!organizationId && !orgIdHint) {
      // The factory lives in `private.bootstrap_personal_org` (same
      // convention as touch_org_member_activity / has_org_role etc),
      // but PostgREST only exposes schemas listed in `api.schemas`
      // (default: public, graphql_public). To avoid widening the
      // PostgREST allowlist just for this one call, we ship a thin
      // SECURITY DEFINER wrapper at `public.bootstrap_personal_org`
      // (migration 20260520310000_personal_org_public_wrapper) that
      // delegates to the private function. The wrapper is service-role
      // only so an authenticated user can never call it with someone
      // else's user id.
      const { data: personalOrgId, error: bootstrapErr } = await db
        .rpc('bootstrap_personal_org', { p_user_id: userId });
      if (!bootstrapErr && typeof personalOrgId === 'string') {
        organizationId = personalOrgId;
      } else if (bootstrapErr) {
        // Surface the DB error so it shows up in Sentry / postgres logs
        // — the user still sees the friendlier NO_ORGANIZATION below.
        try {
          reportMessage(
            `admin.projects.create.bootstrap_personal_org failed: ${bootstrapErr.message}`,
            'warning',
          );
        } catch {
          // Sentry init can race on cold-start of the edge function.
          // We must never let a telemetry failure prevent the user
          // from seeing the actionable error message below.
        }
      }
    }

    if (!organizationId) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NO_ORGANIZATION',
            message: 'You need to be an owner or admin of an organization to create a project',
          },
        },
        400,
      );
    }

    // The plan's app limit (docs/plan-pricing.md, 2026-10-28): apps watched
    // is what a plan sells. Only a new app is refused; existing apps stay.
    {
      const [plan, { count, error: countErr }] = await Promise.all([
        resolvePlanForScope(db, { organizationId }),
        db.from('projects').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
      ]);
      if (countErr) return dbError(c, countErr);
      const denial = appLimitDenial(plan, count ?? 0);
      if (denial) {
        return c.json(
          { ok: false, error: { code: denial.code, message: denial.message }, data: { limit: denial.limit, used: denial.used, upgradeTo: denial.upgradeTo } },
          402,
        );
      }
    }

    // Slugs are unique across every account, so a name someone else already
    // used ("My SaaS App", our own placeholder) gets a short random tail
    // instead of a 500 (_shared/project-slug.ts). Empty or emoji-only names
    // get `project-<random>`; slugs stay ≤48 chars.
    const { data, error } = await insertProjectWithFreeSlug(db, {
      name: name.trim(),
      owner_id: userId,
      organization_id: organizationId,
    });

    if (error || !data) return dbError(c, error);

    // Company funnel (mushi-self): fire-and-forget, never on the response path.
    void emitProductEvent(db, {
      userId,
      eventName: 'project_created',
      surface: 'server',
      properties: { project_id: data.id, source: 'console' },
      dedupKey: `project_created:${data.id}`,
    });

    await db.from('project_settings').insert({ project_id: data.id });
    // Membership is the source-of-truth for "can this user dispatch fixes /
    // see traces / etc". Without this row the owner can read via owner_id but
    // member-gated endpoints (fixes/dispatch) reject them. Always seed.
    await db
      .from('project_members')
      .upsert(
        { project_id: data.id, user_id: userId, role: 'owner' },
        { onConflict: 'project_id,user_id' },
      );

    // One labelled sample bug with a ready diagnosis, so the bug page is not
    // empty (ADR 0075 §10). Never counts or runs the pipeline; never blocks.
    const sampleErr = await seedSampleReport(db, data.id);
    if (sampleErr) log.warn('project create: sample report insert failed', { projectId: data.id, err: sampleErr });

    // Auto-mint a report:write SDK ingest key so the user gets everything
    // they need on one screen — no need to navigate to Settings → AI keys.
    // The raw key is returned exactly once and never stored in plain text.
    let autoKey: string | null = null;
    let autoKeyPrefix: string | null = null;
    let autoKeyId: string | null = null;
    try {
      const rawKey = `mushi_${crypto.randomUUID().replace(/-/g, '')}`;
      const prefix = rawKey.slice(0, 12);
      const encoder = new TextEncoder();
      const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(rawKey));
      const keyHash = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const keyId = crypto.randomUUID();
      // Audit first (ADR 0090): without its audit row the key is not minted.
      // The project stays; the success panel offers "Create key" instead.
      const audited = await logAuditRequired(db, {
        projectId: data.id,
        actorId: userId,
        action: 'api_key.created',
        resourceType: 'project_api_key',
        resourceId: keyId,
        metadata: { source: 'project_create_automint', scopes: ['report:write'], key_prefix: prefix },
        actorType: 'user',
        ip: c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null,
        userAgent: c.req.header('user-agent') ?? null,
      }).then(() => true, () => false);
      const { error: keyInsertErr } = audited
        ? await db.from('project_api_keys').insert({
            id: keyId,
            project_id: data.id,
            key_hash: keyHash,
            key_prefix: prefix,
            label: 'sdk-ingest',
            scopes: ['report:write'],
            is_active: true,
          })
        : { error: { message: 'audit row not written' } };
      if (!keyInsertErr) {
        autoKey = rawKey;
        autoKeyPrefix = prefix;
        autoKeyId = keyId;
        void emitProductEvent(db, {
          userId,
          eventName: 'key_minted',
          surface: 'server',
          properties: { project_id: data.id, label: 'sdk-ingest', scopes: 'report:write' },
          dedupKey: `key_minted:${keyId}`,
        });
      }
    } catch {
      // Non-fatal: key mint failure should not block project creation.
    }

    // apiKeyId lets the success panel rotate exactly this key (QA #31).
    return c.json(
      // organizationId (UW-3, 2026-12-06): the team the app was made in, so the console files it there at
      // once instead of finding it missing from a directory read made before it existed.
      { ok: true, data: { id: data.id, slug: data.slug, apiKey: autoKey, keyPrefix: autoKeyPrefix, apiKeyId: autoKeyId, organizationId } },
      201,
    );
  });

  // Rename a project, or switch "Follow the store name" (ADR 0126). Owner and
  // admin in the project's org can change either; legacy ownerless-org
  // projects fall back to `owner_id`. Body: `{ name?, nameFollowsStore? }`,
  // at least one. Both go through updateProjectNaming, the one write path
  // the store-name follow in _shared/app-icon.ts also uses.
  // Slug is NOT mutable here on purpose — it shows up in shareable Reports
  // / Settings deep-links, in the X-API-Key auth flow's audit trail, and
  // in the type-the-slug delete confirmation. A cosmetic rename should
  // never break those. If we ever need slug edits, ship a separate
  // explicit "Change project handle" flow that owners only can use.
  app.patch('/v1/admin/projects/:id', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    if (!UUID_RE.test(projectId)) {
      return c.json(
        { ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } },
        400,
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; nameFollowsStore?: unknown };
    const change: NamingChange = {};
    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 1 || name.length > PROJECT_NAME_MAX) {
        return c.json(
          { ok: false, error: { code: 'BAD_NAME', message: `Name must be 1-${PROJECT_NAME_MAX} characters.` } },
          400,
        );
      }
      change.name = name;
    }
    if (body.nameFollowsStore !== undefined) {
      if (typeof body.nameFollowsStore !== 'boolean') {
        return c.json(
          { ok: false, error: { code: 'BAD_NAME_FOLLOWS_STORE', message: 'nameFollowsStore must be true or false.' } },
          400,
        );
      }
      change.nameFollowsStore = body.nameFollowsStore;
    }
    if (change.name === undefined && change.nameFollowsStore === undefined) {
      return c.json(
        { ok: false, error: { code: 'BAD_NAME', message: 'Send a name (1-120 characters) or nameFollowsStore.' } },
        400,
      );
    }

    const { data: project, error: projectErr } = await db
      .from('projects')
      .select('id, name, slug, organization_id, owner_id, name_follows_store')
      .eq('id', projectId)
      .maybeSingle();
    if (projectErr) return dbError(c, projectErr);
    if (!project) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }

    // Same authz tiers as DELETE: org owner/admin OR legacy direct owner.
    let allowed = false;
    if (project.organization_id) {
      const { data: membership, error: memberErr } = await db
        .from('organization_members')
        .select('role')
        .eq('organization_id', project.organization_id)
        .eq('user_id', userId)
        .maybeSingle();
      // A failed read is a 500, not a 403.
      if (memberErr) return dbError(c, memberErr);
      const role = membership?.role ?? null;
      allowed = role === 'owner' || role === 'admin';
    } else if (project.owner_id === userId) {
      allowed = true;
    }
    if (!allowed) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Only org owners or admins can rename a project',
          },
        },
        403,
      );
    }

    const { project: updated, error: updateErr } = await updateProjectNaming(db, {
      projectId,
      previous: {
        name: project.name,
        nameFollowsStore: (project as { name_follows_store?: boolean | null }).name_follows_store === true,
      },
      change,
      actorId: userId,
    });
    if (updateErr || !updated) {
      return dbError(c, updateErr ?? { message: 'project_update_failed' });
    }

    return c.json({ ok: true, data: { project: updated } });
  });

  // Permanently deletes a project. All FKs to `projects.id` use ON DELETE
  // CASCADE so this single statement removes reports, comments, fix_attempts,
  // api_keys, settings, members, integrations, billing_subscriptions, etc.
  // (54 cascading tables as of 2026-04-28). This is irreversible.
  //
  // Authz: only an org `owner` or `admin` can delete a project. `member`
  // and `viewer` get a 403. Solo accounts (legacy `owner_id` rows with no
  // org row) fall back to `owner_id == userId`.
  //
  // The body must carry `{ confirm_slug }`, the slug the person typed in
  // the console's type-the-slug modal; a missing or different slug is a 400,
  // so a stolen JWT or a broken FE can't blow away a project with a single
  // verb-only request (checked after authz, so it reveals nothing).
  //
  // Audit: the `project.deleted` row is written before anything is removed
  // and the delete refuses without it (ADR 0090). Audit rows outlive the
  // project (no cascade), keeping its name and organization.
  app.delete('/v1/admin/projects/:id', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    if (!UUID_RE.test(projectId)) {
      return c.json(
        { ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } },
        400,
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as { confirm_slug?: string };

    const { data: project, error: projectErr } = await db
      .from('projects')
      .select('id, name, slug, organization_id, owner_id')
      .eq('id', projectId)
      .maybeSingle();
    if (projectErr) return dbError(c, projectErr);
    if (!project) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }

    // Resolve the caller's role in this project's org. Two-tier authz:
    //   • Org-backed project (the new normal) → require role in
    //     {owner, admin}.
    //   • Legacy ownerless-org project → fall back to owner_id match.
    // Authz runs before the confirm_slug check, and a caller who cannot see
    // the project gets the same 404 as a missing one, so a project UUID alone
    // reveals neither existence nor slug.
    let allowed = false;
    let visible = project.owner_id === userId;
    if (project.organization_id) {
      const { data: membership, error: membershipErr } = await db
        .from('organization_members')
        .select('role')
        .eq('organization_id', project.organization_id)
        .eq('user_id', userId)
        .maybeSingle();
      if (membershipErr) return dbError(c, membershipErr);
      const role = membership?.role ?? null;
      if (role) visible = true;
      allowed = role === 'owner' || role === 'admin';
    } else if (project.owner_id === userId) {
      allowed = true;
    }

    if (!visible) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    if (!allowed) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Only org owners or admins can delete a project',
          },
        },
        403,
      );
    }

    // The public demo app (mushi_runtime_config 'demo_project_id'): its key powers the docs
    // /connect try-it page, so deleting it breaks that page for everyone. Refused
    // before the slug check, the audit row and the delete (user-walk UW-14, 2026-12-06). A failed
    // read refuses too: never delete when we cannot tell.
    const { data: demoRow, error: demoErr } = await db
      .from('mushi_runtime_config')
      .select('value')
      .eq('key', 'demo_project_id')
      .maybeSingle();
    if (demoErr) return dbError(c, demoErr);
    if ((demoRow as { value?: unknown } | null)?.value === projectId) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PUBLIC_DEMO_PROJECT',
            message:
              'This is the public demo app: the docs /connect page sends its try-it reports here, so it cannot be deleted.',
          },
        },
        409,
      );
    }

    // The typed slug is required and must match: never a delete without it.
    if (typeof body.confirm_slug !== 'string' || body.confirm_slug.length === 0) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'CONFIRM_SLUG_REQUIRED',
            message: "Type the project's slug to confirm the delete (confirm_slug). Nothing was deleted.",
          },
        },
        400,
      );
    }
    if (body.confirm_slug !== project.slug) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'SLUG_MISMATCH',
            message: "confirm_slug does not match this project's slug",
          },
        },
        400,
      );
    }

    // Audit first (ADR 0090): nothing is removed without its record.
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'project.deleted',
      resourceType: 'project',
      resourceId: projectId,
      metadata: { slug: project.slug, name: project.name, organization_id: project.organization_id },
      email: (c.get('userEmail') as string | undefined) ?? null,
    });
    if (refused) return refused;

    // The team's plan names the app it was bought from, and its billing rows
    // cascade with that app. Move them to another app in the team first; the
    // team's last app cannot go while the team still pays (cancel first).
    if (project.organization_id) {
      let anchors: Awaited<ReturnType<typeof moveBillingAnchors>>;
      try {
        anchors = await moveBillingAnchors(db, project.organization_id, projectId);
      } catch (err) {
        return dbError(c, { message: err instanceof Error ? err.message : String(err) });
      }
      if (anchors === 'last_app_pays') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'LAST_APP_HAS_PLAN',
              message: "This is the last app in a team with a paid plan. Cancel the plan under Billing → Manage first, then delete the app.",
            },
          },
          409,
        );
      }
    }

    // A published diagram page lives in S3, outside the cascade: remove it
    // while the publication row still names it. If that fails, stop: deleting
    // the project would drop the only record of a page that stays public.
    const pageRemoval = await removeProjectPublicPage(
      db,
      projectId,
      readPublicPageStoreConfig((name) => Deno.env.get(name)),
      (err) => log.error('project delete: public diagram page removal failed', { project_id: projectId, error: String(err) }),
    );
    if (pageRemoval === 'failed') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PUBLIC_PAGE_REMOVAL_FAILED',
            message: "Could not remove this project's public diagram page. Try again in a minute, or unpublish it first.",
          },
        },
        503,
      );
    }

    // Stored files (screenshots, replays, voice audio, captures, thumbnails,
    // release kits, fine-tune exports) are outside the cascade: delete them
    // first, and stop if any fails so a retry can finish.
    const { deleteProjectTrainingFiles } = await import('../../_shared/fine-tune-vendor.ts');
    const training = await deleteProjectTrainingFiles(db, projectId);
    if (training.status === 'retry') {
      return c.json(
        { ok: false, error: { code: 'FILE_REMOVAL_FAILED', message: 'OpenAI could not delete a fine-tune training file of this app just now. The app is still here. Try again in a minute.' } },
        503,
      );
    }
    const stored = await deleteProjectFiles(db, projectId);
    if (stored.status !== 'done') {
      log.error('project delete: stored files not all deleted', { project_id: projectId, status: stored.status, deleted: stored.deleted, error: stored.error });
      return c.json(
        {
          ok: false,
          error:
            stored.status === 'unfinished'
              ? { code: 'FILE_REMOVAL_UNFINISHED', message: `Deleted ${stored.deleted} stored files so far, and there are more. The app is still here. Delete it again to finish.` }
              : { code: 'FILE_REMOVAL_FAILED', message: 'Could not delete all of this app\'s stored files. The app is still here. Try again in a minute.' },
        },
        503,
      );
    }

    const { error: deleteErr } = await db.from('projects').delete().eq('id', projectId);
    // The database refuses an app on legal hold, also one set while the files were going.
    if (deleteErr?.message?.includes('LEGAL_HOLD')) {
      return c.json({ ok: false, error: { code: 'LEGAL_HOLD', message: 'This app is on legal hold, so it cannot be deleted. End the hold first.' } }, 409);
    }
    if (deleteErr) return dbError(c, deleteErr);

    // An upload that was under way can land after the first pass.
    const late = await deleteProjectFiles(db, projectId, 15_000);
    if (late.status !== 'done') log.error('project delete: files that arrived late are still stored', { project_id: projectId, status: late.status, error: late.error });

    // The cascade dropped the publication row; drop its URL from the /r/
    // sitemap too. Best-effort: a failure leaves one dead URL until the next
    // publish or unpublish rewrites the file.
    if (pageRemoval === 'deleted') {
      await regeneratePublicSitemap(
        db,
        readPublicPageStoreConfig((name) => Deno.env.get(name)),
        (err) => log.warn('project delete: /r/ sitemap regeneration failed', { project_id: projectId, error: String(err) }),
      );
    }

    // Sentry breadcrumb-style log. Real monitoring hook: filter by
    // `category:project.deleted` to spot accidental mass-deletions.
    try {
      log.info('project.deleted', {
        project_id: project.id,
        project_slug: project.slug,
        project_name: project.name,
        organization_id: project.organization_id,
        deleted_by: userId,
      });
    } catch {
      // Logger failures must never block the delete from succeeding.
    }

    return c.json({
      ok: true,
      data: {
        id: project.id,
        slug: project.slug,
        name: project.name,
        // Training files on the customer's own OpenAI account that OpenAI would not let us delete.
        ...(training.left > 0 ? { training_files_left: training.left } : {}),
      },
    });
  });

}
