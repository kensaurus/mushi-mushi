/**
 * The storage health check's error when an S3, R2 or MinIO key cannot be
 * read from Vault. The /storage page shows this string as "Last error" and
 * stores it on project_storage_settings.last_health_error.
 *
 * Pure: no Deno or database imports, so the server vitest suite can load it.
 */

export function missingStorageCredentialMessage(has: { access: boolean; secret: boolean }): string {
  if (!has.access && !has.secret) {
    return 'The access key ID and the secret access key are missing. Add both on the Storage page, then run the health check again.'
  }
  if (!has.access) {
    return 'The access key ID is missing. Add it on the Storage page, then run the health check again.'
  }
  return 'The secret access key is missing. Add it on the Storage page, then run the health check again.'
}
