// Tests for _shared/sentry-webhook-app-match.ts: which Sentry internal
// integration the Sentry card's "Fix it for me" rotates. It lives here, not
// beside the module, because deno-check.yml skips tests under _shared/.

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'

import {
  pickSentryAppForProject,
  webhookUrlTargetsProject,
  type SentryAppSummary,
} from '../../_shared/sentry-webhook-app-match.ts'

const PROJECT = '11111111-2222-4333-8444-555555555555'
const OTHER = '99999999-2222-4333-8444-555555555555'
const API = 'https://abc.supabase.co/functions/v1/api/v1/webhooks/sentry'

function app(slug: string, webhookUrl: string | null | undefined, status: string | null = 'internal'): SentryAppSummary {
  return { slug, status, webhookUrl }
}

Deno.test('no integrations, or none pointing at this project: NO_MATCH', () => {
  assertEquals(pickSentryAppForProject([], PROJECT), { ok: false, code: 'NO_MATCH' })
  assertEquals(pickSentryAppForProject([app('other', `${API}?projectId=${OTHER}`)], PROJECT), {
    ok: false,
    code: 'NO_MATCH',
  })
})

Deno.test('exactly one integration pointing at this project: its slug', () => {
  const apps = [app('other', `${API}?projectId=${OTHER}`), app('mushi-alerts', `${API}?projectId=${PROJECT}`)]
  assertEquals(pickSentryAppForProject(apps, PROJECT), { ok: true, slug: 'mushi-alerts' })
})

Deno.test('two integrations pointing at this project: MANY_MATCHES, no guess', () => {
  const apps = [app('a', `${API}?projectId=${PROJECT}`), app('b', `${API}/?projectId=${PROJECT.toUpperCase()}`)]
  assertEquals(pickSentryAppForProject(apps, PROJECT), { ok: false, code: 'MANY_MATCHES', slugs: ['a', 'b'] })
})

Deno.test('a different id that starts with this one does not match', () => {
  const longer = `${API}?projectId=${PROJECT}0`
  const otherParam = `${API}?other=${PROJECT}&projectId=${OTHER}`
  assertEquals(webhookUrlTargetsProject(longer, PROJECT), false)
  assertEquals(webhookUrlTargetsProject(otherParam, PROJECT), false)
  assertEquals(pickSentryAppForProject([app('x', longer), app('y', otherParam)], PROJECT), {
    ok: false,
    code: 'NO_MATCH',
  })
})

Deno.test('missing, empty or unparseable webhookUrl is skipped', () => {
  const apps = [
    app('none', undefined),
    app('null', null),
    app('empty', ''),
    app('junk', `not a url ${PROJECT}`),
    app('good', `${API}?projectId=${PROJECT}`),
  ]
  assertEquals(pickSentryAppForProject(apps, PROJECT), { ok: true, slug: 'good' })
})

Deno.test('the Seer webhook is a different integration and is left out', () => {
  const seer = `${API}/seer?projectId=${PROJECT}`
  assertEquals(webhookUrlTargetsProject(seer, PROJECT), false)
  assertEquals(pickSentryAppForProject([app('seer', seer), app('alerts', `${API}?projectId=${PROJECT}`)], PROJECT), {
    ok: true,
    slug: 'alerts',
  })
})

Deno.test('only internal integrations count', () => {
  const url = `${API}?projectId=${PROJECT}`
  const apps = [app('published', url, 'published'), app('unknown', url, null), { webhookUrl: url, status: 'internal' }]
  assertEquals(pickSentryAppForProject(apps, PROJECT), { ok: false, code: 'NO_MATCH' })
})
