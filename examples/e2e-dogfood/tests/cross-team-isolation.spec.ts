/**
 * Cross-team isolation on the live API, read-only.
 *
 * TEST_OUTSIDER_* is an account in its own team, with no access to the
 * owner's apps. Signed in as it, the console API must not list, open or read
 * another team's project. The QA account (a member of the owner's team) is
 * the control: the same project and report are visible to it.
 *
 * Every call here is a GET. Messages carry status codes and counts only.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from './fixtures'
import { E2E_PROJECT_ID } from './admin-polish.helpers'
import { API_URL } from './writer'
import { FUNCTION_REGION, noteBackendStatus, takeToken } from './live-guard'

const SUPABASE_URL = (process.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '')
const ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY ?? ''
const QA = { email: process.env.TEST_USER_EMAIL ?? '', password: process.env.TEST_USER_PASSWORD ?? '' }
const OUTSIDER = {
  email: process.env.TEST_OUTSIDER_EMAIL ?? '',
  password: process.env.TEST_OUTSIDER_PASSWORD ?? '',
}

/** A console API GET through the live guard: paced, in the database's region, 5xx watched. */
async function get(request: APIRequestContext, url: string, headers: Record<string, string>) {
  await takeToken()
  const res = await request.get(url, { headers: { ...headers, 'x-region': FUNCTION_REGION } })
  noteBackendStatus(res.status(), new URL(url).pathname)
  return res
}

async function token(request: APIRequestContext, who: { email: string; password: string }, label: string) {
  await takeToken()
  const res = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    data: who,
  })
  expect(res.ok(), `${label} sign-in (HTTP ${res.status()})`).toBeTruthy()
  return ((await res.json()) as { access_token: string }).access_token
}

async function projectIds(request: APIRequestContext, jwt: string): Promise<string[]> {
  const res = await get(request, `${API_URL}/v1/admin/projects`, { Authorization: `Bearer ${jwt}` })
  expect(res.ok(), `GET /v1/admin/projects (HTTP ${res.status()})`).toBeTruthy()
  const body = (await res.json()) as { data?: { projects?: Array<{ id: string }> } }
  return (body.data?.projects ?? []).map((p) => p.id)
}

test.describe('Cross-team isolation (outsider account, read-only)', { tag: '@live' }, () => {
  test.skip(
    !SUPABASE_URL || !ANON_KEY || !QA.email || !QA.password || !OUTSIDER.email || !OUTSIDER.password,
    'VITE_SUPABASE_*, TEST_USER_* and TEST_OUTSIDER_* required',
  )

  test("an outsider can't list, open or read another team's app", async ({ request }) => {
    const qa = await token(request, QA, 'QA')
    const outsider = await token(request, OUTSIDER, 'outsider')

    // Control: the QA account sees the project and one of its reports.
    expect(await projectIds(request, qa), 'QA account lists the project').toContain(E2E_PROJECT_ID)
    const list = await get(request, `${API_URL}/v1/admin/reports?limit=1`, {
      Authorization: `Bearer ${qa}`,
      'X-Mushi-Project-Id': E2E_PROJECT_ID,
    })
    expect(list.ok(), `QA report list (HTTP ${list.status()})`).toBeTruthy()
    const listBody = (await list.json()) as { data?: { reports?: Array<{ id: string }> } | Array<{ id: string }> }
    const rows = Array.isArray(listBody.data) ? listBody.data : (listBody.data?.reports ?? [])
    const reportId = rows[0]?.id ?? null

    // The outsider: not listed, header-scoped reads refused or empty, the report 404s.
    expect(await projectIds(request, outsider), 'outsider lists the project').not.toContain(E2E_PROJECT_ID)

    const scoped = await get(request, `${API_URL}/v1/admin/reports?limit=5`, {
      Authorization: `Bearer ${outsider}`,
      'X-Mushi-Project-Id': E2E_PROJECT_ID,
    })
    if (scoped.ok()) {
      const body = (await scoped.json()) as { data?: { reports?: unknown[] } | unknown[] }
      const leaked = Array.isArray(body.data) ? body.data : (body.data?.reports ?? [])
      expect(leaked.length, "outsider read rows of another team's app").toBe(0)
    } else {
      expect([400, 403, 404], `outsider scoped list (HTTP ${scoped.status()})`).toContain(scoped.status())
    }

    if (reportId) {
      const one = await get(request, `${API_URL}/v1/admin/reports/${reportId}`, { Authorization: `Bearer ${outsider}` })
      expect([403, 404], `outsider report read (HTTP ${one.status()})`).toContain(one.status())
    }
  })
})
