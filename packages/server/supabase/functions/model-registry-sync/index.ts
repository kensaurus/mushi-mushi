/**
 * FILE: packages/server/supabase/functions/model-registry-sync/index.ts
 * PURPOSE: Once a day, rewrite local_model_aliases from this server's own
 *          model settings (a self-hoster's renames, see migration
 *          20261209300300), then refresh model_registry from LiteLLM's MIT model map
 *          (local models P0, ADR draft decision 11): which models exist,
 *          their context and output caps, and whether they support JSON-schema
 *          output, tools and images. One fetch, one batched upsert, no prices,
 *          no polling. The console's local-model pickers read the table; the
 *          request path never does.
 *
 * Invoked by pg_cron (mushi-model-registry-sync, 04:17 UTC) with the internal
 * caller token; requireServiceRoleAuth inside, so config.toml sets
 * verify_jwt = false like every internal function.
 */

import { Hono } from 'npm:hono@4'
import { getServiceClient } from '../_shared/db.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withSentry } from '../_shared/sentry.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { LITELLM_MODEL_MAP_URL, operatorAliases, registryRowsFromLiteLlm } from '../_shared/model-registry.ts'
import { KNOWN_MODEL_IDS } from '../_shared/llm-cost.ts'

const log = rootLog.child('model-registry-sync')
/** The file is a few MB; past this it is not the file we expect. */
const MAX_BYTES = 20 * 1024 * 1024
const UPSERT_BATCH = 500

const app = new Hono()
// Supabase serves this at /functions/v1/model-registry-sync; Hono sees the function name in the path.
app.get('/model-registry-sync/health', (c) => c.json({ ok: true }))

app.post('/model-registry-sync', async (c) => {
  const denied = requireServiceRoleAuth(c.req.raw)
  if (denied) return denied
  const db = getServiceClient()
  const cron = await startCronRun(db, 'model-registry-sync', 'cron')
  try {
    // A self-hoster's renames first, so a failed map fetch never leaves them stale:
    // the llm_invocations_local_alias trigger records those calls as what really ran.
    const aliases = operatorAliases((k) => Deno.env.get(k), KNOWN_MODEL_IDS)
    const cleared = await db.from('local_model_aliases').delete().neq('from_model', '')
    if (cleared.error) throw new Error(`alias clear failed: ${cleared.error.message}`)
    if (aliases.length) {
      const { error } = await db.from('local_model_aliases').insert(aliases)
      if (error) throw new Error(`alias write failed: ${error.message}`)
    }
    const res = await fetch(LITELLM_MODEL_MAP_URL, { signal: AbortSignal.timeout(20_000) })
    if (!res.ok) throw new Error(`model map answered HTTP ${res.status}`)
    const text = await res.text()
    if (text.length > MAX_BYTES) throw new Error(`model map is ${text.length} bytes, over the ${MAX_BYTES} cap`)
    const rows = registryRowsFromLiteLlm(JSON.parse(text), new Date())
    let written = 0
    for (let i = 0; i < rows.length; i += UPSERT_BATCH) {
      const batch = rows.slice(i, i + UPSERT_BATCH)
      // first_seen keeps its default on insert and is never sent, so an update keeps it.
      const { error } = await db.from('model_registry').upsert(batch, { onConflict: 'key' })
      if (error) throw new Error(`upsert failed: ${error.message}`)
      written += batch.length
    }
    await cron.finish({ rowsAffected: written, metadata: { source: LITELLM_MODEL_MAP_URL, rows: written, aliases: aliases.length } })
    return c.json({ ok: true, data: { rows: written, aliases: aliases.length } })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('model registry sync failed', { err: message.slice(0, 200) })
    await cron.fail(err)
    return c.json({ ok: false, error: { code: 'SYNC_FAILED', message: message.slice(0, 200) } }, 502)
  }
})

Deno.serve(withSentry('model-registry-sync', app.fetch))
