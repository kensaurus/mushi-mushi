/**
 * FILE: sentry-tenant.test.ts
 * PURPOSE: The Sentry tenant guard (ADR 0076). On 2026-12-01 glot.it's Sentry
 *          webhook URL filed THE-WANTING-MIND-31 and HELP-HER-TAKE-PHOTO-W
 *          under glot.it: a Sentry internal integration posts every Sentry
 *          project's issues to the one URL, and nothing compared the issue's
 *          Sentry project with the Mushi project's. These pin where an issue
 *          goes (accept / route / drop), the safe fallbacks, the counts, and
 *          that the webhook routes call the guard before filing anything.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const t = await import('../../supabase/functions/_shared/sentry-tenant.ts')

const GLOT = '11111111-1111-4111-8111-111111111111'
const TWM = '22222222-2222-4222-8222-222222222222'
const HHTP = '33333333-3333-4333-8333-333333333333'

/** Payloads as Sentry documents them. */
const ISSUE_CREATED = {
  action: 'created',
  data: { issue: { id: '7874817615', title: 'RevenueCat error', project: { id: '42', slug: 'the-wanting-mind', name: 'the-wanting-mind' } } },
}
const ALERT_TRIGGERED = {
  action: 'triggered',
  data: {
    event: {
      issue_id: '7874537456',
      title: 'TypeError',
      project: 1,
      url: 'https://sentry.io/api/0/projects/kensaurus/help-her-take-photo/events/e4874d664c3540c1a32eab185f12c5ab/',
    },
  },
}

function dbFor(opts: { slugs?: { primary: string | null; extra?: string[] }; owners?: string[]; ownersError?: string }) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'project_settings' && q.op === 'select') {
      return { data: opts.slugs ? { sentry_project_slug: opts.slugs.primary, sentry_extra_project_slugs: opts.slugs.extra ?? [] } : null }
    }
    if (q.op === 'rpc' && q.table === 'sentry_project_owners') {
      if (opts.ownersError) return { data: null, error: { message: opts.ownersError } }
      return { data: (opts.owners ?? []).map((project_id) => ({ project_id })) }
    }
    return { data: null }
  })
}

describe('sentryProjectFromPayload', () => {
  it('reads data.issue.project.slug from an issue webhook', () => {
    expect(t.sentryProjectFromPayload(ISSUE_CREATED)).toEqual({ slug: 'the-wanting-mind', orgSlug: null })
  })

  it('reads the project slug (and org) from data.event.url on an issue-alert webhook, whose project is a number', () => {
    expect(t.sentryProjectFromPayload(ALERT_TRIGGERED)).toEqual({ slug: 'help-her-take-photo', orgSlug: 'kensaurus' })
  })

  it('reads a legacy user-feedback delivery’s project from the feedback', () => {
    expect(t.sentryProjectFromPayload({ action: 'created', data: { feedback: { message: 'x', project_slug: 'glot-it' } } })).toEqual({ slug: 'glot-it', orgSlug: null })
    expect(t.sentryProjectFromPayload({ action: 'created', data: { feedback: { project: { slug: 'Glot-It' } } } })).toEqual({ slug: 'glot-it', orgSlug: null })
  })

  it('says nothing when the payload names no project', () => {
    expect(t.sentryProjectFromPayload({ action: 'created', data: { feedback: { message: 'hi' } } })).toBeNull()
    expect(t.sentryProjectFromPayload(null)).toBeNull()
    expect(t.sentryProjectFromPayload({ data: { event: { url: 'https://sentry.io/organizations/x/issues/1/' } } })).toBeNull()
  })
})

