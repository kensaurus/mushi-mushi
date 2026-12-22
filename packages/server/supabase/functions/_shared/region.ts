/**
 * C7: Data residency.
 *
 * The Mushi cloud currently runs on a single Supabase project (`dxptnwrhwsqckaftyymj`).
 * Regional hostnames (us/eu/jp) are reserved for future multi-cluster routing;
 * until then all regions resolve to the same API origin.
 */

import type { Context, Next } from 'npm:hono@4'
import { getServiceClient } from './db.ts'

export type MushiRegion = 'us' | 'eu' | 'jp' | 'self'

const REGION_HOSTS: Record<Exclude<MushiRegion, 'self'>, string> = {
  us: 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api',
  eu: 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api',
  jp: 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api',
}

let cachedRegion: MushiRegion | null = null

/** Region this cluster was deployed to serve. Defaults to 'us' (legacy). */
export function currentRegion(): MushiRegion {
  if (cachedRegion) return cachedRegion
  const fromEnv = (Deno.env.get('MUSHI_CLUSTER_REGION') ?? 'us').toLowerCase()
  cachedRegion = (['us', 'eu', 'jp', 'self'].includes(fromEnv) ? fromEnv : 'us') as MushiRegion
  return cachedRegion
}

export function regionEndpoint(region: MushiRegion): string {
  if (region === 'self') return ''
  return REGION_HOSTS[region]
}

/**
 * Look up which region a project belongs to. Reads from the public
 * `region_routing` table; cached in-memory for 5 minutes per project to
 * avoid a DB round-trip on every report ingest.
 */
const routingCache = new Map<string, { region: MushiRegion | null; expiresAt: number }>()
const ROUTING_TTL_MS = 5 * 60 * 1000
/**
 * The id comes from a request header or query before any auth, so the cache takes only
 * project-id-shaped values and stays bounded: past this many entries the expired ones go, and if
 * that is not enough, all of them.
 */
export const REGION_CACHE_MAX = 10_000
const PROJECT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A project with no `region_routing` row (nearly all of them) is kept as
 * "no region" for the same 5 minutes: only found rows were kept, so every
 * SDK request from such a project read the table (~100 an hour on
 * 2026-11-29). A failed read is not kept.
 */
export async function lookupProjectRegion(projectId: string): Promise<MushiRegion | null> {
  // Not a project id: no project has a region, and nothing is read or kept.
  if (!PROJECT_ID_RE.test(projectId)) return null
  const cached = routingCache.get(projectId)
  if (cached && cached.expiresAt > Date.now()) return cached.region

  const db = getServiceClient()
  const { data, error } = await db
    .from('region_routing')
    .select('region')
    .eq('project_id', projectId)
    .maybeSingle()

  if (error) return null
  const region = data ? (data.region as MushiRegion) : null
  if (routingCache.size >= REGION_CACHE_MAX) {
    const now = Date.now()
    for (const [id, entry] of routingCache) if (entry.expiresAt <= now) routingCache.delete(id)
    if (routingCache.size >= REGION_CACHE_MAX) routingCache.clear()
  }
  routingCache.set(projectId, { region, expiresAt: Date.now() + ROUTING_TTL_MS })
  return region
}

/** Test hook: forget every cached region. */
export function clearRegionCache(): void {
  routingCache.clear()
}

/** Test hook: how many projects the cache holds. */
export function regionCacheSize(): number {
  return routingCache.size
}

/**
 * Hono middleware. Run *before* `apiKeyAuth` so cross-region calls get
 * redirected before we touch the project_api_keys table on the wrong
 * cluster. Falls through (no redirect) if:
 *   - The header is missing (old SDK; will fail auth anyway).
 *   - The project has no pinned region (uses cluster default).
 *   - The pinned region matches this cluster.
 */
export async function regionRouter(c: Context, next: Next) {
  const projectId = c.req.header('X-Mushi-Project')
  if (!projectId) return next()

  const target = await lookupProjectRegion(projectId)
  if (!target || target === 'self') return next()
  if (target === currentRegion()) return next()

  const base = regionEndpoint(target)
  if (!base) return next()
  const url = new URL(c.req.url)
  const redirect = `${base}${url.pathname.replace(/^.*\/api/, '')}${url.search}`
  return new Response(null, {
    status: 307,
    headers: {
      Location: redirect,
      'X-Mushi-Region-From': currentRegion(),
      'X-Mushi-Region-To': target,
    },
  })
}
