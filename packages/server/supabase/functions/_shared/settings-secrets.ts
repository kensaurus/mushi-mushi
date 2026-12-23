/**
 * Integration secrets kept in `project_settings` columns.
 *
 * Every secret column holds a `vault://<name>` reference, never the secret
 * itself (enforced by the `*_is_vault_ref` CHECK constraints from migration
 * 20261002170000). The name is minted by the server under the caller's own
 * project — `mushi/integration/<projectId>/<kind>/<column>` — the same name
 * PUT /v1/admin/integrations/platform/:kind uses, so every writer of a column
 * updates one Vault secret in place (vault_store_secret upserts by name).
 *
 * Readers go through `dereferenceMaybeVault`, which still accepts a raw value
 * so rows written before the data migration keep working.
 *
 * Dependency-free on purpose: Deno unit tests import it without permission
 * flags.
 */

import { isVaultRef, VAULT_REF_PREFIX } from './vault-ref.ts'

/** Minimal slice of the Supabase client the helpers need (easy to fake in tests). */
export interface VaultRpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>
}

/** Deterministic Vault name for one project's settings secret. */
export function settingsSecretName(projectId: string, kind: string, column: string): string {
  return `mushi/integration/${projectId}/${kind}/${column}`
}

/**
 * Resolve a settings value to its plaintext secret. A `vault://<name>` (or
 * `vault://<uuid>`) ref is read through `vault_get_secret`; any other string
 * is a legacy raw value and is returned as-is. Null when empty or when the
 * ref cannot be read, so callers fail closed exactly as for a missing secret.
 */
export async function dereferenceMaybeVault(
  db: VaultRpcClient,
  ref: string | null,
): Promise<string | null> {
  return (await readMaybeVault(db, ref)).secret
}

/** The same, for a caller that must tell "the read failed, try again" from "there is no secret". */
export async function readMaybeVault(db: VaultRpcClient, ref: string | null): Promise<{ secret: string | null; failed: boolean }> {
  if (!ref) return { secret: null, failed: false }
  if (!ref.startsWith(VAULT_REF_PREFIX)) return { secret: ref, failed: false }
  const { data, error } = await db.rpc('vault_get_secret', { secret_id: ref.slice(VAULT_REF_PREFIX.length) })
  if (error) return { secret: null, failed: true }
  return { secret: typeof data === 'string' && data.length > 0 ? data : null, failed: false }
}

/** The one read `readProjectSecret` makes. Cast to it: the generated types of a run-time column list do not resolve. */
interface SettingsRead {
  from(table: string): { select(columns: string): { eq(column: string, value: string): { maybeSingle(): PromiseLike<{ data: unknown; error: { code?: string | null } | null }> } } }
}

/** What a webhook answers (503) while a signing secret cannot be read: the delivery can be sent again. */
export const SECRET_READ_FAILED = { code: 'SECRET_READ_FAILED', message: 'The signing secret could not be read. Send the delivery again later.' } as const

/**
 * A project's signing secret from `project_settings[column]`, with the columns
 * in `also`. `failed` when the row or Vault could not be read: that is not the
 * same as no secret, so the caller answers an error instead of a refusal.
 */
export async function readProjectSecret(
  db: VaultRpcClient,
  projectId: string,
  column: string,
  also: readonly string[] = [],
): Promise<{ secret: string | null; failed: boolean; settings: Record<string, unknown> | null }> {
  const { data, error } = await (db as unknown as SettingsRead).from('project_settings').select([column, ...also].join(', ')).eq('project_id', projectId).maybeSingle()
  // 22P02: the caller's id is not a UUID, so there is no such project.
  if (error) return { secret: null, failed: error.code !== '22P02', settings: null }
  const settings = data as Record<string, unknown> | null
  const ref = settings?.[column]
  return { ...(await readMaybeVault(db, typeof ref === 'string' ? ref : null)), settings }
}

/**
 * Store `value` in Vault under the project's deterministic name and return
 * the `vault://` ref to persist. Throws when Vault refuses the write: callers
 * must fail the request rather than fall back to storing the raw value.
 */
export async function storeSettingsSecret(
  db: VaultRpcClient,
  projectId: string,
  kind: string,
  column: string,
  value: string,
): Promise<string> {
  const name = settingsSecretName(projectId, kind, column)
  const { error } = await db.rpc('vault_store_secret', { secret_name: name, secret_value: value })
  if (error) throw new Error(`vault_store_secret failed for ${column}: ${error.message}`)
  return `${VAULT_REF_PREFIX}${name}`
}

