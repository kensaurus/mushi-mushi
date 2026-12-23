/** 20261224010000: the index behind hasAcceptedDuplicate (_shared/webhook-middleware.ts). */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

it('the body lookup has an index, built without blocking deliveries and alone in its file', () => {
  const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261224010000_webhook_audit_body_hash_index.sql'), 'utf8')
  const statements = sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)
  expect(statements).toEqual([
    'create index concurrently if not exists webhook_audit_log_body_idx on public.webhook_audit_log (webhook_source, body_hash, created_at desc)',
  ])
})
