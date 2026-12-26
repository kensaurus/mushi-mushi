/**
 * FILE: packages/server/supabase/functions/api/app-access.ts
 * PURPOSE: What a caller may do with one app, for routes that everybody on the app may read but where
 *          some of the work is for the people who may change the app. Asks the same rule as a changing
 *          request (request-write-scope.ts), so a viewer and a guest read, whatever the method.
 */
import type { Context } from 'npm:hono@4'
import { keyGrantsAnyScope } from '../_shared/auth.ts'
import type { getServiceClient } from '../_shared/db.ts'
import { asRead, runForRequestMethod } from '../_shared/request-write-scope.ts'
import { callerCanAccessProject } from './shared.ts'

type Db = ReturnType<typeof getServiceClient>

export const ONLY_READS = 'You can read this app, not change it. Ask an owner or member.'

export async function appAccess(c: Context, db: Db, userId: string, projectId: string): Promise<'change' | 'read' | 'none'> {
  const ask = () => callerCanAccessProject(c, db, userId, projectId)
  if ((await runForRequestMethod('POST', ask)).allowed) return 'change'
  return (await asRead(ask)).allowed ? 'read' : 'none'
}

/** A signed-in person, or a key with the write scope. */
export function keyMayWrite(c: Context): boolean {
  return c.get('authMethod') !== 'apiKey' || keyGrantsAnyScope((c.get('apiKeyScopes') as string[] | undefined) ?? [], ['mcp:write'])
}
