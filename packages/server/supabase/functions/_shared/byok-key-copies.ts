/**
 * FILE: packages/server/supabase/functions/_shared/byok-key-copies.ts
 * PURPOSE: Where else the same key is still saved, after one of its rows is
 *          removed. Two rows can hold one Vault secret (live 2026-12-05: a
 *          Firecrawl key saved in two organizations). Removing one row keeps
 *          the secret for the other (private.vault_secret_in_use), which is
 *          right, but the person removing it was never told that the same key,
 *          often the same dead key, is still saved elsewhere.
 *
 *          Mushi is multi-tenant: a place is named only when the person
 *          removing the key is a member of its organization (or it is their
 *          own key for all their apps). Every other copy is only counted.
 *
 *          Thin on purpose: api imports it (the api bundle is at its size limit).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export interface KeyCopyPlace {
  scope: 'project' | 'organization' | 'universal'
  organizationId: string | null
  organizationName: string | null
  organizationSlug: string | null
  projectName: string | null
}

export interface KeyCopies {
  /** Copies in places the person can see, with a name to show and an organization to link to. */
  places: KeyCopyPlace[]
  /** Copies in places the person is not a member of: counted, never named. */
  hidden: number
}

interface CopyRow {
  id: string
  project_id: string | null
  organization_id: string | null
  owner_user_id?: string | null
}

const NONE: KeyCopies = { places: [], hidden: 0 }

/**
 * The other rows that hold `vaultSecretId`, as `actorUserId` may see them.
 * Read failures answer "none known" (the removal already happened; this only
 * adds a sentence to its answer).
 */
export async function otherCopiesOfKey(
  db: SupabaseClient,
  vaultSecretId: string | null | undefined,
  removedKeyId: string,
  actorUserId: string | null | undefined,
): Promise<KeyCopies> {
  if (!vaultSecretId) return NONE
  const { data, error } = await db.from('byok_keys').select('id, project_id, organization_id, owner_user_id').eq('vault_secret_id', vaultSecretId).limit(50)
  if (error || !data) return NONE
  const rows = (data as CopyRow[]).filter((r) => r.id !== removedKeyId)
  if (rows.length === 0) return NONE

  const projectIds = [...new Set(rows.map((r) => r.project_id).filter((v): v is string => !!v))]
  const { data: projects } = projectIds.length
    ? await db.from('projects').select('id, name, organization_id').in('id', projectIds)
    : { data: [] }
  const projectOf = new Map(((projects ?? []) as Array<{ id: string; name: string | null; organization_id: string | null }>).map((p) => [p.id, p]))

  const orgIds = [
    ...new Set(
      rows
        .map((r) => r.organization_id ?? (r.project_id ? projectOf.get(r.project_id)?.organization_id ?? null : null))
        .filter((v): v is string => !!v),
    ),
  ]
  const [{ data: memberships }, { data: orgs }] = await Promise.all([
    actorUserId && orgIds.length
      ? db.from('organization_members').select('organization_id').eq('user_id', actorUserId).in('organization_id', orgIds)
      : Promise.resolve({ data: [] }),
    orgIds.length ? db.from('organizations').select('id, name, slug').in('id', orgIds) : Promise.resolve({ data: [] }),
  ])
  const mine = new Set(((memberships ?? []) as Array<{ organization_id: string }>).map((m) => m.organization_id))
  const orgOf = new Map(((orgs ?? []) as Array<{ id: string; name: string | null; slug: string | null }>).map((o) => [o.id, o]))

  const out: KeyCopies = { places: [], hidden: 0 }
  for (const r of rows) {
    if (r.owner_user_id) {
      // A key for all apps of one person: named only to that person.
      if (actorUserId && r.owner_user_id === actorUserId) {
        out.places.push({ scope: 'universal', organizationId: null, organizationName: null, organizationSlug: null, projectName: null })
      } else out.hidden++
      continue
    }
    const project = r.project_id ? projectOf.get(r.project_id) : undefined
    const orgId = r.organization_id ?? project?.organization_id ?? null
    if (!orgId || !mine.has(orgId)) {
      out.hidden++
      continue
    }
    const org = orgOf.get(orgId)
    out.places.push({
      scope: r.organization_id ? 'organization' : 'project',
      organizationId: orgId,
      organizationName: org?.name ?? null,
      organizationSlug: org?.slug ?? null,
      projectName: project?.name ?? null,
    })
  }
  return out
}
