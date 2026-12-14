/**
 * FILE: packages/server/supabase/functions/_shared/slack-identity.ts
 * PURPOSE: A Slack button acts only for a Mushi member (ADR 0093, item 6).
 *
 * Slack proves who clicked (a signed request carries the Slack user and
 * workspace), but a Slack user is not a Mushi member. So every button that
 * changes something (Dispatch fix, Resolve, Dismiss, Approve, …) first maps
 * the Slack user to the member they linked, checks that member's role on the
 * project, and then runs as that member. Nothing runs for an unlinked Slack
 * user, a workspace the project is not connected to, a non-member or a viewer.
 *
 * Linking (the Slack user starts it, the member finishes it):
 *   1. An unlinked click answers, only to that Slack user, with a one-time
 *      console link (15 minutes). Only a sha256 of its token is stored.
 *   2. A signed-in member opens it. The console shows which Slack user and
 *      workspace will act as them, and they confirm.
 *   3. The API redeems the token once (compare-and-swap on used_at) and
 *      stores slack_user_links (workspace, Slack user) → member.
 *
 * Every read fails closed: when a link or a role cannot be read, the click is
 * refused, never run as nobody.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export const SLACK_LINK_TTL_MS = 15 * 60_000
/** How many link requests one Slack user may make in an hour. */
export const SLACK_LINK_HOURLY_CAP = 10

export type MemberRole = 'owner' | 'admin' | 'member' | 'viewer'

/** Roles that may press a button that changes something. Viewers only read. */
export const SLACK_ACTING_ROLES: readonly MemberRole[] = ['owner', 'admin', 'member']

export interface SlackActor {
  teamId: string | null
  slackUserId: string | null
}

export type SlackRefusal =
  | 'no_identity'
  | 'wrong_workspace'
  | 'not_linked'
  | 'not_member'
  | 'role'
  | 'unavailable'

export type SlackMemberResult =
  | { ok: true; userId: string; role: MemberRole }
  | { ok: false; reason: SlackRefusal; message: string }

const SLACK_ID_RE = /^[A-Z][A-Z0-9]{2,30}$/
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const MISSING = new Set(['42P01', 'PGRST205', 'PGRST202', '42883'])

/** The Slack user and workspace of an interaction. Enterprise Grid puts the workspace on the user. */
export function slackActorOf(payload: { user?: { id?: string; team_id?: string } | null; team?: { id?: string } | null }): SlackActor {
  const slackUserId = payload.user?.id ?? null
  const teamId = payload.user?.team_id ?? payload.team?.id ?? null
  return {
    slackUserId: slackUserId && SLACK_ID_RE.test(slackUserId) ? slackUserId : null,
    teamId: teamId && SLACK_ID_RE.test(teamId) ? teamId : null,
  }
}

function base64Url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 32 random bytes, base64url (43 characters). */
export function newSlackLinkToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)))
}

export function isSlackLinkToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_RE.test(token)
}

