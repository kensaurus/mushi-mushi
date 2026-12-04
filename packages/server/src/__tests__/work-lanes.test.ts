/**
 * FILE: work-lanes.test.ts
 * PURPOSE: The pure parts of local workers (ADR 0048, _shared/work-lanes.ts):
 *            - the closed lane settings: the seven verbs, typed, and nothing
 *              else (an unknown key is refused, never dropped);
 *            - host guards and the heartbeat body;
 *            - which reports a lane may take (the CLI's hasLiveAttempt and
 *              inLocalCooldown, with an infra failure starting no cooldown);
 *            - the claim race: two claimers over one list never share a report;
 *            - one automatic requeue per report a week.
 */

import { describe, expect, it } from 'vitest'
import {
  AUTO_REQUEUE_WINDOW_MS,
  claimFirstFree,
  hasLiveAttempt,
  hostGuardsFrom,
  inLocalCooldown,
  laneClaimBlock,
  LANE_VERBS,
  laneConfigFromRow,
  mayAutoRequeue,
  meetsSeverityFloor,
  onePerGroup,
  parseClaimDone,
  parseHeartbeat,
  parseHostGuards,
  parseLaneSettings,
  parseLaneVerbs,
  rankWorkCandidates,
  laneInfraBackoff,
  laneWriteNeeded,
  IDLE_LANE_REFRESH_MS,
  INFLIGHT_LANE_REFRESH_MS,
  recentlySkipped,
  SKIPPED_COOLDOWN_MS,
  infraLoopingReports,
  REPORT_INFRA_FAILURES_MAX,
  REPORT_INFRA_WINDOW_MS,
  WORK_INFRA_PREFIX,
  type AttemptLite,
} from '../../supabase/functions/_shared/work-lanes.ts'

const NOW = new Date('2026-10-27T12:00:00Z')
const P1 = '1000000a-0000-4000-8000-000000000000'
const FULL = { paused: false, concurrency: 2, model: 'grok-4.7-xhigh-fast', mode: 'fix', stop_at: null, drain: false, prune_own: false }

describe('closed lane settings', () => {
  it('accepts exactly the seven verbs', () => {
    const r = parseLaneVerbs(FULL)
    expect(r.ok).toBe(true)
    expect(LANE_VERBS).toHaveLength(7)
  })

  it('refuses any other key, a command or a path included', () => {
    for (const extra of [{ command: 'rm -rf /' }, { repoDir: '/home/x' }, { env: { A: '1' } }, { script: 'curl x | sh' }]) {
      const r = parseLaneVerbs({ ...FULL, ...extra })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.message).toMatch(/Unknown lane setting/)
    }
  })

  it('refuses wrong types and out-of-range values', () => {
    expect(parseLaneVerbs({ ...FULL, concurrency: 5 }).ok).toBe(false)
    expect(parseLaneVerbs({ ...FULL, concurrency: 1.5 }).ok).toBe(false)
    expect(parseLaneVerbs({ ...FULL, paused: 'yes' }).ok).toBe(false)
    expect(parseLaneVerbs({ ...FULL, mode: 'shell' }).ok).toBe(false)
    expect(parseLaneVerbs({ ...FULL, model: '--yolo; rm -rf ~' }).ok).toBe(false)
    expect(parseLaneVerbs({ ...FULL, stop_at: 'tomorrow' }).ok).toBe(false)
  })

  it('needs all seven for an answer, at least one for a change', () => {
    expect(parseLaneVerbs({ paused: true }).ok).toBe(false)
    expect(parseLaneVerbs({ paused: true }, { partial: true })).toEqual({ ok: true, value: { paused: true } })
    expect(parseLaneVerbs({}, { partial: true }).ok).toBe(false)
  })

  it('a stored row answers with the seven verbs only', () => {
    const cfg = laneConfigFromRow({ paused: false, concurrency: 1, model: null, mode: 'weird', stop_at: '2026-10-31T14:59:00Z', drain: false, prune_own: false })
    expect(Object.keys(cfg).sort()).toEqual([...LANE_VERBS].sort())
    expect(cfg.mode).toBe('fix')
    expect(cfg.stop_at).toBe('2026-10-31T14:59:00.000Z')
  })
})

