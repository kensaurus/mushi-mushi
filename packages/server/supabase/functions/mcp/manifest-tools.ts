/**
 * Loads hosted-tool-manifest.json and builds ToolDef entries for tools
 * not hand-authored in mcp/index.ts — keeps HTTP MCP at catalog parity.
 *
 * Templates use the catalog's camelCase parameter names (`{projectId}`);
 * handleToolsCall has already renamed snake_case aliases by the time a
 * handler runs (arg-aliases.ts). Wire field names the API expects stay in
 * the templates (`"tier_slug": "{tierSlug}"`).
 */

import manifest from '../_shared/mcp-hosted-tool-manifest.json' with { type: 'json' };
import { MCP_DISCOVERY } from '../_shared/mcp-server-card.ts';
import { pageRepoDigest, parseRepoDigestCursor, REPO_DIGEST_TOOL_META, repoDigestPageChars } from './report-shapes.ts';

export interface ManifestToolDef {
  scope: 'mcp:read' | 'mcp:write';
  description: string;
  method: string;
  /**
   * API path. `{token}` path segments are required values; `key={token}`
   * query pairs are dropped when the token resolves to nothing, and a boolean
   * renders as `1` (true) or is dropped (false).
   */
  path: string;
  required?: string[];
  /**
   * The caller must name a project (`args.projectId` or the connection's
   * project hint). An account connection has no hint; without one the path
   * becomes `/projects//…` and the API 404s, which hosted MCP reports as
   * "Upstream 404". Set this on the spec — do not infer it from the path.
   */
  requiresProject?: boolean;
  body?: Record<string, unknown>;
  bodyPassthrough?: boolean;
  /** Return `{ [wrap]: data }` instead of the route's payload, to match the catalog's outputSchema. */
  wrap?: string;
  transform?:
    | 'fix_suggest'
    | 'diagnose_connection'
    | 'qa_run_pick'
    | 'backend_health'
    | 'account_overview'
    | 'submit_fix_result'
    | 'codebase_chat'
    | 'skills_list'
    | 'repo_diagram'
    | 'repo_digest_page'
    | 'finish_upkeep_job';
  /**
   * Optional MCP annotation overrides (production-readiness audit item #18).
   * Every manifest tool used to get a bare `{ readOnlyHint, openWorldHint }`
   * with no destructiveHint/idempotentHint at all — per the MCP spec, an
   * omitted destructiveHint defaults to `true` for non-read-only tools, which
   * happened to be safe-by-accident for tools like merge_fix, but gave no way
   * to express "not idempotent" (award_bonus_points: retrying after a timeout
   * double-awards) or to be explicit rather than relying on client-side
   * defaults. Set this for any tool where the default inference isn't
   * good enough — mirror the value used in packages/mcp/src/catalog.ts so the
   * stdio and hosted transports agree.
   */
  hints?: { destructive?: boolean; idempotent?: boolean };
}

type ToolHandler = (
  args: Record<string, unknown>,
  ctx: { authHeaders: Record<string, string>; projectIdHint?: string },
) => Promise<unknown>;

export interface ToolDef {
  scope: 'mcp:read' | 'mcp:write';
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The catalog's outputSchema — the handler's result must match it (see `wrap` and the transforms). */
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  /** tools/list `_meta` (get_repo_digest: anthropic/maxResultSizeChars). */
  _meta?: Record<string, unknown>;
  handler: ToolHandler;
}

function resolveToken(
  token: string,
  args: Record<string, unknown>,
  ctx: { projectIdHint?: string },
): string {
  if (token === 'projectIdHint') return ctx.projectIdHint ?? '';
  if (token.includes('|')) {
    const [key, fallback] = token.split('|');
    const v = args[key] ?? args[key.replace(/([A-Z])/g, '_$1').toLowerCase()];
    return String(v ?? fallback);
  }
  const camel = token;
  const snake = token.replace(/([A-Z])/g, '_$1').toLowerCase();
  const v =
    args[camel] ??
    args[snake] ??
    (token === 'projectId' || token === 'project_id' ? ctx.projectIdHint : undefined);
  return v != null ? String(v) : '';
}

