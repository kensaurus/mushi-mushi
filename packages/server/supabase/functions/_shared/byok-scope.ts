/**
 * FILE: byok-scope.ts
 * PURPOSE: Which byok_keys rows a project may use. One filter for every
 *          reader, so the resolver, the key list and the per-key routes agree.
 *
 *          A row has exactly one owner (migration 20261021051628):
 *            - project_id       the app's own key;
 *            - organization_id  shared by every app in the organization (ADR 0023);
 *            - owner_user_id    universal: every app in every organization
 *                               where that user is an **owner** (ADR 0031).
 *
 *          Order for one app: its own keys, (its legacy credential, in
 *          byok.ts), its organization's shared keys, the universal keys of its
 *          organization's owners, the platform key. With several owners, all
 *          their universal keys form one group ordered by priority.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { readProjectOrganizationId } from './project-org.ts';
import { createTtlCache } from './ttl-cache.ts';

export type KeyScope = 'project' | 'organization' | 'universal';

export interface KeyOwner {
  projectId: string;
  organizationId: string | null;
  /**
   * Users whose universal keys this project may use: the users with role
   * `owner` in its organization. Empty or absent: no universal keys.
   */
  universalUserIds?: string[];
}

/** An id that cannot carry PostgREST filter syntax (`,` `.` `(` `)`). */
const PLAIN_ID_RE = /^[A-Za-z0-9-]+$/;

function plainIds(ids: readonly string[] | undefined, what: string): string[] {
  const out = [...new Set(ids ?? [])];
  for (const id of out) if (!PLAIN_ID_RE.test(id)) throw new Error(`keyOwnerFilter: invalid ${what}`);
  return out;
}

/**
 * PostgREST `.or()` filter for the rows a project may use. Ids come from the
 * database, but they are spliced into a filter string, so anything that
 * could change the filter is refused.
 */
export function keyOwnerFilter(owner: KeyOwner): string {
  if (!PLAIN_ID_RE.test(owner.projectId)) throw new Error('keyOwnerFilter: invalid projectId');
  const parts = [`project_id.eq.${owner.projectId}`];
  if (owner.organizationId) {
    if (!PLAIN_ID_RE.test(owner.organizationId)) throw new Error('keyOwnerFilter: invalid organizationId');
    parts.push(`organization_id.eq.${owner.organizationId}`);
  }
  const users = plainIds(owner.universalUserIds, 'universal user id');
  if (users.length === 1) parts.push(`owner_user_id.eq.${users[0]}`);
  else if (users.length > 1) parts.push(`owner_user_id.in.(${users.join(',')})`);
  return parts.join(',');
}

/**
 * The scope a row has for this project, or null when the project may not use
 * it at all. The resolver runs every row through this after the filtered
 * query, so a universal key whose owner is not an owner of this project's
 * organization never serves it, whatever the query returned.
 */
export function keyScopeFor(
  row: { project_id?: string | null; organization_id?: string | null; owner_user_id?: string | null },
  owner: KeyOwner,
): KeyScope | null {
  if (row.project_id) return row.project_id === owner.projectId ? 'project' : null;
  if (row.organization_id) {
    return owner.organizationId && row.organization_id === owner.organizationId ? 'organization' : null;
  }
  if (row.owner_user_id) return owner.universalUserIds?.includes(row.owner_user_id) ? 'universal' : null;
  return null;
}

/** The scope a row was saved with, for labels; no access decision. */
export function rowScope(row: { project_id?: string | null; organization_id?: string | null }): KeyScope {
  if (row.project_id) return 'project';
  if (row.organization_id) return 'organization';
  return 'universal';
}

/** A shared key affects every app in the organization: owners and admins only. */
export function canManageSharedKeys(organizationRole: string | null | undefined): boolean {
  return organizationRole === 'owner' || organizationRole === 'admin';
}

/**
 * Whose universal keys an organization's apps use: its owners only. An
 * admin's universal key does not reach an organization they only administer,
 * so nobody can bill an organization they do not own (ADR 0031).
 */
export function universalKeyApplies(keyOwnerRoleInOrg: string | null | undefined): boolean {
  return keyOwnerRoleInOrg === 'owner';
}

/**
 * The users with role `owner` in an organization. Empty on a failed read
 * (no universal keys). `strict` throws instead, so a caller can tell a
 * failed read from an organization that has no owners.
 */
export async function organizationOwnerIds(
  db: SupabaseClient,
  organizationId: string | null,
  opts: { strict?: boolean } = {},
): Promise<string[]> {
  if (!organizationId) return [];
  try {
    const { data, error } = await db
      .from('organization_members')
      .select('user_id')
      .eq('organization_id', organizationId)
      .eq('role', 'owner');
    if (error) {
      if (opts.strict) throw new Error(error.message || 'organization owners read failed');
      return [];
    }
    if (!Array.isArray(data)) return [];
    return (data as Array<{ user_id: string | null }>).map((r) => r.user_id).filter((id): id is string => !!id);
  } catch (err) {
    if (opts.strict) throw err;
    return [];
  }
}