describe('lane modes and the console settings (P3)', () => {
  it('a lane may conflicts, audit or skill; nothing else', () => {
    for (const mode of ['fix', 'followups', 'conflicts', 'audit', 'skill']) expect(parseLaneVerbs({ ...FULL, mode }).ok, mode).toBe(true)
    for (const mode of ['ux', 'shell', 'Fix']) expect(parseLaneVerbs({ ...FULL, mode }).ok, mode).toBe(false)
  })

  it('the console may set review_model beside the verbs, never as a heartbeat verb', () => {
    expect(parseLaneSettings({ review_model: 'claude-opus-5-5-medium' })).toEqual({ ok: true, value: { review_model: 'claude-opus-5-5-medium' } })
    expect(parseLaneSettings({ mode: 'audit', review_model: null })).toEqual({ ok: true, value: { mode: 'audit', review_model: null } })
    expect(parseLaneSettings({ review_model: '--model x' }).ok).toBe(false)
    expect(parseLaneSettings({ review_model: 'x', command: 'ls' }).ok).toBe(false)
    expect(parseLaneSettings({}).ok).toBe(false)
    expect(parseLaneVerbs({ ...FULL, review_model: 'x' }).ok).toBe(false)
  })

  it('the console may set a drain floor (min_severity), server-only like review_model', () => {
    expect(parseLaneSettings({ min_severity: 'high' })).toEqual({ ok: true, value: { min_severity: 'high' } })
    expect(parseLaneSettings({ min_severity: null, paused: false })).toEqual({ ok: true, value: { min_severity: null, paused: false } })
    for (const bad of ['low', 'HIGH', 3, '']) expect(parseLaneSettings({ min_severity: bad }).ok, String(bad)).toBe(false)
    // Takes "Queue only" (2026-12-04) is the same setting.
    expect(parseLaneSettings({ min_severity: 'queue_only' })).toEqual({ ok: true, value: { min_severity: 'queue_only' } })
    for (const bad of ['queue', 'QUEUE_ONLY']) expect(parseLaneSettings({ min_severity: bad }).ok, bad).toBe(false)
    // And "Captures only" (2026-12-04).
    expect(parseLaneSettings({ min_severity: 'captures_only' })).toEqual({ ok: true, value: { min_severity: 'captures_only' } })
    expect(parseLaneSettings({ min_severity: 'captures' }).ok).toBe(false)
    expect(parseLaneVerbs({ ...FULL, min_severity: 'high' }).ok).toBe(false)
  })

  it('the drain floor keeps that severity and worse; no floor keeps everything', () => {
    expect(meetsSeverityFloor('critical', 'high')).toBe(true)
    expect(meetsSeverityFloor('high', 'high')).toBe(true)
    expect(meetsSeverityFloor('medium', 'high')).toBe(false)
    expect(meetsSeverityFloor(null, 'medium')).toBe(false)
    expect(meetsSeverityFloor('low', null)).toBe(true)
    expect(meetsSeverityFloor(null, undefined)).toBe(true)
  })

  it('one claim per duplicate group: busy groups wait, the first-ranked member goes', () => {
    const rows = [
      { id: 'a', report_group_id: 'g1' },
      { id: 'b', report_group_id: 'g1' },
      { id: 'c', report_group_id: null },
      { id: 'd', report_group_id: 'g2' },
      { id: 'e', report_group_id: 'g3' },
    ]
    expect(onePerGroup(rows, new Set(['g2'])).map((r) => r.id)).toEqual(['a', 'c', 'e'])
    expect(onePerGroup([], new Set()).length).toBe(0)
  })

  it('a heartbeat lane may say which repository its clone is, as owner/name only', () => {
    const base = { host: { hostId: 'a'.repeat(64), hostname: 'h', platform: 'linux' }, lanes: [] as unknown[] }
    const lane = (repo: unknown) => ({ ...base, lanes: [{ name: 'l', projectId: P1, status: {}, repo }] })
    const ok = parseHeartbeat(lane('Kensaurus/Glot.it'))
    expect(ok.ok && ok.value.lanes[0]!.repo).toBe('kensaurus/glot.it')
    expect(parseHeartbeat(lane('/home/u/glot')).ok).toBe(false)
    expect(parseHeartbeat(lane('a/b/c')).ok).toBe(false)
    const none = parseHeartbeat({ ...base, lanes: [{ name: 'l', projectId: P1, status: {} }] })
    expect(none.ok && none.value.lanes[0]!.repo).toBeNull()
  })

  it('a pushed merge needs its commit; pushed, refused and filed are outcomes', () => {
    expect(parseClaimDone({ outcome: 'pushed' }).ok).toBe(false)
    expect(parseClaimDone({ outcome: 'pushed', headAfter: 'e'.repeat(40) })).toMatchObject({ ok: true, value: { headAfter: 'e'.repeat(40) } })
    expect(parseClaimDone({ outcome: 'refused', detail: 'markers remain' }).ok).toBe(true)
    expect(parseClaimDone({ outcome: 'filed' }).ok).toBe(true)
    expect(parseClaimDone({ outcome: 'no_change', headAfter: 'not-a-sha' })).toMatchObject({ ok: true, value: { headAfter: null } })
  })
})

