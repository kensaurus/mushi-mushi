import type { Hono, Context } from 'npm:hono@4';
import type { Variables } from '../types.ts'

import { jwtAuth } from '../../_shared/auth.ts';
import { docsSyncSecret, docsSyncTokenOrJwt, mintDocsSyncToken } from '../../_shared/docs-sync-token.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { dbError, accessibleProjectIds, callerCanAccessProject } from '../shared.ts';
import {
  KNOWN_GUIDE_SLUGS,
  isKnownGuideSlug,
  isUuid,
  normalizeProgressUpsert,
  type ProgressSource,
} from '../migration-progress-helpers.ts';

interface MigrationProgressRow {
  id: string;
  user_id: string;
  project_id: string | null;
  guide_slug: string;
  completed_step_ids: string[];
  required_step_count: number | null;
  completed_required_count: number;
  source: ProgressSource;
  client_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

interface SerializedRow {
  id: string;
  guide_slug: string;
  project_id: string | null;
  completed_step_ids: string[];
  required_step_count: number | null;
  completed_required_count: number;
  source: ProgressSource;
  client_updated_at: string | null;
  created_at: string;
  updated_at: string;
  is_self: boolean;
}

function serialize(row: MigrationProgressRow, callerUserId: string): SerializedRow {
  return {
    id: row.id,
    guide_slug: row.guide_slug,
    project_id: row.project_id,
    completed_step_ids: row.completed_step_ids ?? [],
    required_step_count: row.required_step_count,
    completed_required_count: row.completed_required_count,
    source: row.source,
    client_updated_at: row.client_updated_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    // The admin card shows "you" vs "Alice" — distinguishing self rows
    // matters for the UI label without leaking other team members' user_id
    // (we deliberately do NOT serialize user_id back to the browser).
    is_self: row.user_id === callerUserId,
  };
}

function parseProjectIdFilter(c: Context): { projectId: string | null; error?: Response } {
  const raw = c.req.query('project_id');
  if (!raw || raw === 'null') return { projectId: null };
  if (!isUuid(raw)) {
    return {
      projectId: null,
      error: c.json(
        { ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'project_id must be a UUID' } },
        400,
      ),
    };
  }
  return { projectId: raw };
}

// The docs site (on the shared kensaur.us origin) syncs with a docs-only
// token; the console keeps its normal session. See _shared/docs-sync-token.ts.
const docsTokenOrJwtAuth = docsSyncTokenOrJwt(jwtAuth);

