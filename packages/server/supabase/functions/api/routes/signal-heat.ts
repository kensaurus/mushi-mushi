/**
 * FILE: packages/server/supabase/functions/api/routes/signal-heat.ts
 * PURPOSE: GET /v1/admin/signals/heat — the Signals tab's 30-day strip per screen (owner's North
 *          Star UI spec, 2026-12-14, §3.5, G4, G10, T10): per screen, the hours something watched
 *          it and the weak signals that arrived on it, rows that already left the list included.
 *          _shared/signal-heat.ts.
 *
 *          The apps: the one the console pins (X-Mushi-Project-Id), else every app the caller can
 *          open. Console session only (jwtAuth). A read that failed answers 200 with `heat: null`,
 *          so the tab says it could not read the strip instead of drawing an empty one.
 *
 *          Served by api-ext since 2026-12-24 (api-more before, for its upload budget); `api` forwards the path.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { readSignalHeat } from '../../_shared/signal-heat.ts'
import { callerProjectIds } from '../shared.ts'

export function registerSignalHeatRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/signals/heat', jwtAuth, async (c) => {
    const db = getServiceClient()
    const ids = await callerProjectIds(c as never, db, c.get('userId') as string)
    const heat = await readSignalHeat(db as never, ids)
    return c.json({ ok: true, data: { heat } })
  })
}
