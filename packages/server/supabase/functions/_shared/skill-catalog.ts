/**
 * FILE: packages/server/supabase/functions/_shared/skill-catalog.ts
 * PURPOSE: One rule for reading the skill catalog: which sources an app may
 *          read (skillScope), and which row wins for a slug.
 *
 * `agent_skills` is unique on (source_id, slug), and `skill_sources` is
 * unique per (project_id, repo_slug). When two projects each add the same
 * repo (the suggested `kensaurus/skills`), every slug exists once per source.
 * A `.maybeSingle()` lookup by slug then errors for every tenant: the skill
 * detail 404s, pipeline start says "not found, run skill sync", and the
 * catalog lists each skill twice (console QA #23, 2026-10-04).
 *
 * Every reader picks ONE row per slug with the same preference:
 *   1. a row from one of the caller's own sources, when given;
 *   2. otherwise the most recently updated row the app may read;
 *   3. ties broken by id so the choice is stable.
 *
 * No imports: vitest loads this file directly.
 */

/**
 * The skills repo Mushi suggests as a project's first skill source: the kenji
 * skills pack. The one place the server names it; everything that suggests a
 * repo reads this. The console keeps its own copy in
 * apps/admin/src/lib/skillSource.ts (its tsconfig cannot import this file),
 * and apps/admin/src/lib/skillSource.test.ts fails when the two differ.
 * Nothing seeds it: a project adds it from the Sources tab.
 */
export const DEFAULT_SKILL_SOURCE = 'kensaurus/skills'

export interface SkillRowLike {
  slug: string
  source_id?: string | null
  updated_at?: string | null
  id?: string | null
}

function rank(row: SkillRowLike, preferred: ReadonlySet<string>): [number, string, string] {
  const own = row.source_id && preferred.has(row.source_id) ? 1 : 0
  return [own, row.updated_at ?? '', row.id ?? '']
}

/** True when `a` should win over `b` for the same slug. */
function beats(a: SkillRowLike, b: SkillRowLike, preferred: ReadonlySet<string>): boolean {
  const [ownA, updA, idA] = rank(a, preferred)
  const [ownB, updB, idB] = rank(b, preferred)
  if (ownA !== ownB) return ownA > ownB
  if (updA !== updB) return updA > updB
  return idA > idB
}

/** One row per slug, keeping the input order of first appearance. */
export function dedupeSkillsBySlug<T extends SkillRowLike>(
  rows: readonly T[],
  preferredSourceIds: Iterable<string> = [],
): T[] {
  const preferred = new Set(preferredSourceIds)
  const order: string[] = []
  const best = new Map<string, T>()
  for (const row of rows) {
    const current = best.get(row.slug)
    if (!current) {
      order.push(row.slug)
      best.set(row.slug, row)
    } else if (beats(row, current, preferred)) {
      best.set(row.slug, row)
    }
  }
  return order.map((slug) => best.get(slug)!)
}

/** The single row a slug lookup should use, or null. */
export function pickSkillRow<T extends SkillRowLike>(
  rows: readonly T[] | null | undefined,
  preferredSourceIds: Iterable<string> = [],
): T | null {
  if (!rows || rows.length === 0) return null
  return dedupeSkillsBySlug(rows, preferredSourceIds)[0] ?? null
}

/** Rows per request: PostgREST `max_rows` on Supabase is 1,000. */
export const CATALOG_PAGE_ROWS = 1000

/**
 * Read every row a query matches, `CATALOG_PAGE_ROWS` at a time, up to `cap`.
 * One request stops at PostgREST's 1,000-row ceiling whatever `limit` says,
 * and the catalog grows by one copy of each skill per source.
 */
export async function readAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  cap: number,
): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = []
  // Advance by what came back, not by what was asked for: the server may cap
  // a page lower than CATALOG_PAGE_ROWS. An empty page ends the read.
  let from = 0
  while (from < cap) {
    const to = Math.min(from + CATALOG_PAGE_ROWS, cap) - 1
    const { data, error } = await page(from, to)
    if (error) return { rows, error: error.message }
    const chunk = (data ?? []) as T[]
    if (chunk.length === 0) break
    rows.push(...chunk)
    from += chunk.length
  }
  return { rows, error: null }
}

