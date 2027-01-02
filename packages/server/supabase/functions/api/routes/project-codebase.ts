import { cleanText } from '../../_shared/clean-text.ts';
import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { codeIsRead, loadCodeIndexUse, type CodeIndexUse } from '../../_shared/code-index-use.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts';
import { logAudit } from '../../_shared/audit.ts';
import { appAccess } from '../app-access.ts';
import { dbError, callerProjectIds, resolveOwnedProject, callerCanAccessProject } from '../shared.ts';
import {
  buildImportEdges,
  detectExploreLayer,
  getProjectCodebaseScope,
  loadCompactFileGraph,
} from '../../_shared/codebase-understand.ts';
import { pathMatchesScope } from '../../_shared/codebase-scope.ts';
import { unverifiedGithubInstallsAllowed } from '../../_shared/github-install-trust.ts';
import { platformGithubTokenFor, resolveProjectGithubToken } from '../../_shared/github.ts';
import { CI_UPKEEP_GATE, UPKEEP_GATE } from '../../_shared/gate-ids.ts';
import { resolveBranchForConnect } from '../../_shared/github-branch.ts';
import { dereferenceMaybeVault, storeSettingsSecret } from '../../_shared/settings-secrets.ts';
import { isVaultRef } from '../../_shared/vault-ref.ts';
import type { KnowledgeGraph } from '../../_shared/codebase-graph-build.ts';
import {
  DEFAULT_INDEX_FILE_CAP,
  INDEX_FILE_CAP_ENV,
  describeIndexCoverage,
  indexFileCapForPlan,
  latestIso,
  isIndexCoverageState,
  type IndexCoverageState,
} from '../../_shared/index-coverage.ts';
import { indexNote } from '../../_shared/index-work.ts';
import { resolveProjectPlan } from '../../_shared/quota.ts';
import { buildCodebaseHeat, type HeatReportInput } from '../../_shared/codebase-heat.ts';
import { openBugsQuery, type OpenBugRows } from '../../_shared/open-bugs.ts';
import { reportFramePaths } from '../../_shared/report-seeds.ts';

/** Heat map (codebase/heat): open reports, fixes and findings considered. */
const HEAT_MAX_REPORTS = 500
const HEAT_MAX_STACK_TEXT = 100
const HEAT_MAX_FIXES = 1000
const HEAT_WINDOW_DAYS = 90
/** 100 UUIDs per `in.()` filter keeps the URL near 4 KB. */
const HEAT_ID_CHUNK = 100
/** Index rows read for line counts before the first analysis: 100 pages of 1000. */
const HEAT_MAX_ROW_PAGES = 100
import { projectOrgRow } from '../../_shared/project-org.ts';
import { codeMapReadiness } from '../../_shared/code-map-status.ts';
import { loadFreezeRefusal } from '../../_shared/load-freeze-gate.ts';
import { orFilterTerm, orQuote } from '../../_shared/postgrest-filter.ts';
import { readRows } from '../../_shared/paged-read.ts';

interface IndexedFile {
  lines: number
  language: string | null
  imports: string[] | null
  lastModified: string | null
}

/**
 * Every file in the index, from its parts: a file the chunker split into functions has no row for the
 * whole file. Read in pages, since PostgREST answers at most 1000 rows. `partial`: the index is larger
 * than the pages read.
 */
async function filesFromParts(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  columns: string,
): Promise<{ files: Map<string, IndexedFile>; partial: boolean; error: Parameters<typeof dbError>[1] }> {
  const files = new Map<string, IndexedFile>()
  let after: string | null = null
  for (let page = 0; page < HEAT_MAX_ROW_PAGES; page++) {
    let query = db
      .from('project_codebase_files')
      .select(columns)
      .eq('project_id', projectId)
      .is('tombstoned_at', null)
    if (after !== null) query = query.gt('id', after)
    const { data, error } = await query.order('id', { ascending: true }).limit(1000)
    if (error) return { files, partial: true, error }
    const rows = (data ?? []) as unknown as Array<{ id: string; file_path: string; line_end?: number | null; language?: string | null; imports?: string[] | null; last_modified?: string | null }>
    for (const r of rows) {
      const end = Number(r.line_end ?? 0)
      const file = files.get(r.file_path)
      files.set(r.file_path, {
        lines: Math.max(file?.lines ?? 0, Number.isFinite(end) ? end : 0),
        language: file?.language ?? r.language ?? null,
        imports: file?.imports ?? r.imports ?? null,
        lastModified: latestIso(file?.lastModified ?? null, r.last_modified ?? null),
      })
    }
    if (rows.length < 1000) return { files, partial: false, error: null }
    after = rows[rows.length - 1].id
  }
  return { files, partial: true, error: null }
}

/** The project_repos columns the codebase stats read. */
interface CodebaseRepoRow {
  repo_url: string | null
  default_branch: string | null
  path_globs: string[] | null
  last_indexed_at: string | null
  last_index_error: string | null
  last_index_attempt_at: string | null
  github_app_installation_id: number | null
  indexing_enabled: boolean | null
  index_swept_at: string | null
  index_files_indexed: number | null
  index_files_eligible: number | null
  index_file_cap: number | null
  index_tree_truncated: boolean | null
  index_coverage_state: string | null
  index_files_behind: number | null
  index_continue: boolean | null
}

/** Coverage as the console shows it; null until a sweep has measured it. */
export function codebaseCoverageView(repo: Pick<
  CodebaseRepoRow,
  'index_files_indexed' | 'index_files_eligible' | 'index_file_cap' | 'index_tree_truncated' | 'index_coverage_state' | 'index_swept_at' | 'last_indexed_at'
> | null): {
  indexed_files: number
  eligible_files: number
  file_cap: number | null
  truncated: boolean
  state: IndexCoverageState
  summary: string | null
  measured_at: string | null
} | null {
  const state = repo?.index_coverage_state
  if (!repo || repo.index_files_indexed == null || repo.index_files_eligible == null) return null
  if (!isIndexCoverageState(state)) return null
  const truncated = repo.index_tree_truncated === true
  return {
    indexed_files: repo.index_files_indexed,
    eligible_files: repo.index_files_eligible,
    file_cap: repo.index_file_cap,
    truncated,
    state,
    summary: describeIndexCoverage({
      indexed: repo.index_files_indexed,
      eligible: repo.index_files_eligible,
      cap: repo.index_file_cap,
      truncated,
      state,
    }),
    measured_at: latestIso(repo.index_swept_at, repo.last_indexed_at),
  }
}