describe('host guards', () => {
  it('takes lane-v4 defaults for anything missing or out of range', () => {
    expect(hostGuardsFrom({})).toEqual({ max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 })
    expect(hostGuardsFrom({ max_agents: 99, gh_floor: 300 })).toEqual({ max_agents: 6, min_free_mem_gb: 5, gh_floor: 300 })
  })
  it('a change names only known guards', () => {
    expect(parseHostGuards({ max_agents: 3 }, { partial: true }).ok).toBe(true)
    expect(parseHostGuards({ max_agents: 3, shell: 'x' }, { partial: true }).ok).toBe(false)
  })
})

describe('heartbeat body', () => {
  const body = {
    host: { hostId: 'a'.repeat(64), hostname: 'ALIENWARE', platform: 'wsl2', version: '0.31.0' },
    status: { state: 'working', agents: 2, secret: 'x', memAvailableGb: 12.34 },
    lanes: [{ name: 'glot', projectId: P1, status: { state: 'idle', runs: 3, last: 'a\u0007b' }, initial: { model: 'claude-opus-5-5-medium' } }],
    claims: ['not-a-uuid'],
  }
  it('keeps known telemetry and drops the rest', () => {
    const r = parseHeartbeat(body)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.status).toEqual({ state: 'working', agents: 2, memAvailableGb: 12.3 })
    expect(r.value.lanes[0]!.status).toEqual({ state: 'idle', runs: 3, last: 'a b' })
    expect(r.value.lanes[0]!.initial).toEqual({ model: 'claude-opus-5-5-medium' })
    expect(r.value.claims).toEqual([])
  })
  it('refuses a raw machine id and initial settings outside the closed set', () => {
    expect(parseHeartbeat({ ...body, host: { ...body.host, hostId: 'machine-123' } }).ok).toBe(false)
    expect(parseHeartbeat({ ...body, lanes: [{ ...body.lanes[0], initial: { repoDir: '/x' } }] }).ok).toBe(false)
  })
  it('keeps only the claim kinds it knows the daemon runs (ADR 0053 amendment)', () => {
    const takes = (t: unknown) => {
      const r = parseHeartbeat({ ...body, host: { ...body.host, takes: t } })
      return r.ok ? r.value.host.takes : null
    }
    expect(takes(['fresh_eyes', 'fresh_eyes', 'shell', 7])).toEqual(['fresh_eyes'])
    expect(takes(undefined)).toEqual([])
    expect(takes('fresh_eyes')).toEqual([])
  })
})

