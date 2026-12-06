/**
 * FILE: project-naming.ts
 * PURPOSE: The one write path for a project's display name and its "follow
 *          the store name" switch. PATCH /v1/admin/projects/:id (a person,
 *          after owner/admin authz) and the store-name follow in
 *          _shared/app-icon.ts (the system, only for a project that opted in)
 *          both go through here, so every rename leaves the same
 *          `settings.updated` audit row. The slug never changes here.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { logAudit } from './audit.ts'
import type { StoreSource } from './store-name.ts'

/** The actor recorded for a rename the system made because the project follows its store. */
export const STORE_NAME_ACTOR = {
  id: '00000000-0000-0000-0000-000000000000',
  context: { email: 'store-name@mushi-mushi', actorType: 'system' },
} as const

export interface NamingChange {
  name?: string
  nameFollowsStore?: boolean
}

export interface NamedProject {
  id: string
  name: string
  slug: string
  name_follows_store: boolean
}

export async function updateProjectNaming(
  db: SupabaseClient,
  args: {
    projectId: string
    previous: { name: string | null; nameFollowsStore: boolean }
    change: NamingChange
    actorId: string
    actorContext?: { email?: string; actorType?: string }
    /** Set when a store title change made the rename (the project follows its store). */
    store?: { source: StoreSource; title: string }
  },
): Promise<{ project: NamedProject | null; error: { message: string } | null }> {
  const { projectId, previous, change } = args
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  const metadata: Record<string, unknown> = {}
  if (change.name !== undefined) {
    patch.name = change.name
    metadata.previousName = previous.name
    metadata.name = change.name
  }
  if (change.nameFollowsStore !== undefined) {
    patch.name_follows_store = change.nameFollowsStore
    metadata.previousNameFollowsStore = previous.nameFollowsStore
    metadata.nameFollowsStore = change.nameFollowsStore
  }
  if (args.store) {
    metadata.source = 'store'
    metadata.store = args.store.source
    metadata.storeTitle = args.store.title
  }

  const { data, error } = await db
    .from('projects')
    .update(patch)
    .eq('id', projectId)
    .select('id, name, slug, name_follows_store')
    .single()
  if (error || !data) return { project: null, error: error ?? { message: 'project_update_failed' } }

  await logAudit(db, projectId, args.actorId, 'settings.updated', 'project', projectId, metadata, args.actorContext).catch(() => {})
  return { project: data as NamedProject, error: null }
}