export function registerProjectCodebaseRoutes(app: Hono<{ Variables: Variables }>): void {
  // ---------------------------------------------------------------------------
  // Codebase indexing (Phase 3 of the PDCA unblock).
  //
  // POST /v1/admin/projects/:id/codebase/enable
  //   - Upserts a `project_repos` row for the primary repo.
  //   - Flips `project_settings.codebase_index_enabled = true`, seeds
  //     `codebase_repo_url` + (if missing) a GitHub webhook secret.
  //   - Kicks an immediate `mode=sweep` invocation on webhooks-github-indexer
  //     so the user doesn't have to wait for the hourly `mushi-repo-indexer-hourly`
  //     cron to see indexed files show up.
  //
  // GET /v1/admin/projects/:id/codebase/stats
  //   - Returns `indexed_files`, `last_indexed_at`, `last_index_error`,
  //     `codebase_index_enabled`, `repo_url`, and `has_webhook_secret` so the
  //     IntegrationsPage card can render live state. Cheap — one count +
  //     two single-row reads.
  // ---------------------------------------------------------------------------

  const GITHUB_URL_RE =
    /^https?:\/\/(?:www\.)?github\.com\/([^\/\s]+)\/([^\/\s#?]+?)(?:\.git)?\/?$/i;

  function parseGithubRepoUrl(
    url: string | null | undefined,
  ): { owner: string; repo: string } | null {
    if (!url) return null;
    const match = GITHUB_URL_RE.exec(url.trim());
    if (!match) return null;
    return { owner: match[1], repo: match[2] };
  }

  async function generateWebhookSecret(): Promise<string> {
    // GitHub recommends at least 32 bytes of entropy for webhook secrets; we
    // emit 48 random bytes base64url-encoded → 64 chars of URL-safe ASCII,
    // well over the floor and friendly to copy-paste into the GitHub UI.
    const bytes = new Uint8Array(48);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  /** A sweep started this recently is still running; don't stack another. */
  const SWEEP_RETRY_GAP_MS = 2 * 60 * 1000;

  async function kickCodebaseSweep(projectId: string): Promise<void> {
    // The sweep writes to project_codebase_files and updates
    // project_repos.last_indexed_at / last_index_error. It used to run with
    // a 2s AbortSignal — any real first sweep takes longer, so the kick was
    // aborted and users saw "enabled" with zero indexed files and no error.
    // Now: record the attempt first (so the console shows "indexing" instead
    // of nothing), then keep the invocation alive via EdgeRuntime.waitUntil.
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const internalSecret =
      Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !internalSecret) return;

    const db = getServiceClient();
    await db
      .from('project_repos')
      .update({ last_index_attempt_at: new Date().toISOString() })
      .eq('project_id', projectId)
      .eq('is_primary', true);

    const sweep = fetch(`${supabaseUrl}/functions/v1/webhooks-github-indexer`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${internalSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ mode: 'sweep', project_id: projectId }),
      // Generous ceiling — protects against a hung upstream without
      // guillotining a legitimately slow first sweep.
      signal: AbortSignal.timeout(150_000),
    }).then(async (res) => {
      if (!res.ok) {
        const detail = await res.text().then((t) => t.slice(0, 300)).catch(() => '');
        await db
          .from('project_repos')
          .update({ last_index_error: `initial sweep kick failed: HTTP ${res.status} ${detail}`.slice(0, 500) })
          .eq('project_id', projectId)
          .eq('is_primary', true);
      }
    }).catch(async (err) => {
      await db
        .from('project_repos')
        .update({ last_index_error: `initial sweep kick failed: ${String(err).slice(0, 400)}` })
        .eq('project_id', projectId)
        .eq('is_primary', true);
    });

    const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } })
      .EdgeRuntime;
    if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(sweep);
    else await sweep;
  }

  // POST /v1/admin/projects/:id/codebase/sweep — "Retry indexing now". A
  // failed sweep used to wait for the daily retry; this re-runs it for an
  // already-enabled index without touching its settings.
  app.post('/v1/admin/projects/:id/codebase/sweep', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    }
    if (access.role === 'viewer') {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot re-run indexing' } }, 403);
    }
    const frozen = await loadFreezeRefusal(c);
    if (frozen) return frozen;

    const { data: repo } = await db
      .from('project_repos')
      .select('indexing_enabled, last_index_attempt_at')
      .eq('project_id', projectId)
      .eq('is_primary', true)
      .maybeSingle();
    if (!repo?.indexing_enabled) {
      return c.json(
        { ok: false, error: { code: 'INDEX_OFF', message: 'Codebase indexing is off for this project. Turn it on in Integrations first.' } },
        409,
      );
    }
    const lastAttempt = repo.last_index_attempt_at ? Date.parse(repo.last_index_attempt_at as string) : 0;
    if (Date.now() - lastAttempt < SWEEP_RETRY_GAP_MS) {
      return c.json(
        { ok: false, error: { code: 'ALREADY_INDEXING', message: 'Indexing started less than 2 minutes ago. Give it a moment, then refresh.' } },
        409,
      );
    }

    await kickCodebaseSweep(projectId);
    return c.json({ ok: true, data: { status: 'indexing' } }, 202);
  });

  app.post('/v1/admin/projects/:id/codebase/enable', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    // Enabling codebase indexing wires GitHub webhooks + secrets — restrict
    // to owner/admin (Teams v1 includes org owner/admin).
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed || (access.role !== 'owner' && access.role !== 'admin')) {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Owner or admin access required' } },
        403,
      );
    }

    let body: {
      repo_url?: string;
      default_branch?: string;
      installation_id?: string | number | null;
      path_globs?: string[];
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { ok: false, error: { code: 'INVALID_JSON', message: 'Body must be JSON' } },
        400,
      );
    }

    const parsed = parseGithubRepoUrl(body.repo_url);
    if (!parsed) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_REPO_URL',
            message: 'repo_url must look like https://github.com/<owner>/<repo>',
          },
        },
        400,
      );
    }
    const repoUrl = `https://github.com/${parsed.owner}/${parsed.repo}`;
    let installationId =
      body.installation_id != null && String(body.installation_id).trim() !== ''
        ? Number(body.installation_id)
        : null;
    if (installationId !== null && (!Number.isFinite(installationId) || installationId <= 0)) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_INSTALLATION_ID',
            message: 'installation_id must be a positive integer from the GitHub App install URL',
          },
        },
        400,
      );
    }
    const { data: existingRepo } = await db
      .from('project_repos')
      .select('id, github_app_installation_id, reconnect_needed_at')
      .eq('project_id', projectId)
      .eq('repo_url', repoUrl)
      .maybeSingle();

    // A client-supplied installation id is not proof the caller owns that
    // installation (see _shared/github-install-trust.ts). The one this app already
    // holds for this repository binds nothing new: the console sends it back, and
    // refusing it left no way to switch indexing on (2027-01-01).
    const heldInstallation = existingRepo && !existingRepo.reconnect_needed_at ? existingRepo.github_app_installation_id : null;
    if (installationId !== null && installationId !== heldInstallation && !unverifiedGithubInstallsAllowed()) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INSTALLATION_UNVERIFIED',
            message:
              'GitHub App installation ids cannot be bound from a request yet. Use a Personal Access Token ' +
              '(Integrations → GitHub) for codebase indexing.',
          },
        },
        400,
      );
    }
    const pathGlobs = Array.isArray(body.path_globs)
      ? body.path_globs.filter((g) => typeof g === 'string')
      : [];

    // Promote a pending GitHub App installation (user installed the App before
    // registering a repo — the install callback parked the id on project_settings).
    let promotedPendingInstallation = false;
    if (installationId === null && unverifiedGithubInstallsAllowed()) {
      const { data: pendingRow, error: pendingReadError } = await db
        .from('project_settings')
        .select('github_app_installation_id_pending')
        .eq('project_id', projectId)
        .maybeSingle();
      if (pendingReadError) {
        // Best-effort promotion: on a read failure the credential pre-flight
        // below still decides (and reports) whether we can proceed.
        console.warn('[project-codebase] pending GitHub App installation lookup failed', {
          projectId,
          error: cleanText(pendingReadError.message),
        });
      }
      const pending = (pendingRow as { github_app_installation_id_pending?: number | null } | null)
        ?.github_app_installation_id_pending ?? null;
      if (pending != null && Number.isFinite(Number(pending)) && Number(pending) > 0) {
        installationId = Number(pending);
        promotedPendingInstallation = true;
      }
    }

    // Credential pre-flight: fail fast rather than enabling with 0 indexed files.
    // Check the same resolution chain the indexer sweep uses:
    //   1. installation_id in this request → GitHub App will mint a token at sweep time
    //   2. project-level PAT ref in project_settings
    //   3. the platform GITHUB_TOKEN, on the operator's own apps only
    // The org-level PAT and the GitHub App env (GITHUB_APP_ID+GITHUB_APP_PRIVATE_KEY)
    // also cover it when installation_id is present, so 1 or 3 is sufficient.
    if (installationId === null && !(await platformGithubTokenFor(db, projectId))) {
      // Check project-level PAT.
      const { data: settingsCheck } = await db
        .from('project_settings')
        .select('github_installation_token_ref')
        .eq('project_id', projectId)
        .maybeSingle();

      const hasProjectPat =
        settingsCheck?.github_installation_token_ref != null &&
        String(settingsCheck.github_installation_token_ref).trim().length > 0;

      if (!hasProjectPat) {
        // Check org-level PAT.
        const { data: projectForOrg } = await projectOrgRow(db, projectId);
        const orgId = (projectForOrg as { organization_id: string | null } | null)?.organization_id ?? null;
        let hasOrgPat = false;
        if (orgId) {
          const { data: orgSettings } = await db
            .from('organization_integration_settings')
            .select('github_installation_token_ref')
            .eq('organization_id', orgId)
            .maybeSingle();
          hasOrgPat =
            orgSettings?.github_installation_token_ref != null &&
            String(orgSettings.github_installation_token_ref).trim().length > 0;
        }

        if (!hasOrgPat) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'NO_GITHUB_CREDENTIAL',
                message:
                  'Cannot enable codebase indexing: no GitHub credential found. ' +
                  'Provide installation_id (GitHub App), or save a Personal Access Token first — ' +
                  'console: Integrations → GitHub, or API: PUT /v1/admin/integrations/platform/github ' +
                  'with { github_installation_token_ref: "<PAT>" } (auto-encrypted into Supabase Vault).',
              },
            },
            400,
          );
        }
      }
    }

    // The console pre-fills "main"; ask GitHub which branch really exists
    // (kensaurus/mushi-mushi is 'master' and indexed nothing for 3 months).
    const { branch: defaultBranch } = await resolveBranchForConnect({
      token: await resolveProjectGithubToken(db, projectId, installationId),
      owner: parsed.owner,
      repo: parsed.repo,
      requested: body.default_branch,
    });

    const repoRow = {
      project_id: projectId,
      repo_url: repoUrl,
      role: 'monorepo',
      default_branch: defaultBranch,
      path_globs: pathGlobs,
      github_app_installation_id: installationId,
      // A person connects it again: the next delivery says which repository this is (ADR 0165).
      ...(existingRepo && (existingRepo.reconnect_needed_at || existingRepo.github_app_installation_id !== installationId) ? { github_repo_id: null, reconnect_needed_at: null } : {}),
      is_primary: true,
      indexing_enabled: true,
      updated_at: new Date().toISOString(),
    };
    const { error: repoErr } = existingRepo
      ? await db.from('project_repos').update(repoRow).eq('id', existingRepo.id)
      : await db.from('project_repos').insert(repoRow);
    if (repoErr) return dbError(c, repoErr);

    const { data: currentSettings } = await db
      .from('project_settings')
      .select('github_webhook_secret')
      .eq('project_id', projectId)
      .maybeSingle();

    // Keep a readable existing secret (the GitHub side already has it). A
    // missing or unreadable one is replaced, and `webhook_secret_issued` makes
    // the card reveal the new value. The column only ever stores a Vault ref.
    const storedSecret = (currentSettings?.github_webhook_secret as string | null | undefined) ?? null;
    const existingSecret = await dereferenceMaybeVault(db, storedSecret);
    const webhookSecretIssued = !existingSecret;
    const webhookSecret = existingSecret ?? (await generateWebhookSecret());
    let webhookSecretRef: string | null = null;
    if (webhookSecretIssued || !isVaultRef(storedSecret)) {
      try {
        webhookSecretRef = await storeSettingsSecret(db, projectId, 'github', 'github_webhook_secret', webhookSecret);
      } catch (err) {
        console.error('[project-codebase] could not store webhook secret in Vault', {
          projectId,
          error: cleanText(err),
        });
        return c.json(
          { ok: false, error: { code: 'VAULT_WRITE_FAILED', message: 'Could not store the webhook secret securely. Retry in a moment.' } },
          500,
        );
      }
    }
    const { error: settingsErr } = await db
      .from('project_settings')
      .update({
        codebase_index_enabled: true,
        codebase_repo_url: repoUrl,
        ...(webhookSecretRef ? { github_webhook_secret: webhookSecretRef } : {}),
        ...(promotedPendingInstallation ? { github_app_installation_id_pending: null } : {}),
      })
      .eq('project_id', projectId);
    if (settingsErr) return dbError(c, settingsErr);

    void kickCodebaseSweep(projectId);

    await logAudit(db, projectId, userId, 'settings.updated', 'codebase_index', projectId, {
      repo_url: repoUrl,
      default_branch: defaultBranch,
      installation_id: installationId,
      issued_webhook_secret: webhookSecretIssued,
    }).catch(() => {});

    return c.json({
      ok: true,
      data: {
        repo_url: repoUrl,
        default_branch: defaultBranch,
        webhook_secret: webhookSecret,
        webhook_secret_issued: webhookSecretIssued,
        indexed_files_eta_seconds: 90,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // POST /v1/admin/projects/:id/codebase/rotate-secret
  //
  // Regenerates the GitHub webhook secret without re-enabling indexing.
  // CodebaseIndexCard's "Rotate secret" button has POSTed here since the card
  // shipped, but the route never existed: a leaked-secret rotation got a
  // plain-text 404 and a "Rotate failed" toast. Same owner/admin gate as
  // `enable` (rotating a webhook credential must not be looser than issuing
  // one) and the same `{ ok, data: { webhook_secret } }` envelope the card's
  // one-time reveal reads.
  // ---------------------------------------------------------------------------
  app.post('/v1/admin/projects/:id/codebase/rotate-secret', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed || (access.role !== 'owner' && access.role !== 'admin')) {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Owner or admin access required' } },
        403,
      );
    }

    const { data: settings, error: readErr } = await db
      .from('project_settings')
      .select('codebase_index_enabled, github_webhook_secret')
      .eq('project_id', projectId)
      .maybeSingle();
    if (readErr) return dbError(c, readErr);

    // A secret nothing consumes would only mislead: the webhook handler skips
    // repos whose indexing is off, and the card hides the button in that
    // state. 409 so a direct API caller learns why instead of getting a
    // secret that never takes effect.
    if (!settings?.codebase_index_enabled) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'CODEBASE_NOT_ENABLED',
            message: 'Enable codebase indexing before rotating its webhook secret.',
          },
        },
        409,
      );
    }

    const webhookSecret = await generateWebhookSecret();
    let webhookSecretRef: string;
    try {
      webhookSecretRef = await storeSettingsSecret(db, projectId, 'github', 'github_webhook_secret', webhookSecret);
    } catch (err) {
      console.error('[project-codebase] could not store rotated webhook secret in Vault', {
        projectId,
        error: cleanText(err),
      });
      return c.json(
        { ok: false, error: { code: 'VAULT_WRITE_FAILED', message: 'Could not store the webhook secret securely. Retry in a moment.' } },
        500,
      );
    }
    const { error: writeErr } = await db
      .from('project_settings')
      .update({ github_webhook_secret: webhookSecretRef })
      .eq('project_id', projectId);
    if (writeErr) return dbError(c, writeErr);

    await logAudit(db, projectId, userId, 'settings.updated', 'codebase_index', projectId, {
      action: 'rotate_webhook_secret',
      had_previous_secret: Boolean(settings.github_webhook_secret),
    }).catch(() => {});

    return c.json({ ok: true, data: { webhook_secret: webhookSecret } });
  });

  app.get('/v1/admin/projects/:id/codebase/stats', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    // Read-only stats — any role on the project (Teams v1 includes
    // org-members) can view.
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } },
        403,
      );
    }

    const [{ data: settings }, { data: primaryRepo }, { count: indexedChunks }, fileCap, { data: languageRows }] = await Promise.all([
      db
        .from('project_settings')
        .select('codebase_index_enabled, codebase_repo_url, github_webhook_secret')
        .eq('project_id', projectId)
        .maybeSingle(),
      db
        .from('project_repos')
        .select(
          'repo_url, default_branch, path_globs, last_indexed_at, last_index_error, last_index_attempt_at, github_app_installation_id, indexing_enabled, index_swept_at, index_files_indexed, index_files_eligible, index_file_cap, index_tree_truncated, index_coverage_state, index_files_behind, index_continue',
        )
        .eq('project_id', projectId)
        .eq('is_primary', true)
        .maybeSingle(),
      db
        .from('project_codebase_files')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', projectId)
        .is('tombstoned_at', null),
      // The plan's coverage ceiling, live, so an upgrade shows at once (the
      // next sweep uses it). A plan read error says so instead of guessing.
      resolveProjectPlan(db, projectId)
        .then((plan) => indexFileCapForPlan(plan, Deno.env.get(INDEX_FILE_CAP_ENV)))
        .catch(() => null),
      // One whole-file row per indexed file (same sample the Explore stats use).
      readRows('project_codebase_files', (count) => db
        .from('project_codebase_files')
        .select('language', { count })
        .eq('project_id', projectId)
        .is('tombstoned_at', null)
        .is('symbol_name', null)),
    ]);

    const repo = primaryRepo as CodebaseRepoRow | null;
    const coverage = codebaseCoverageView(repo);
    const languageDistribution: Record<string, number> = {};
    for (const row of (languageRows ?? []) as Array<{ language: string | null }>) {
      if (row.language) languageDistribution[row.language] = (languageDistribution[row.language] ?? 0) + 1;
    }
    return c.json({
      ok: true,
      data: {
        codebase_index_enabled: !!settings?.codebase_index_enabled,
        code_index_use: await loadCodeIndexUse(db, projectId, settings?.codebase_index_enabled ?? null),
        repo_url: repo?.repo_url ?? settings?.codebase_repo_url ?? null,
        default_branch: repo?.default_branch ?? null,
        installation_id: repo?.github_app_installation_id ?? null,
        indexing_enabled: repo?.indexing_enabled ?? null,
        path_globs: repo?.path_globs && repo.path_globs.length > 0 ? repo.path_globs : null,
        // Chunk rows (a file is split into several); coverage below is in files.
        indexed_files: indexedChunks ?? 0,
        indexed_chunks: indexedChunks ?? 0,
        file_cap: fileCap?.cap ?? repo?.index_file_cap ?? DEFAULT_INDEX_FILE_CAP,
        file_cap_source: fileCap?.source ?? 'unavailable',
        plan_id: fileCap?.planId ?? null,
        at_file_cap: coverage?.state === 'capped',
        coverage,
        language_distribution: languageDistribution,
        // Last sweep that covered every eligible file; a partial one sets index_swept_at only.
        last_indexed_at: repo?.last_indexed_at ?? null,
        index_swept_at: repo?.index_swept_at ?? null,
        last_index_attempt_at: repo?.last_index_attempt_at ?? null,
        last_index_error: repo?.last_index_error ?? null,
        // Files left over that the 10-minute run goes on with by itself; it leaves a repo with an error alone.
        continues: repo?.index_continue === true && !repo.last_index_error,
        files_behind: repo?.index_files_behind ?? null,
        has_webhook_secret: !!settings?.github_webhook_secret,
        // PAT-connected repos get push indexing through the api's repo webhook.
        push_webhook_path: repo && !repo.github_app_installation_id ? '/v1/webhooks/github' : null,
      },
    });
  });

  // ── Codebase Explorer ────────────────────────────────────────────────────
  //
  // GET  /v1/admin/projects/:id/codebase/explore
  //   Returns { nodes, edges, layers, total_files } — the full graph payload
  //   the ExplorePage visualises. Nodes are project_codebase_files rows
  //   (files or symbols); edges are derived by regex-scanning content_preview
  //   for relative import paths.
  //
  // POST /v1/admin/projects/:id/codebase/search
  //   Accepts { query, k?, scope_prefix?, mode?: 'semantic' | 'name' } and returns
  //   top-k semantically similar files via match_codebase_files, or name/fuzzy
  //   matches over file_path and symbol_name when mode=name.

  app.get('/v1/admin/explore/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const emptyLayers = { ui: 0, lib: 0, backend: 0, test: 0, config: 0, other: 0 }
    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      codebaseIndexEnabled: false,
      codeIndexUse: 'none' as CodeIndexUse,
      indexingEnabled: null as boolean | null,
      repoUrl: null as string | null,
      hasWebhookSecret: false,
      indexedFiles: 0,
      codeFilesIndexed: null as number | null,
      symbolCount: 0,
      withEmbeddings: 0,
      layers: emptyLayers,
      topLanguages: [] as string[],
      lastIndexedAt: null as string | null,
      indexCoverage: null as ReturnType<typeof codebaseCoverageView>,
      indexNote: null as string | null,
      lastIndexAttemptAt: null as string | null,
      lastIndexError: null as string | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'not_enabled'
        | 'indexing'
        | 'error'
        | 'empty'
        | 'ready'
        | 'partial'
        | 'stale',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await callerProjectIds(c, db, userId)
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty })
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const activeProject = resolvedProject.project
    const pid = activeProject.id

    const [
      settingsRes,
      primaryRepoRes,
      filesCountRes,
      symbolsCountRes,
      embeddingsCountRes,
      fileSampleRes,
      reposRes,
    ] = await Promise.all([
      db
        .from('project_settings')
        .select('codebase_index_enabled, codebase_repo_url, github_webhook_secret')
        .eq('project_id', pid)
        .maybeSingle(),
      db
        .from('project_repos')
        .select(
          'repo_url, default_branch, last_indexed_at, last_index_error, last_index_attempt_at, indexing_enabled, index_swept_at, index_files_indexed, index_files_eligible, index_file_cap, index_tree_truncated, index_coverage_state',
        )
        .eq('project_id', pid)
        .eq('is_primary', true)
        .maybeSingle(),
      db
        .from('project_codebase_files')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .is('tombstoned_at', null)
        .is('symbol_name', null),
      db
        .from('project_codebase_files')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .is('tombstoned_at', null)
        .not('symbol_name', 'is', null),
      db
        .from('project_codebase_files')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .is('tombstoned_at', null)
        .not('embedding_768', 'is', null),
      readRows('project_codebase_files', (count) => db
        .from('project_codebase_files')
        .select('file_path, language', { count })
        .eq('project_id', pid)
        .is('tombstoned_at', null)
        .is('symbol_name', null)),
      db
        .from('project_repos')
        .select('index_files_behind, index_gone_held')
        .eq('project_id', pid)
        .eq('indexing_enabled', true),
    ])

    const settings = settingsRes.data
    const primaryRepo = primaryRepoRes.data
    // Whole-file rows only: a file the indexer split into symbols has none, so this undercounts files
    // (1,141 rows beside "5,000 of 6,577 code files"). Kept for the readiness rules below.
    let indexedFiles = filesCountRes.count ?? 0
    const codeIndexUse = await loadCodeIndexUse(db, pid, settings?.codebase_index_enabled ?? null)
    // The code files indexed, as the last sweep counted them: the banner's number (review r8 #8).
    const swept = Number(primaryRepo?.index_files_indexed)
    const codeFilesIndexed = Number.isFinite(swept) && primaryRepo?.index_files_indexed != null ? swept : null
    const symbolCount = symbolsCountRes.count ?? 0
    const withEmbeddings = embeddingsCountRes.count ?? 0
    const codebaseIndexEnabled = !!settings?.codebase_index_enabled
    const indexingEnabled = primaryRepo?.indexing_enabled ?? null
    const repoUrl = primaryRepo?.repo_url ?? settings?.codebase_repo_url ?? null
    // The last successful sweep, complete or partial (coverage says which).
    const lastIndexedAt = latestIso(primaryRepo?.last_indexed_at ?? null, primaryRepo?.index_swept_at ?? null)
    const indexCoverage = codebaseCoverageView(primaryRepo as CodebaseRepoRow | null)
    const lastIndexAttemptAt = primaryRepo?.last_index_attempt_at ?? null
    const lastIndexError = primaryRepo?.last_index_error ?? null

    const layers = { ...emptyLayers }
    const langCounts = new Map<string, number>()
    for (const row of fileSampleRes.data ?? []) {
      const layer = detectExploreLayer(String(row.file_path ?? ''))
      layers[layer] = (layers[layer] ?? 0) + 1
      const lang = row.language ? String(row.language) : null
      if (lang) langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1)
    }
    // Files sent with `mushi index`, in an app that never turned the index on: no sweep counted them,
    // and most have no row of their own.
    if (!codebaseIndexEnabled && symbolCount > 0) {
      const read = await filesFromParts(db, pid, 'id, file_path, language')
      if (read.error) return dbError(c, read.error)
      indexedFiles = read.files.size
      Object.assign(layers, emptyLayers)
      langCounts.clear()
      for (const [path, { language }] of read.files) {
        layers[detectExploreLayer(path)]++
        if (language) langCounts.set(language, (langCounts.get(language) ?? 0) + 1)
      }
    }
    const topLanguages = [...langCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([lang]) => lang)

    let topPriority: typeof empty.topPriority = 'ready'
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null
    const scoped = (path: string) =>
      `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(pid)}`

    if (codeIndexUse === 'unknown' && indexedFiles > 0) {
      // Neither ready nor off: Ask, Tour and Domains answer INDEX_NOT_CHECKED.
      topPriority = 'partial'
      topPriorityLabel = 'Mushi Mushi could not check whether this code may be read. Reload in a minute.'
      topPriorityTo = scoped('/explore?tab=layers')
    } else if ((!codebaseIndexEnabled || codeIndexUse === 'off') && indexedFiles === 0) {
      topPriority = 'not_enabled'
      topPriorityLabel =
        'Code search is off — turn on codebase indexing in Settings or Connect your GitHub repo.'
      topPriorityTo = scoped('/explore?tab=index')
    } else if (!codebaseIndexEnabled || codeIndexUse === 'off') {
      const read = codeIsRead(codeIndexUse)
      // Switched off: the map and Search read what is stored; Ask, Tour, Domains and file explanations answer INDEX_DISABLED.
      topPriority = read ? 'ready' : 'partial'
      const count = `${indexedFiles.toLocaleString('en-US')} ${indexedFiles === 1 ? 'file' : 'files'}`
      topPriorityLabel = codeIndexUse === 'upload'
        ? `${count} sent with mushi index. This page and the diagnoses read them.`
        : read
          ? `${count} indexed. This page and the diagnoses read them.`
          : `Code indexing is off. The map and Search show the ${count} stored earlier.`
      topPriorityTo = scoped(read ? '/explore?tab=ask' : '/explore?tab=layers')
    } else if (lastIndexError) {
      topPriority = 'error'
      topPriorityLabel = `Indexer failed — ${lastIndexError.slice(0, 120)}${lastIndexError.length > 120 ? '…' : ''}`
      topPriorityTo = scoped('/explore?tab=index')
    } else if (indexedFiles === 0 && lastIndexAttemptAt && !lastIndexedAt) {
      topPriority = 'indexing'
      topPriorityLabel = 'Indexer is running — Ask and Search unlock when files appear (~90s).'
      topPriorityTo = scoped('/explore?tab=index')
    } else if (indexedFiles === 0) {
      topPriority = 'empty'
      topPriorityLabel = 'No source files indexed yet — connect GitHub on Connect or run mushi index.'
      topPriorityTo = scoped('/connect')
    } else if (
      lastIndexedAt &&
      Date.now() - new Date(lastIndexedAt).getTime() > 7 * 24 * 60 * 60 * 1000
    ) {
      topPriority = 'stale'
      topPriorityLabel = `${indexedFiles.toLocaleString()} files indexed but last sync was over 7 days ago — re-index before trusting answers.`
      topPriorityTo = scoped('/explore?tab=index')
    } else {
      // UW-IDX: "ready" only when a sweep measured the whole repository as covered.
      const readiness = codeMapReadiness({ indexedFiles, withEmbeddings, coverage: indexCoverage, uiFiles: layers.ui ?? null })
      topPriority = readiness.topPriority
      topPriorityLabel = readiness.label
      topPriorityTo = scoped(readiness.topPriority === 'ready' ? '/explore?tab=ask' : '/explore?tab=index')
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name ?? null,
        projectCount: projectIds.length,
        codebaseIndexEnabled,
        codeIndexUse,
        indexingEnabled,
        repoUrl,
        hasWebhookSecret: !!settings?.github_webhook_secret,
        indexedFiles,
        codeFilesIndexed,
        symbolCount,
        withEmbeddings,
        layers,
        topLanguages,
        lastIndexedAt,
        lastIndexAttemptAt,
        lastIndexError,
        indexCoverage,
        indexNote: indexNote(reposRes.data ?? []),
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  // GET /v1/admin/projects/:id/codebase/heat — "where the bugs are" (B5):
  // every indexed file with its lines, the open reports that point at it
  // (stack frames matched onto indexed paths, plus files their fixes
  // changed), fix attempts that changed it, and recent code findings.
  // Read-only; no GitHub call, no LLM.
  app.get('/v1/admin/projects/:id/codebase/heat', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    }
    const scope = await getProjectCodebaseScope(db, projectId)

    // Sizes: the stored file graph has every file with its lines; before the
    // analyze worker writes one, walk the index rows (max line_end per path).
    // Only path and last line: a repo of 5,000 files has ~20,000 symbol rows
    // and ~10 MB of previews the heat map does not need.
    let files: Array<{ path: string; lines: number }> = []
    let source: 'file_graph' | 'index_rows' = 'file_graph'
    let partial = false
    const fg = await loadCompactFileGraph(db, projectId)
    if (fg) {
      files = fg.paths.map((path, i) => ({ path, lines: fg.lines[i] ?? 0 }))
    } else {
      source = 'index_rows'
      const read = await filesFromParts(db, projectId, 'id, file_path, line_end')
      if (read.error) {
        return c.json({ ok: false, error: { code: 'INDEX_UNAVAILABLE', message: 'The code index could not be read. Try again in a minute.' } }, 503)
      }
      partial = read.partial
      files = [...read.files].map(([path, { lines }]) => ({ path, lines }))
    }
    files = files.filter((f) => pathMatchesScope(f.path, scope))

    // THE open bugs (open-bugs.ts), the rows its "N open bugs" opens.
    const { data: reportRows, error: reportErr } = await openBugsQuery<OpenBugRows<{ id: string; summary: string | null; severity: string | null; status: string; sentry_frames: unknown }>>(
      db, [projectId], { columns: 'id, summary, severity, status, sentry_frames:custom_metadata->sentryFrames' },
    )
      .order('created_at', { ascending: false })
      .limit(HEAT_MAX_REPORTS)
    if (reportErr) return dbError(c, reportErr)
    const needStackText = (reportRows ?? [])
      .filter((r) => !Array.isArray(r.sentry_frames) || (r.sentry_frames as unknown[]).length === 0)
      .map((r) => r.id as string)
      .slice(0, HEAT_MAX_STACK_TEXT)
    const consoleLogsById = new Map<string, unknown>()
    if (needStackText.length > 0) {
      const { data: logRows, error: logErr } = await db.from('reports').select('id, console_logs').in('id', needStackText)
      if (logErr) return dbError(c, logErr)
      for (const l of logRows ?? []) consoleLogsById.set(l.id as string, l.console_logs)
    }

    const since = new Date(Date.now() - HEAT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
    const { data: fixRows, error: fixErr } = await db
      .from('fix_attempts')
      .select('files_changed')
      .eq('project_id', projectId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(HEAT_MAX_FIXES)
    if (fixErr) return dbError(c, fixErr)
    // Placement uses every fix of an open report, however old, the same as
    // the diagram overlay; the window above only bounds the `fixes` counts.
    const fixFilesByReport = new Map<string, string[]>()
    const openIds = (reportRows ?? []).map((r) => r.id as string)
    for (let i = 0; i < openIds.length; i += HEAT_ID_CHUNK) {
      const { data: placed, error: placedErr } = await db
        .from('fix_attempts')
        .select('report_id, files_changed')
        .eq('project_id', projectId)
        .in('report_id', openIds.slice(i, i + HEAT_ID_CHUNK))
      if (placedErr) return dbError(c, placedErr)
      for (const f of placed ?? []) {
        const list = fixFilesByReport.get(f.report_id as string) ?? []
        list.push(...(((f.files_changed ?? []) as string[]).filter(Boolean)))
        fixFilesByReport.set(f.report_id as string, list)
      }
    }

    const { data: findingRows, error: findingErr } = await readRows('gate_findings', (count) => db
      .from('gate_findings')
      .select('file_path, gate_runs!inner(gate)', { count })
      .eq('project_id', projectId)
      .neq('gate_runs.gate', UPKEEP_GATE)
      .neq('gate_runs.gate', CI_UPKEEP_GATE)
      .eq('allowlisted', false)
      .not('file_path', 'is', null)
      .gte('created_at', since))
    if (findingErr) return dbError(c, findingErr)

    const openReports: HeatReportInput[] = (reportRows ?? []).map((r) => ({
      id: r.id as string,
      summary: (r.summary as string | null) ?? null,
      severity: (r.severity as string | null) ?? null,
      status: (r.status as string | null) ?? null,
      framePaths: reportFramePaths({
        custom_metadata: { sentryFrames: r.sentry_frames },
        console_logs: consoleLogsById.get(r.id as string) ?? null,
      }),
      fixFiles: fixFilesByReport.get(r.id as string) ?? [],
    }))
    const heat = buildCodebaseHeat({
      files,
      openReports,
      fixAttempts: (fixRows ?? []) as Array<{ files_changed: string[] | null }>,
      findings: (findingRows ?? []) as Array<{ file_path: string | null }>,
    })
    return c.json({
      ok: true,
      data: {
        ...heat,
        source,
        partial,
        window_days: HEAT_WINDOW_DAYS,
        considered: { reports: openReports.length, fixes: (fixRows ?? []).length, findings: (findingRows ?? []).length },
      },
    })
  })

  app.get('/v1/admin/projects/:id/codebase/explore', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!
    const userId = c.get('userId') as string
    const db = getServiceClient()

    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    }

    const includeSymbols = c.req.query('symbols') === '1'
    const scope = await getProjectCodebaseScope(db, projectId)
    const scopePrefix = c.req.query('scope_prefix')?.trim() || null

    // Prefer symbol-level graph from analyze worker when available.
    if (includeSymbols) {
      const { data: graphRow } = await db
        .from('project_codebase_graph')
        .select('graph')
        .eq('project_id', projectId)
        .maybeSingle()
      const uaGraph = graphRow?.graph as KnowledgeGraph | null
      if (uaGraph?.nodes?.length) {
        const scopedNodes = uaGraph.nodes.filter((n) => {
          const fp = n.filePath ?? ''
          if (!fp) return true
          if (scopePrefix && !fp.startsWith(scopePrefix) && fp !== scopePrefix) return false
          return pathMatchesScope(fp, scope)
        })
        const nodeIds = new Set(scopedNodes.map((n) => n.id))
        const nodes = scopedNodes.map((n) => {
          const layer = String(n.metadata?.layer ?? detectExploreLayer(n.filePath ?? ''))
          return {
            id: n.id,
            node_type: (n.type === 'file' ? 'code_file' : 'code_symbol') as 'code_file' | 'code_symbol',
            label: n.name,
            metadata: {
              file_path: n.filePath ?? '',
              symbol_name: n.type === 'file' ? null : n.name,
              signature: n.summary ?? null,
              line_start: n.lineRange?.[0] ?? null,
              line_end: n.lineRange?.[1] ?? null,
              language: null,
              layer,
              content_preview: n.summary ?? null,
              last_modified: null,
              language_notes: n.languageNotes ?? null,
              tags: n.tags ?? null,
            },
          }
        })
        const edges = uaGraph.edges
          .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
          .slice(0, 2000)
          .map((e) => ({
            id: `${e.source}→${e.target}`,
            source_node_id: e.source,
            target_node_id: e.target,
            edge_type: e.type,
            weight: 1,
          }))
        const layerCounts: Record<string, number> = {}
        for (const n of nodes) {
          const l = n.metadata.layer
          layerCounts[l] = (layerCounts[l] ?? 0) + 1
        }
        const { count: totalFiles } = await db
          .from('project_codebase_files')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', projectId)
          .is('tombstoned_at', null)
          .is('symbol_name', null)
        return c.json({
          ok: true,
          data: {
            nodes,
            edges,
            layers: layerCounts,
            total_files: totalFiles ?? 0,
            graph_source: 'ua',
          },
        })
      }
    }

    const inPrefix = (p: string) => !scopePrefix || p === scopePrefix || p.startsWith(`${scopePrefix}/`)

    // Files: the stored graph's compact file layer. It has every indexed
    // file and the import edges resolved at analyze time (aliases, workspace
    // packages); the row read below is capped at 1000 rows by PostgREST and
    // misses files whose chunks all carry a symbol. Sent as index pairs so a
    // 8k-file repo stays well under a megabyte.
    if (!includeSymbols) {
      const fg = await loadCompactFileGraph(db, projectId)
      if (fg) {
        const keep: number[] = []
        const newIndex = new Map<number, number>()
        fg.paths.forEach((p, i) => {
          if (inPrefix(p) && pathMatchesScope(p, scope)) {
            newIndex.set(i, keep.length)
            keep.push(i)
          }
        })
        const edgePairs: number[] = []
        for (let i = 0; i + 1 < fg.edges.length; i += 2) {
          const a = newIndex.get(fg.edges[i])
          const b = newIndex.get(fg.edges[i + 1])
          if (a !== undefined && b !== undefined) edgePairs.push(a, b)
        }
        const paths = keep.map((i) => fg.paths[i])
        const layerCounts: Record<string, number> = {}
        for (const p of paths) {
          const l = detectExploreLayer(p)
          layerCounts[l] = (layerCounts[l] ?? 0) + 1
        }
        return c.json({
          ok: true,
          data: {
            nodes: [],
            edges: [],
            file_graph: { paths, lines: keep.map((i) => fg.lines[i] ?? 0), edges: edgePairs, layer: paths.map(detectExploreLayer) },
            layers: layerCounts,
            total_files: fg.paths.length,
            graph_source: 'file_graph',
          },
        })
      }
    }

    const { data: rows, error: dbErr } = await readRows('project_codebase_files', (count) => {
      const query = db
        .from('project_codebase_files')
        // Include last_modified so the frontend can show file freshness.
        .select('id, file_path, symbol_name, signature, line_start, line_end, language, content_preview, last_modified, imports', { count })
        .eq('project_id', projectId)
        .is('tombstoned_at', null)
        .order('file_path')
      return includeSymbols ? query : query.is('symbol_name', null)
    }, { atMost: 5000 })
    if (dbErr) return dbError(c, dbErr)

    // Files without a row of their own, and those past the row limit above, come from their parts.
    let all = rows ?? []
    let fileCount: number | null = null
    if (!includeSymbols) {
      const read = await filesFromParts(db, projectId, 'id, file_path, line_end, language, last_modified, imports')
      if (read.error) return dbError(c, read.error)
      fileCount = read.files.size
      const whole = new Set(all.map((r) => String(r.file_path)))
      const split = [...read.files].filter(([path]) => !whole.has(path)).map(([path, f]) => ({
        id: path, file_path: path, symbol_name: null, signature: null, line_start: 1, line_end: f.lines,
        language: f.language, content_preview: null, last_modified: f.lastModified, imports: f.imports,
      }))
      all = [...all, ...split].sort((a, b) => (a.file_path < b.file_path ? -1 : 1)) as typeof all
    }

    const fileRows = all.filter((r) => pathMatchesScope(String(r.file_path), scope) && inPrefix(String(r.file_path)))

    // File nodes are keyed by path, like the stored-graph branch and the
    // Tour / Impact readers; symbol chunks keep their row id.
    const nodeId = (r: { id: string; file_path: string; symbol_name: string | null }) => (r.symbol_name ? r.id : r.file_path)
    const nodes = fileRows.map((r) => {
      const layer = detectExploreLayer(r.file_path)
      const label = r.symbol_name
        ? `${r.file_path.split('/').pop()} · ${r.symbol_name}`
        : (r.file_path.split('/').pop() ?? r.file_path)
      return {
        id: nodeId(r),
        node_type: (r.symbol_name ? 'code_symbol' : 'code_file') as 'code_symbol' | 'code_file',
        label,
        metadata: {
          file_path: r.file_path,
          symbol_name: r.symbol_name ?? null,
          signature: r.signature ?? null,
          line_start: r.line_start ?? null,
          line_end: r.line_end ?? null,
          language: r.language ?? null,
          layer,
          content_preview: r.content_preview ?? null,
          last_modified: r.last_modified ?? null,
        },
      }
    })

    const builtEdges = buildImportEdges(
      fileRows.map((r) => ({
        id: nodeId(r),
        file_path: r.file_path,
        symbol_name: r.symbol_name,
        content_preview: r.content_preview,
        imports: (r.imports as string[] | null) ?? null,
      })),
    )
    const edges = builtEdges.map((e) => ({
      id: e.id,
      source_node_id: e.source_node_id,
      target_node_id: e.target_node_id,
      edge_type: e.edge_type,
      weight: 1,
    }))

    // Layer summary counts
    const layerCounts: Record<string, number> = {}
    for (const n of nodes) {
      const l = n.metadata.layer
      layerCounts[l] = (layerCounts[l] ?? 0) + 1
    }

    // Total distinct files (not symbols)
    const { count: totalFiles } = fileCount !== null ? { count: fileCount } : await db
      .from('project_codebase_files')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .is('tombstoned_at', null)
      .is('symbol_name', null)

    return c.json({
      ok: true,
      data: {
        nodes,
        edges,
        layers: layerCounts,
        total_files: totalFiles ?? fileRows.filter((r) => !r.symbol_name).length,
      },
    })
  })

  app.post('/v1/admin/projects/:id/codebase/search', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const projectId = c.req.param('id')!
    const userId = c.get('userId') as string
    const authMethod = c.get('authMethod')
    const keyProjectId = c.get('projectId')
    const isOrgScopedKey = c.get('isOrgScopedKey') ?? false
    const db = getServiceClient()

    if (authMethod === 'apiKey' && !isOrgScopedKey && keyProjectId !== projectId) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PROJECT_SCOPE_MISMATCH',
            message: 'This project-scoped MCP key cannot search another project. Set MUSHI_PROJECT_ID to the key project or mint an org-scoped key.',
          },
        },
        403,
      )
    }

    // Searching changes nothing, so everybody on the app may; by meaning costs an AI call.
    const access = await appAccess(c, db, userId, projectId)
    if (access === 'none') {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    }

    let body: { query?: string; k?: number; scope_prefix?: string; mode?: 'semantic' | 'name' }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'Body must be JSON' } }, 400)
    }
    if (!body.query || typeof body.query !== 'string' || !body.query.trim()) {
      return c.json({ ok: false, error: { code: 'MISSING_QUERY', message: 'query is required' } }, 400)
    }

    const k = Math.min(20, Math.max(1, Number(body.k ?? 8)))
    const scope = await getProjectCodebaseScope(db, projectId)
    const pathPrefix =
      body.scope_prefix?.trim() ||
      (scope.scope_paths?.length === 1 ? scope.scope_paths[0] : null) ||
      null

    if (body.mode === 'name') {
      const needle = orFilterTerm(body.query.trim().toLowerCase())
      let nameQuery = db
        .from('project_codebase_files')
        .select('id, file_path, symbol_name, signature, line_start, line_end, language, content_preview')
        .eq('project_id', projectId)
        .is('tombstoned_at', null)
        .or(`file_path.ilike.%${needle}%,symbol_name.ilike.%${needle}%`)
        .limit(k * 3)
      if (pathPrefix) {
        nameQuery = nameQuery.or(`file_path.eq.${orQuote(pathPrefix)},file_path.like.${orQuote(`${pathPrefix}/%`)}`)
      }
      const { data: nameHits, error: nameErr } = await nameQuery
      if (nameErr) return dbError(c, nameErr)
      const results = (nameHits ?? [])
        .filter((h) => pathMatchesScope(String(h.file_path), scope))
        .slice(0, k)
        .map((h) => ({
          id: String(h.id ?? ''),
          file_path: String(h.file_path ?? ''),
          symbol_name: h.symbol_name ? String(h.symbol_name) : null,
          signature: h.signature ? String(h.signature) : null,
          line_start: h.line_start != null ? Number(h.line_start) : null,
          line_end: h.line_end != null ? Number(h.line_end) : null,
          language: h.language ? String(h.language) : null,
          similarity: 1,
          content_preview: h.content_preview != null ? String(h.content_preview) : null,
          layer: detectExploreLayer(String(h.file_path ?? '')),
        }))
      return c.json({ ok: true, data: { results, query: body.query.trim(), mode: 'name' } })
    }

    if (access === 'read') {
      return c.json({ ok: false, error: { code: 'NAME_SEARCH_ONLY', message: 'You can search this app by name. Search by meaning is for owners and members.' } }, 403)
    }

    const { createEmbedding } = await import('../../_shared/embeddings.ts')
    const embedding = await createEmbedding(body.query.trim(), { projectId, functionName: 'codebase-search' })

    const { data: hits, error: rpcErr } = await db.rpc('match_codebase_files', {
      query_embedding: embedding,
      match_project: projectId,
      match_count: k,
      path_prefix: pathPrefix,
    })
    if (rpcErr) return dbError(c, rpcErr)

    // Return all fields the frontend ExploreSearchHit type expects:
    // id, file_path, symbol_name, signature, line_start, line_end, language,
    // content_preview, similarity, layer.
    const results = (hits ?? [])
      .filter((h: Record<string, unknown>) => pathMatchesScope(String(h.file_path ?? ''), scope))
      .map((h: Record<string, unknown>) => ({
      id: String(h.id ?? ''),
      file_path: String(h.file_path ?? ''),
      symbol_name: h.symbol_name ? String(h.symbol_name) : null,
      signature: h.signature ? String(h.signature) : null,
      line_start: h.line_start != null ? Number(h.line_start) : null,
      line_end: h.line_end != null ? Number(h.line_end) : null,
      language: h.language ? String(h.language) : null,
      similarity: Number(h.similarity ?? 0),
      content_preview: h.content_preview != null ? String(h.content_preview) : null,
      layer: detectExploreLayer(String(h.file_path ?? '')),
    }))

    return c.json({ ok: true, data: { results, query: body.query.trim(), mode: 'semantic' } })
  })

}
