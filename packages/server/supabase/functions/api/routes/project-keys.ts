import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { logAudit } from '../../_shared/audit.ts';
import { requireAudit, logAuditRequired, AuditWriteError, AUDIT_UNAVAILABLE_MESSAGE } from '../../_shared/audit-required.ts';
import { emitProductEvent } from '../../_shared/product-events.ts';
import { withIdempotency } from '../../_shared/idempotency.ts';
import { dbError, callerCanAccessProject } from '../shared.ts';
import { parseRotateBody, pickRotationTarget, type RotatableKeyRow } from '../../_shared/api-key-rotation.ts';
import { mintProjectApiKey, prepareApiKey } from '../../_shared/api-key-mint.ts';
import { applyKeyScopeChange, parseKeyScopeChange, withDispatchScope } from '../../_shared/key-action-scopes.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerProjectKeysRoutes(app: Hono<{ Variables: Variables }>): void {
  // Scopes vocabulary is enforced at the DB level (CHECK constraint from
  // migration 20260421003000_api_key_scopes.sql). We echo it here so the API
  // rejects bad input with a 400 and a helpful message, rather than letting
  // Postgres surface a noisy `23514` error.
  // `voice:write` is the phone-resident scope for POST /v1/intake/voice
  // (migration 20260912001000). It unlocks that route only. `runner:write`
  // is the same for POST /v1/ingest/runner, the key that lives on a CI runner
  // host (migration 20261021111344, Plan 022). `worker:run` is a local
  // worker's key (`mushi work --daemon`, migration 20261027150000, ADR 0048).
  // `ops:write` is an app server's key for POST /v1/ops/events (the Ops hub,
  // migration 20261117120000). `videos:write` is the key Lazycow Studio sends
  // an app's videos with (migration 20261222100000). `fixes:merge` / `fixes:dispatch` let a
  // coding-agent key ASK to merge a fix / start a fix agent; a person approves
  // each one (ADR 0088, migration 20261202200000).
  const ALLOWED_KEY_SCOPES = ['report:write', 'mcp:read', 'mcp:write', 'voice:write', 'runner:write', 'worker:run', 'ops:write', 'videos:write', 'fixes:merge', 'fixes:dispatch'] as const;
  type AllowedScope = (typeof ALLOWED_KEY_SCOPES)[number];

  function normaliseScopes(input: unknown): AllowedScope[] | { error: string } {
    if (input === undefined || input === null) return ['report:write'];
    if (!Array.isArray(input) || input.length === 0) {
      return { error: 'scopes must be a non-empty array' };
    }
    const unique = Array.from(new Set(input.map(String)));
    const invalid = unique.filter((s) => !(ALLOWED_KEY_SCOPES as readonly string[]).includes(s));
    if (invalid.length > 0) {
      return {
        error: `Unknown scope(s): ${invalid.join(', ')}. Allowed: ${ALLOWED_KEY_SCOPES.join(', ')}`,
      };
    }
    return unique as AllowedScope[];
  }

  // ============================================================
  // POST /v1/admin/auth/register
  //
  // OAuth 2.0 RFC 7591 Dynamic Client Registration.
  //
  // Allows orchestrators (LangGraph, OpenAI Agents, CrewAI, etc.) to
  // self-onboard by presenting an "initial access token" (any existing
  // project API key with `mcp:write` scope) and receiving a new
  // `client_id` / `client_secret` pair scoped for the operation the
  // orchestrator needs. The returned `client_secret` is the raw Mushi
  // API key; store it securely.
  //
  // Request body (RFC 7591 §3.1 metadata):
  //   {
  //     client_name: "my-langraph-agent",   // human-readable
  //     grant_types: ["client_credentials"], // must be client_credentials
  //     scope: "mcp:read mcp:write",         // space-separated Mushi scopes
  //     contacts: ["ops@example.com"]        // optional
  //   }
  //
  // Response (RFC 7591 §3.2):
  //   {
  //     client_id:                   "<uuid>",
  //     client_secret:               "mushi_...",
  //     client_secret_expires_at:    0,          // 0 = never expires
  //     client_id_issued_at:         <unix-secs>,
  //     client_name:                 "...",
  //     grant_types:                 ["client_credentials"],
  //     token_endpoint_auth_method:  "client_secret_post",
  //     scope:                       "mcp:read mcp:write"
  //   }
  // ============================================================
  app.post('/v1/admin/auth/register', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string;
    const apiKeyProjectId = c.get('projectId') as string | undefined;
    const db = getServiceClient();

    // Resolve the project: orchestrators using an API key get the key's
    // project; JWT users must pass projectId in the body.
    let resolvedProjectId: string | undefined = apiKeyProjectId
    const body = (await c.req.json().catch(() => ({}))) as {
      client_name?: unknown;
      grant_types?: unknown;
      scope?: unknown;
      contacts?: unknown;
      projectId?: unknown;
    };

    if (!resolvedProjectId) {
      if (typeof body.projectId !== 'string') {
        return c.json({
          error: 'invalid_client_metadata',
          error_description: 'projectId is required for JWT-authenticated registrations.',
        }, 400);
      }
      const access = await callerCanAccessProject(c, db, userId, body.projectId as string);
      if (!access.allowed || (access.role !== 'owner' && access.role !== 'admin')) {
        return c.json({ error: 'access_denied', error_description: 'Owner or admin required.' }, 403);
      }
      resolvedProjectId = body.projectId as string;
    }

    // Validate grant_types
    const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ['client_credentials'];
    if (!grantTypes.every((g) => g === 'client_credentials')) {
      return c.json({
        error: 'invalid_client_metadata',
        error_description: 'Only grant_types=["client_credentials"] is supported.',
      }, 400);
    }

    // Parse requested scopes (space-separated, RFC 7591 §2)
    const scopeStr = typeof body.scope === 'string' ? body.scope : 'mcp:read';
    const requestedScopes = scopeStr.split(/\s+/).filter(Boolean);
    const scopes = normaliseScopes(requestedScopes);
    if ('error' in scopes) {
      return c.json({
        error: 'invalid_client_metadata',
        error_description: scopes.error,
      }, 400);
    }

    // client_name validation
    const clientName =
      typeof body.client_name === 'string' && body.client_name.trim().length > 0
        ? body.client_name.trim().slice(0, 64)
        : 'orchestrator';

    // Mint a new API key (same pattern as /v1/admin/projects/:id/keys).
    const rawKey = `mushi_${crypto.randomUUID().replace(/-/g, '')}`;
    const prefix = rawKey.slice(0, 12);
    const encoder = new TextEncoder();
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(rawKey));
    const keyHash = Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const clientId = crypto.randomUUID();

    // Audit first (ADR 0090): this is the only path where an existing API key
    // can mint another one, so owners must see every minted client. No row,
    // no key.
    try {
      await logAuditRequired(db, {
        projectId: resolvedProjectId,
        actorId: userId ?? '00000000-0000-0000-0000-000000000000',
        action: 'api_key.created',
        resourceType: 'project_api_key',
        resourceId: clientId,
        metadata: { source: 'oauth_dcr', client_name: clientName, scopes, key_prefix: prefix },
        actorType: apiKeyProjectId ? 'api_key' : 'user',
        ip: c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null,
        userAgent: c.req.header('user-agent') ?? null,
      });
    } catch (err) {
      if (!(err instanceof AuditWriteError)) throw err;
      return c.json({ error: 'temporarily_unavailable', error_description: AUDIT_UNAVAILABLE_MESSAGE }, 503);
    }

    const { error: insertErr } = await db.from('project_api_keys').insert({
      id: clientId,
      project_id: resolvedProjectId,
      key_hash: keyHash,
      key_prefix: prefix,
      label: `dcr:${clientName}`,
      scopes,
      is_active: true,
      created_by: await plaintextHolder(c, db, userId),
    });
    if (insertErr) {
      dbError(c, insertErr); // logs it; this endpoint answers in the OAuth shape
      return c.json({ error: 'server_error', error_description: 'The client was not registered. Try again in a moment.' }, 500);
    }

    const issuedAt = Math.floor(Date.now() / 1000);
    // RFC 7591 §3.2 response
    return c.json({
      client_id: clientId,
      client_secret: rawKey,
      client_secret_expires_at: 0,
      client_id_issued_at: issuedAt,
      client_name: clientName,
      grant_types: ['client_credentials'],
      token_endpoint_auth_method: 'client_secret_post',
      scope: scopes.join(' '),
      // Non-standard: Mushi-specific fields for convenience.
      mushi_project_id: resolvedProjectId,
      mushi_key_prefix: prefix,
    }, 201);
  });

  app.post('/v1/admin/projects/:id/keys', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const body = (await c.req.json().catch(() => ({}))) as { scopes?: unknown; label?: string };
    const scopes = normaliseScopes(body.scopes);
    if ('error' in scopes) {
      return c.json({ ok: false, error: { code: 'INVALID_SCOPES', message: scopes.error } }, 400);
    }

    // Minting API keys is owner/admin-only (Teams v1: org owner/admin or
    // legacy direct project owner; viewers and members can't issue tokens).
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    if (access.role !== 'owner' && access.role !== 'admin') {
      // Say who approved, what they are, where, and who can fix it: "Owner or
      // admin access required" alone left the owner guessing (2026-10-24).
      const details = await keyMintRefusalDetails(db, projectId, c.get('userEmail') as string | undefined, access.role ?? null);
      return c.json(
        {
          ok: false,
          error: {
            code: 'FORBIDDEN',
            message: keyMintRefusalMessage(details),
            details,
          },
        },
        403,
      );
    }

    const label =
      typeof body.label === 'string' && body.label.trim().length > 0
        ? body.label.trim().slice(0, 64)
        : scopes.includes('mcp:write')
          ? 'mcp-readwrite'
          : scopes.includes('mcp:read')
            ? 'mcp-readonly'
            : 'default';

    // mcp:write keys also carry fixes:dispatch, spelled out (ADR 0088).
    const keyScopes = withDispatchScope(scopes);
    // Audit first (ADR 0090): no key exists without its record.
    const prepared = prepareApiKey();
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'api_key.created',
      resourceType: 'project_api_key',
      resourceId: prepared.id,
      metadata: { source: 'console', key_prefix: prepared.prefix, scopes: [...keyScopes], label },
      email: (c.get('userEmail') as string | undefined) ?? null,
    });
    if (refused) return refused;

    const mint = await mintProjectApiKey(db, { projectId, label, scopes: keyScopes, prepared, createdBy: userId });
    if (!mint.ok) return dbError(c, mint.error);
    const { key: rawKey, prefix } = mint.minted;
    const inserted = { id: mint.minted.id };
    // Company funnel (mushi-self): fire-and-forget. The prefix is the 12-char
    // head of a fresh UUID-derived key, unique enough for an idempotency key.
    void emitProductEvent(db, {
      userId,
      eventName: 'key_minted',
      surface: 'server',
      properties: { project_id: projectId, label, scopes: keyScopes.join(',') },
      dedupKey: `key_minted:${prefix}`,
    });
    // `id` lets the console rotate or revoke exactly this key later.
    return c.json({ ok: true, data: { id: inserted?.id ?? null, key: rawKey, prefix, scopes: keyScopes, label } }, 201);
  });

  // Rotation endpoint advertised by the auth manifest.: previously a
  // 404 because no Hono route existed despite being listed under
  // `mushi-api-key.rotation_endpoint`. Atomic-ish rotate-then-issue:
  //
  //   1. Mark every active key on the project as revoked (soft-delete, audit
  //      log keeps the prefix for forensics).
  //   2. Mint a fresh key with the same crypto pattern as POST /keys.
  //   3. Return only the new key once — same one-shot semantics as initial
  //      generation so callers know to copy immediately.
  //
  // "Atomic-ish" because Supabase Edge Functions don't expose transactions; in
  // the worst case (network blip between the revoke and the insert) the project
  // is keyless until the second call retries. That is strictly safer than the
  // inverse — leaking a window where both the old and new keys are valid would
  // silently extend the rotated key's effective lifetime.
  app.post('/v1/admin/projects/:id/keys/rotate', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    // Set explicitly (rather than relying on withIdempotency's body-based
    // extraction) because this route takes projectId from the URL path,
    // not the request body — the cache-store step needs a project_id to
    // persist the response, or a dropped-connection retry would mint a
    // second key and immediately revoke the first (which the client never
    // saw), locking it out.
    c.set('projectId', projectId);
    return withIdempotency(c, async () => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    // Rotating an API key is owner/admin-only.
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    if (access.role !== 'owner' && access.role !== 'admin') {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Owner or admin access required' } },
        403,
      );
    }
    const { data: project } = await db
      .from('projects')
      .select('id, name')
      .eq('id', projectId)
      .single();
    if (!project) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }

    // `{ key_id }` or `{ key_prefix }` rotates that one key and keeps its
    // label and scopes. No key named = the legacy rotate-everything path.
    // An empty body is the legacy rotate-everything call; a body that is not
    // JSON is refused, never read as "no key named".
    const target = parseRotateBody(await c.req.text().catch(() => ''));
    if (target && 'error' in target) {
      return c.json({ ok: false, error: { code: 'INVALID_KEY', message: target.error } }, 400);
    }

    const { data: existingRows, error: fetchError } = await db
      .from('project_api_keys')
      .select('id, key_prefix, label, scopes')
      .eq('project_id', projectId)
      .eq('is_active', true);
    if (fetchError) return dbError(c, fetchError);

    let existing = (existingRows ?? []) as RotatableKeyRow[];
    let successor: { label: string; scopes: string[] | null; rotatedFrom: string | null } = {
      label: 'rotated',
      scopes: null,
      rotatedFrom: null,
    };
    if (target) {
      const pick = pickRotationTarget(existing, target);
      if (!pick.ok) {
        return c.json({ ok: false, error: { code: pick.code, message: pick.message } }, pick.status);
      }
      existing = [pick.row];
      successor = {
        label: pick.row.label ?? 'rotated',
        scopes: pick.row.scopes && pick.row.scopes.length > 0 ? pick.row.scopes : null,
        rotatedFrom: pick.row.id,
      };
    }

    const rawKey = `mushi_${crypto.randomUUID().replace(/-/g, '')}`;
    const prefix = rawKey.slice(0, 12);
    const newKeyId = crypto.randomUUID();

    const encoder = new TextEncoder();
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(rawKey));
    const keyHash = Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    // Audit first (ADR 0090): the rotation (new key + revoked keys) is
    // recorded before either happens.
    const userEmail = c.get('userEmail') as string | undefined;
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'api_key.created',
      resourceType: 'api_key',
      resourceId: newKeyId,
      metadata: {
        rotated: true,
        single_key: Boolean(target),
        key_prefix: prefix,
        revokes_prefixes: existing.map((row) => row.key_prefix),
      },
      email: userEmail ?? null,
    });
    if (refused) return refused;

    const { data: newRow, error: insertError } = await db
      .from('project_api_keys')
      .insert({
        id: newKeyId,
        project_id: projectId,
        key_hash: keyHash,
        key_prefix: prefix,
        label: successor.label,
        // Omitted = the column default ('report:write'), as before.
        ...(successor.scopes ? { scopes: successor.scopes } : {}),
        is_active: true,
        // Whoever rotates holds the new plaintext, so the new key is theirs (MB-106).
        created_by: userId,
      })
      .select('id, scopes')
      .single();
    if (insertError) return dbError(c, insertError);

    // Revoke only after the replacement exists, so a failure part way never
    // leaves the project with no working key. The legacy path revokes every
    // other active key; the new one is excluded by id.
    const revokedAt = new Date().toISOString();
    let revokeFailed = false;
    if (existing.length > 0) {
      let revoke = db
        .from('project_api_keys')
        .update({ is_active: false, revoked_at: revokedAt })
        .eq('project_id', projectId)
        .eq('is_active', true)
        .neq('id', newRow.id);
      if (target) revoke = revoke.eq('id', existing[0]!.id);
      const { error: revokeError } = await revoke;
      if (revokeError) {
        revokeFailed = true;
        log.error('rotate: old key not revoked', { projectId, err: revokeError.message });
      }
    }
    // Lineage breadcrumb, best effort (as in cli-auth's rotate): a database
    // without the column must not fail a rotation that already happened.
    if (successor.rotatedFrom && newRow?.id) {
      const { error: lineageError } = await db
        .from('project_api_keys')
        .update({ rotated_from: successor.rotatedFrom })
        .eq('id', newRow.id);
      if (lineageError) log.warn('rotated_from not recorded', { projectId, err: lineageError.message });
    }
    const newScopes = ((newRow as { scopes?: string[] | null } | null)?.scopes ?? successor.scopes ?? [
      'report:write',
    ]) as string[];

    // Company funnel (mushi-self): fire-and-forget.
    void emitProductEvent(db, {
      userId,
      eventName: 'key_minted',
      surface: 'server',
      properties: { project_id: projectId, label: successor.label, scopes: newScopes.join(',') },
      dedupKey: `key_minted:${newRow?.id ?? prefix}`,
    });

    if (revokeFailed) {
      // The rotation was recorded before it ran; record that the old key
      // stayed live.
      await logAudit(db, projectId, userId, 'api_key.created', 'api_key', newRow?.id, {
        rotated: true,
        outcome: 'old_key_not_revoked',
        revoke_failed: true,
      }, { email: userEmail });
    }

    return c.json(
      {
        ok: true,
        data: {
          // `id` lets the console rotate or revoke this key later.
          id: newRow?.id ?? null,
          key: rawKey,
          prefix,
          label: successor.label,
          scopes: newScopes,
          old_key_still_active: revokeFailed,
          revoked: revokeFailed ? 0 : existing.length,
          revoked_prefixes: revokeFailed ? [] : existing.map((row) => row.key_prefix),
          rotated_at: revokedAt,
          // The new key works; the old one is still live. The console says so.
          ...(revokeFailed
            ? { warning: 'The new key works, but Mushi Mushi could not revoke the old one. Revoke it from Manage apps.' }
            : {}),
        },
      },
      201,
    );
    }); // withIdempotency
  });

  // PATCH /v1/admin/projects/:id/keys/:keyId/scopes { add?, remove? }
  //
  // The console's "Can ask to merge" / "Can ask to start fixes" switches on a
  // coding-agent key (ADR 0088). Only fixes:merge and fixes:dispatch can be
  // switched here; neither is part of mcp:write, and a key holding one can
  // only ASK (a person approves each request). Owner/admin only, audited.
  app.patch('/v1/admin/projects/:id/keys/:keyId/scopes', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const keyId = c.req.param('keyId')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    if (access.role !== 'owner' && access.role !== 'admin') {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Only a project owner or admin can change what a key may ask for.' } },
        403,
      );
    }
    if (!UUID_RE.test(keyId)) {
      return c.json({ ok: false, error: { code: 'KEY_NOT_FOUND', message: 'That key does not exist.' } }, 404);
    }
    const body = (await c.req.json().catch(() => ({}))) as { add?: unknown; remove?: unknown };
    const change = parseKeyScopeChange(body);
    if ('error' in change) {
      return c.json({ ok: false, error: { code: 'INVALID_SCOPES', message: change.error } }, 400);
    }

    const { data: row, error: readErr } = await db
      .from('project_api_keys')
      .select('id, scopes, key_prefix')
      .eq('id', keyId)
      .eq('project_id', projectId)
      .eq('is_active', true)
      .maybeSingle();
    if (readErr) return dbError(c, readErr);
    if (!row) {
      return c.json(
        { ok: false, error: { code: 'KEY_NOT_FOUND', message: 'That key is revoked or belongs to another project. Refresh the key list.' } },
        404,
      );
    }
    const before = ((row as { scopes?: string[] | null }).scopes ?? []).map(String);
    const next = applyKeyScopeChange(before, change);
    if ('error' in next) {
      return c.json({ ok: false, error: { code: 'INVALID_SCOPES', message: next.error } }, 400);
    }
    if (next.scopes.join(',') === before.join(',')) {
      return c.json({ ok: true, data: { id: keyId, scopes: before } });
    }
    // Audit first (ADR 0090): a key's scopes change only once the record is written.
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'api_key.scopes_changed',
      resourceType: 'api_key',
      resourceId: keyId,
      metadata: {
        key_prefix: (row as { key_prefix?: string | null }).key_prefix ?? null,
        added: change.add,
        removed: change.remove,
        scopes_before: before,
        scopes: next.scopes,
      },
    });
    if (refused) return refused;
    const { data: saved, error: saveErr } = await db
      .from('project_api_keys')
      .update({ scopes: next.scopes })
      .eq('id', keyId)
      .eq('project_id', projectId)
      .eq('is_active', true)
      .select('id, scopes');
    if (saveErr) return dbError(c, saveErr);
    if (!saved || saved.length === 0) {
      return c.json(
        { ok: false, error: { code: 'KEY_NOT_FOUND', message: 'That key was revoked meanwhile. Refresh the key list.' } },
        404,
      );
    }
    return c.json({ ok: true, data: { id: keyId, scopes: next.scopes } });
  });

  app.delete('/v1/admin/projects/:id/keys/:keyId', jwtAuth, async (c) => {
    const projectId = c.req.param('id')!;
    const keyId = c.req.param('keyId')!;
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    // Revoking an API key is owner/admin-only.
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    if (access.role !== 'owner' && access.role !== 'admin') {
      return c.json(
        { ok: false, error: { code: 'FORBIDDEN', message: 'Owner or admin access required' } },
        403,
      );
    }

    if (!UUID_RE.test(keyId)) {
      return c.json({ ok: false, error: { code: 'KEY_NOT_FOUND', message: 'That key does not exist.' } }, 404);
    }
    // Audit first (ADR 0090). Look the key up so the row names its prefix
    // and a wrong id gets its 404 without an audit row.
    const { data: keyRow, error: keyErr } = await db
      .from('project_api_keys')
      .select('id, key_prefix, label')
      .eq('id', keyId)
      .eq('project_id', projectId)
      .eq('is_active', true)
      .maybeSingle();
    if (keyErr) return dbError(c, keyErr);
    if (keyRow) {
      // The Revoke dialog's optional reason, kept in the audit row only.
      const said = ((await c.req.json().catch(() => null)) as { reason?: unknown } | null)?.reason;
      // deno-lint-ignore no-control-regex
      const reason = typeof said === 'string' ? said.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, 500) : '';
      const refused = await requireAudit(c, db, {
        projectId,
        actorId: userId,
        action: 'api_key.revoked',
        resourceType: 'project_api_key',
        resourceId: keyId,
        metadata: { key_prefix: keyRow.key_prefix ?? null, label: keyRow.label ?? null, ...(reason ? { reason } : {}) },
        email: (c.get('userEmail') as string | undefined) ?? null,
      });
      if (refused) return refused;
    }

    const { data: revoked, error: revokeError } = await db
      .from('project_api_keys')
      .update({
        is_active: false,
        revoked_at: new Date().toISOString(),
      })
      .eq('id', keyId)
      .eq('project_id', projectId)
      .eq('is_active', true)
      .select('id');
    if (revokeError) return dbError(c, revokeError);
    // QA #260: a wrong id or an already-revoked key used to return ok:true
    // without revoking anything.
    if (!revoked || revoked.length === 0) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'KEY_NOT_FOUND',
            message: 'That key is already revoked or belongs to another project. Refresh the key list.',
          },
        },
        404,
      );
    }

    return c.json({ ok: true, data: { revoked: 1 } });
  });

}

