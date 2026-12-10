/**
 * FILE: packages/server/src/__tests__/__fixtures__/migration-policies.ts
 * PURPOSE: The row-level security policies the migrations leave behind, read from the SQL files in
 *          order (CREATE POLICY, ALTER POLICY, DROP POLICY, also inside `execute $stmt$ … $stmt$`).
 *          A text reading, not Postgres: good enough to find a policy's last definition and command.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MIGRATIONS_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../supabase/migrations')

export interface FinalPolicy {
  table: string
  name: string
  command: 'all' | 'select' | 'insert' | 'update' | 'delete'
  /** The CREATE text, with the USING / WITH CHECK of every later ALTER appended. */
  text: string
  /** The migration that last created or altered it. */
  file: string
}

const IDENT = String.raw`("[^"]+"|[A-Za-z_][\w$]*)`
const TABLE = String.raw`(?:"?public"?\.)?("[^"]+"|[A-Za-z_][\w$]*)`
const unquote = (s: string) => s.replace(/^"|"$/g, '')

/** Line comments out; dollar-quoted bodies stay, so policies created in DO blocks are read too. */
function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '')
}

export function finalPolicies(dir = MIGRATIONS_DIR): Map<string, FinalPolicy> {
  const out = new Map<string, FinalPolicy>()
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  const stmt = new RegExp(String.raw`\b(create|alter|drop)\s+policy\s+(?:if\s+exists\s+)?${IDENT}\s+on\s+${TABLE}([\s\S]*?)(?:;|\$[A-Za-z_]*\$)`, 'gi')
  for (const file of files) {
    const sql = stripComments(readFileSync(resolve(dir, file), 'utf8'))
    for (const m of sql.matchAll(stmt)) {
      const verb = m[1]!.toLowerCase()
      const name = unquote(m[2]!)
      const table = unquote(m[3]!).toLowerCase()
      const body = m[4] ?? ''
      const key = `${table}.${name}`
      if (verb === 'drop') {
        out.delete(key)
      } else if (verb === 'create') {
        const cmd = /\bfor\s+(all|select|insert|update|delete)\b/i.exec(body)?.[1]?.toLowerCase() as FinalPolicy['command'] | undefined
        out.set(key, { table, name, command: cmd ?? 'all', text: body, file })
      } else {
        const prev = out.get(key)
        if (!prev || /\brename\s+to\b/i.test(body)) continue
        // ALTER POLICY replaces USING and WITH CHECK when it names them; it never changes the command.
        const using = /\busing\b/i.test(body)
        const check = /\bwith\s+check\b/i.test(body)
        let text = prev.text
        if (using && check) text = body
        else if (using) text = `${body} ${/\bwith\s+check\b[\s\S]*/i.exec(prev.text)?.[0] ?? ''}`
        else if (check) text = `${/\busing\b[\s\S]*?(?=\bwith\s+check\b|$)/i.exec(prev.text)?.[0] ?? ''} ${body}`
        out.set(key, { ...prev, text, file })
      }
    }
  }
  return out
}

/** A project_members read in the policy that never looks at the row's role. */
export function writesThroughAnyProjectMember(p: FinalPolicy): boolean {
  if (p.command === 'select') return false
  if (!/\bproject_members\b/i.test(p.text)) return false
  // `pm.role <> 'viewer'`, `role in (...)`, `role = any(...)`; never auth.role() or has_project_role(...).
  return !/(?:^|[^\w(])(?:\w+\.)?role\s*(?:<>|!=|=|\bin\b)/i.test(p.text)
}
