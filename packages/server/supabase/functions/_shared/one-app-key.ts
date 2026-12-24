/**
 * FILE: packages/server/supabase/functions/_shared/one-app-key.ts
 * PURPOSE: Which caller is an API key made for one app (not a signed-in person, not an account key).
 */
import type { Context } from 'npm:hono@4'

/**
 * A key made for one app. It may sit in a CI job or an editor of that app, so it answers for that
 * app only: never with the team's people, its other apps or details of its shared keys.
 */
export function isOneAppKey(c: Context): boolean {
  return c.get('authMethod') === 'apiKey' && !c.get('isOrgScopedKey')
}