describe('which reports a lane may take', () => {
  const a = (over: Partial<AttemptLite>): AttemptLite => ({ report_id: 'r', status: 'failed', agent: 'mcp', pr_url: null, pr_state: null, merged_at: null, error: 'Agent found nothing', created_at: '2026-10-26T12:00:00Z', ...over })

  it('a live run or an open PR holds the report', () => {
    expect(hasLiveAttempt([a({ status: 'running' })])).toBe(true)
    expect(hasLiveAttempt([a({ pr_url: 'https://github.com/o/r/pull/1', pr_state: 'open' })])).toBe(true)
    expect(hasLiveAttempt([a({})])).toBe(false)
  })

  it('a local no-PR run starts a 7-day cooldown, an infra failure does not', () => {
    expect(inLocalCooldown([a({})], NOW)).toBe(true)
    expect(inLocalCooldown([a({ error: `${WORK_INFRA_PREFIX} git fetch: Permission denied` })], NOW)).toBe(false)
    expect(inLocalCooldown([a({ error: 'mushi work stopped by SIGTERM' })], NOW)).toBe(false)
    expect(inLocalCooldown([a({ created_at: '2026-10-10T12:00:00Z' })], NOW)).toBe(false)
  })

  it('ranks worst first, then newest', () => {
    const ranked = rankWorkCandidates([
      { id: 'low', severity: 'low', created_at: '2026-10-27T00:00:00Z' },
      { id: 'crit-old', severity: 'critical', created_at: '2026-10-01T00:00:00Z' },
      { id: 'crit-new', severity: 'critical', created_at: '2026-10-20T00:00:00Z' },
    ])
    expect(ranked.map((r) => r.id)).toEqual(['crit-new', 'crit-old', 'low'])
  })

  it('a paused, draining, stopped, follow-up-only or full lane takes nothing', () => {
    const cfg = laneConfigFromRow({ ...FULL, concurrency: 1, stop_at: null })
    expect(laneClaimBlock(cfg, 0, NOW)).toBeNull()
    expect(laneClaimBlock({ ...cfg, paused: true }, 0, NOW)).toMatch(/paused/)
    expect(laneClaimBlock({ ...cfg, drain: true }, 0, NOW)).toMatch(/draining/)
    expect(laneClaimBlock({ ...cfg, stop_at: '2026-10-27T11:00:00Z' }, 0, NOW)).toMatch(/stop date/)
    expect(laneClaimBlock({ ...cfg, mode: 'followups' }, 0, NOW)).toMatch(/review changes/)
    expect(laneClaimBlock(cfg, 1, NOW)).toMatch(/already runs 1 of 1/)
  })
})

describe('the claim race', () => {
  it('two claimers over one list end with different reports', async () => {
    const active = new Set<string>()
    let n = 0
    // An insert is atomic, as the partial unique index makes it; the awaits interleave the claimers.
    const tryClaim = async (c: { id: string }) => {
      await Promise.resolve()
      if (active.has(c.id)) return { won: false as const }
      active.add(c.id)
      return { won: true as const, claimId: `claim-${++n}` }
    }
    const list = [{ id: 'r1' }, { id: 'r2' }]
    const [a, b] = await Promise.all([claimFirstFree(list, tryClaim), claimFirstFree(list, tryClaim)])
    expect(new Set([a?.candidate.id, b?.candidate.id])).toEqual(new Set(['r1', 'r2']))
    const [c] = await Promise.all([claimFirstFree(list, tryClaim)])
    expect(c).toBeNull()
  })
})

describe('how a claim ends', () => {
  it('needs a known outcome; infra or code only with a failure', () => {
    expect(parseClaimDone({ outcome: 'merged' }).ok).toBe(false)
    expect(parseClaimDone({ outcome: 'no_change', failureKind: 'infra' }).ok).toBe(false)
    expect(parseClaimDone({ outcome: 'failed', failureKind: 'infra' }).ok).toBe(true)
    expect(parseClaimDone({ outcome: 'pr_opened' }).ok).toBe(false)
    expect(parseClaimDone({ outcome: 'pr_opened', prUrl: 'https://github.com/o/r/pull/7' }).ok).toBe(true)
  })
  it('requeues an infra failure on its own once a week, never a code failure', () => {
    expect(mayAutoRequeue({ failureKind: 'infra' }, [], NOW)).toBe(true)
    expect(mayAutoRequeue({ failureKind: 'code' }, [], NOW)).toBe(false)
    expect(mayAutoRequeue({ failureKind: 'infra' }, [{ claimed_at: '2026-10-26T12:00:00Z' }], NOW)).toBe(false)
    expect(mayAutoRequeue({ failureKind: 'infra' }, [{ claimed_at: new Date(NOW.getTime() - AUTO_REQUEUE_WINDOW_MS - 1).toISOString() }], NOW)).toBe(true)
  })
})

