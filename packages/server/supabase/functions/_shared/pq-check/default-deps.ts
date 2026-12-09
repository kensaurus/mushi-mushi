/**
 * FILE: packages/server/supabase/functions/_shared/pq-check/default-deps.ts
 * PURPOSE: The live I/O behind runPqCheck (ADR 0136): raw TCP through Deno.connect to an address
 *          resolved once and checked public (tls-probe.ts pickAddress), public fetches through
 *          publicFetch (SSRF-safe), the app's saved Supabase token for two read-only Management
 *          API GETs (never logged), and the radar's read-only GitHub reads at a pinned SHA.
 *          Deno is read inside the functions only, so tests under Node never touch it.
 */

import { getDefaultHead, listTree, readBlobsGraphql, resolveRecipeRepo } from '../recipe-github.ts'
import { publicFetch } from '../safe-fetch.ts'
import { resolveSupabasePat } from '../supabase-mcp-client.ts'
import type { ProbeConn } from './tls-probe.ts'
import type { PqRunDeps } from './run.ts'

interface DenoNet {
  connect(opts: { hostname: string; port: number; transport: 'tcp' }): Promise<ProbeConn>
  resolveDns(host: string, type: 'A' | 'AAAA'): Promise<string[]>
}
const deno = () => (globalThis as { Deno?: DenoNet }).Deno

const MGMT_TIMEOUT_MS = 10_000

export const defaultPqRunDeps: PqRunDeps = {
  tls: {
    connect: (address, port) => {
      const d = deno()
      if (!d?.connect) return Promise.reject(new Error('raw connections are not available here'))
      return d.connect({ hostname: address, port, transport: 'tcp' })
    },
    // Fail closed: without DNS the address cannot be checked, so nothing is probed.
    resolve: async (host: string) => {
      const d = deno()
      if (!d?.resolveDns) throw new Error('DNS is not available here')
      const a = await d.resolveDns(host, 'A').catch(() => [] as string[])
      return a.length ? a : await d.resolveDns(host, 'AAAA').catch(() => [] as string[])
    },
  },
  supabase: (db, projectId) => ({
    publicGet: async (url) => {
      const r = await publicFetch(url)
      return { status: r.status, text: r.text }
    },
    token: () => resolveSupabasePat(db as never, projectId),
    mgmtGet: async (url, token) => {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(MGMT_TIMEOUT_MS) })
      return { status: res.status, text: (await res.text()).slice(0, 64 * 1024) }
    },
  }),
  resolveRepo: resolveRecipeRepo,
  getDefaultHead,
  listTree,
  readBlobs: readBlobsGraphql,
  now: () => new Date(),
}
