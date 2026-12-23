/**
 * FILE: packages/server/supabase/functions/api/routes/byok-key-guards.ts
 * PURPOSE: Who may see and change an app's AI keys: the rows an app uses (its own, its
 *          organization's, ADR 0023, and its owners' universal keys, ADR 0031), and the guards
 *          every key write runs. Moved out of settings-research.ts (2026-12-14) so the functions
 *          that only need these guards (byok-usage-meter.ts and cursor-turns.ts in api-more) no
 *          longer ship every settings, Slack and AI-key route with them.
 */

import type { Context } from 'npm:hono@4';
import { denyViewerWrite } from '../viewer-gate.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { dbError } from '../shared.ts';
import {
  canManageSharedKeys,
  keyOwnerFilter,
  keyOwnerForProject,
  ownerUserColumnReady,
  withOwnerUserColumn,
  universalKeyApplies,
  type KeyOwner,
} from '../../_shared/byok-scope.ts';

/**
 * The rows this project uses: its own keys, its organization's (ADR 0023)
 * and the universal keys of its organization's owners (ADR 0031).
 */
export function appKeyOwner(
  db: ReturnType<typeof getServiceClient>,
  project: { id: string; organization_id?: string | null },
): Promise<KeyOwner> {
  return keyOwnerForProject(db, project);
}

/**
 * The rows a caller may see and manage from this project: the app's rows,
 * plus the console user's own universal keys, so they can manage a universal
 * key from any app even where it does not serve that app. API keys (CLI, MCP)
 * see only the app's rows.
 */
export async function manageKeyOwner(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  project: { id: string; organization_id?: string | null },
): Promise<KeyOwner> {
  const owner = await keyOwnerForProject(db, project);
  const userId = c.get('authMethod') === 'jwt' ? (c.get('userId') as string | undefined) : undefined;
  // Before migration 20261021051628 the filter must not name owner_user_id.
  if (userId && (await ownerUserColumnReady(db)) && !(owner.universalUserIds ?? []).includes(userId)) {
    owner.universalUserIds = [...(owner.universalUserIds ?? []), userId];
  }
  return owner;
}

/**
 * May the console user add a universal key from this app, so that it serves
 * this app? Only an owner of its organization (ADR 0031): a universal key
 * serves the organizations its owner owns. API keys never may.
 */
export async function canAddUniversalKey(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  organizationId: string | null | undefined,
): Promise<boolean> {
  if (!organizationId || c.get('authMethod') !== 'jwt') return false;
  const userId = c.get('userId') as string | undefined;
  if (!userId) return false;
  const { data, error } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) return false;
  return universalKeyApplies((data?.role as string | undefined) ?? null);
}

export function universalOwnerOnly(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_OWNER_ONLY',
        message: 'This key belongs to another owner and serves all of their apps. Only they can change it, in the console.',
      },
    },
    403,
  );
}

export function universalConsoleOnly(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_CONSOLE_ONLY',
        message: 'A key for all your apps is added in the console (Settings → AI keys). The CLI and MCP add keys to one app.',
      },
    },
    403,
  );
}

export function universalNotYours(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_NOT_YOURS',
        message:
          'Someone else added this key, so it cannot become a key for all your apps. Add your own key and choose "All my apps".',
      },
    },
    409,
  );
}

export function universalUnavailable(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEYS_UNAVAILABLE',
        message: 'Keys for all your apps are not available yet. Add the key to this organization or this app for now.',
      },
    },
    503,
  );
}

export function universalNeedsOwner(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_NEEDS_OWNER',
        message:
          "A key for all your apps serves the organizations you own. You don't own this app's organization, so add the key to this app or this organization instead.",
      },
    },
    403,
  );
}

/**
 * May this caller add, move or change the organization's shared keys?
 * Read fresh from organization_members: `project.organization_role` is
 * 'owner' for a project-bound API key and for a project's creator via the
 * legacy owner_id fallback, neither of which is an org admin (review
 * 2026-10-10). API keys (CLI, MCP) never manage shared keys: sharing is a
 * console action (ADR 0023).
 */
export async function canManageOrgKeys(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  organizationId: string | null | undefined,
): Promise<boolean> {
  if (!organizationId || c.get('authMethod') !== 'jwt') return false;
  const userId = c.get('userId') as string | undefined;
  if (!userId) return false;
  const { data, error } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) return false;
  return canManageSharedKeys((data?.role as string | undefined) ?? null);
}

/**
 * A Supabase access token reaches one Supabase account, and each app tests
 * it against its own Supabase project: shared, one app's failed test would
 * quarantine it for every app (review 2026-10-10). Add it to each app.
 */
export function isShareableProvider(provider: unknown): boolean {
  return provider !== 'supabase';
}

export function notShareable(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'NOT_SHAREABLE',
        message: 'A Supabase access token belongs to one Supabase account, so it cannot be shared. Add it to each app that uses it.',
      },
    },
    400,
  );
}

/**
 * Every per-key change (expiry, status, test, delete): viewers are read-only;
 * a shared key is used by every app in the organization, so only an owner or
 * admin may change, re-test or delete it. Answers 404 when the project cannot
 * see the key at all.
 */
export async function sharedKeyWriteGuard(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  project: { id: string; organization_id?: string | null; organization_role?: string | null },
  keyId: string,
  owner: KeyOwner,
): Promise<Response | null> {
  const viewerDenied = denyViewerWrite(c, project.organization_role, 'change AI keys');
  if (viewerDenied) return viewerDenied;
  const { data, error } = await db
    .from('byok_keys')
    .select(withOwnerUserColumn('organization_id', await ownerUserColumnReady(db)))
    .eq('id', keyId)
    .or(keyOwnerFilter(owner))
    .maybeSingle();
  if (error) return dbError(c, error);
  if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
  // A universal key serves every app of its owner (ADR 0031): only that
  // owner changes it, in the console. Co-owners see it read-only.
  const keyOwnerId = (data as { owner_user_id?: string | null }).owner_user_id;
  if (keyOwnerId) {
    const isOwner = c.get('authMethod') === 'jwt' && c.get('userId') === keyOwnerId;
    return isOwner ? null : universalOwnerOnly(c);
  }
  const keyOrgId = (data as { organization_id?: string | null }).organization_id;
  if (keyOrgId && !(await canManageOrgKeys(c, db, keyOrgId))) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'SHARED_KEY_ADMIN_ONLY',
          message: 'This key is shared by every app in the organization. Only an owner or admin can change it.',
        },
      },
      403,
    );
  }
  return null;
}