/** Minimal query surface so callers pass a supabase client without a type import. */
interface SkillQuery {
  select(cols: string): SkillQuery
  eq(col: string, value: unknown): SkillQuery
  in(col: string, values: readonly unknown[]): SkillQuery
  order(col: string, opts: { ascending: boolean; nullsFirst?: boolean }): SkillQuery
  limit(n: number): SkillQuery
  then<R>(onfulfilled: (v: { data: unknown; error: { message: string } | null }) => R): PromiseLike<R>
}
interface SkillDb {
  from(table: string): unknown
}

/** Most rows one slug can have: one per source that carries it. */
const SLUG_ROW_CAP = 200

/**
 * Read one active skill by slug, tolerating the same slug from several
 * sources. `columns` must include `slug`; `source_id, updated_at, id` are
 * added so the preference rule can run.
 */
export async function findActiveSkillBySlug<T extends SkillRowLike>(
  db: SkillDb,
  slug: string,
  columns: string,
  scope: SkillScope,
): Promise<{ skill: T | null; error: string | null }> {
  if (scope.visible.length === 0) return { skill: null, error: null }
  const cols = withRankColumns(columns)
  const q = (db.from('agent_skills') as SkillQuery)
    .select(cols)
    .eq('slug', slug)
    .eq('is_active', true)
    .in('source_id', scope.visible)
    .limit(SLUG_ROW_CAP)
  const { data, error } = await q
  if (error) return { skill: null, error: error.message }
  return { skill: pickSkillRow((data ?? []) as T[], scope.own), error: null }
}

/** Which skill sources an app may read, and which of them are its own. */
export interface SkillScope {
  /** Sources of the asked apps: their copy of a duplicated slug wins. */
  own: string[]
  /** `own`, the sources of apps in the same team, and the curated pack. Nothing else is ever read. */
  visible: string[]
}

/** The branch of DEFAULT_SKILL_SOURCE every app may read. Another ref can point at a fork's commit. */
const CURATED_REF = 'main'

/**
 * The sources these apps may read. A skill's text becomes an agent's
 * instructions, so it only comes from the app's own team or from the pack
 * Mushi Mushi curates (ADR 0154). Callers have checked access to the apps.
 * Throws when a read fails: an unknown scope is never "everything".
 */
export async function skillScope(db: SkillDb, projectIds: readonly string[]): Promise<SkillScope> {
  const ids = [...new Set(projectIds.filter(Boolean))]
  const read = async <T>(q: SkillQuery): Promise<T[]> => {
    const { data, error } = await q
    if (error) throw new Error(`skill scope: ${error.message}`)
    return (data ?? []) as T[]
  }
  const [curated, apps] = await Promise.all([
    read<{ id: string }>(
      (db.from('skill_sources') as SkillQuery)
        .select('id')
        .eq('repo_slug', DEFAULT_SKILL_SOURCE)
        .eq('ref', CURATED_REF)
        .eq('enabled', true)
        .order('last_synced_at', { ascending: false, nullsFirst: false })
        .limit(1),
    ),
    ids.length === 0 ? [] : read<{ organization_id: string | null }>((db.from('projects') as SkillQuery).select('organization_id').in('id', ids)),
  ])
  const teams = [...new Set(apps.map((a) => a.organization_id).filter((o): o is string => Boolean(o)))]
  const teamApps = teams.length === 0 ? [] : await read<{ id: string }>((db.from('projects') as SkillQuery).select('id').in('organization_id', teams))
  const readable = [...new Set([...ids, ...teamApps.map((a) => a.id)])]
  const sources = readable.length === 0 ? [] : await read<{ id: string; project_id: string }>((db.from('skill_sources') as SkillQuery).select('id, project_id').in('project_id', readable))
  const own = sources.filter((s) => ids.includes(s.project_id)).map((s) => s.id)
  return { own, visible: [...new Set([...own, ...sources.map((s) => s.id), ...curated.map((s) => s.id)])] }
}

export function withRankColumns(columns: string): string {
  if (columns.trim() === '*') return '*'
  const have = new Set(columns.split(',').map((c) => c.trim()).filter(Boolean))
  for (const c of ['slug', 'source_id', 'updated_at', 'id']) have.add(c)
  return [...have].join(', ')
}
