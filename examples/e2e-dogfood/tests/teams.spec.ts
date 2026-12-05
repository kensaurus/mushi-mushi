/**
 * FILE: examples/e2e-dogfood/tests/teams.spec.ts
 * PURPOSE: Teams v1 smoke. Invites a teammate account from the test tenant,
 *          accepts in a second browser context, and verifies the roster.
 *
 * WHERE IT RUNS: on demand, against the local Supabase stack or a disposable
 * project, never in CI. By a 2026-09 decision there is no CI Supabase project,
 * and the CI e2e job stays opt-in (vars.ENABLE_E2E_CI). Run it with
 * VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
 * TEST_USER_EMAIL / TEST_USER_PASSWORD set; without
 * them it reports what is missing instead of running. The teammate is
 * teammate@example.com, made (or its password reset) through the service role
 * each run; TEAMMATE_EMAIL with KENSAURUS_TEST_PASSWORD use an existing account
 * instead. It writes rows (a test team, an invite, a membership, that user), so
 * never point it at production.
 */

import { type Browser, type Page, type APIRequestContext } from '@playwright/test'
import { expect, test, ALLOW_WRITES } from './fixtures'
import { createClient } from '@supabase/supabase-js'

const ADMIN_URL = process.env.MUSHI_ADMIN_URL ?? 'http://localhost:6464'
const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? ''
// supabase-js stores the session under sb-<first host label>-auth-token
// (the admin client sets no storageKey), so derive it from the URL.
const AUTH_STORAGE_KEY = `sb-${SUPABASE_URL ? new URL(SUPABASE_URL).hostname.split('.')[0] : 'unset'}-auth-token`
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY ?? ''
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
const TEST_USER_EMAIL = process.env.TEST_USER_EMAIL ?? ''
const TEST_USER_PASSWORD = process.env.TEST_USER_PASSWORD ?? ''
// An existing account when both are set; otherwise a fixture account this test makes for itself.
const OWN_TEAMMATE = !!process.env.TEAMMATE_EMAIL && !!process.env.KENSAURUS_TEST_PASSWORD
const TEAMMATE_EMAIL = OWN_TEAMMATE ? process.env.TEAMMATE_EMAIL! : 'teammate@example.com'
const TEAMMATE_PASSWORD = OWN_TEAMMATE ? process.env.KENSAURUS_TEST_PASSWORD! : `e2e-${crypto.randomUUID()}`

// Seeding goes through the service-role client on the tables themselves (as full-pdca.spec.ts
// does), never a SQL-running RPC. Built lazily: createClient throws on an empty key before the
// skip below could report what is missing.
const db = SERVICE_KEY && SUPABASE_URL
  ? createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
  : (null as unknown as ReturnType<typeof createClient>)

test.describe('Teams v1 invitations', () => {
  // It writes to the project (reports, fixes, invitations or a judge run): never against the
  // live console. fixtures.ts › E2E_ALLOW_WRITES is for a seeded local stack.
  test.skip(!ALLOW_WRITES, 'Writes to the project; set E2E_ALLOW_WRITES=1 against a seeded local stack')
  test.skip(
    !SUPABASE_URL || !SUPABASE_ANON_KEY || !SERVICE_KEY || !TEST_USER_EMAIL || !TEST_USER_PASSWORD,
    'Requires Supabase URL/anon/service keys, TEST_USER_*',
  )

  test('invites a teammate and accepts the invite in a second context', async ({ page, browser, request }) => {
    const owner = await loginViaRest(request, TEST_USER_EMAIL, TEST_USER_PASSWORD)
    if (!OWN_TEAMMATE) await ensureFixtureTeammate()
    const teammate = await loginViaRest(request, TEAMMATE_EMAIL, TEAMMATE_PASSWORD)
    const orgId = await seedOwnerOrg(owner.user.id)
    // A rerun starts clean: no pending invite or membership left from an earlier run.
    await cleanupInvite(orgId, teammate.user.id, TEAMMATE_EMAIL)
    try {
      await installSession(page, owner)
      // ?org= makes the seeded team the active org, not the owner's personal one.
      await page.goto(`${ADMIN_URL}/organization/members?org=${orgId}`, { waitUntil: 'networkidle' })

      await expect(page.getByRole('heading', { name: /members/i })).toBeVisible()
      await page.getByLabel(/email/i).fill(TEAMMATE_EMAIL)
      await page.getByLabel(/role/i).selectOption('admin')
      await page.getByRole('button', { name: /^invite$/i }).click()
      await expect(page.getByText(TEAMMATE_EMAIL)).toBeVisible()

      const token = await latestInviteToken(orgId, TEAMMATE_EMAIL)
      const teammatePage = await newAuthedPage(browser, teammate)
      await teammatePage.goto(`${ADMIN_URL}/invite/accept?token=${encodeURIComponent(token)}`, {
        waitUntil: 'networkidle',
      })
      await expect(teammatePage.getByText(/you're in/i)).toBeVisible()

      await page.reload({ waitUntil: 'networkidle' })
      await expect(page.getByText(TEAMMATE_EMAIL)).toBeVisible()
      await expect(page.getByText(/admin/i).first()).toBeVisible()
      // The accept really made the teammate an admin of this org.
      const { data: member, error } = await db.from('organization_members').select('role').eq('organization_id', orgId).eq('user_id', teammate.user.id).maybeSingle()
      expect(error).toBeNull()
      expect((member as { role?: string } | null)?.role).toBe('admin')
    } finally {
      await cleanupInvite(orgId, teammate.user.id, TEAMMATE_EMAIL)
    }
  })

  test('blocks invitations below Pro', async ({ page, request }) => {
    const owner = await loginViaRest(request, TEST_USER_EMAIL, TEST_USER_PASSWORD)
    const orgId = await seedOwnerOrg(owner.user.id, 'starter')
    await installSession(page, owner)
    await page.goto(`${ADMIN_URL}/organization/members?org=${orgId}`, { waitUntil: 'networkidle' })
    try {
      await expect(page.getByText(/teams require pro or enterprise/i)).toBeVisible()

      const api = await request.post(`${SUPABASE_URL}/functions/v1/api/v1/org/${orgId}/invitations`, {
        headers: {
          Authorization: `Bearer ${owner.access_token}`,
          'Content-Type': 'application/json',
        },
        data: { email: TEAMMATE_EMAIL, role: 'member' },
      })
      expect(api.status()).toBe(402)
    } finally {
      await setOrgPlan(orgId, 'pro')
    }
  })
})

interface LoginResult {
  access_token: string
  refresh_token: string
  user: { id: string; email?: string }
}

async function loginViaRest(request: APIRequestContext, email: string, password: string): Promise<LoginResult> {
  const res = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    data: { email, password },
  })
  expect(res.ok()).toBeTruthy()
  return (await res.json()) as LoginResult
}

