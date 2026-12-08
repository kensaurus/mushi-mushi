/**
 * FILE: worker-result.test.ts
 * PURPOSE: Proxied worker replies reach the console as one readable sentence,
 *          never a JSON blob or an unhandled parse error.
 */

import { describe, expect, it } from 'vitest'
import { readWorkerResult } from '../../supabase/functions/_shared/worker-result.ts'

describe('readWorkerResult', () => {
  const reply = (body: string, status = 200) => new Response(body, { status })

  it('passes a JSON success body through', async () => {
    expect(await readWorkerResult(reply('{"ok":true,"findings":3}'), 'x')).toEqual({
      ok: true,
      body: { ok: true, findings: 3 },
    })
  })

  it('turns an error object into its message', async () => {
    expect(await readWorkerResult(reply('{"error":"No contract graph yet"}', 400), 'fallback')).toEqual({
      ok: false,
      status: 400,
      message: 'No contract graph yet',
    })
    expect(await readWorkerResult(reply('{"ok":false,"error":{"code":"X","message":"Key missing"}}'), 'fallback')).toEqual({
      ok: false,
      status: 502,
      message: 'Key missing',
    })
  })

  it('uses the fallback sentence for plain-text or empty failures', async () => {
    const plain = await readWorkerResult(reply('upstream exploded', 500), 'The scan could not finish.')
    expect(plain).toEqual({ ok: false, status: 500, message: 'The scan could not finish.' })
    const empty = await readWorkerResult(reply('', 200), 'The scan could not finish.')
    expect(empty.ok).toBe(false)
  })
})
