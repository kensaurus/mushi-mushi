/**
 * FILE: apps/admin/src/lib/slackLink.ts
 * PURPOSE: Link a Slack user to your Mushi account (ADR 0093). Buttons in
 *          Slack act only for a linked member, as that member. The Slack user
 *          gets a one-time link by pressing any Mushi button in Slack; this
 *          page shows who it connects and links it once you confirm.
 */
import { apiFetch } from './supabase'

export interface SlackLinkPreview {
  slackTeamId: string
  slackUserId: string
  expiresAt: string
}

export interface SlackLink {
  id: string
  slackTeamId: string
  slackUserId: string
  linkedAt: string
}

export const SLACK_LINK_INVALID =
  'This link was already used or has expired. Press the button in Slack again to get a new one.'

export const SLACK_LINKS_EMPTY = 'No Slack account is linked. Press any Mushi Mushi button in Slack to get a link.'

export async function previewSlackLink(token: string): Promise<{ ok: true; preview: SlackLinkPreview } | { ok: false; message: string }> {
  const res = await apiFetch<SlackLinkPreview>(`/v1/admin/slack/link?token=${encodeURIComponent(token)}`, {
    method: 'GET',
    cache: 'no-store',
    scope: 'none',
  })
  if (!res.ok || !res.data) return { ok: false, message: res.error?.code === 'LINK_INVALID' ? SLACK_LINK_INVALID : (res.error?.message ?? SLACK_LINK_INVALID) }
  return { ok: true, preview: res.data }
}

export async function confirmSlackLink(token: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const res = await apiFetch<{ slackTeamId: string; slackUserId: string }>('/v1/admin/slack/link', {
    method: 'POST',
    body: JSON.stringify({ token }),
    cache: 'no-store',
    scope: 'none',
  })
  if (!res.ok) return { ok: false, message: res.error?.code === 'LINK_INVALID' ? SLACK_LINK_INVALID : (res.error?.message ?? 'Could not link. Try again.') }
  return { ok: true }
}

export async function listSlackLinks(): Promise<SlackLink[]> {
  const res = await apiFetch<{ links: SlackLink[] }>('/v1/admin/slack/links', { method: 'GET', cache: 'no-store', scope: 'none' })
  if (!res.ok || !res.data) throw new Error(res.error?.message ?? 'Could not read linked Slack accounts.')
  return res.data.links
}

export async function removeSlackLink(id: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const res = await apiFetch<{ id: string }>(`/v1/admin/slack/links/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    cache: 'no-store',
    scope: 'none',
  })
  return res.ok ? { ok: true } : { ok: false, message: res.error?.message ?? 'Could not unlink. Try again.' }
}