describe('decideSentryTenant', () => {
  it('accepts the project’s own Sentry project (primary or extra)', () => {
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'glot-it', allowed: ['glot-it', 'glot-it-be'], owners: [] })).toMatchObject({ action: 'accept', reason: 'own_project' })
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'glot-it-be', allowed: ['glot-it', 'glot-it-be'], owners: [TWM] })).toMatchObject({ action: 'accept' })
  })

  it('routes an issue another Mushi project owns to that project', () => {
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'the-wanting-mind', allowed: ['glot-it'], owners: [TWM] })).toEqual({
      action: 'route',
      projectId: TWM,
      fromProjectId: GLOT,
      slug: 'the-wanting-mind',
    })
  })

  it('drops an issue nobody here owns, and one two projects both claim', () => {
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'stranger', allowed: ['glot-it'], owners: [] })).toMatchObject({ action: 'drop', reason: 'not_owned' })
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'shared', allowed: ['glot-it'], owners: [TWM, HHTP] })).toMatchObject({ action: 'drop', reason: 'ambiguous_owner' })
  })

  it('keeps a legitimate one-project setup working: no slug in the payload, or none configured', () => {
    expect(t.decideSentryTenant({ projectId: GLOT, slug: null, allowed: ['glot-it'], owners: [] })).toMatchObject({ action: 'accept', reason: 'no_slug_in_payload' })
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'anything', allowed: [], owners: [] })).toMatchObject({ action: 'accept', reason: 'no_slug_configured' })
    // Unless a sibling configured that slug: then it is that sibling's.
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'the-wanting-mind', allowed: [], owners: [TWM] })).toMatchObject({ action: 'route', projectId: TWM })
  })

  it('a slug saved with capitals is the same Sentry project, not dropped as invalid', async () => {
    expect(t.allowedSentryProjectSlugs(' Glot-It ', ['GLOT-IT-BE', 'glot-it', 'not a slug'])).toEqual(['glot-it', 'glot-it-be'])
    expect(t.normalizeSentryProjectSlug('Help-Her-Take-Photo')).toBe('help-her-take-photo')
    expect(t.normalizeSentryProjectSlug('has space')).toBeNull()
    // The payload slug is lowercased too, so the app's own issue is accepted with no owner lookup.
    const { db, queries } = dbFor({ slugs: { primary: 'The-Wanting-Mind' } })
    expect(await t.guardSentryDelivery(db, { projectId: TWM, payload: ISSUE_CREATED })).toMatchObject({ proceed: true, targetProjectId: TWM, routed: false })
    expect(findQueries(queries, 'sentry_project_owners', 'rpc')).toHaveLength(0)
  })

  it('sentry_project_owners compares slugs and org slugs lowercase on both sides', () => {
    const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261201160000_sentry_tenant_guard_verdicts_noise.sql'), 'utf8')
    const fn = sql.slice(sql.indexOf('create or replace function public.sentry_project_owners'), sql.indexOf('revoke all on function public.sentry_project_owners'))
    expect(fn).toContain('lower(btrim(p_sentry_project))')
    expect(fn).toContain('lower(btrim(ps.sentry_project_slug)) = wanted.slug')
    expect(fn).toContain('where lower(btrim(extra.s)) = wanted.slug')
    expect(fn).not.toMatch(/ps\.sentry_project_slug = p_sentry_project|p_sentry_project = any/)
    const helm = readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations/20261201160000_sentry_tenant_guard_verdicts_noise.sql'), 'utf8')
    expect(helm).toBe(sql)
  })

  it('never routes to the receiving project itself', () => {
    expect(t.decideSentryTenant({ projectId: GLOT, slug: 'x', allowed: ['glot-it'], owners: [GLOT] })).toMatchObject({ action: 'drop' })
  })
})