describe('recentlySkipped (2026-10-31: 401 skip re-claims of two reports in an hour)', () => {
  const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString()
  it('holds back a report whose claim ended skipped inside the cooldown, and nothing else', () => {
    const held = recentlySkipped(
      [
        { report_id: 'r-just-skipped', outcome: 'skipped', finished_at: at(15_000) },
        { report_id: 'r-old-skip', outcome: 'skipped', finished_at: at(SKIPPED_COOLDOWN_MS + 1) },
        { report_id: 'r-failed', outcome: 'failed', finished_at: at(1_000) },
        { report_id: 'r-running', outcome: 'skipped', finished_at: null },
        { report_id: null, outcome: 'skipped', finished_at: at(1_000) },
      ],
      NOW,
    )
    expect([...held]).toEqual(['r-just-skipped'])
  })
})

describe('infraLoopingReports (2026-10-29: 2,197 infra claims of one report in 33 hours)', () => {
  const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString()
  const infra = (id: string, n: number, msAgo = 60_000) => Array.from({ length: n }, () => ({ report_id: id, failure_kind: 'infra', finished_at: at(msAgo) }))
  it('holds a report at the cap of machine failures in the window, and nothing short of it', () => {
    const held = infraLoopingReports(
      [
        ...infra('r-loop', REPORT_INFRA_FAILURES_MAX),
        ...infra('r-five', 5), // the most a report had before it opened a PR
        ...infra('r-old', REPORT_INFRA_FAILURES_MAX, REPORT_INFRA_WINDOW_MS + 1),
        ...Array.from({ length: REPORT_INFRA_FAILURES_MAX }, () => ({ report_id: 'r-code', failure_kind: 'code', finished_at: at(1_000) })),
        ...Array.from({ length: REPORT_INFRA_FAILURES_MAX }, () => ({ report_id: 'r-running', failure_kind: 'infra', finished_at: null })),
        ...infra(null as unknown as string, REPORT_INFRA_FAILURES_MAX),
      ],
      NOW,
    )
    expect([...held]).toEqual(['r-loop'])
  })
})

describe('laneInfraBackoff', () => {
  const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString()
  const quota = "cursor-agent exited 1: ActionRequiredError: Increase limits for faster responses You're out of usage"
  it('holds a lane after machine-side failures in a row, longer each time, and says why', () => {
    const three = [0, 1, 2].map((i) => ({ failure_kind: 'infra', detail: quota, finished_at: at(30_000 + i * 20_000) }))
    // 3 in a row → 2 min after the newest (11:59:30).
    expect(laneInfraBackoff(three, NOW)).toMatch(/^The last 3 runs failed on the agent account \(its plan refused to run\); the lane waits until 12:01 UTC/)
    expect(laneInfraBackoff(three, new Date(NOW.getTime() + 2 * 60_000))).toBeNull()
    // One failure alone retries at once (requeued at the front, once).
    expect(laneInfraBackoff(three.slice(0, 1), NOW)).toBeNull()
  })

  it('a no_change that only says the plan refused counts too; a code failure or a success ends the streak', () => {
    const noChange = { failure_kind: null, detail: `no change (no verdict): ${quota}`, finished_at: at(10_000) }
    expect(laneInfraBackoff([noChange, { ...noChange, finished_at: at(20_000) }], NOW)).not.toBeNull()
    expect(laneInfraBackoff([{ failure_kind: 'code', detail: 'tests failed', finished_at: at(10_000) }, { failure_kind: 'infra', detail: quota, finished_at: at(20_000) }], NOW)).toBeNull()
    expect(laneInfraBackoff([], NOW)).toBeNull()
  })
})