/**
 * What a settings response shows in place of a stored secret. It is never a
 * substring of the secret or of its Vault ref, and a PATCH that sends it back
 * leaves the column untouched.
 */
export const SECRET_MASK = '••••••••'

/**
 * Shown on an integration card when the column holds a Vault ref. The ref's
 * tail is the column name (`…_ref`), which is not a key hint. A PATCH or PUT
 * that sends this back leaves the column untouched.
 */
export const SAVED_SECRET_LABEL = 'Saved'

/**
 * Value safe to put on an integration card. A vault ref becomes `Saved`.
 * A legacy raw secret keeps its last four characters (`…abcd`).
 */
export function integrationSecretHint(value: unknown): string {
  if (typeof value !== 'string') return '****'
  // Copy first: isVaultRef's `value is string` predicate would narrow the
  // false branch to `never` once this is already a string.
  const text: string = value
  if (text.trim().toLowerCase().startsWith(VAULT_REF_PREFIX)) return SAVED_SECRET_LABEL
  return `…${text.slice(-4)}`
}

/** True for a display placeholder, not a new secret the caller typed. */
export function isIntegrationSecretPlaceholder(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (value === SAVED_SECRET_LABEL || (value.startsWith('…') && value.length <= 6))
  )
}

/**
 * Credential-bearing columns of project_settings / organization_integration_settings
 * that the pattern below does not catch: webhook URLs carry their own token,
 * and the two jsonb columns can hold crawler cookies or API tokens.
 */
const SECRET_SETTINGS_COLUMNS = new Set([
  'slack_webhook_url',
  'discord_webhook_url',
  'teams_webhook_url',
  'crawler_auth_config',
  'integrations_config',
])

/**
 * `*_secret`, `*_token`, `*_key`, `*_bearer`, `*_password`, each optionally
 * followed by `_ref` or `_hash` (`slack_bot_token_ref`,
 * `telegram_webhook_secret_hash`). A plain `*_ref` is not enough:
 * `supabase_project_ref` is a project id, not a secret. New columns that
 * follow the naming are masked by default.
 */
const SECRET_COLUMN_RE = /(_secret|_token|_key|_bearer|_password)(_ref|_hash)?$/

export function isSecretSettingsColumn(column: string): boolean {
  return SECRET_SETTINGS_COLUMNS.has(column) || SECRET_COLUMN_RE.test(column)
}

/**
 * Copy of a settings row that is safe to return to any caller, including an
 * `mcp:read` API key: each secret column becomes `SECRET_MASK` (or null when
 * unset) and gains a `<column>_set` boolean. Raw values and Vault refs never
 * leave the server.
 */
export function maskSettingsRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [column, value] of Object.entries(row)) {
    if (!isSecretSettingsColumn(column)) {
      out[column] = value
      continue
    }
    const set = value != null && value !== ''
    out[column] = set ? SECRET_MASK : null
    out[`${column}_set`] = set
  }
  return out
}

export type SecretSettingWrite =
  | { action: 'skip' }
  | { action: 'clear' }
  | { action: 'store'; value: string }
  | { action: 'reject' }

/**
 * Decide what a settings PATCH does with one secret field.
 *
 * - `null` / `''` clears the column; whitespace only is skipped.
 * - A mask (`SECRET_MASK`, `…abcd`) or a value identical to the stored column is a
 *   form round-trip, not an edit: skip it. The console's General panel sends
 *   the whole settings row back, stored refs included.
 * - Any other `vault://` value is refused: refs are minted by the server only
 *   (see vault-ref.ts).
 * - Anything else is a new raw secret to store in Vault.
 */
export function planSecretSettingWrite(value: unknown, stored: string | null | undefined): SecretSettingWrite {
  if (value === null || value === '') return { action: 'clear' }
  if (typeof value !== 'string') return { action: 'skip' }
  const raw = value.trim()
  // Whitespace is an untouched input, not a request to delete the secret.
  if (!raw) return { action: 'skip' }
  if (raw === SECRET_MASK || raw === SAVED_SECRET_LABEL || (raw.startsWith('…') && raw.length <= 6)) return { action: 'skip' }
  if (stored != null && value === stored) return { action: 'skip' }
  if (isVaultRef(raw)) return { action: 'reject' }
  return { action: 'store', value: raw }
}