describe('guardSentryDelivery (the 2026-12-01 contamination)', () => {
  it('TWM’s issue posted to glot.it’s URL is filed under TWM, and counted on glot.it', async () => {
    const { db, queries } = dbFor({ slugs: { primary: 'glot-it' }, owners: [TWM] })
    const guard = await t.guardSentryDelivery(db, { projectId: GLOT, payload: ISSUE_CREATED })
    expect(guard).toEqual({ proceed: true, targetProjectId: TWM, sentryProjectSlug: 'the-wanting-mind', routed: true })
    const owners = findQueries(queries, 'sentry_project_owners', 'rpc')[0]
    expect(owners.payload).toEqual({ p_project_id: GLOT, p_sentry_project: 'the-wanting-mind' })
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')[0].payload).toEqual({ p_project_id: GLOT, p_reason: 'other_project_routed' })
  })

  it('an issue from a Sentry project no Mushi project owns is not filed, and is counted', async () => {
    const { db, queries } = dbFor({ slugs: { primary: 'glot-it' }, owners: [] })
    const guard = await t.guardSentryDelivery(db, { projectId: GLOT, payload: ALERT_TRIGGERED })
    expect(guard).toEqual({ proceed: false, sentryProjectSlug: 'help-her-take-photo', reason: 'not_owned' })
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')[0].payload).toEqual({ p_project_id: GLOT, p_reason: 'other_project_dropped' })
  })

  it('the project’s own issue proceeds with no owner lookup and no count', async () => {
    const { db, queries } = dbFor({ slugs: { primary: 'the-wanting-mind' } })
    const guard = await t.guardSentryDelivery(db, { projectId: TWM, payload: ISSUE_CREATED })
    expect(guard).toEqual({ proceed: true, targetProjectId: TWM, sentryProjectSlug: 'the-wanting-mind', routed: false })
    expect(findQueries(queries, 'sentry_project_owners', 'rpc')).toHaveLength(0)
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')).toHaveLength(0)
  })

  it('a Sentry-side resolve is routed or dropped without being counted', async () => {
    const { db, queries } = dbFor({ slugs: { primary: 'glot-it' }, owners: [] })
    const guard = await t.guardSentryDelivery(db, { projectId: GLOT, payload: ISSUE_CREATED, countable: false })
    expect(guard.proceed).toBe(false)
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')).toHaveLength(0)
  })

  it('before its migration (no sentry_project_owners yet) a delivery is never answered 503 forever', async () => {
    const missing = (slugs: { primary: string | null } | null) =>
      createFakeDb((q: FakeQuery) => {
        if (q.table === 'project_settings' && q.op === 'select') return { data: slugs ? { sentry_project_slug: slugs.primary, sentry_extra_project_slugs: [] } : null }
        if (q.op === 'rpc' && q.table === 'sentry_project_owners') return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.sentry_project_owners' } }
        return { data: null }
      })
    // An app with no slug configured accepts, as before.
    expect(await t.guardSentryDelivery(missing(null).db, { projectId: GLOT, payload: ISSUE_CREATED })).toMatchObject({ proceed: true, targetProjectId: GLOT })
    // A configured app drops another app's issue (200, counted).
    expect(await t.guardSentryDelivery(missing({ primary: 'glot-it' }).db, { projectId: GLOT, payload: ISSUE_CREATED })).toMatchObject({ proceed: false, reason: 'not_owned' })
  })
  // ADR 0120: 7874537456 (help her take photo) and 7874817615 (the-wanting-mind) were filed under glot.it
  // too on 2026-11-30, from deliveries that named no Sentry project. Sentry's API now says whose it is.
  it('a delivery that names no Sentry project is attributed by Sentry’s API, never by the webhook it arrived at', async () => {
    const noSlug = (id: string) => ({ action: 'created', data: { issue: { id, title: 'Error encountered while fetching Expo token' } } })
    const asked: string[] = []
    const lookupSlug = async (id: string) => {
      asked.push(id)
      return id === '7874537456' ? 'help-her-take-photo' : 'the-wanting-mind'
    }
    const hhtp = dbFor({ slugs: { primary: 'glot-it' }, owners: [HHTP] })
    expect(await t.guardSentryDelivery(hhtp.db, { projectId: GLOT, payload: noSlug('7874537456'), lookupSlug })).toEqual({
      proceed: true,
      targetProjectId: HHTP,
      sentryProjectSlug: 'help-her-take-photo',
      routed: true,
    })
    const twm = dbFor({ slugs: { primary: 'glot-it' }, owners: [TWM] })
    const alert = { action: 'triggered', data: { event: { issue_id: 7874817615, title: 'RevenueCatError' } } }
    expect(await t.guardSentryDelivery(twm.db, { projectId: GLOT, payload: alert, lookupSlug })).toMatchObject({ targetProjectId: TWM, routed: true })
    expect(asked).toEqual(['7874537456', '7874817615'])
    // The lookup is only for a payload that names no project, and a failed one decides as before.
    const own = dbFor({ slugs: { primary: 'the-wanting-mind' } })
    await t.guardSentryDelivery(own.db, { projectId: TWM, payload: ISSUE_CREATED, lookupSlug })
    expect(asked).toHaveLength(2)
    const failing = async () => {
      throw new Error('sentry down')
    }
    expect(await t.guardSentryDelivery(dbFor({ slugs: { primary: 'glot-it' } }).db, { projectId: GLOT, payload: noSlug('1'), lookupSlug: failing })).toMatchObject({ proceed: true, targetProjectId: GLOT })
    expect(t.sentryIssueIdFromPayload({ data: { issue: { id: 'abc' } } })).toBeNull()
  })

  it('throws when the owner lookup fails, so the route answers 503 and Sentry retries instead of misfiling', async () => {
    const { db } = dbFor({ slugs: { primary: 'glot-it' }, ownersError: 'boom' })
    await expect(t.guardSentryDelivery(db, { projectId: GLOT, payload: ISSUE_CREATED })).rejects.toThrow(/sentry_project_owners failed/)
  })
})