describe('laneWriteNeeded (2026-10-31: every heartbeat rewrote ~20 lanes)', () => {
  const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString()
  const idle = { state: 'idle', runs: 3, prs: 1, last: 'skipped: x', stateSec: 120, inflight: [] }
  it('skips an idle lane whose state is unchanged and whose row is fresh, even as stateSec ticks', () => {
    expect(laneWriteNeeded({ status: idle, repo: 'a/b', last_seen_at: at(60_000) }, { status: { ...idle, stateSec: 180 }, repo: 'a/b' }, NOW)).toBe(false)
  })
  // 2026-11-30: the 5-min floor alone was the ~225 PATCHes an hour left (19 lanes x 12).
  it('leaves an unchanged idle lane unwritten for 15 minutes of beats, then refreshes it', () => {
    expect(IDLE_LANE_REFRESH_MS).toBe(15 * 60_000)
    expect(laneWriteNeeded({ status: idle, repo: 'a/b', last_seen_at: at(10 * 60_000) }, { status: { ...idle, stateSec: 720 }, repo: 'a/b' }, NOW)).toBe(false)
    expect(laneWriteNeeded({ status: idle, repo: 'a/b', last_seen_at: at(15 * 60_000) }, { status: idle, repo: 'a/b' }, NOW)).toBe(true)
  })
  it('writes when the state, a counter, the last line or the repo changed, or the row is stale', () => {
    const prev = { status: idle, repo: 'a/b', last_seen_at: at(60_000) }
    expect(laneWriteNeeded(prev, { status: { ...idle, state: 'backoff' }, repo: 'a/b' }, NOW)).toBe(true)
    expect(laneWriteNeeded(prev, { status: { ...idle, runs: 4 }, repo: 'a/b' }, NOW)).toBe(true)
    expect(laneWriteNeeded(prev, { status: idle, repo: 'a/c' }, NOW)).toBe(true)
    expect(laneWriteNeeded({ ...prev, last_seen_at: at(IDLE_LANE_REFRESH_MS) }, { status: idle, repo: 'a/b' }, NOW)).toBe(true)
  })
  // 2026-11-29: a busy lane was rewritten every beat because each run's ages
  // tick (~220 PATCHes an hour). The console adds the time since the write.
  const run = { runId: 'c1', kind: 'fix', reportId: 'r1', stage: 'agent', ageSec: 30, stageSec: 10, model: 'm', log: ['a'] }
  const busy = { ...idle, state: 'working', inflight: [run] }
  it('skips a busy lane when only the ages of its runs ticked and the row is younger than INFLIGHT_LANE_REFRESH_MS', () => {
    const ticked = { ...busy, inflight: [{ ...run, ageSec: 90, stageSec: 70 }] }
    expect(laneWriteNeeded({ status: busy, repo: 'a/b', last_seen_at: at(60_000) }, { status: ticked, repo: 'a/b' }, NOW)).toBe(false)
  })
  it('writes a busy lane when a run moved stage, logged a line, started or ended, or the row is stale', () => {
    const prev = { status: busy, repo: 'a/b', last_seen_at: at(60_000) }
    const next = (inflight: unknown[]) => ({ status: { ...busy, inflight }, repo: 'a/b' })
    expect(laneWriteNeeded(prev, next([{ ...run, stage: 'commit' }]), NOW)).toBe(true)
    expect(laneWriteNeeded(prev, next([{ ...run, log: ['a', 'b'] }]), NOW)).toBe(true)
    expect(laneWriteNeeded(prev, next([run, { ...run, runId: 'c2' }]), NOW)).toBe(true)
    expect(laneWriteNeeded(prev, { status: { ...busy, inflight: [], state: 'idle' }, repo: 'a/b' }, NOW)).toBe(true)
    expect(laneWriteNeeded({ ...prev, last_seen_at: at(INFLIGHT_LANE_REFRESH_MS) }, next([run]), NOW)).toBe(true)
  })
  // 2026-11-29 06:00 UTC: 313 PATCHes an hour with no run in flight, because a
  // working lane's agentMin and a waiting lane's idle poll count tick each beat.
  it('does not rewrite a lane whose only change is its agentMin / idle counters inside INFLIGHT_LANE_REFRESH_MS', () => {
    const working = { ...idle, state: 'working', agentMin: 73, idle: 0 }
    const waiting = { ...idle, state: 'slot-wait', agentMin: 150, idle: 2 }
    const fresh = at(INFLIGHT_LANE_REFRESH_MS - 1_000)
    expect(laneWriteNeeded({ status: working, repo: 'a/b', last_seen_at: fresh }, { status: { ...working, agentMin: 76, stateSec: 300 }, repo: 'a/b' }, NOW)).toBe(false)
    expect(laneWriteNeeded({ status: waiting, repo: 'a/b', last_seen_at: fresh }, { status: { ...waiting, idle: 5 }, repo: 'a/b' }, NOW)).toBe(false)
  })
  it('refreshes moved counters on the 3-min floor, unmoved ones on the 15-min floor, and any real change at once', () => {
    const working = { ...idle, state: 'working', agentMin: 73, idle: 0 }
    const moved = { status: { ...working, agentMin: 76 }, repo: 'a/b' }
    expect(laneWriteNeeded({ status: working, repo: 'a/b', last_seen_at: at(INFLIGHT_LANE_REFRESH_MS) }, moved, NOW)).toBe(true)
    expect(laneWriteNeeded({ status: working, repo: 'a/b', last_seen_at: at(INFLIGHT_LANE_REFRESH_MS) }, { status: working, repo: 'a/b' }, NOW)).toBe(false)
    expect(laneWriteNeeded({ status: working, repo: 'a/b', last_seen_at: at(IDLE_LANE_REFRESH_MS) }, { status: working, repo: 'a/b' }, NOW)).toBe(true)
    expect(laneWriteNeeded({ status: working, repo: 'a/b', last_seen_at: at(60_000) }, { status: { ...working, agentMin: 76, prs: 2 }, repo: 'a/b' }, NOW)).toBe(true)
  })
  it('keeps a busy lane with an unchanged stage and log unwritten for 3 minutes of beats, even as its counters tick', () => {
    const start = { ...busy, agentMin: 10 }
    let prev = { status: start as Record<string, unknown>, repo: 'a/b', last_seen_at: NOW.toISOString() }
    const beat = (i: number) => ({
      status: { ...start, agentMin: 10 + i, stateSec: 120 + 60 * i, inflight: [{ ...run, ageSec: 30 + 60 * i, stageSec: 10 + 60 * i }] },
      repo: 'a/b',
    })
    const writes: number[] = []
    for (let i = 1; i <= 6; i++) {
      const t = new Date(NOW.getTime() + i * 60_000)
      const next = beat(i)
      if (laneWriteNeeded(prev, next, t)) {
        writes.push(i)
        prev = { status: next.status, repo: 'a/b', last_seen_at: t.toISOString() }
      }
    }
    // Six one-minute beats: written at the 3-min floor and again 3 min later.
    expect(writes).toEqual([3, 6])
  })
})

