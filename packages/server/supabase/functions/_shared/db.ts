import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { fanoutCoalescingFetch } from './request-memo.ts'

let serviceClient: SupabaseClient | null = null

export function getServiceClient(): SupabaseClient {
  if (serviceClient) return serviceClient

  const url = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  serviceClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    // Identical reads inside one nav-meta fan-out share one request
    // (request-memo.ts); everywhere else this is plain fetch.
    global: { fetch: fanoutCoalescingFetch() },
  })

  return serviceClient
}

export function getUserClient(authHeader: string): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_ANON_KEY')!

  return createClient(url, key, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  })
}
