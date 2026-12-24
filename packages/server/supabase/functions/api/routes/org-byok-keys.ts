/**
 * FILE: packages/server/supabase/functions/api/routes/org-byok-keys.ts
 * PURPOSE: An organization's AI keys, without an app (lead, 2026-12-05):
 *          GET    /v1/org/:id/byok/keys          the keys shared by the
 *                                                organization and its owners'
 *                                                keys for all apps;
 *          DELETE /v1/org/:id/byok/keys/:keyId   remove one.
 *
 *          A company organization with no apps had no console page for these,
 *          so a dead key there could only be removed with SQL. Another owner's
 *          key for all apps is removed here only when Mushi tests it now and
 *          the provider rejects it (byok-org-keys.ts), with an audit row first
 *          and an email to its owner.
 *
 *          Console only (jwtAuth): API keys never manage shared keys
 *          (ADR 0023). Served by api-loop; api forwards both paths.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { dbError } from '../shared.ts'
import { otherCopiesOfKey } from '../../_shared/byok-key-copies.ts'
import {
  auditOrgKeyRemoval,
  checkKeyDeadNow,
  emailKeyOwnerRemoved,
  orgKeyFilter,
  orgKeyProblem,
  orgKeyRemoval,
  type OrgKeyRow,
  type OrgKeyScope,
} from '../../_shared/byok-org-keys.ts'
import { providerName } from '../../_shared/provider-name.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY_COLUMNS =
  'id, provider_slug, label, priority, status, test_status, last_tested_at, key_hint, base_url, created_at, created_by, organization_id, owner_user_id, project_id, vault_secret_id'

type Db = ReturnType<typeof getServiceClient>

async function orgContext(db: Db, orgId: string, userId: string) {
  const [{ data: me }, { data: owners }, { data: org }, { count }] = await Promise.all([
    db.from('organization_members').select('role').eq('organization_id', orgId).eq('user_id', userId).maybeSingle(),
    db.from('organization_members').select('user_id').eq('organization_id', orgId).eq('role', 'owner'),
    db.from('organizations').select('id, name, slug').eq('id', orgId).maybeSingle(),
    db.from('projects').select('id', { count: 'exact', head: true }).eq('organization_id', orgId),
  ])
  const role = (me as { role?: string } | null)?.role ?? null
  const scope: OrgKeyScope = { organizationId: orgId, ownerUserIds: ((owners ?? []) as Array<{ user_id: string }>).map((o) => o.user_id) }
  const o = org as { name?: string | null; slug?: string | null } | null
  return { role, scope, name: o?.name ?? 'this organization', slug: o?.slug ?? null, apps: count ?? 0 }
}

export function registerOrgByokKeyRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/org/:id/byok/keys', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgId = c.req.param('id')!
    if (!UUID_RE.test(orgId)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'The request is missing something or has a value that is not allowed.' } }, 400)
    const db = getServiceClient()
    const ctx = await orgContext(db, orgId, userId)
    // Not a member: the organization does not exist for this person.
    if (!ctx.role) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)
    const { data, error } = await db.from('byok_keys').select(KEY_COLUMNS).or(orgKeyFilter(ctx.scope)).order('priority', { ascending: true }).limit(200)
    if (error) return dbError(c, error)
    const keys = ((data ?? []) as Array<OrgKeyRow & Record<string, unknown>>).map((k) => ({
      id: k.id,
      provider: k.provider_slug,
      providerName: providerName(k.provider_slug),
      label: (k.label as string | null) ?? null,
      keyHint: k.key_hint ?? null,
      status: k.status,
      testStatus: k.test_status ?? null,
      lastTestedAt: k.last_tested_at ?? null,
      lastError: orgKeyProblem(k as { status?: string | null; test_status?: string | null }),
      scope: k.owner_user_id ? 'universal' : 'organization',
      ownedByMe: !!k.owner_user_id && k.owner_user_id === userId,
      removal: orgKeyRemoval(k, ctx.scope, { userId, role: ctx.role }),
      createdAt: k.created_at ?? null,
    }))
    return c.json({ ok: true, data: { organization: { id: orgId, name: ctx.name, slug: ctx.slug, apps: ctx.apps }, role: ctx.role, keys } })
  })

  app.delete('/v1/org/:id/byok/keys/:keyId', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgId = c.req.param('id')!
    const keyId = c.req.param('keyId')!
    if (!UUID_RE.test(orgId) || !UUID_RE.test(keyId)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'The request is missing something or has a value that is not allowed.' } }, 400)
    const db = getServiceClient()
    const ctx = await orgContext(db, orgId, userId)
    if (!ctx.role) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)
    const { data: found, error: readError } = await db.from('byok_keys').select(KEY_COLUMNS).eq('id', keyId).or(orgKeyFilter(ctx.scope)).maybeSingle()
    if (readError) return dbError(c, readError)
    const row = found as OrgKeyRow | null
    if (!row) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)

    const removal = orgKeyRemoval(row, ctx.scope, { userId, role: ctx.role })
    if (removal === 'no') {
      const message = row.owner_user_id
        ? "This is another owner's key for all of their apps. An owner or admin can remove it only once it stops working."
        : 'This key is shared by every app in the organization. Only an owner or admin can remove it.'
      return c.json({ ok: false, error: { code: 'NOT_ALLOWED', message } }, 403)
    }

    let deadDetail: string | null = null
    if (removal === 'if_dead') {
      const check = await checkKeyDeadNow(db, row)
      if (!check.dead) {
        const message =
          check.code === 'KEY_STILL_WORKS'
            ? `Mushi Mushi tested this key just now and ${providerName(row.provider_slug)} accepted it. A working key for all apps can only be removed by its owner.`
            : `Mushi Mushi could not confirm this key is dead (${check.detail}). Nothing was removed. Try again later, or ask its owner.`
        return c.json({ ok: false, error: { code: check.code, message } }, check.code === 'KEY_STILL_WORKS' ? 409 : 503)
      }
      deadDetail = check.detail
    }

    // Audit first (ADR 0090): no removal without its record.
    const auditError = await auditOrgKeyRemoval(db, {
      organizationId: orgId,
      provider: row.provider_slug,
      actorUserId: userId,
      meta: {
        keyId,
        scope: row.owner_user_id ? 'universal' : 'organization',
        ...(removal === 'if_dead' ? { removedDeadKeyOf: row.owner_user_id, testDetail: deadDetail } : {}),
      },
    })
    if (auditError) {
      return c.json({ ok: false, error: { code: 'AUDIT_UNAVAILABLE', message: 'Nothing was removed. Mushi Mushi could not record this change in the audit log. Try again in a minute.' } }, 503)
    }

    const { error } = await db.from('byok_keys').delete().eq('id', keyId).or(orgKeyFilter(ctx.scope))
    if (error) return dbError(c, error)
    // Delete the secret only if nothing else holds it (same as the app route).
    await db.rpc('vault_delete_secret_if_unused', { secret_id: row.vault_secret_id })
    const alsoSavedIn = await otherCopiesOfKey(db, row.vault_secret_id, keyId, userId)

    let ownerEmailed: boolean | null = null
    if (removal === 'if_dead' && row.owner_user_id) {
      ownerEmailed = await emailKeyOwnerRemoved(db, {
        ownerUserId: row.owner_user_id,
        actorUserId: userId,
        organizationName: ctx.name,
        provider: row.provider_slug,
        keyHint: row.key_hint ?? null,
        detail: deadDetail ?? 'the provider rejected the key',
      })
    }
    return c.json({ ok: true, data: { removed: true, keyId, alsoSavedIn, ...(ownerEmailed === null ? {} : { ownerEmailed }) } })
  })
}