/**
 * Distinct, sorted ids, so two readers asking for the same set build the same
 * PostgREST URL and `fanoutCoalescingFetch` can share the read.
 */
function sortedIds(ids: Iterable<string | null | undefined>): string[] {
  return [...new Set([...ids].filter((v): v is string => !!v))].sort();
}

/** Owners of each organization, in one read. */
export async function organizationOwnersByOrg(db: SupabaseClient, organizationIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const ids = sortedIds(organizationIds);
  if (ids.length === 0) return out;
  const { data, error } = await db
    .from('organization_members')
    .select('organization_id, user_id')
    .in('organization_id', ids)
    .eq('role', 'owner');
  if (error || !Array.isArray(data)) return out;
  for (const r of data as Array<{ organization_id: string; user_id: string }>) {
    const list = out.get(r.organization_id) ?? [];
    list.push(r.user_id);
    out.set(r.organization_id, list);
  }
  return out;
}

/** A byok_keys row as the batch key-status readers see it: whose key it is, which provider, and whether it works. */
export interface KeyStatusRow {
  project_id: string | null;
  organization_id: string | null;
  /** Set on the universal rows only (the column is read only there). */
  owner_user_id?: string | null;
  provider_slug: string;
  status: string | null;
  test_status: string | null;
}

/** Every provider's key-status rows for a set of projects and their organizations. */
export interface KeyStatusRows {
  /** Each project's own keys. */
  byProject: Map<string, KeyStatusRow[]>;
  /** Each organization's shared keys, which count for every app in it (ADR 0023). */
  byOrg: Map<string, KeyStatusRow[]>;
  /** The universal keys of each organization's owners (ADR 0031). */
  universalByOrg: Map<string, KeyStatusRow[]>;
}

const KEY_STATUS_COLUMNS = 'project_id, organization_id, provider_slug, status, test_status';

/**
 * The key-status rows the batch readers need (setup signals, fix truths): a
 * project's own keys, its organization's shared keys and its organization
 * owners' universal keys, every provider, each scope read once. Callers
 * filter by provider in memory.
 *
 * Why one reader: nav-meta's fan-out ran `loadIntegrationSignals` and
 * `loadReportFixTruths` side by side, each reading the same three scopes with
 * different columns (one Anthropic-only), so the coalescer could not share
 * them: 6 byok_keys and 2 organization-owner reads per sidebar recompute
 * (2026-11-30). Sorted, distinct ids and fixed column lists make both
 * readers' URLs identical, so `fanoutCoalescingFetch` answers the second
 * from the first.
 *
 * Every read degrades to "absent" on failure; it never fakes a key. Only the
 * universal read selects owner_user_id, so a database without the column yet
 * (migration 20261021051628) loses universal keys only, as before.
 */
export async function keyStatusRows(
  db: SupabaseClient,
  projectIds: Iterable<string | null | undefined>,
  organizationIds: Iterable<string | null | undefined>,
): Promise<KeyStatusRows> {
  const pids = sortedIds(projectIds);
  const oids = sortedIds(organizationIds);
  // A failed read is "no rows", never a fake key.
  const rows = async (query: () => PromiseLike<{ data: unknown; error: unknown }>, ids: string[]): Promise<KeyStatusRow[]> => {
    if (ids.length === 0) return [];
    try {
      const { data, error } = await query();
      return error || !Array.isArray(data) ? [] : (data as KeyStatusRow[]);
    } catch {
      return [];
    }
  };
  const universal = async (): Promise<Map<string, KeyStatusRow[]>> => {
    const out = new Map<string, KeyStatusRow[]>();
    if (oids.length === 0) return out;
    try {
      const owners = await organizationOwnersByOrg(db, oids);
      const ownerIds = sortedIds([...owners.values()].flat());
      if (ownerIds.length === 0) return out;
      const { data, error } = await db
        .from('byok_keys')
        .select(`owner_user_id, ${KEY_STATUS_COLUMNS}`)
        .in('owner_user_id', ownerIds);
      if (error || !Array.isArray(data)) return out;
      const rows = data as unknown as KeyStatusRow[];
      for (const [orgId, ids] of owners) {
        out.set(orgId, rows.filter((r) => !!r.owner_user_id && ids.includes(r.owner_user_id)));
      }
    } catch {
      // A batch reader's input degrades to "absent"; it never fakes a key.
    }
    return out;
  };
  const group = (rows: KeyStatusRow[], by: 'project_id' | 'organization_id') => {
    const out = new Map<string, KeyStatusRow[]>();
    for (const r of rows) {
      const id = r[by];
      if (!id) continue;
      const list = out.get(id) ?? [];
      list.push(r);
      out.set(id, list);
    }
    return out;
  };
  const [own, shared, universalByOrg] = await Promise.all([
    rows(() => db.from('byok_keys').select(KEY_STATUS_COLUMNS).in('project_id', pids), pids),
    rows(() => db.from('byok_keys').select(KEY_STATUS_COLUMNS).in('organization_id', oids), oids),
    universal(),
  ]);
  return { byProject: group(own, 'project_id'), byOrg: group(shared, 'organization_id'), universalByOrg };
}