/** The console page that finishes a link. */
export function slackLinkUrl(adminBaseUrl: string | null | undefined, token: string): string | null {
  const base = (adminBaseUrl ?? '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(base)) return null
  return `${base}/slack/link?token=${encodeURIComponent(token)}`
}

export type CreateLinkResult =
  | { ok: true; token: string; expiresAt: string }
  | { ok: false; reason: 'rate_limited' | 'unavailable' }

/** Store a one-time link request for this Slack user; the token itself is returned once and never stored. */
export async function createSlackLinkRequest(
  db: SupabaseClient,
  actor: { teamId: string; slackUserId: string },
  now: Date = new Date(),
): Promise<CreateLinkResult> {
  const hourAgo = new Date(now.getTime() - 60 * 60_000).toISOString()
  const { count, error: countErr } = await db
    .from('slack_link_requests')
    .select('id', { count: 'exact', head: true })
    .eq('slack_team_id', actor.teamId)
    .eq('slack_user_id', actor.slackUserId)
    .gt('created_at', hourAgo)
  if (countErr) return { ok: false, reason: 'unavailable' }
  if ((count ?? 0) >= SLACK_LINK_HOURLY_CAP) return { ok: false, reason: 'rate_limited' }
  const token = newSlackLinkToken()
  const expiresAt = new Date(now.getTime() + SLACK_LINK_TTL_MS).toISOString()
  const { error } = await db.from('slack_link_requests').insert({
    token_hash: await sha256Hex(token),
    slack_team_id: actor.teamId,
    slack_user_id: actor.slackUserId,
    created_at: now.toISOString(),
    expires_at: expiresAt,
  })
  if (error) return { ok: false, reason: 'unavailable' }
  return { ok: true, token, expiresAt }
}

export interface SlackLinkPreview {
  teamId: string
  slackUserId: string
  expiresAt: string
}

/** What a link would connect, for the console to show before the member confirms. Null when used, expired or unknown. */
export async function previewSlackLinkRequest(db: SupabaseClient, token: string, now: Date = new Date()): Promise<SlackLinkPreview | null> {
  if (!isSlackLinkToken(token)) return null
  const { data, error } = await db
    .from('slack_link_requests')
    .select('slack_team_id, slack_user_id, expires_at, used_at')
    .eq('token_hash', await sha256Hex(token))
    .maybeSingle()
  if (error) throw new Error(`slack link read failed: ${error.message}`)
  const row = data as { slack_team_id: string; slack_user_id: string; expires_at: string; used_at: string | null } | null
  if (!row || row.used_at || Date.parse(row.expires_at) <= now.getTime()) return null
  return { teamId: row.slack_team_id, slackUserId: row.slack_user_id, expiresAt: row.expires_at }
}

export type RedeemResult =
  | { ok: true; teamId: string; slackUserId: string; replacedUserId: string | null }
  | { ok: false; reason: 'invalid' | 'unavailable' }

/**
 * Use a link once for `userId`. The compare-and-swap on used_at means two
 * redemptions of the same link link at most one member.
 */
export async function redeemSlackLinkRequest(
  db: SupabaseClient,
  token: string,
  userId: string,
  now: Date = new Date(),
): Promise<RedeemResult> {
  if (!isSlackLinkToken(token)) return { ok: false, reason: 'invalid' }
  const { data, error } = await db
    .from('slack_link_requests')
    .update({ used_at: now.toISOString(), used_by: userId })
    .eq('token_hash', await sha256Hex(token))
    .is('used_at', null)
    .gt('expires_at', now.toISOString())
    .select('slack_team_id, slack_user_id')
  if (error) return { ok: false, reason: 'unavailable' }
  const row = (Array.isArray(data) ? data[0] : null) as { slack_team_id: string; slack_user_id: string } | null
  if (!row) return { ok: false, reason: 'invalid' }

  const { data: prior, error: priorErr } = await db
    .from('slack_user_links')
    .select('user_id')
    .eq('slack_team_id', row.slack_team_id)
    .eq('slack_user_id', row.slack_user_id)
    .maybeSingle()
  if (priorErr) return { ok: false, reason: 'unavailable' }
  const priorUser = (prior as { user_id?: string } | null)?.user_id ?? null
  const { error: upErr } = await db.from('slack_user_links').upsert(
    {
      slack_team_id: row.slack_team_id,
      slack_user_id: row.slack_user_id,
      user_id: userId,
      linked_at: now.toISOString(),
    },
    { onConflict: 'slack_team_id,slack_user_id' },
  )
  if (upErr) return { ok: false, reason: 'unavailable' }
  return { ok: true, teamId: row.slack_team_id, slackUserId: row.slack_user_id, replacedUserId: priorUser && priorUser !== userId ? priorUser : null }
}

export interface SlackLinkRow {
  id: string
  slack_team_id: string
  slack_user_id: string
  linked_at: string
}

export async function listSlackLinks(db: SupabaseClient, userId: string): Promise<SlackLinkRow[]> {
  const { data, error } = await db
    .from('slack_user_links')
    .select('id, slack_team_id, slack_user_id, linked_at')
    .eq('user_id', userId)
    .order('linked_at', { ascending: false })
  if (error) throw new Error(`slack links read failed: ${error.message}`)
  return (data ?? []) as SlackLinkRow[]
}

/** Remove one of the member's own links. Null when it is not theirs. */
export async function unlinkSlackUser(db: SupabaseClient, userId: string, linkId: string): Promise<SlackLinkRow | null> {
  const { data, error } = await db
    .from('slack_user_links')
    .delete()
    .eq('id', linkId)
    .eq('user_id', userId)
    .select('id, slack_team_id, slack_user_id, linked_at')
  if (error) throw new Error(`slack unlink failed: ${error.message}`)
  return ((Array.isArray(data) ? data[0] : null) as SlackLinkRow | null) ?? null
}

/** The member's role on a project, by the same rule as the console (project_access_role). Throws when it cannot be read. */
async function projectRole(db: SupabaseClient, userId: string, projectId: string): Promise<MemberRole | null> {
  const { data, error } = await db.rpc('project_access_role', { p_user_id: userId, p_project_id: projectId })
  if (error) throw new Error(`project_access_role failed: ${error.message}`)
  return typeof data === 'string' && (['owner', 'admin', 'member', 'viewer'] as string[]).includes(data) ? (data as MemberRole) : null
}

/**
 * The member a Slack click acts as on this project, or why it is refused.
 * `allowed` is the roles that may do this action (default: not viewers).
 */
export async function slackMemberForProject(
  db: SupabaseClient,
  actor: SlackActor,
  projectId: string,
  allowed: readonly MemberRole[] = SLACK_ACTING_ROLES,
): Promise<SlackMemberResult> {
  if (!actor.teamId || !actor.slackUserId) {
    return { ok: false, reason: 'no_identity', message: 'Slack did not say who clicked, so nothing was done.' }
  }
  try {
    // The workspace must be the one this project connected (when it connected one).
    const { data: settings, error: setErr } = await db
      .from('project_settings')
      .select('slack_team_id')
      .eq('project_id', projectId)
      .maybeSingle()
    if (setErr) throw new Error(setErr.message)
    const projectTeam = (settings as { slack_team_id?: string | null } | null)?.slack_team_id ?? null
    if (projectTeam && projectTeam !== actor.teamId) {
      return { ok: false, reason: 'wrong_workspace', message: 'This app is connected to a different Slack workspace, so nothing was done.' }
    }

    const { data: link, error: linkErr } = await db
      .from('slack_user_links')
      .select('user_id')
      .eq('slack_team_id', actor.teamId)
      .eq('slack_user_id', actor.slackUserId)
      .maybeSingle()
    if (linkErr) {
      if (MISSING.has(String((linkErr as { code?: string }).code ?? ''))) {
        return { ok: false, reason: 'not_linked', message: 'Link your Slack account to Mushi Mushi first.' }
      }
      throw new Error(linkErr.message)
    }
    const userId = (link as { user_id?: string } | null)?.user_id
    if (!userId) return { ok: false, reason: 'not_linked', message: 'Link your Slack account to Mushi Mushi first.' }

    const role = await projectRole(db, userId, projectId)
    if (!role) {
      return { ok: false, reason: 'not_member', message: 'Your linked Mushi Mushi account is not a member of this app, so nothing was done.' }
    }
    if (!(allowed as readonly string[]).includes(role)) {
      return { ok: false, reason: 'role', message: `Your Mushi Mushi role on this app (${role}) cannot do this. Ask an owner or admin.` }
    }
    return { ok: true, userId, role }
  } catch {
    return { ok: false, reason: 'unavailable', message: 'Mushi Mushi could not check who you are right now, so nothing was done. Try again in a minute.' }
  }
}

/**
 * The ephemeral answer to a refused click. An unlinked Slack user also gets a
 * one-time link (only they see it).
 */
export async function slackRefusalText(
  db: SupabaseClient,
  actor: SlackActor,
  refusal: { reason: SlackRefusal; message: string },
  adminBaseUrl: string | null | undefined,
  now: Date = new Date(),
): Promise<string> {
  if (refusal.reason !== 'not_linked' || !actor.teamId || !actor.slackUserId) return `:no_entry: ${refusal.message}`
  const created = await createSlackLinkRequest(db, { teamId: actor.teamId, slackUserId: actor.slackUserId }, now)
  if (!created.ok) {
    return created.reason === 'rate_limited'
      ? ':no_entry: Link your Slack account to Mushi Mushi first. Too many links were asked for in the last hour; try again later.'
      : ':no_entry: Link your Slack account to Mushi Mushi first. Mushi Mushi could not make a link right now; try again in a minute.'
  }
  const url = slackLinkUrl(adminBaseUrl, created.token)
  if (!url) return ':no_entry: Link your Slack account to Mushi Mushi first. Ask your Mushi Mushi admin to set the console address (ADMIN_BASE_URL).'
  return `:link: Buttons in Slack act as your Mushi Mushi account, so link it first: <${url}|Link my Slack account>. The link works once, for 15 minutes. Then press the button again.`
}