export interface KeyMintRefusal {
  signedInAs: string | null
  role: string | null
  organization: string | null
  /** Owners and admins who can promote the caller (at most 3). */
  canPromote: string[]
  teamUrl: string
}

/**
 * Who holds a new key's plaintext (MB-106): the signed-in person, or, when an API key asks, that
 * key's own maker (null when it was never recorded, which lists the new key as maker unknown).
 */
async function plaintextHolder(
  c: { get: (k: string) => unknown },
  db: ReturnType<typeof getServiceClient>,
  userId: string | undefined,
): Promise<string | null> {
  if (c.get('authMethod') !== 'apiKey') return userId ?? null;
  const callerKeyId = c.get('apiKeyId') as string | undefined;
  if (!callerKeyId) return null;
  const { data } = await db.from('project_api_keys').select('created_by').eq('id', callerKeyId).maybeSingle();
  return ((data as { created_by?: string | null } | null)?.created_by) ?? null;
}

async function keyMintRefusalDetails(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  email: string | undefined,
  role: string | null,
): Promise<KeyMintRefusal> {
  const consoleBase = (Deno.env.get('MUSHI_CONSOLE_URL') ?? 'https://mushi.kensaur.us').replace(/\/$/, '');
  const out: KeyMintRefusal = { signedInAs: email ?? null, role, organization: null, canPromote: [], teamUrl: `${consoleBase}/team` };
  try {
    const { data: project } = await db.from('projects').select('organization_id, organizations!projects_organization_id_fkey(name)').eq('id', projectId).maybeSingle();
    const p = project as { organization_id?: string | null; organizations?: { name?: string | null } | null } | null;
    out.organization = p?.organizations?.name ?? null;
    if (p?.organization_id) {
      const { data: members } = await db
        .from('organization_members')
        .select('user_id, role')
        .eq('organization_id', p.organization_id)
        .in('role', ['owner', 'admin'])
        .limit(3);
      for (const m of (members ?? []) as Array<{ user_id: string }>) {
        const { data } = await db.auth.admin.getUserById(m.user_id);
        if (data?.user?.email) out.canPromote.push(data.user.email);
      }
    }
  } catch {
    // The refusal stands; only the extra detail is missing.
  }
  return out;
}

/** One plain message a person can act on without reading code. */
export function keyMintRefusalMessage(d: KeyMintRefusal): string {
  const who = d.signedInAs ? `You approved as ${d.signedInAs}` : 'The account that approved';
  const what = d.role ? `, a ${d.role}` : '';
  const where = d.organization ? ` of ${d.organization}` : '';
  const ask = d.canPromote.length ? ` Owners and admins here: ${d.canPromote.join(', ')}.` : '';
  return `${who}${what}${where}. Creating a CLI or MCP key needs an owner or admin.${ask} Ask one of them to make you an admin on Team (${d.teamUrl}), or approve with an owner or admin account, then run the same command again.`;
}

