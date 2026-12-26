/**
 * FILE: packages/server/supabase/functions/_shared/diff-secrets.ts
 * PURPOSE: Whether a diff adds a key or a password written out in full (ADR 0154). A path cannot show
 *          it, and unlike the words in risk-words.ts it counts in every file: docs, data, tests and
 *          comments are pushed and read like code. Pure.
 *
 * Only the kind of key is ever returned, never the text.
 */
import { findSecrets, jwtRole, type SecretLabel, type SecretMatch } from './secret-patterns.ts'

/** What a fix touches when it writes a key into a file. */
export const IN_CODE_KEY = 'a key or password written into a file'

/** A value that says it is made up. */
const MADE_UP = /fake|dummy|example|placeholder|sample|mock|redacted|not[-_]?real|x{6,}|0{8,}|0123456789|abcdefghij/i
/** `scheme://user:password@host`: a local or container database, or a password that is a placeholder or a variable. */
const DB_ADDRESS = /^postgres(?:ql)?:\/\/[^:\s]+:([^@\s]+)@$/
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal|db|postgres|database)(?=[:/\s'"`]|$)/i
const PLACEHOLDER_PASSWORD = /[$<{[%*]|^(?:password|passwd|pass|pw|secret|postgres|changeme|your[-_].*)$/i

/** The body of a private key: a long base64 run soon after its header, on the next line or behind a written \n. */
const KEY_BODY = /^(?:\\n|['"`+,\s])*[A-Za-z0-9+/=]{40,}/

function harmless(m: SecretMatch, added: readonly string[]): boolean {
  const line = added[m.line - 1] ?? ''
  const after = line.slice(line.indexOf(m.value) + m.value.length)
  if (MADE_UP.test(m.value)) return true
  // The header alone is how a test or a check names a private key.
  if (m.label === 'private key') return !KEY_BODY.test(`${after}\n${added.slice(m.line, m.line + 3).join('\n')}`)
  // Supabase's anon key is public by design.
  if (m.label === 'JWT') return jwtRole(m.value) === 'anon'
  if (m.label === 'database connection string') {
    const password = DB_ADDRESS.exec(m.value)?.[1] ?? ''
    return PLACEHOLDER_PASSWORD.test(password) || LOCAL_HOST.test(after)
  }
  return false
}

/** The kind of the first real-looking key the added lines carry, or null. */
export function addedSecretKind(file: { patch?: string | null }): SecretLabel | null {
  if (!file.patch) return null
  const added = file.patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1))
  if (added.length === 0) return null
  for (const m of findSecrets(added.join('\n'))) if (!harmless(m, added)) return m.label
  return null
}