describe('sentryLinkIsOwn (writes back to Sentry)', () => {
  it('refuses a link whose stored Sentry project is not the project’s own', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    expect(await t.sentryLinkIsOwn(db, { projectId: GLOT, link: { external_id: '1', sentry_project_slug: 'the-wanting-mind' }, allowed: ['glot-it'] })).toBe(false)
    expect(await t.sentryLinkIsOwn(db, { projectId: GLOT, link: { external_id: '1', sentry_project_slug: 'glot-it' }, allowed: ['glot-it'] })).toBe(true)
  })

  it('looks an older link up once and stores the answer on the link', async () => {
    const { db, queries } = createFakeDb(() => ({ data: null }))
    const own = await t.sentryLinkIsOwn(db, {
      projectId: GLOT,
      link: { id: 'link-1', external_id: '7874817615', sentry_project_slug: null },
      allowed: ['glot-it'],
      lookupSlug: async () => 'the-wanting-mind',
    })
    expect(own).toBe(false)
    const stamp = findQueries(queries, 'report_external_issues', 'update')[0]
    expect(stamp.payload).toEqual({ sentry_project_slug: 'the-wanting-mind' })
  })

  it('fails open only when the project configured no Sentry project', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    expect(await t.sentryLinkIsOwn(db, { projectId: GLOT, link: { external_id: '1', sentry_project_slug: 'x' }, allowed: [] })).toBe(true)
  })

  it('fails closed when the issue’s project cannot be confirmed: a failed lookup, an empty answer, or no token', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    const unknown = async (lookupSlug?: (id: string) => Promise<string | null>) =>
      t.sentryLinkOwnership(db, { projectId: GLOT, link: { external_id: '1' }, allowed: ['glot-it'], lookupSlug })
    expect(await unknown(async () => { throw new Error('Sentry down') })).toBe('unknown')
    expect(await unknown(async () => null)).toBe('unknown')
    expect(await unknown(undefined)).toBe('unknown')
    expect(await t.sentryLinkIsOwn(db, { projectId: GLOT, link: { external_id: '1' }, allowed: ['glot-it'] })).toBe(false)
  })

  it('an issue Sentry no longer has (404) is gone, which lets the write path stamp it closed', async () => {
    const api = await import('../../supabase/functions/_shared/sentry-api.ts')
    const { db } = createFakeDb(() => ({ data: null }))
    const gone = await t.sentryLinkOwnership(db, {
      projectId: GLOT,
      link: { external_id: '1' },
      allowed: ['glot-it'],
      lookupSlug: async () => {
        throw new api.SentryApiError(404, 'Sentry GET → 404')
      },
    })
    expect(gone).toBe('gone')
  })
})

describe('wiring', () => {
  // The routes are tested end to end in sentry-webhook-route.test.ts. The Seer
  // poll's index.ts starts Deno.serve on import, so its wiring is read as text.
  it('the Seer poll keeps only issues of the polled Sentry project', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/sentry-seer-poll/index.ts'), 'utf8')
    expect(src).toMatch(/seerIssuesForProject\(\s*await fetchIssuesWithSeer/)
  })
})