/**
 * Does byok_keys have owner_user_id yet (migration 20261021051628)? Functions
 * can deploy before `db push`; until then every reader leaves universal keys
 * out instead of failing on an unknown column (PostgREST 42703). Cached per
 * client: a yes for good, a no for a minute so the migration is picked up.
 */
const ownerColumnState = new WeakMap<object, { ready: boolean; at: number }>();
const OWNER_COLUMN_RETRY_MS = 60_000;
/**
 * A "yes" holds for the whole worker, whatever client asked: a column never
 * disappears, and keying it by client re-probed for every new client (~30
 * probes an hour on 2026-11-29, long after the migration).
 */
// A TTL cache (never expiring in practice) so test setups reset it like every other per-worker cache.
const ownerColumnSeenReady = createTtlCache<true>(Number.MAX_SAFE_INTEGER, 1);

export async function ownerUserColumnReady(db: SupabaseClient): Promise<boolean> {
  if (ownerColumnSeenReady.get('ready')) return true;
  const cached = ownerColumnState.get(db);
  if (cached && (cached.ready || Date.now() - cached.at < OWNER_COLUMN_RETRY_MS)) return cached.ready;
  let ready = true;
  try {
    const { error } = await db.from('byok_keys').select('owner_user_id').limit(1);
    ready = !isMissingOwnerUserColumn(error);
  } catch {
    // Not a missing column: the real query reports whatever is wrong.
    ready = true;
  }
  ownerColumnState.set(db, { ready, at: Date.now() });
  if (ready) ownerColumnSeenReady.set('ready', true);
  return ready;
}

/** `columns` plus owner_user_id when the database has it. */
export function withOwnerUserColumn(columns: string, ready: boolean): string {
  return ready ? `${columns}, owner_user_id` : columns;
}

/** The owner triple for a project row the caller already has. */
export async function keyOwnerForProject(
  db: SupabaseClient,
  project: { id: string; organization_id?: string | null },
  opts: { strict?: boolean } = {},
): Promise<KeyOwner> {
  const organizationId = (project.organization_id as string | null | undefined) ?? null;
  const universalUserIds = (await ownerUserColumnReady(db))
    ? await organizationOwnerIds(db, organizationId, opts)
    : [];
  return { projectId: project.id, organizationId, universalUserIds };
}

/**
 * The project's owner triple, read from projects. Null organization on a
 * failed read, unless `strict`, which throws so the caller does not treat
 * a database error as "this app has no organization".
 */
export async function projectKeyOwner(
  db: SupabaseClient,
  projectId: string,
  opts: { strict?: boolean } = {},
): Promise<KeyOwner> {
  const { organizationId, error } = await readProjectOrganizationId(db, projectId);
  if (error && opts.strict) throw new Error(error.message || 'project owner read failed');
  return keyOwnerForProject(db, { id: projectId, organization_id: organizationId }, opts);
}

const SCOPE_RANK: Record<KeyScope, number> = { project: 0, organization: 1, universal: 2 };

/** Project keys, then the organization's, then universal ones; priority within each. */
export function ownKeysFirst<
  T extends { project_id?: string | null; organization_id?: string | null; priority?: number | null },
>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const rank = SCOPE_RANK[rowScope(a)] - SCOPE_RANK[rowScope(b)];
    if (rank !== 0) return rank;
    return (a.priority ?? 100) - (b.priority ?? 100);
  });
}

/**
 * PostgREST answers 42703 when a filter or select names a column the
 * database does not have yet: functions deployed before migration
 * 20261021051628. Readers on the hot path retry without universal keys.
 */
export function isMissingOwnerUserColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42703' || /owner_user_id/.test(error.message ?? '');
}

/**
 * The seed account(s) of this deployment (owner, 2026-12-01): their user-level keys are
 * really the creator's. Config, not code (security pass 2026-12-14): the hosted id was
 * hard-coded here. MUSHI_SEED_ACCOUNT_IDS is a comma-separated list of auth.users ids;
 * unset means no seed account, so the carve-out is off (fail closed).
 */
const isSeedAccount = (id: string) =>
  (Deno.env.get('MUSHI_SEED_ACCOUNT_IDS') ?? '').toLowerCase().split(',').some((s) => s.trim() === id.toLowerCase());

/**
 * May this console user move a user-level ("All my apps") key into their own
 * workspace (ADR 0031 amendment, owner 2026-12-01)? Its owner may. The person
 * who added it may too, but only when the key's owner is the seed account,
 * named by id: otherwise moving it would take it away from a real person's
 * other apps.
 */
export function mayMoveUniversalKey(input: {
  viewerId: string | null | undefined;
  ownerUserId: string | null | undefined;
  createdBy: string | null | undefined;
}): boolean {
  if (!input.viewerId || !input.ownerUserId) return false;
  if (input.ownerUserId === input.viewerId) return true;
  return input.createdBy === input.viewerId && isSeedAccount(input.ownerUserId);
}