async function installSession(page: Page, tokens: LoginResult): Promise<void> {
  await page.addInitScript((input) => {
    window.localStorage.setItem(
      input.storageKey,
      JSON.stringify({ access_token: input.access_token, refresh_token: input.refresh_token }),
    )
  }, { access_token: tokens.access_token, refresh_token: tokens.refresh_token, storageKey: AUTH_STORAGE_KEY })
}

async function newAuthedPage(browser: Browser, tokens: LoginResult): Promise<Page> {
  const context = await browser.newContext()
  const page = await context.newPage()
  await installSession(page, tokens)
  return page
}

/** The owner's own test team (one per owner, by slug), on the given plan, with them as owner. */
async function seedOwnerOrg(ownerId: string, plan = 'pro'): Promise<string> {
  const { data: org, error } = await db
    .from('organizations')
    .upsert({ slug: `e2e-${ownerId.slice(0, 8)}`, name: 'E2E Team', owner_id: ownerId, plan_id: plan, is_personal: false }, { onConflict: 'slug' })
    .select('id')
    .single()
  expect(error).toBeNull()
  const orgId = (org as { id: string }).id
  const { error: memberError } = await db
    .from('organization_members')
    .upsert({ organization_id: orgId, user_id: ownerId, role: 'owner' }, { onConflict: 'organization_id,user_id' })
  expect(memberError).toBeNull()
  return orgId
}

async function setOrgPlan(orgId: string, plan: string): Promise<void> {
  const { error } = await db.from('organizations').update({ plan_id: plan }).eq('id', orgId)
  expect(error).toBeNull()
}

async function latestInviteToken(orgId: string, email: string): Promise<string> {
  // email is citext: eq matches it whatever its case.
  const { data, error } = await db
    .from('invitations')
    .select('token')
    .eq('organization_id', orgId)
    .eq('email', email)
    .order('created_at', { ascending: false })
    .limit(1)
  expect(error).toBeNull()
  const token = (data as Array<{ token: string }> | null)?.[0]?.token
  expect(token).toBeTruthy()
  return token!
}

/** The fixture teammate exists, confirmed, with this run's password (a rerun resets it). */
async function ensureFixtureTeammate(): Promise<void> {
  const made = await db.auth.admin.createUser({ email: TEAMMATE_EMAIL, password: TEAMMATE_PASSWORD, email_confirm: true })
  if (!made.error) return
  const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 })
  expect(error).toBeNull()
  const existing = data.users.find((u) => u.email?.toLowerCase() === TEAMMATE_EMAIL)
  expect(existing, `could not make ${TEAMMATE_EMAIL}: ${made.error.message}`).toBeTruthy()
  const reset = await db.auth.admin.updateUserById(existing!.id, { password: TEAMMATE_PASSWORD, email_confirm: true })
  expect(reset.error).toBeNull()
}

/** Only this test's org: the teammate's membership and invitations elsewhere are left alone. */
async function cleanupInvite(orgId: string, teammateId: string, email: string): Promise<void> {
  const { error: memberError } = await db.from('organization_members').delete().eq('organization_id', orgId).eq('user_id', teammateId)
  expect(memberError).toBeNull()
  const { error } = await db.from('invitations').delete().eq('organization_id', orgId).eq('email', email)
  expect(error).toBeNull()
}
