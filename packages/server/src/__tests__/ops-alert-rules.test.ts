/**
 * FILE: ops-alert-rules.test.ts
 * PURPOSE: ADR 0120, one incident = one Slack message, on the in-memory fake
 *          database with Slack stubbed:
 *            - dedup/grouping: a repeat edits its incident's message, posts nothing;
 *            - flapping: down → up → down inside the reopen window is ONE message
 *              (the 2026-12-02..05 campjo case: 248 posts for one cause);
 *            - a release on a day its app already posted edits that day's message;
 *            - a successful deploy resolves the app's open "deploy failed";
 *            - warnings wait for the daily digest (one message, once a day);
 *            - quiet hours hold non-urgent alerts until they end;
 *            - escalation: once, only after the threshold, never when acknowledged or resolved;
 *            - ONE primary call to action, and the status line;
 *            - legacy settings (before 20261205600000) keep the old behaviour
 *              (ops-events.test.ts covers it).
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
const { notified } = vi.hoisted(() => ({ notified: [] as Array<Record<string, unknown>> }))
vi.mock('../../supabase/functions/_shared/operator-notify.ts', () => ({ notifyOperator: async (a: Record<string, unknown>) => (notified.push(a), 1) }))

const { deliverOpsEvent, recordOpsEvent } = await import('../../supabase/functions/_shared/ops-events.ts')
const { buildOpsMessage } = await import('../../supabase/functions/_shared/ops-format.ts')
const { escalationWaits, holdFor, inQuietHours, localParts, opsStatusLine, rulesFrom, startOfLocalDay, LEGACY_RULES } = await import('../../supabase/functions/_shared/ops-rules.ts')
const { buildOpsDigest, digestDue, escalationMention, escalationReason, runOpsSweep, weeklyDue } = await import('../../supabase/functions/api/routes/ops-sweep.ts')
const { teamCardHeldForSource } = await import('../../supabase/functions/_shared/team-card-gate.ts')
const { makeFakeDb } = await import('./__stubs__/fake-supabase.ts')

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const P1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const T0 = Date.parse('2026-12-03T00:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000)
const iso = (min: number) => at(min).toISOString()

function settings(over: Record<string, unknown> = {}) {
  return {
    organization_id: ORG,
    enabled: true,
    team_id: 'T0123',
    bot_user_id: 'U0BOT',
    bot_token_secret_id: 'vault-bot',
    signing_secret_id: 'vault-sign',
    payments_webhook_secret_id: null,
    releases_webhook_secret_id: null,
    alerts_webhook_secret_id: null,
    channel_payments: 'C0PAY',
    channel_releases: 'C0REL',
    channel_alerts: 'C0ALR',
    command: '/kensaurus',
    icon_base_url: null,
    // The rules columns (20261205600000).
    release_mode: 'daily',
    warn_delivery: 'post',
    digest_hour: 9,
    timezone: 'UTC',
    quiet_start_hour: null,
    quiet_end_hour: null,
    escalate_after_min: null,
    escalate_to: null,
    reopen_window_min: 360,
    last_digest_at: null,
    ...over,
  }
}

function setup(over: Record<string, unknown> = {}, seed: Record<string, Record<string, unknown>[]> = {}) {
  const db = makeFakeDb(
    {
      projects: [{ id: P1, organization_id: ORG, name: 'Tsumagoi', slug: 'tsumagoi', icon_url: null }],
      ops_slack_settings: [settings(over)],
      ...seed,
    },
    {
      autoId: true,
      partialUniques: { ops_events: { keys: ['organization_id', 'project_id', 'dedupe_key'], where: (r) => r.dedupe_key != null } },
      rpc: (fn, args) => (fn === 'vault_get_secret' ? ({ 'vault-bot': 'xoxb-test-token' } as Record<string, string>)[String(args.secret_id)] ?? null : null), // check-no-secrets: ignore-line — fixture
    },
  )
  const calls: Array<{ method: string; body: Record<string, any> }> = []
  let tsSeq = 100
  let clock = at(0)
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    const method = String(url).split('/').pop() ?? ''
    calls.push({ method, body })
    return new Response(JSON.stringify({ ok: true, ts: `${tsSeq++}.0001`, channel: body.channel }), { status: 200 })
  }) as unknown as typeof fetch
  const deps = { fetchImpl, now: () => clock, adminBaseUrl: 'https://mushi.test', sleep: async () => {} }
  const setClock = (d: Date) => {
    clock = d
  }
  async function send(input: Record<string, unknown>, minute: number) {
    setClock(at(minute))
    const r = await recordOpsEvent(db as never, { organizationId: ORG, projectId: P1, input: { occurredAt: iso(minute), ...input } as never }, deps)
    if (r.status !== 'created') throw new Error(`not created: ${r.status}`)
    const res = await deliverOpsEvent(db as never, r.event, deps)
    return { res, row: () => db.table('ops_events').find((e) => e.id === r.event.id)! }
  }
  const posts = () => calls.filter((c) => c.method === 'chat.postMessage')
  const topPosts = () => posts().filter((c) => !c.body.thread_ts)
  const edits = () => calls.filter((c) => c.method === 'chat.update')
  return { db, calls, deps, send, posts, topPosts, edits, setClock }
}

const down = { category: 'alerts', severity: 'urgent', kind: 'service.down', title: 'campjo-availability-sync stopped on the NUC', threadKey: 'nuc:campjo' }
const up = { category: 'alerts', severity: 'resolved', kind: 'service.recovered', title: 'campjo-availability-sync is running again', threadKey: 'nuc:campjo' }

describe('dedup and grouping: one incident is one message', () => {
  it('a repeat edits the incident message (status "Still open"), and posts nothing new', async () => {
    const t = setup()
    const first = await t.send({ ...down, dedupeKey: 'd1' }, 0)
    const again = await t.send({ ...down, dedupeKey: 'd2' }, 5)
    const third = await t.send({ ...down, dedupeKey: 'd3' }, 10)
    expect(t.topPosts()).toHaveLength(1)
    expect(t.posts()).toHaveLength(1)
    expect(t.edits()).toHaveLength(2)
    expect(again.res).toMatchObject({ delivered: true, edited: true })
    expect(third.row().held_for).toBe('folded')
    const root = first.row()
    expect(root.repeat_count).toBe(2)
    expect(root.last_seen_at).toBe(iso(10))
    const status = JSON.stringify(t.edits().at(-1)!.body.blocks)
    expect(status).toContain('Still open')
    expect(status).toContain('seen 3 times')
  })

  it('flapping (down, up, down … every 30 min) stays ONE message; its status says Flapping, then Resolved', async () => {
    const t = setup()
    const first = await t.send({ ...down, dedupeKey: 'down:0' }, 0)
    for (let i = 0; i < 6; i++) {
      await t.send({ ...up, dedupeKey: `up:${i}` }, i * 30 + 20)
      await t.send({ ...down, dedupeKey: `down:${i + 1}` }, i * 30 + 30)
    }
    // 1 top-level post (the first failure) and 1 thread reply (the first resolve, before it flapped).
    expect(t.topPosts()).toHaveLength(1)
    expect(t.posts()).toHaveLength(2)
    const root = first.row()
    expect(root.reopen_count).toBe(6)
    expect(root.resolved_at).toBeNull()
    const last = JSON.stringify(t.edits().at(-1)!.body.blocks)
    expect(last).toContain('Flapping')
    expect(last).toContain('failed 7 times')
    // The final recovery of a flapping incident only edits it.
    await t.send({ ...up, dedupeKey: 'up:final' }, 400)
    expect(t.posts()).toHaveLength(2)
    expect(JSON.stringify(t.edits().at(-1)!.body.blocks)).toContain('came back 6 times')
    expect(first.row().resolved_at).toBe(iso(400))
  })

  it('a failure after the reopen window is a new incident with its own message', async () => {
    const t = setup({ reopen_window_min: 60 })
    await t.send({ ...down, dedupeKey: 'a' }, 0)
    await t.send({ ...up, dedupeKey: 'b' }, 10)
    const later = await t.send({ ...down, dedupeKey: 'c' }, 10 + 61)
    expect(later.row().parent_id).toBeNull()
    expect(t.topPosts()).toHaveLength(2)
  })

  it('an incident silent for a day starts a new message when it recurs', async () => {
    const t = setup()
    await t.send({ ...down, dedupeKey: 'a' }, 0)
    const next = await t.send({ ...down, dedupeKey: 'b' }, 25 * 60)
    expect(next.row().parent_id).toBeNull()
    expect(t.topPosts()).toHaveLength(2)
  })
})

describe('releases: one message per app per day', () => {
  const rel = (n: number, commit: string, source = 'app') => ({ category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: `v1.${n} is live`, facts: [{ label: 'Commit', value: commit }], dedupeKey: `rel:${n}:${source}`, source, url: `https://example.test/${n}` })

  it('the second and third release of the day edit the first message; the next day posts again', async () => {
    const t = setup()
    await t.send(rel(1, 'aaaaaaa'), 60)
    await t.send(rel(2, 'bbbbbbb'), 120)
    const third = await t.send(rel(3, 'ccccccc'), 180)
    expect(t.topPosts()).toHaveLength(1)
    expect(t.edits()).toHaveLength(2)
    expect(third.res).toMatchObject({ delivered: true, edited: true })
    const last = t.edits().at(-1)!.body
    expect(last.text).toBe('🚀 tsumagoi: 3 changes shipped, latest: v1.3 is live')
    expect(JSON.stringify(last.blocks)).toContain('🚀 3 changes shipped')
    await t.send(rel(4, 'ddddddd'), 24 * 60 + 60)
    expect(t.topPosts()).toHaveLength(2)
  })

  it('lists one line per commit: the app’s own post wins over GitHub’s for the same commit', async () => {
    const t = setup()
    await t.send(rel(1, 'aaaaaaa', 'github'), 60)
    await t.send({ ...rel(1, 'aaaaaaa', 'app'), title: 'Android 1.1 sent to Play' }, 61)
    await t.send(rel(2, 'bbbbbbb'), 90)
    const blocks = JSON.stringify(t.edits().at(-1)!.body.blocks)
    expect(blocks).toContain('2 changes shipped')
    expect(blocks).toContain('Android 1.1 sent to Play')
    expect(blocks).not.toContain('v1.1 is live')
  })

  it("'each' keeps one message per release", async () => {
    const t = setup({ release_mode: 'each' })
    await t.send(rel(1, 'aaaaaaa'), 60)
    await t.send(rel(2, 'bbbbbbb'), 120)
    expect(t.topPosts()).toHaveLength(2)
  })
})

describe('auto-resolve: a successful deploy resolves the open "deploy failed"', () => {
  it('turns the failed-deploy message ✅ and says what fixed it', async () => {
    const t = setup()
    const failed = await t.send({ category: 'alerts', severity: 'urgent', kind: 'deploy.failed', title: 'web deploy to production failed', threadKey: 'deploy:o/r:production', dedupeKey: 'f1' }, 0)
    await t.send({ category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'web 1.2 is live', dedupeKey: 'ok1', url: 'https://example.test/run/2' }, 25)
    expect(failed.row().resolved_at).toBe(iso(25))
    const resolve = t.db.table('ops_events').find((e) => e.kind === 'deploy.recovered')!
    expect(resolve.parent_id).toBe(failed.row().id)
    const edit = t.edits().find((c) => c.body.ts === failed.row().slack_ts)!
    expect(JSON.stringify(edit.body.blocks)).toContain('Fixed by the next deploy: web 1.2 is live')
    // A second green deploy resolves nothing more.
    await t.send({ category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'web 1.3 is live', dedupeKey: 'ok2' }, 50)
    expect(t.db.table('ops_events').filter((e) => e.kind === 'deploy.recovered')).toHaveLength(1)
  })

  it('leaves the failed deploy of another site of the same repo open', async () => {
    const t = setup()
    const failed = await t.send({ category: 'alerts', severity: 'urgent', kind: 'deploy.failed', title: 'Production deploy failed', threadKey: 'deploy:o/r:production \u2013 admin', dedupeKey: 'f1' }, 0)
    await t.send({ category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'abcdef1 is live in Production \u2013 Shop', dedupeKey: 'ok1' }, 25)
    expect(failed.row().resolved_at ?? null).toBeNull()
    await t.send({ category: 'alerts', severity: 'resolved', kind: 'deploy.recovered', title: 'Fixed by the next deploy', threadKey: 'deploy:o/r:production \u2013 admin', dedupeKey: 'ok2' }, 30)
    expect(failed.row().resolved_at).toBe(iso(30))
  })
})

describe('the digest and quiet hours', () => {
  const warn = (n: number) => ({ category: 'alerts', severity: 'warn', kind: 'sentry.new_issue', title: `TypeError ${n}`, threadKey: `sentry:${n}`, dedupeKey: `s:${n}` })

  it('a warning waits for the digest; the digest is ONE message once a day, with counts and state', async () => {
    const t = setup({ warn_delivery: 'digest', digest_hour: 9 })
    const a = await t.send(warn(1), 0)
    await t.send({ ...warn(1), dedupeKey: 's:1:again' }, 5)
    await t.send(warn(2), 10)
    await t.send({ category: 'alerts', severity: 'resolved', kind: 'sentry.resolved', title: 'Resolved in Sentry', threadKey: 'sentry:2', dedupeKey: 's:2:r' }, 20)
    expect(a.res).toEqual({ delivered: false, reason: 'held' })
    expect(a.row().held_for).toBe('digest')
    expect(t.posts()).toHaveLength(0)
    // 08:00: not yet.
    t.setClock(at(8 * 60))
    await runOpsSweep(t.db as never, t.deps)
    expect(t.posts()).toHaveLength(0)
    t.setClock(at(9 * 60 + 2))
    const out = await runOpsSweep(t.db as never, t.deps)
    expect(out.digested).toBe(2)
    expect(t.posts()).toHaveLength(1)
    const digest = t.posts()[0].body
    expect(digest.channel).toBe('C0ALR')
    expect(digest.text).toBe('🗞️ Daily digest: 1 to look at, 1 cleared')
    const blocks = JSON.stringify(digest.blocks)
    expect(blocks).toContain('TypeError 1')
    expect(blocks).toContain('2×')
    expect(blocks).toContain('Cleared by themselves (1)')
    expect(digest.blocks.filter((b: any) => b.type === 'actions')[0].elements).toHaveLength(1)
    t.setClock(at(9 * 60 + 7))
    await runOpsSweep(t.db as never, t.deps)
    expect(t.posts()).toHaveLength(1)
  })

  it('an urgent event in a thread that waits for the digest posts its own message', async () => {
    const t = setup({ warn_delivery: 'digest' })
    await t.send(warn(7), 0)
    const reg = await t.send({ category: 'alerts', severity: 'urgent', kind: 'sentry.regression', title: 'Regressed: TypeError 7', threadKey: 'sentry:7', dedupeKey: 's:7:reg' }, 30)
    expect(reg.row().parent_id).toBeNull()
    expect(t.topPosts()).toHaveLength(1)
  })

  it('quiet hours hold non-urgent alerts, post urgent ones, and flush when they end', async () => {
    const t = setup({ warn_delivery: 'post', quiet_start_hour: 22, quiet_end_hour: 7 })
    const held = await t.send(warn(3), 23 * 60)
    expect(held.row().held_for).toBe('quiet')
    await t.send({ ...down, dedupeKey: 'urgent-at-night' }, 23 * 60 + 5)
    expect(t.topPosts()).toHaveLength(1)
    t.setClock(at(23 * 60 + 30))
    await runOpsSweep(t.db as never, t.deps)
    expect(t.topPosts()).toHaveLength(1)
    t.setClock(at(24 * 60 + 7 * 60 + 5))
    await runOpsSweep(t.db as never, t.deps)
    const flush = t.topPosts().at(-1)!.body
    expect(flush.text).toContain('While it was quiet')
    expect(held.row().digest_sent_at).not.toBeNull()
  })
})

describe('escalation', () => {
  it('once, after the threshold, to the chosen person; never twice', async () => {
    const t = setup({ escalate_after_min: 30, escalate_to: 'U0OWNER' })
    const inc = await t.send({ ...down, dedupeKey: 'e1' }, 0)
    t.setClock(at(10))
    await runOpsSweep(t.db as never, t.deps)
    expect(t.posts()).toHaveLength(1)
    t.setClock(at(31))
    const r = await runOpsSweep(t.db as never, t.deps)
    expect(r.escalated).toBe(1)
    const reply = t.posts().at(-1)!.body
    expect(reply.thread_ts).toBe(inc.row().slack_ts)
    expect(reply.reply_broadcast).toBe(true)
    expect(reply.text).toContain('<@U0OWNER>')
    expect(reply.text).toContain('Still open after 31 min')
    expect(inc.row().escalated_at).toBe(iso(31))
    expect(JSON.stringify(t.edits().at(-1)!.body.blocks)).toContain('escalated')
    t.setClock(at(60))
    await runOpsSweep(t.db as never, t.deps)
    expect(t.posts().filter((p) => p.body.reply_broadcast)).toHaveLength(1)
  })

  it('a resolve brings the escalation reply up to date, so "Still open" does not stay in the channel', async () => {
    const t = setup({ escalate_after_min: 30, escalate_to: 'U0OWNER' })
    const inc = await t.send({ ...down, dedupeKey: 'e1' }, 0)
    t.setClock(at(31))
    await runOpsSweep(t.db as never, t.deps)
    const replyTs = inc.row().escalation_ts
    expect(replyTs).toBeTruthy()
    await t.send({ ...up, dedupeKey: 'e1:up' }, 45)
    const edit = t.edits().find((c) => c.body.ts === replyTs)
    expect(edit?.body.text).toBe('✅ Resolved: campjo-availability-sync stopped on the NUC')
  })

  it('a regression at night escalates in the morning', async () => {
    const t = setup({ escalate_after_min: 30, quiet_start_hour: 0, quiet_end_hour: 7 })
    await t.send({ ...down, kind: 'sentry.regression', dedupeKey: 'n1' }, 60)
    t.setClock(at(3 * 60))
    expect((await runOpsSweep(t.db as never, t.deps)).escalated).toBe(0)
    t.setClock(at(7 * 60 + 1))
    expect((await runOpsSweep(t.db as never, t.deps)).escalated).toBe(1)
  })

  it('never for an acknowledged, a resolved, or a non-urgent incident, and never when off', async () => {
    const t = setup({ escalate_after_min: 15 })
    const acked = await t.send({ ...down, threadKey: 'a', dedupeKey: 'a' }, 0)
    acked.row().acked_at = iso(1)
    await t.send({ ...down, threadKey: 'b', dedupeKey: 'b' }, 0)
    await t.send({ ...up, threadKey: 'b', dedupeKey: 'b:up' }, 5)
    await t.send({ category: 'alerts', severity: 'warn', kind: 'x', title: 'slow', threadKey: 'c', dedupeKey: 'c' }, 0)
    t.setClock(at(40))
    const r = await runOpsSweep(t.db as never, t.deps)
    expect(r.escalated).toBe(0)
    const off = setup()
    await off.send({ ...down, dedupeKey: 'z' }, 0)
    off.setClock(at(600))
    expect((await runOpsSweep(off.db as never, off.deps)).escalated).toBe(0)
    expect(escalationMention('channel')).toBe('<!channel>')
    expect(escalationMention(null)).toBe('<!here>')
  })
})

describe('flapping and repeat escalation (lead, 2026-12-05)', () => {
  it('an escalation reply that said "Resolved" says so no longer when the incident comes back', async () => {
    const t = setup()
    const root = await t.send(down, 0)
    root.row().escalation_ts = '55.5'
    const reply = () => t.edits().filter((c) => c.body.ts === '55.5').map((c) => c.body.text)
    await t.send(up, 5)
    await t.send(down, 20)
    expect(reply()).toEqual([`✅ Resolved: ${down.title}`, `🔁 Open again: ${down.title}`])
  })

  it('flapping for over an hour escalates once; two failed runs in a row escalate', () => {
    const rules = { escalateAfterMin: 240 }
    expect(escalationReason({ occurred_at: iso(0), repeat_count: 3, reopen_count: 3 }, rules, at(50))).toBeNull()
    expect(escalationReason({ occurred_at: iso(0), repeat_count: 3, reopen_count: 3 }, rules, at(61))).toMatch(/^Flapping for 1 h 1 min \(failed 4 times\)/)
    expect(escalationReason({ occurred_at: iso(0), repeat_count: 1, reopen_count: 0 }, rules, at(31))).toBe('Failed 2 runs in a row without recovering')
    expect(escalationReason({ occurred_at: iso(0), repeat_count: 0, reopen_count: 0 }, rules, at(239))).toBeNull()
    expect(escalationReason({ occurred_at: iso(0), repeat_count: 3, reopen_count: 3 }, { escalateAfterMin: null }, at(600))).toBeNull()
  })

  it('the campjo shape: down/up every 30 min escalates once after an hour, in its thread', async () => {
    const t = setup({ escalate_after_min: 240, escalate_to: 'here' })
    const first = await t.send({ ...down, dedupeKey: 'd0' }, 0)
    await t.send({ ...up, dedupeKey: 'u0' }, 20)
    await t.send({ ...down, dedupeKey: 'd1' }, 30)
    await t.send({ ...up, dedupeKey: 'u1' }, 50)
    await t.send({ ...down, dedupeKey: 'd2' }, 60)
    t.setClock(at(65))
    expect((await runOpsSweep(t.db as never, t.deps)).escalated).toBe(1)
    const reply = t.posts().at(-1)!.body
    expect(reply.thread_ts).toBe(first.row().slack_ts)
    expect(reply.text).toContain('<!here>')
    expect(reply.text).toContain('Flapping for 1 h 5 min')
    t.setClock(at(95))
    expect((await runOpsSweep(t.db as never, t.deps)).escalated).toBe(0)
  })
})

describe('missed alerts and the weekly findings digest', () => {
  it('a cron still running after an hour alerts the operator once per run; a finished one never', async () => {
    notified.length = 0
    const t = setup({}, {
      cron_runs: [
        { id: 7, job_name: 'fix-verifier', status: 'running', started_at: iso(-90) },
        { id: 8, job_name: 'usage-alerts', status: 'running', started_at: iso(-10) },
        { id: 9, job_name: 'judge-batch', status: 'ok', started_at: iso(-300) },
      ],
    })
    const r = await runOpsSweep(t.db as never, { ...t.deps, everyRun: true })
    expect(r.stuckCrons).toBe(1)
    expect(notified[0]).toMatchObject({ kind: 'cron.stuck', level: 'urgent', dedupeKey: 'cron-stuck:7', threadKey: 'cron:fix-verifier' })
  })

  it('a cron that failed its last two runs is raised once per streak; one failure or a later good run is not', async () => {
    notified.length = 0
    const t = setup({}, {
      cron_runs: [
        // Weekly job, both runs failed, the good run is older.
        { id: 1, job_name: 'http:library-modernizer', status: 'success', started_at: iso(-15 * 24 * 60) },
        { id: 2, job_name: 'http:library-modernizer', status: 'error', started_at: iso(-10 * 24 * 60) },
        { id: 3, job_name: 'http:library-modernizer', status: 'timeout', started_at: iso(-3 * 24 * 60) },
        // One failure only.
        { id: 4, job_name: 'recipe-collector', status: 'error', started_at: iso(-60) },
        // Two failures, then it worked again.
        { id: 5, job_name: 'ci-sync', status: 'error', started_at: iso(-120) },
        { id: 6, job_name: 'ci-sync', status: 'error', started_at: iso(-90) },
        { id: 7, job_name: 'ci-sync', status: 'degraded', started_at: iso(-60) },
      ],
    })
    const r = await runOpsSweep(t.db as never, { ...t.deps, everyRun: true })
    expect(r.failedCrons).toBe(1)
    expect(notified).toHaveLength(1)
    expect(notified[0]).toMatchObject({ kind: 'cron.failed', level: 'warn', title: 'Cron library-modernizer failed 2 times in a row', threadKey: 'cron-failed:http:library-modernizer' })
    expect(String(notified[0].dedupeKey)).toContain('cron-failed:http:library-modernizer:1:w')
    // The next hour gives the same key, so the hub posts it once.
    await runOpsSweep(t.db as never, { ...t.deps, everyRun: true })
    expect(notified[1].dedupeKey).toBe(notified[0].dedupeKey)
  })

  it('people who wait over a day for an answer are ONE digest line for all apps, without their words', async () => {
    const day = 24 * 60
    const old = (id: string, over: Record<string, unknown> = {}) => ({ id, project_id: P1, title: 'My name is Hanako', source: 'widget', reporter_kind: 'end_user', status: 'classified', reopened_at: null, created_at: iso(-9 * day), ...over })
    const said = (report_id: string, author_kind: string, daysAgo: number, visible_to_reporter = true) => ({ report_id, author_kind, created_at: iso(-daysAgo * day), visible_to_reporter })
    const t = setup({ warn_delivery: 'digest' }, {
      reports: [
        old('w1'),
        old('w2', { source: 'store_review', created_at: iso(-2 * day) }),
        // Its fix did not hold, so it counts again.
        old('w3', { status: 'reopened', reopened_at: iso(-3 * day) }),
        // The same, looked at since: the status moved on, the old fix still did not hold.
        old('w16', { status: 'triaged', reopened_at: iso(-3 * day) }),
        // Mushi Mushi gave up on it: its PR was closed without a merge.
        old('w11'),
        // We answered, and the person wrote back.
        old('w12'),
        // Only a note for the team.
        old('w13', { status: 'grouped' }),
        // Not waiting: new, done, filed by a machine or an agent, a fix that waits to go live, answered, back since an hour.
        old('w4', { created_at: iso(0) }),
        old('w5', { status: 'fixed' }),
        old('w6', { source: 'ux_scorecard', reporter_kind: 'machine' }),
        old('w7', { reporter_kind: 'agent' }),
        old('w8', { status: 'triaged' }),
        old('w14'),
        old('w15', { status: 'reopened', reopened_at: iso(8 * 60) }),
        // Sample data: nobody waits for an answer.
        old('w9', { custom_metadata: { source: 'mushi-marketing-seed' } }),
        old('w10', { custom_metadata: { source: 'admin_test_report' } }),
      ],
      report_comments: [said('w12', 'admin', 6), said('w12', 'reporter', 4), said('w13', 'admin', 6, false), said('w14', 'reporter', 7), said('w14', 'admin', 6)],
      fix_attempts: [
        { id: 'f1', report_id: 'w8', status: 'completed', pr_url: 'https://github.test/pull/1', pr_state: 'open' },
        { id: 'f2', report_id: 'w3', status: 'completed', pr_url: 'https://github.test/pull/2', pr_state: 'merged' },
        { id: 'f5', report_id: 'w16', status: 'completed', pr_url: 'https://github.test/pull/5', pr_state: 'merged', merged_at: iso(-5 * day) },
        { id: 'f3', report_id: 'w1', status: 'failed', pr_url: null },
        { id: 'f4', report_id: 'w11', status: 'completed', pr_url: 'https://github.test/pull/4', pr_state: 'closed' },
      ],
    })
    const run = async (min: number) => {
      t.setClock(at(min))
      return (await runOpsSweep(t.db as never, { ...t.deps, notify: async () => 1 })).waitingReports
    }
    const events = () => t.db.table('ops_events').filter((e) => e.kind === 'reports.waiting')
    expect(await run(8 * 60)).toBe(0) // before the digest hour
    expect(await run(9 * 60 + 5)).toBe(7)
    expect(await run(10 * 60)).toBe(0) // checked once a day, not every run
    expect(events()).toHaveLength(1)
    expect(events()[0]).toMatchObject({ held_for: 'digest', project_id: null })
    expect(events()[0]!.title).toMatch(/^7 people have waited over a day for an answer, the longest 9 d.*: \S+ 7$/)
    expect(JSON.stringify(events()[0])).not.toContain('Hanako')
    // It went out inside the digest of that same run.
    expect(t.topPosts()).toHaveLength(1)
    expect(JSON.stringify(t.topPosts()[0].body)).toContain('7 people have waited')

    // The next day w4 and w15 wait too: a new line, in that day's digest.
    expect(await run(day + 9 * 60 + 5)).toBe(9)
    expect(events()).toHaveLength(2)
    expect(JSON.stringify(t.topPosts()[1]!.body)).toContain('9 people have waited')
    // Nobody new the day after: silence. The week after: said again.
    await run(2 * day + 9 * 60 + 5)
    expect(events()).toHaveLength(2)
    await run(8 * day + 9 * 60 + 5)
    expect(events()).toHaveLength(3)
  })

  it('answers nobody opens in two weeks are one digest line a week; one opened answer keeps an app out', async () => {
    const day = 24 * 60
    const P2 = 'cccccccc-cccc-4ccc-8ccc-dddddddddddd'
    const answers = (project_id: string, n: number, over: Record<string, unknown> = {}) => Array.from({ length: n }, () => ({ project_id, status: 'sent', notification_type: 'fixed', read_at: null, created_at: iso(-5 * day), report_id: 'person', ...over }))
    const t = setup({ warn_delivery: 'digest' }, {
      projects: [{ id: P1, organization_id: ORG, name: 'Tsumagoi', slug: 'tsumagoi', icon_url: null }, { id: P2, organization_id: ORG, name: 'Shop', slug: 'shop', icon_url: null }],
      reports: [
        { id: 'person', project_id: P1, reporter_kind: 'end_user', source: 'widget', custom_metadata: null },
        { id: 'agent', project_id: P1, reporter_kind: 'agent', source: 'widget', custom_metadata: null },
        { id: 'sample', project_id: P1, reporter_kind: 'end_user', source: 'widget', custom_metadata: { source: 'mushi-marketing-seed' } },
      ],
      reporter_notifications: [
        ...answers(P1, 6),
        // Neither sent yet nor old enough to say anything.
        ...answers(P1, 3, { status: 'held' }),
        ...answers(P1, 3, { created_at: iso(-60) }),
        // No answers: they do not count, and opening one does not keep the app out (glot.it, 2026-12-30).
        ...answers(P1, 4, { notification_type: 'classified' }),
        ...answers(P1, 1, { notification_type: 'points_awarded', read_at: iso(-day) }),
        // Answers to our own agent, and to sample data: nobody is meant to read them.
        ...answers(P1, 7, { report_id: 'agent' }),
        ...answers(P1, 2, { report_id: 'sample' }),
        ...answers(P1, 1, { report_id: 'agent', read_at: iso(-day) }),
        ...answers(P2, 9),
        ...answers(P2, 1, { created_at: iso(-20 * day), read_at: iso(-day) }),
      ],
    })
    const run = async (min: number) => {
      t.setClock(at(min))
      return (await runOpsSweep(t.db as never, { ...t.deps, notify: async () => 1 })).unreadAnswers
    }
    expect(await run(9 * 60 + 5)).toBe(1)
    await run(day + 9 * 60 + 5)
    const events = t.db.table('ops_events').filter((e) => e.kind === 'answers.unread')
    expect(events.map((e) => [e.title, e.held_for])).toEqual([['Answers to users not read, none in two weeks: tsumagoi 6', 'digest']])
  })

  it('a drift finding open over 7 days is raised as a warning into the digest', async () => {
    const t = setup({ warn_delivery: 'digest' }, {
      drift_findings: [
        { id: 'df1', project_id: P1, finding_type: 'route', status: 'open', message: 'A route is live but not in the inventory', created_at: iso(-8 * 24 * 60) },
        { id: 'df2', project_id: P1, finding_type: 'route', status: 'open', message: 'new one', created_at: iso(-60) },
        { id: 'df3', project_id: P1, finding_type: 'route', status: 'dismissed', message: 'old', created_at: iso(-30 * 24 * 60) },
      ],
    })
    const r = await runOpsSweep(t.db as never, { ...t.deps, everyRun: true, notify: async () => 1 })
    expect(r.staleDrift).toBe(1)
    const ev = t.db.table('ops_events').find((e) => e.kind === 'drift.open')!
    expect(ev.held_for).toBe('digest')
    expect(ev.thread_key).toBe('drift:df1')
    expect(t.topPosts()).toHaveLength(0)
  })

  it('automated findings below high post no card; the week’s go out as ONE message on Monday', async () => {
    const monday = Date.parse('2026-12-07T09:30:00Z')
    const t = setup({}, {
      reports: [
        { id: 'r1', project_id: P1, title: 'Low contrast on Pricing', severity: 'medium', source: 'ux_scorecard', status: 'classified', created_at: new Date(monday - 86_400_000).toISOString() },
        { id: 'r2', project_id: P1, title: 'Tap target too small', severity: 'low', source: 'ux_scorecard', status: 'fixed', created_at: new Date(monday - 2 * 86_400_000).toISOString() },
        { id: 'r3', project_id: P1, title: 'Checkout broken', severity: 'high', source: 'ux_scorecard', status: 'classified', created_at: new Date(monday - 86_400_000).toISOString() },
        { id: 'r4', project_id: P1, title: 'A person wrote in', severity: 'low', source: 'widget', status: 'classified', created_at: new Date(monday - 86_400_000).toISOString() },
      ],
    })
    t.setClock(new Date(monday))
    const r = await runOpsSweep(t.db as never, { ...t.deps, notify: async () => 1 })
    expect(r.weekly).toBe(2)
    const msg = t.topPosts()[0].body
    expect(msg.text).toContain('2 findings from automated checks')
    expect(JSON.stringify(msg.blocks)).toContain('2 found, 1 still open')
    t.setClock(new Date(monday + 3_600_000))
    expect((await runOpsSweep(t.db as never, { ...t.deps, notify: async () => 1 })).weekly).toBe(0)
    const r2 = rulesFrom(settings())
    expect(weeklyDue(r2, null, new Date('2026-12-08T09:30:00Z'))).toBe(false)
    expect(teamCardHeldForSource('ux_scorecard', null, 'medium')).toBe(true)
    expect(teamCardHeldForSource('ux_scorecard', null, 'high')).toBe(false)
  })

  it('every Sentry resolve reaches the Ops hub, before the report rules decide anything', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/public.ts'), 'utf8')
    const branch = src.slice(src.indexOf("if (action === 'resolved' && pd?.issue?.id != null) {"))
    expect(branch.indexOf('forwardSentryOps(targetProjectId')).toBeGreaterThan(0)
    expect(branch.indexOf('forwardSentryOps(targetProjectId')).toBeLessThan(branch.indexOf('webhookResolveCounts'))
  })
})

describe('the message: status line and ONE primary call to action', () => {
  const ctx = { appName: 'tsumagoi', iconUrl: null, consoleUrl: 'https://mushi.test/ops?event=1' }
  const row = (over: Record<string, unknown> = {}) =>
    ({ id: 'e1', organization_id: ORG, project_id: P1, category: 'alerts', severity: 'urgent', kind: 'service.down', title: 'Sync stopped', body: null, facts: [], url: 'https://src.test/1', amount_minor: null, currency: null, thread_key: 't', dedupe_key: null, parent_id: null, occurred_at: iso(0), source: 'app', slack_channel: null, slack_ts: null, slack_thread_ts: null, slack_error: null, acked_by: null, acked_at: null, ...over }) as never

  it('an open alert: Open in Mushi Mushi is first and the only primary button; status and why are shown', () => {
    const msg = buildOpsMessage(row(), ctx)
    const actions = (msg.blocks as any[]).find((b) => b.type === 'actions').elements
    expect(actions[0]).toMatchObject({ action_id: 'ops_open_console', style: 'primary', url: ctx.consoleUrl })
    expect(actions.filter((a: any) => a.style === 'primary')).toHaveLength(1)
    expect(actions[1]).toMatchObject({ action_id: 'ops_ack' })
    const text = JSON.stringify(msg.blocks)
    expect(text).toContain('New')
    expect(text).toContain('A background service stopped')
  })

  it('status line: New, Still open ×N, Flapping, Resolved, acknowledged, escalated', () => {
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent' })).toContain('New')
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', repeat_count: 4, last_seen_at: iso(9) })).toContain('seen 5 times')
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', reopen_count: 123, repeat_count: 123 })).toContain('failed 124 times')
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', resolved_at: iso(20) })).toContain('Resolved* after 20 min')
    // G2 (2026-12-06): a repeated incident keeps its count once resolved.
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', resolved_at: iso(20), repeat_count: 4 })).toContain('Resolved* after 20 min  ·  seen 5 times')
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', resolved_at: iso(20), repeat_count: 4, reopen_count: 1 })).not.toContain('seen')
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', acked_at: iso(2), acked_by: 'slack:U0ABC' })).toContain('acknowledged by <@U0ABC>')
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', escalated_at: iso(31) })).toBe('🔺 *Open, escalated*')
    // Only an alert nobody has touched is "New".
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', escalated_at: iso(31), acked_at: iso(40), acked_by: 'slack:U0ABC' })).toBe('👀 *Open*  ·  acknowledged by <@U0ABC>  ·  escalated')
    expect(opsStatusLine({ occurred_at: iso(0), severity: 'urgent', escalated_at: iso(31), repeat_count: 1 })).toContain('escalated')
  })
})

describe('pure rules', () => {
  it('rulesFrom: a row without the columns is legacy (rules off)', () => {
    expect(rulesFrom({ organization_id: ORG, enabled: true })).toBe(LEGACY_RULES)
    const r = rulesFrom(settings({ timezone: 'Not/AZone', escalate_after_min: 2 }))
    expect(r.active).toBe(true)
    expect(r.timezone).toBe('UTC')
    expect(r.escalateAfterMin).toBeNull()
  })

  it('holdFor: urgent and resolves always post; warnings go to the digest; quiet hours hold the rest', () => {
    const digest = rulesFrom(settings({ warn_delivery: 'digest' }))
    expect(holdFor({ category: 'alerts', severity: 'urgent' }, digest, at(0))).toBeNull()
    expect(holdFor({ category: 'alerts', severity: 'warn' }, digest, at(0))).toBe('digest')
    expect(holdFor({ category: 'releases', severity: 'info' }, digest, at(0))).toBeNull()
    const quiet = rulesFrom(settings({ quiet_start_hour: 22, quiet_end_hour: 7, timezone: 'Asia/Tokyo' }))
    // 14:00 UTC = 23:00 in Tokyo.
    expect(holdFor({ category: 'alerts', severity: 'warn' }, quiet, new Date('2026-12-03T14:00:00Z'))).toBe('quiet')
    expect(inQuietHours(quiet, new Date('2026-12-03T03:00:00Z'))).toBe(false)
    expect(holdFor({ category: 'alerts', severity: 'warn' }, LEGACY_RULES, at(0))).toBeNull()
  })

  it('local time: day boundaries and the digest hour follow the workspace time zone', () => {
    expect(localParts(new Date('2026-12-03T15:30:00Z'), 'Asia/Tokyo')).toEqual({ hour: 0, day: '2026-12-04', weekday: 5 })
    expect(startOfLocalDay(new Date('2026-12-03T15:30:00Z'), 'Asia/Tokyo').toISOString()).toBe('2026-12-03T15:00:00.000Z')
    const r = rulesFrom(settings({ digest_hour: 9, timezone: 'Asia/Tokyo' }))
    expect(digestDue(r, null, new Date('2026-12-03T23:59:00Z'))).toBe(false)
    expect(digestDue(r, null, new Date('2026-12-04T00:01:00Z'))).toBe(true)
    expect(digestDue(r, '2026-12-04T00:01:00Z', new Date('2026-12-04T05:00:00Z'))).toBe(false)
  })

  it('the digest is a table of what needs a look, most seen first, and a closed list of what cleared', () => {
    const line = (app: string, title: string, over = {}) => ({ app, title, url: 'https://s.test/1', count: 1, open: true, severity: 'warn', ...over })
    const msg = buildOpsDigest([line('yen-yen', 'Boom <b> & co'), line('glot.it', 'Slow'), line('glot.it', '⚠️ Slow', { count: 4 }), line('tsumagoi', 'Gone', { open: false, url: null, count: 2 })], { heading: 'Daily digest', consoleUrl: 'https://mushi.test/ops' })
    expect(msg.text).toBe('🗞️ Daily digest: 2 to look at, 1 cleared')
    expect((msg.blocks as any[]).map((b) => b.type)).toEqual(['header', 'table', 'container', 'context', 'actions'])
    const [, table, closed, about] = msg.blocks as any[]
    const read = (c: any) => c.text ?? c.elements[0].elements[0].text
    // The same alert twice is one row; text in a cell is never escaped.
    expect(table.rows.map((r: any[]) => r.map(read))).toEqual([['To look at', 'App', 'Seen'], ['Slow', 'glot.it', '5×'], ['Boom <b> & co', 'yen-yen', '1×']])
    expect(table.rows[1][0].elements[0].elements[0]).toMatchObject({ type: 'link', url: 'https://s.test/1' })
    expect(closed).toMatchObject({ title: { type: 'plain_text', text: 'Cleared by themselves (1)' }, default_collapsed: true })
    expect(JSON.stringify(closed.child_blocks)).toContain('tsumagoi, 2×')
    expect(about.elements[0].text).toContain('from 3 apps')
  })

  it('a long digest is capped and says so; an all-clear one has no table', () => {
    const many = (n: number, open: boolean) => Array.from({ length: n }, (_, i) => ({ app: 'glot.it', title: `E${i}`, url: null, count: 1, open, severity: 'warn' }))
    const msg = buildOpsDigest([...many(30, true), ...many(20, false)], { heading: 'Daily digest', consoleUrl: null })
    expect((msg.blocks as any[]).find((b) => b.type === 'table').rows).toHaveLength(1 + 20)
    expect(JSON.stringify(msg.blocks)).toContain('…and 10 more to look at')
    expect(JSON.stringify(msg.blocks)).toContain('and 5 more')
    const clear = buildOpsDigest(many(2, false), { heading: 'Daily digest', consoleUrl: null })
    expect(clear.text).toBe('🗞️ Daily digest: nothing to look at, 2 cleared')
    expect((clear.blocks as any[]).some((b) => b.type === 'table')).toBe(false)
  })

  it('an escalation about a fixable-tomorrow alert waits out the quiet hours; a stopped service does not', () => {
    const quiet = rulesFrom(settings({ quiet_start_hour: 23, quiet_end_hour: 7, timezone: 'Asia/Tokyo' }))
    const night = new Date('2026-12-03T17:00:00Z') // 02:00 in Tokyo
    for (const kind of ['sentry.regression', 'deploy.failed', 'payment.uncredited', 'reports.refused']) expect(escalationWaits(kind, quiet, night)).toBe(true)
    for (const kind of ['service.down', 'uptime.down', 'provider.incident', 'db.memory.critical', 'alerts.notice']) expect(escalationWaits(kind, quiet, night)).toBe(false)
    expect(escalationWaits('sentry.regression', quiet, new Date('2026-12-03T23:00:00Z'))).toBe(false)
  })

  it('team cards: findings from automated checks wait unless the project opts in; people still post', () => {
    expect(teamCardHeldForSource('ux_scorecard', null)).toBe(true)
    expect(teamCardHeldForSource('sentry', {})).toBe(true)
    expect(teamCardHeldForSource('ux_scorecard', { 'report.automated': true })).toBe(false)
    expect(teamCardHeldForSource('widget', null)).toBe(false)
    expect(teamCardHeldForSource(null, null)).toBe(false)
  })
})
