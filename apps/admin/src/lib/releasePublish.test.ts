/**
 * FILE: apps/admin/src/lib/releasePublish.test.ts
 * PURPOSE: The publish toast must report the real delivery counts (QA bug 56)
 *          and treat "live, but follow-ups failed" as published (bug 207).
 */

import { describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetchRaw: vi.fn() }))
vi.mock('./supabase', () => api)

import { publishReleaseRequest } from './releasePublish'

async function readPublishResponse(body: unknown) {
  api.apiFetchRaw.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }))
  return publishReleaseRequest('11111111-1111-4111-8111-111111111111')
}

describe('publishReleaseRequest', () => {
  it('reads the top-level delivery block apiFetch used to drop', async () => {
    const outcome = await readPublishResponse({
      ok: true,
      data: { id: 'r1' },
      notified: 3,
      delivery: { reporters_notified: 3, reporters_held: 1, reporters_failed: 2, reports_already_released: 0 },
    })
    expect(outcome).toEqual({ kind: 'published', told: 3, held: 1, failed: 2, alreadyShipped: 0 })
  })

  it('reports a live release with failed follow-ups as published', async () => {
    const outcome = await readPublishResponse({
      ok: false,
      published: true,
      error: { code: 'PUBLISHED_WITH_ERRORS', message: 'The release is live, but some follow-up steps failed.' },
    })
    expect(outcome.kind).toBe('published-with-errors')
  })

  it('reports a real failure in plain English', async () => {
    const outcome = await readPublishResponse({ ok: false, published: false, error: { code: 'NOT_A_DRAFT', message: 'This release is already published.' } })
    expect(outcome).toEqual({ kind: 'failed', message: 'This release is already published.' })
  })

  it('never shows [object Object] for a legacy error', async () => {
    const outcome = await readPublishResponse({ ok: false, error: { code: 'DB_ERROR' } })
    expect(outcome.kind).toBe('failed')
    if (outcome.kind === 'failed') expect(outcome.message).not.toContain('[object')
  })

  // The server refuses a second publish, so the words only have to send the person to look first.
  it('does not say "not published" when the answer was lost (2027-01-02)', async () => {
    api.apiFetchRaw.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect((await publishReleaseRequest('r1')).kind).toBe('unknown')
    api.apiFetchRaw.mockResolvedValueOnce(new Response('<html>Gateway timeout</html>', { status: 504 }))
    const lost = await publishReleaseRequest('r1')
    expect(lost).toEqual({ kind: 'unknown', message: 'It may be published. Look at its status in the list before you press it again.' })
  })

  it('says it was not sent when there is no network', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    api.apiFetchRaw.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await publishReleaseRequest('r1')).toMatchObject({ kind: 'failed', message: expect.stringContaining('No connection') })
    online.mockRestore()
  })
})