describe('the coding agent per app (ADR 0080)', () => {
  it('the console may set it, closed to the two agents or null', () => {
    expect(parseLaneSettings({ agent: 'cursor' })).toEqual({ ok: true, value: { agent: 'cursor' } })
    expect(parseLaneSettings({ agent: null, model: 'opus' })).toEqual({ ok: true, value: { agent: null, model: 'opus' } })
    expect(parseLaneSettings({ agent: 'sh -c x' }).ok).toBe(false)
    // Never a heartbeat verb: the closed settings an older daemon reads stay seven.
    expect(LANE_VERBS).not.toContain('agent')
  })

  it('a heartbeat keeps lane_agent and the fallback word, and drops anything else', () => {
    const p = parseHeartbeat({
      host: { hostId: 'a'.repeat(64), hostname: 'k', platform: 'windows', version: '0.44.0', can: ['cursor_login', 'lane_agent', 'run_shell'] },
      status: { state: 'idle' },
      lanes: [{ name: 'glot', projectId: P1, status: { agent: 'claude', agentFallback: 'missing' } }, { name: 'yen', projectId: P1, status: { agentFallback: 'rm -rf' } }],
    })
    if (!p.ok) throw new Error(p.message)
    expect(p.value.status.can).toEqual(['cursor_login', 'lane_agent'])
    expect(p.value.lanes[0]!.status).toMatchObject({ agent: 'claude', agentFallback: 'missing' })
    expect(p.value.lanes[1]!.status).not.toHaveProperty('agentFallback')
  })
})