function resolveBodyToken(
  token: string,
  args: Record<string, unknown>,
  ctx: { projectIdHint?: string },
): unknown {
  if (token === 'projectIdHint') return ctx.projectIdHint;
  const [key, fallback] = token.split('|');
  const snake = key.replace(/([A-Z])/g, '_$1').toLowerCase();
  const value =
    args[key] ??
    args[snake] ??
    (key === 'projectId' || key === 'project_id' ? ctx.projectIdHint : undefined);
  if (value !== undefined && value !== null && value !== '') return value;
  if (fallback === undefined) return undefined;
  if (/^-?\d+(?:\.\d+)?$/.test(fallback)) return Number(fallback);
  if (fallback === 'true') return true;
  if (fallback === 'false') return false;
  if (fallback === 'null') return null;
  return fallback;
}

/** A query-string value: booleans are flags (`1` or absent), arrays are comma-joined. */
function queryValue(token: string, args: Record<string, unknown>, ctx: { projectIdHint?: string }): string {
  const raw = args[token.split('|')[0]];
  if (raw === true) return '1';
  if (raw === false) return '';
  if (Array.isArray(raw)) return raw.map(String).join(',');
  return resolveToken(token, args, ctx);
}

/**
 * True when the spec says the caller must name a project. Path shape is not
 * a signal: a `/qa-stories/…/runs` route without this flag does not require one.
 */
export function manifestToolRequiresProject(spec: { requiresProject?: boolean }): boolean {
  return spec.requiresProject === true;
}

function interpolatePath(
  template: string,
  args: Record<string, unknown>,
  ctx: { projectIdHint?: string },
): string {
  const q = template.indexOf('?');
  const pathTemplate = q === -1 ? template : template.slice(0, q);
  const path = pathTemplate.replace(/\{([^}]+)\}/g, (_, raw) =>
    encodeURIComponent(resolveToken(raw, args, ctx)),
  );
  if (q === -1) return path;
  // An unset optional parameter used to go out as `key=` — and routes that
  // read `c.req.query(key) ?? default` treat '' as a real (empty) value.
  const qs = new URLSearchParams();
  for (const pair of template.slice(q + 1).split('&')) {
    const eq = pair.indexOf('=');
    const key = eq === -1 ? pair : pair.slice(0, eq);
    const valueTemplate = eq === -1 ? '' : pair.slice(eq + 1);
    const token = valueTemplate.match(/^\{([^}]+)\}$/)?.[1];
    const value = token === undefined ? valueTemplate : queryValue(token, args, ctx);
    if (value !== '') qs.set(key, value);
  }
  const query = qs.toString();
  return query ? `${path}?${query}` : path;
}

function buildBody(
  spec: ManifestToolDef,
  args: Record<string, unknown>,
  ctx: { projectIdHint?: string },
): string | undefined {
  if (spec.bodyPassthrough) {
    const body = { ...args };
    if (!body.project_id && ctx.projectIdHint) body.project_id = ctx.projectIdHint;
    if (!body.projectId && ctx.projectIdHint) body.projectId = ctx.projectIdHint;
    return JSON.stringify(body);
  }
  if (!spec.body) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(spec.body)) {
    if (typeof v === 'string' && v.startsWith('{') && v.endsWith('}')) {
      out[k] = resolveBodyToken(v.slice(1, -1), args, ctx);
    } else {
      out[k] = v;
    }
  }
  return JSON.stringify(out);
}

/** Namespace for submit_fix_result's derived idempotency key — the stdio server uses the same one. */
const SUBMIT_FIX_IDEMPOTENCY_NAMESPACE = 'mushi.mcp.submit_fix_result.v1';

