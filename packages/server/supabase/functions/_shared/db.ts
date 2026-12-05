import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { rewriteEmptyGatewayResponse } from './error-codes.ts'
import { fanoutCoalescingFetch } from './request-memo.ts'

/**
 * postgrest-js turns an empty gateway body into `{ message: '' }` and keeps
 * the HTTP status off the error object. Rewrite that body first so every
 * caller of dbError classifies a 525 (and the other gateway statuses) as
 * transient. Fan-out coalescing stays outside this, so a shared read is
 * rewritten once.
 */
function dbFetch(base: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return async (input, init) => rewriteEmptyGatewayResponse(await base(input, init))
}

let serviceClient: SupabaseClient | null = null

export function getServiceClient(): SupabaseClient {
  if (serviceClient) return serviceClient

  const url = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  serviceClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    // Identical reads inside one nav-meta fan-out share one request
    // (request-memo.ts); everywhere else this is plain fetch.
    global: { fetch: fanoutCoalescingFetch(dbFetch()) },
  })

  return serviceClient
}

export function getUserClient(authHeader: string): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_ANON_KEY')!

  return createClient(url, key, {
    global: { headers: { Authorization: authHeader }, fetch: dbFetch() },
    auth: { autoRefreshToken: false, persistSession: false },
  })
}
