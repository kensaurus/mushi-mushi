/**
 * FILE: packages/server/supabase/functions/_shared/shared-database.ts
 * PURPOSE: Several apps of one team can share one Supabase database. The daily schema read then
 *          told each of them about every table. This leaves out a table that is clearly another
 *          app's, and only when that app is read too, so the change is always told to its owner.
 *
 *          A table is another app's when its name starts with that app's own prefix and this app's
 *          indexed code names that prefix nowhere. The prefix is the app's slug of two words or
 *          more ("my-shop" → my_shop_), or the table's first word when many files of the other
 *          app's code use it. Anything less certain, and any read that fails, keeps the finding.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

interface SharedDatabaseApp {
  id: string
  slug: string
}

/** The other app's files that must use a prefix before it counts as that app's. */
const OWNER_MIN_ROWS = 20

const slugPrefix = (slug: string): string | null => (/[a-z0-9]-[a-z0-9]/.test(slug) ? `${slug.replace(/-/g, '_')}_` : null)

interface PrefixUse {
  /** Live rows of the app's code index that name the prefix. */
  rows: (projectId: string, prefix: string) => Promise<number>
  /** True when the app's code is indexed at all. */
  indexed: (projectId: string) => Promise<boolean>
}

export function codeIndexUse(db: SupabaseClient): PrefixUse {
  const live = (projectId: string) =>
    db.from('project_codebase_files').select('id', { count: 'exact', head: true }).eq('project_id', projectId).is('tombstoned_at', null)
  const count = async (q: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
    const { count: n, error } = await q
    if (error || n === null) throw new Error(`code index read failed: ${error?.message ?? 'no count'}`)
    return n
  }
  return {
    // `_` and `%` are wildcards in LIKE, `\` is its escape.
    rows: (projectId, prefix) => count(live(projectId).like('content_preview', `%${prefix.replace(/[\\%_]/g, '\\$&')}%`)),
    indexed: async (projectId) => (await count(live(projectId))) > 0,
  }
}

/** The tables among `tables` that belong to one of `others`. */
export async function tablesOfOtherApps(tables: readonly string[], self: SharedDatabaseApp, others: readonly SharedDatabaseApp[], use: PrefixUse): Promise<Set<string>> {
  const known = new Map<string, Promise<boolean>>()
  const ownPrefix = slugPrefix(self.slug)

  const isOthers = async (prefix: string, bySlug: boolean): Promise<boolean> => {
    // Named anywhere in this app's own code: this app may use it.
    if ((await use.rows(self.id, prefix)) > 0) return false
    if (bySlug) return true
    if (!(await use.indexed(self.id))) return false
    for (const o of others) if ((await use.rows(o.id, prefix)) >= OWNER_MIN_ROWS) return true
    return false
  }

  const out = new Set<string>()
  for (const table of tables) {
    if (ownPrefix && table.startsWith(ownPrefix)) continue
    const named = others.map((o) => slugPrefix(o.slug)).find((p) => p !== null && table.startsWith(p)) ?? null
    const prefix = named ?? /^[a-z0-9]+_/.exec(table)?.[0]
    if (!prefix) continue
    if (!known.has(prefix)) known.set(prefix, isOthers(prefix, named !== null).catch(() => false))
    if (await known.get(prefix)) out.add(table)
  }
  return out
}