/**
 * Name-based UUID (v5 layout, SHA-256 digest) — the derivation
 * packages/mcp/src/server.ts uses, so a retried submit_fix_result sends the
 * same Idempotency-Key and the API replays the stored response.
 */
async function stableUuidFrom(...parts: readonly string[]): Promise<string> {
  const input = parts.join('\u001f');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const MULTI_PROJECT_HINT_ONE =
  'You are currently connected to one project. To connect additional Mushi Mushi projects, ' +
  'open the Mushi Mushi console → switch to each project → Editor agents → Setup → "⚡ Add to Cursor". ' +
  'Each click adds a uniquely-named entry (mushi-{name}-{id}) to your global ~/.cursor/mcp.json ' +
  'so you can triage reports across all your apps from a single Cursor session.';

function multiProjectHintFor(count: number): string {
  return count <= 1
    ? MULTI_PROJECT_HINT_ONE
    : `You have access to ${count} projects. To connect any unconnected project, ` +
        'open the Mushi Mushi console → switch to that project → Editor agents → Setup → "⚡ Add to Cursor".';
}

export function buildManifestTools(deps: {
  // Mirrors the real `apiCall` in mcp/index.ts: `init.headers` is required so a
  // manifest tool can never accidentally issue an unauthenticated upstream call.
  apiCall: (
    path: string,
    init: RequestInit & { headers: Record<string, string> },
  ) => Promise<unknown>;
  requireString: (v: unknown, name: string) => void;
  McpError: new (code: number, message: string) => Error;
  ERR_INVALID_PARAMS: number;
  ERR_INVALID_REQUEST: number;
}): Record<string, ToolDef> {
  const { apiCall, requireString, McpError, ERR_INVALID_PARAMS, ERR_INVALID_REQUEST } = deps;
  const out: Record<string, ToolDef> = {};

  for (const [name, spec] of Object.entries(manifest as Record<string, ManifestToolDef>)) {
    // Title, description, annotations and the input and output schemas come
    // from the canonical stdio catalog (mcp-discovery-tools.json). Every
    // manifest tool used to advertise `{ type: 'object', properties: {} }`
    // while the handler below enforces spec.required, so a model had to learn
    // the parameters by failing; and a write tool with no explicit
    // destructiveHint defaults to destructive in clients, so refresh_ci looked
    // as dangerous as merge_fix. Every manifest tool is a catalog tool
    // (check-catalog-sync.mjs); the manifest's own description and hints are
    // only a fallback.
    const canonical = MCP_DISCOVERY.tools[name];
    const annotations: Record<string, unknown> = canonical?.annotations
      ? { ...canonical.annotations }
      : { readOnlyHint: spec.scope === 'mcp:read', openWorldHint: true };
    if (!canonical?.annotations) {
      if (spec.hints?.destructive !== undefined) annotations.destructiveHint = spec.hints.destructive;
      if (spec.hints?.idempotent !== undefined) annotations.idempotentHint = spec.hints.idempotent;
    }
    const properties = ((canonical?.inputSchema.properties ?? {}) as Record<string, { type?: unknown }>);

    out[name] = {
      scope: spec.scope,
      ...(canonical ? { title: canonical.title } : {}),
      description: canonical?.description ?? spec.description,
      inputSchema: canonical?.inputSchema ?? { type: 'object', properties: {} },
      ...(canonical?.outputSchema ? { outputSchema: canonical.outputSchema } : {}),
      annotations,
      ...(spec.transform === 'repo_digest_page' ? { _meta: { ...REPO_DIGEST_TOOL_META } } : {}),
      handler: async (args, ctx) => {
        for (const req of spec.required ?? []) {
          // Strings must be non-empty; numbers, booleans and arrays (points,
          // stepIndex, filesChanged) only have to be present.
          if (properties[req]?.type === 'string') requireString(args[req], req);
          else if (args[req] === undefined || args[req] === null) {
            throw new McpError(ERR_INVALID_PARAMS, `${req} is required`);
          }
        }
        const pid = (args.projectId ?? ctx.projectIdHint) as string | undefined;
        // An account connection has no projectIdHint. Tools flagged
        // requiresProject used to call `/projects//…`, which the API answers
        // 404 — hosted surfaces that as "Upstream 404".
        if (manifestToolRequiresProject(spec) && !pid) {
          throw new McpError(ERR_INVALID_PARAMS, 'projectId is required');
        }

        if (spec.transform === 'fix_suggest') {
          const report = (await apiCall(interpolatePath(spec.path, args, ctx), {
            headers: ctx.authHeaders,
          })) as Record<string, unknown>;
          const s2 = report.stage2_analysis as Record<string, unknown> | null | undefined;
          return {
            reportId: args.reportId,
            rootCause: s2?.rootCause ?? null,
            suggestedFix: s2?.suggestedFix ?? null,
            reproductionSteps: report.reproduction_steps ?? [],
            summary: report.summary ?? null,
            component: report.component ?? null,
          };
        }

        if (spec.transform === 'diagnose_connection') {
          // An account key is refused on the SDK route (it cannot ingest):
          // name the project on the admin route instead, as diagnose_setup does.
          const ingest = (await apiCall('/v1/sync/ingest-setup', { headers: ctx.authHeaders }).catch((err) => {
            const code = (err as { data?: { code?: string } } | null)?.data?.code;
            if (code !== 'ORG_KEY_NOT_ALLOWED' || !ctx.projectIdHint) throw err;
            return apiCall(`/v1/admin/projects/${encodeURIComponent(ctx.projectIdHint)}/ingest-setup`, {
              headers: ctx.authHeaders,
            });
          })) as {
            ready?: boolean;
            steps?: Array<{ label: string; complete: boolean; required: boolean; hint: string }>;
          };
          return {
            ready: Boolean(ingest.ready),
            ingest,
            projectIdHint: ctx.projectIdHint ?? null,
            summary: ingest.ready
              ? 'Ingest setup complete.'
              : 'Ingest setup incomplete — see steps.',
          };
        }

        if (spec.transform === 'qa_run_pick') {
          if (!pid) throw new McpError(ERR_INVALID_PARAMS, 'projectId is required');
          // apiCall unwraps the envelope, so the body is `{ runs }`, not `{ data: { runs } }`.
          const data = (await apiCall(interpolatePath(spec.path, args, ctx), {
            headers: { ...ctx.authHeaders, 'X-Mushi-Project-Id': pid },
          })) as {
            runs?: Array<{ id: string }>;
          };
          const run = data?.runs?.find((r) => r.id === args.runId) ?? null;
          if (!run) throw new McpError(ERR_INVALID_PARAMS, 'Run not found in recent runs');
          return run;
        }

        if (spec.transform === 'backend_health') {
          if (!pid) throw new McpError(ERR_INVALID_PARAMS, 'projectId is required');
          // The three routes take a console session only. Without this check a key got their
          // refusals back as if they were the backend's health.
          if (ctx.authHeaders['X-Mushi-Api-Key']) {
            throw new McpError(
              ERR_INVALID_REQUEST,
              'Backend health needs a console sign-in; an API key cannot read the linked database\'s tables, advisors and logs. ' +
                'Open the project in the Mushi Mushi console. If this connection lists run_fullstack_audit, that works with a key.',
            );
          }
          const [schema, advisors, logs] = await Promise.all([
            apiCall(`/v1/admin/projects/${pid}/backend/schema`, { headers: ctx.authHeaders }),
            apiCall(`/v1/admin/projects/${pid}/db-advisors`, { headers: ctx.authHeaders }),
            args.includeLogs !== false
              ? apiCall(`/v1/admin/projects/${pid}/backend/logs?service=api`, {
                  headers: ctx.authHeaders,
                })
              : null,
          ]);
          return { schema, advisors, logs };
        }

        if (spec.transform === 'account_overview') {
          // The shape stdio's get_account_overview returns (its outputSchema).
          const data = (await apiCall(spec.path, { headers: ctx.authHeaders })) as {
            projects?: unknown[];
            total?: number;
            toolCount?: number;
            resourceCount?: number;
            promptCount?: number;
          };
          const projects = Array.isArray(data?.projects) ? data.projects : [];
          return {
            projects,
            total: data?.total ?? projects.length,
            active_project_id: ctx.projectIdHint ?? null,
            ...(typeof data?.toolCount === 'number' ? { toolCount: data.toolCount } : {}),
            ...(typeof data?.resourceCount === 'number' ? { resourceCount: data.resourceCount } : {}),
            ...(typeof data?.promptCount === 'number' ? { promptCount: data.promptCount } : {}),
            multi_project_hint: multiProjectHintFor(projects.length),
          };
        }

        if (spec.transform === 'submit_fix_result') {
          // Create the fix_attempt, then complete it with the branch/PR/files —
          // what stdio's submit_fix_result does. The hosted tool used to POST
          // the arguments to the create route, which records only reportId, so
          // branch, PR URL and file stats were silently dropped.
          const reportId = args.reportId as string;
          // A no-PR verdict (ADR 0076): branch and file stats are not needed.
          const verdict = typeof args.verdict === 'string' && args.verdict ? args.verdict : null;
          if (!verdict) {
            requireString(args.branch, 'branch');
            for (const req of ['filesChanged', 'linesChanged']) {
              if (args[req] === undefined || args[req] === null) {
                throw new McpError(ERR_INVALID_PARAMS, `${req} is required for a fix (or set verdict when you opened no pull request)`);
              }
            }
          }
          const idempotencyKey =
            typeof args.idempotencyKey === 'string' && args.idempotencyKey
              ? args.idempotencyKey
              : await stableUuidFrom(
                  SUBMIT_FIX_IDEMPOTENCY_NAMESPACE,
                  reportId,
                  typeof args.branch === 'string' ? args.branch : '',
                  typeof args.prUrl === 'string' ? args.prUrl : '',
                  ...(verdict ? [verdict] : []),
                );
          const created = (await apiCall(spec.path, {
            method: 'POST',
            headers: { ...ctx.authHeaders, 'Idempotency-Key': idempotencyKey },
            body: JSON.stringify({ reportId, agent: 'mcp' }),
          })) as { fixId?: string };
          if (!created?.fixId) throw new Error('The fix route did not return a fixId');
          try {
            await apiCall(`${spec.path}/${encodeURIComponent(created.fixId)}`, {
              method: 'PATCH',
              headers: ctx.authHeaders,
              body: JSON.stringify(
                verdict
                  ? {
                      // No PR: the API writes the verdict line and acts on it.
                      status: 'failed',
                      verdict,
                      verdict_reason: args.summary,
                      summary: args.summary,
                      ...(typeof args.branch === 'string' && args.branch ? { branch: args.branch } : {}),
                      completed_at: new Date().toISOString(),
                    }
                  : {
                      status: 'completed',
                      branch: args.branch,
                      pr_url: args.prUrl,
                      files_changed: args.filesChanged,
                      lines_changed: args.linesChanged,
                      summary: args.summary,
                      completed_at: new Date().toISOString(),
                    },
              ),
            });
          } catch (err) {
            throw new Error(
              `Fix row ${created.fixId} was created for report ${reportId}, but marking it completed failed: ` +
                `${err instanceof Error ? err.message : String(err)} — the row exists in its initial state. ` +
                'Retry with identical arguments: the same derived Idempotency-Key is sent.',
            );
          }
          return { ok: true, fixId: created.fixId };
        }

        if (spec.transform === 'repo_digest_page') {
          // Pages of at most 40,000 characters (report-shapes.ts); a later
          // page reads the commit the first one pinned, from the digest cache.
          const rawCursor = typeof args.cursor === 'string' && args.cursor.trim() ? args.cursor : null;
          const cursor = rawCursor ? parseRepoDigestCursor(rawCursor) : null;
          if (rawCursor && !cursor) throw new McpError(ERR_INVALID_PARAMS, 'cursor must be a page.next_cursor value');
          const pageArgs = cursor ? { ...args, ref: cursor.sha } : args;
          const named = typeof args.projectId === 'string' && args.projectId ? args.projectId : undefined;
          const data = await apiCall(interpolatePath(spec.path, pageArgs, ctx), {
            headers: named ? { ...ctx.authHeaders, 'X-Mushi-Project-Id': named } : ctx.authHeaders,
          });
          return pageRepoDigest(data, cursor?.offset ?? 0, repoDigestPageChars(args.pageChars));
        }

        if (spec.transform === 'repo_diagram') {
          // stdio's get_repo_diagram: the stored diagram, and with overlay the
          // open reports and findings per part. No diagram yet means the
          // overlay route would 404 NO_DIAGRAM, so it is skipped.
          const diagramPath = interpolatePath(spec.path, args, ctx);
          const data = (await apiCall(diagramPath, { headers: ctx.authHeaders })) as {
            diagram?: unknown;
            publication?: unknown;
          };
          if (args.overlay !== true) return data;
          const overlay = data?.diagram
            ? await apiCall(`${diagramPath}/overlay`, { headers: ctx.authHeaders })
            : null;
          return { ...data, overlay };
        }

        if (spec.transform === 'codebase_chat') {
          if (!pid) throw new McpError(ERR_INVALID_PARAMS, 'projectId is required');
          // The chat route takes a message list and an optional file focus.
          const body: Record<string, unknown> = { messages: [{ role: 'user', content: args.question }] };
          if (typeof args.threadId === 'string' && args.threadId) body.threadId = args.threadId;
          if (typeof args.filePath === 'string' && args.filePath) {
            body.fileFocus = { file_path: args.filePath, symbol_name: args.symbolName ?? null };
          }
          return apiCall(interpolatePath(spec.path, args, ctx), {
            method: 'POST',
            headers: ctx.authHeaders,
            body: JSON.stringify(body),
          });
        }

        if (spec.transform === 'finish_upkeep_job') {
          // stdio's finish_upkeep_job: a commit is sent, a reason gives the job back (ADR 0161).
          const { holdId, commit, reason } = args;
          if (!commit === !reason) throw new McpError(ERR_INVALID_PARAMS, 'Pass commit for a change, or reason when there is none, and not both.');
          const path = interpolatePath(spec.path, args, ctx);
          return apiCall(commit ? path : path.replace(/send$/, 'give-back'), {
            method: 'POST',
            headers: ctx.authHeaders,
            body: JSON.stringify(
              commit
                ? { holdId, commit }
                : { holdId, reason, ...(args.nothingToDo === true ? { nothingToDo: true } : {}), ...(args.detail ? { detail: args.detail } : {}) },
            ),
          });
        }

        const path = interpolatePath(spec.path, args, ctx);
        // A route with no {projectId} in its path picks the project from
        // X-Mushi-Project-Id; without it an account-level key gets 400
        // PROJECT_REQUIRED even though the caller named one (2026-10-23:
        // get_spend_down_status, list_byok_keys).
        const named = typeof args.projectId === 'string' && args.projectId ? args.projectId : undefined;
        const init: RequestInit & { headers: Record<string, string> } = {
          headers: named ? { ...ctx.authHeaders, 'X-Mushi-Project-Id': named } : ctx.authHeaders,
        };
        if (spec.method !== 'GET') init.method = spec.method;
        const body = buildBody(spec, args, ctx);
        if (body) init.body = body;
        const data = await apiCall(path, init);
        if (spec.transform === 'skills_list') {
          // apiCall unwraps the envelope to the skill array — same shape as stdio.
          const skills = Array.isArray(data) ? data : [];
          return { skills, count: skills.length };
        }
        return spec.wrap ? { [spec.wrap]: data } : data;
      },
    };
  }

  return out;
}
