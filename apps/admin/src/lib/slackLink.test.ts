/**
 * ADR 0093: the console finishes a Slack link only after the member saw who
 * it connects. These calls are per person (scope 'none'), never cached, and a
 * used or expired link reads as one plain sentence.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('./supabase', () => api)

import { confirmSlackLink, listSlackLinks, previewSlackLink, removeSlackLink, SLACK_LINK_INVALID } from './slackLink'

beforeEach(() => api.apiFetch.mockReset())

describe('slackLink', () => {
  it('previews a link without linking it', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { slackTeamId: 'T0TEAM01', slackUserId: 'U0CLICKER', expiresAt: 'x' } })
    expect(await previewSlackLink('tok/en')).toEqual({ ok: true, preview: { slackTeamId: 'T0TEAM01', slackUserId: 'U0CLICKER', expiresAt: 'x' } })
    expect(api.apiFetch).toHaveBeenCalledWith('/v1/admin/slack/link?token=tok%2Fen', { method: 'GET', cache: 'no-store', scope: 'none' })
  })

  it('reads a used or expired link as one sentence', async () => {
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'LINK_INVALID', message: 'server words' } })
    expect(await previewSlackLink('t')).toEqual({ ok: false, message: SLACK_LINK_INVALID })
    expect(await confirmSlackLink('t')).toEqual({ ok: false, message: SLACK_LINK_INVALID })
  })

  it('confirms with a POST carrying only the token', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: {} })
    expect(await confirmSlackLink('tok')).toEqual({ ok: true })
    expect(api.apiFetch).toHaveBeenCalledWith('/v1/admin/slack/link', { method: 'POST', body: JSON.stringify({ token: 'tok' }), cache: 'no-store', scope: 'none' })
  })

  it('lists and unlinks', async () => {
    api.apiFetch.mockResolvedValueOnce({ ok: true, data: { links: [{ id: 'l1' }] } })
    expect(await listSlackLinks()).toEqual([{ id: 'l1' }])
    api.apiFetch.mockResolvedValueOnce({ ok: false, error: { message: 'boom' } })
    await expect(listSlackLinks()).rejects.toThrow('boom')
    api.apiFetch.mockResolvedValueOnce({ ok: true, data: { id: 'l1' } })
    expect(await removeSlackLink('l1')).toEqual({ ok: true })
    expect(api.apiFetch).toHaveBeenLastCalledWith('/v1/admin/slack/links/l1', { method: 'DELETE', cache: 'no-store', scope: 'none' })
  })
})
