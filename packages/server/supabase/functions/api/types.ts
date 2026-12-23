/**
 * Hono context Variables shared across admin routes.
 * Set by requireAuth; read by route handlers via c.get('userId') etc.
 */
import type { LogContext } from '../_shared/log-context.ts'

export type { LogContext }

export interface Variables {
  /** Set by request-logging middleware — echoed on X-Request-Id response header. */
  requestId?: string
  /** Enriched after auth middleware — merged into access logs on request.done. */
  logContext?: LogContext
  userId: string
  userEmail: string
  // Must match the literal set in _shared/auth.ts (`c.set('authMethod', 'apiKey')`).
  // Previously declared as 'api_key', which type-checked but never matched the
  // runtime value, silently disabling any `authMethod === 'apiKey'` branch.
  // 'docsToken': the docs site's migration-checklist token (_shared/docs-sync-token.ts),
  // accepted only by /v1/admin/migrations/progress*.
  authMethod: 'jwt' | 'apiKey' | 'docsToken'
  /** Console session assurance level from the token ('aal1' | 'aal2'); JWT only (ADR 0093). */
  authAal?: string
  /** The access token's amr entries ({ method, timestamp }), newest first; JWT only (R4-2, person-proof.ts). */
  authAmr?: Array<{ method: string; timestamp: number }>
  /** The access token's Supabase Auth session id; JWT only (R4-2). */
  authSessionId?: string
  projectId?: string
  /** Who started the device sign-in behind this request (routes/cli-auth.ts). */
  deviceClient?: 'cli' | 'lazycow'
  projectName?: string
  apiKeyId?: string
  apiKeyPrefix?: string
  isOrgScopedKey?: boolean
  /** Account key limited to these projects (allowed_project_ids); null = all. */
  keyAllowedProjectIds?: string[] | null
  /** Scopes of the authenticating API key (set by apiKeyAuth / adminOrApiKey). */
  apiKeyScopes?: string[]
  /** Browser-exposure signals of the key, read by requireApiKeyScope for mcp:* scopes. */
  apiKeyBrowserSignals?: { last_seen_origin: string | null; browser_seen_at: string | null }
}