export function registerMigrationProgressRoutes(app: Hono<{ Variables: Variables }>): void {
  // ─────────────────────────────────────────────────────────────────────
  // POST /v1/admin/migrations/docs-token
  //
  // Console only (a full session JWT): mints the short-lived token the
  // /docs-bridge page hands to the docs site. It is accepted by the
  // progress routes below and nothing else, so the docs origin never holds
  // a token for the rest of the console API.
  // ─────────────────────────────────────────────────────────────────────
  app.post('/v1/admin/migrations/docs-token', jwtAuth, async (c) => {
    if (c.get('authMethod') !== 'jwt') {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Sign in to the console first.' } }, 403);
    }
    const secret = docsSyncSecret();
    if (!secret) {
      return c.json({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Docs sync is not set up on this server.' } }, 503);
    }
    const { token, expiresAt } = await mintDocsSyncToken(secret, c.get('userId') as string);
    return c.json({ ok: true, data: { token, expiresAt } });
  });

  // ─────────────────────────────────────────────────────────────────────
  // GET /v1/admin/migrations/progress
  //
  // Query params:
  //   - guide_slug   (optional) — filter to one guide
  //   - project_id   (optional) — when present, list project-scoped progress
  //                               for that project (subject to access check).
  //                               When omitted, returns every row the
  //                               caller wrote (account-scoped and
  //                               project-scoped).
  //   - scope        'all' | 'mine' (default 'mine') — 'all' returns rows
  //                  from every project member (admin card uses this on
  //                  ProjectsPage to surface teammates' in-progress work).
  // ─────────────────────────────────────────────────────────────────────
  app.get('/v1/admin/migrations/progress', docsTokenOrJwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const slug = c.req.query('guide_slug');
    if (slug !== undefined && !isKnownGuideSlug(slug)) {
      return c.json(
        /* "known" — not "published" — because KNOWN_GUIDE_SLUGS spans
         * the entire docs catalog (drafts included), matching the
         * cross-surface invariant enforced by
         * scripts/check-migration-catalog-sync.mjs. */
        { ok: false, error: { code: 'UNKNOWN_GUIDE_SLUG', message: 'guide_slug is not a known migration guide' } },
        400,
      );
    }

    const projectFilter = parseProjectIdFilter(c);
    if (projectFilter.error) return projectFilter.error;

    const scope = c.req.query('scope') === 'all' ? 'all' : 'mine';

    // Decide the access surface. `db` is the service-role client, so RLS
    // does not apply here: these checks are the only access control.
    //   * project_id explicit → callerCanAccessProject must allow it.
    //     scope=all returns every member's rows on that project, scope=mine
    //     returns only the caller's rows.
    //   * project_id omitted, scope=mine (default) → every row the caller
    //     wrote (account-scoped and project-scoped).
    //   * project_id omitted, scope=all → every row the caller wrote PLUS
    //     any row on a project in accessibleProjectIds (which INCLUDES other
    //     team members' progress). Used by the admin ProjectsPage card to
    //     surface "what teammates are mid-migrating". Other users' rows are
    //     only ever returned for projects the caller can access.
    let query = db
      .from('migration_progress')
      .select(
        'id, user_id, project_id, guide_slug, completed_step_ids, required_step_count, completed_required_count, source, client_updated_at, created_at, updated_at',
      )
      .order('updated_at', { ascending: false })
      .limit(200);

    if (slug) query = query.eq('guide_slug', slug);

    if (projectFilter.projectId) {
      const access = await callerCanAccessProject(c, db, userId, projectFilter.projectId);
      if (!access.allowed) {
        return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
      }
      query = query.eq('project_id', projectFilter.projectId);
      if (scope === 'mine') query = query.eq('user_id', userId);
    } else {
      const projectIds = await accessibleProjectIds(db, userId);
      // own account-scoped rows OR project-scoped rows on accessible projects
      // (when scope=mine, only own; when scope=all, anyone on those projects)
      if (scope === 'mine') {
        query = query.eq('user_id', userId);
      } else {
        // OR clause: any row I wrote (user_id=me, on any scope)
        // OR any row on a project I can access.
        const inList =
          projectIds.length > 0
            ? `(${projectIds.map((id) => `"${id}"`).join(',')})`
            : null;
        if (inList) {
          query = query.or(`user_id.eq.${userId},project_id.in.${inList}`);
        } else {
          query = query.eq('user_id', userId);
        }
      }
    }

    const { data, error } = await query;
    if (error) return dbError(c, error);

    const rows = (data ?? []) as MigrationProgressRow[];
    return c.json({
      ok: true,
      data: {
        progress: rows.map((r) => serialize(r, userId)),
        // Echo the slug allowlist so a stale docs build can warn the user
        // when a guide they have local progress for is no longer published.
        knownGuideSlugs: KNOWN_GUIDE_SLUGS,
      },
    });
  });

  // ─────────────────────────────────────────────────────────────────────
  // PUT /v1/admin/migrations/progress/:guide_slug
  //
  // Body:
  //   {
  //     project_id?: string | null,        // null = account-scoped
  //     completed_step_ids: string[],
  //     required_step_count?: number,
  //     completed_required_count?: number,
  //     source?: 'docs' | 'admin' | 'cli',
  //     client_updated_at?: string         // ISO timestamp
  //   }
  //
  // Always self-scoped to the caller: the service-role client bypasses
  // RLS, so user_id = caller is set server-side and the body can never
  // spoof it.
  // ─────────────────────────────────────────────────────────────────────
    app.put('/v1/admin/migrations/progress/:guide_slug', docsTokenOrJwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const slug = c.req.param('guide_slug')!;
    if (!isKnownGuideSlug(slug)) {
      return c.json(
        { ok: false, error: { code: 'UNKNOWN_GUIDE_SLUG', message: 'guide_slug is not a known migration guide' } },
        400,
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const normalized = normalizeProgressUpsert(body);
    if (!normalized.ok) {
      return c.json({ ok: false, error: { code: normalized.code, message: normalized.message } }, 400);
    }

    const {
      projectId,
      completedStepIds,
      requiredStepCount,
      completedRequiredCount,
      source,
      clientUpdatedAt,
    } = normalized.value;

    const db = getServiceClient();

    // If a project_id is provided, the caller MUST be a member of that
    // project. This check is the only gate: the service-role client
    // bypasses RLS, so the write below would succeed for any project.
    if (projectId) {
      const access = await callerCanAccessProject(c, db, userId, projectId);
      if (!access.allowed) {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403);
      }
    }

    // Upsert by (user_id, guide_slug, project_id-scope). The two partial
    // unique indexes guarantee one row per scope; we resolve the existing
    // row first and either UPDATE it or INSERT a fresh one. Doing the
    // SELECT then INSERT/UPDATE in two steps (rather than .upsert with
    // onConflict) is necessary because PostgREST cannot target a partial
    // unique index for ON CONFLICT — supabase-js's onConflict only accepts
    // unconstrained unique columns.
    const findQuery = db
      .from('migration_progress')
      .select('id')
      .eq('user_id', userId)
      .eq('guide_slug', slug)
      .limit(1);
    const existingQuery = projectId
      ? findQuery.eq('project_id', projectId)
      : findQuery.is('project_id', null);
    const { data: existing, error: findError } = await existingQuery.maybeSingle();
    if (findError) return dbError(c, findError);

    const payload = {
      user_id: userId,
      project_id: projectId,
      guide_slug: slug,
      completed_step_ids: completedStepIds,
      required_step_count: requiredStepCount,
      completed_required_count: completedRequiredCount,
      source,
      client_updated_at: clientUpdatedAt,
    };

    let row: MigrationProgressRow | null = null;
    if (existing?.id) {
      const { data, error } = await db
        .from('migration_progress')
        .update(payload)
        .eq('id', existing.id)
        .select(
          'id, user_id, project_id, guide_slug, completed_step_ids, required_step_count, completed_required_count, source, client_updated_at, created_at, updated_at',
        )
        .single();
      if (error) return dbError(c, error);
      row = data as MigrationProgressRow;
    } else {
      const { data, error } = await db
        .from('migration_progress')
        .insert(payload)
        .select(
          'id, user_id, project_id, guide_slug, completed_step_ids, required_step_count, completed_required_count, source, client_updated_at, created_at, updated_at',
        )
        .single();
      if (error) return dbError(c, error);
      row = data as MigrationProgressRow;
    }

    return c.json({ ok: true, data: { progress: serialize(row!, userId) } });
  });

  // ─────────────────────────────────────────────────────────────────────
  // DELETE /v1/admin/migrations/progress/:guide_slug?project_id=...
  //
  // Clears the caller's remote progress for one guide in one scope. The
  // localStorage copy in the docs is intentionally NOT touched — the
  // user can re-sync later if they want to.
  // ─────────────────────────────────────────────────────────────────────
  app.delete('/v1/admin/migrations/progress/:guide_slug', docsTokenOrJwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const slug = c.req.param('guide_slug')!;
    if (!isKnownGuideSlug(slug)) {
      return c.json(
        { ok: false, error: { code: 'UNKNOWN_GUIDE_SLUG', message: 'guide_slug is not a known migration guide' } },
        400,
      );
    }

    const projectFilter = parseProjectIdFilter(c);
    if (projectFilter.error) return projectFilter.error;

    const db = getServiceClient();

    let q = db
      .from('migration_progress')
      .delete()
      .eq('user_id', userId)
      .eq('guide_slug', slug);
    q = projectFilter.projectId
      ? q.eq('project_id', projectFilter.projectId)
      : q.is('project_id', null);

    const { error } = await q;
    if (error) return dbError(c, error);
    return c.json({ ok: true });
  });
}
