import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/**
 * Who holds a new key's plaintext (MB-106): the signed-in person, or, when an API key asks, that
 * key's own maker (null when it was never recorded, which lists the new key as maker unknown).
 */
export async function plaintextHolder(
  c: { get: (k: string) => unknown },
  db: Pick<SupabaseClient, 'from'>,
  userId: string | undefined,
): Promise<string | null> {
  if (c.get('authMethod') !== 'apiKey') return userId ?? null
  const callerKeyId = c.get('apiKeyId') as string | undefined
  if (!callerKeyId) return null
  const { data } = await db.from('project_api_keys').select('created_by').eq('id', callerKeyId).maybeSingle()
  return (data as { created_by?: string | null } | null)?.created_by ?? null
}
