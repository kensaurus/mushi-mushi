import { describe, expect, it } from 'vitest'
import { ciOverviewFixture, FIXTURE_NOW } from '../components/ci/__fixtures__/ciOverview'
import type { CiJobType, CiOverview } from './ciTypes'
import { buildCiStatus } from './ciStatus'
import { rankCiAlerts, waitLabels } from './ciAlerts'

const jobType = (over: Partial<CiJobType>): CiJobType => ({
  repo: 'kensaurus/mushi-mushi',
  workflow: 'CI',
  job: 'test',
  runs: 5,
  durationP50s: 300,
  durationP90s: 400,
  durationMaxS: 500,
  queueP50s: 30,
  codeFailures: 0,
  infraFailures: 0,
  failRate: 0,
  lastRunAt: '2026-10-21T10:40:00Z',
  ...over,
})

function rank(o: CiOverview) {
  return rankCiAlerts(o, buildCiStatus(o, FIXTURE_NOW), FIXTURE_NOW)
}

describe('jobs running long', () => {
  const slowRun = (job: CiOverview['jobs'][number], elapsedS: number, usualS: number) => ({ job, app: 'app', machine: null, elapsedS, usualS, slow: true, leftS: null })

  // Scorecard 2026-12-03 C7: six "X is running long" cards filled the first screen, the same jobs
  // again in Running now. Two or more are one card with a bar per job, worst first.
  it('makes one card for two or more, with a bar per job, worst first', () => {
    const o = ciOverviewFixture()
    const [a, b] = [{ ...o.jobs[0]!, id: 'ja', jobName: 'Gitleaks' }, { ...o.jobs[1]!, id: 'jb', jobName: 'deno check' }]
    const status = { ...buildCiStatus(o, FIXTURE_NOW), running: [slowRun(a, 480, 21), slowRun(b, 1200, 300)] }
    const slow = rankCiAlerts(o, status, FIXTURE_NOW).filter((x) => x.label === 'Running long')
    expect(slow).toHaveLength(1)
    expect(slow[0]).toMatchObject({ id: 'slow', title: '2 jobs are running long', debugJobId: 'jb', metric: { value: '+15', unit: 'min' } })
    expect(slow[0]!.bars!.map((x) => [x.label, x.display])).toEqual([['deno check', '+15 min'], ['Gitleaks', '+8 min']])
  })

  it('keeps one card per job when only one runs long', () => {
    const o = ciOverviewFixture()
    const status = { ...buildCiStatus(o, FIXTURE_NOW), running: [slowRun({ ...o.jobs[0]!, id: 'ja', jobName: 'Gitleaks' }, 480, 21)] }
    const slow = rankCiAlerts(o, status, FIXTURE_NOW).filter((x) => x.label === 'Running long')
    expect(slow.map((x) => [x.id, x.title])).toEqual([['slow:ja', 'Gitleaks is running long']])
  })
})

describe('rankCiAlerts', () => {
  it('puts every critical problem before every serious one', () => {
    const alerts = rank(ciOverviewFixture())
    const sev = alerts.map((a) => a.severity)
    expect(sev.length).toBeGreaterThan(1)
    expect(sev.lastIndexOf('critical')).toBeLessThan(sev.indexOf('serious') === -1 ? Infinity : sev.indexOf('serious'))
  })

  it('names a machine that stopped reporting, with how long it has been silent', () => {
    const down = rank(ciOverviewFixture()).find((a) => a.id === 'stale:h-aw')!
    expect(down.severity).toBe('critical')
    expect(down.title).toBe('alienware-wsl stopped reporting')
    // Heartbeat 09:00, now 12:00.
    expect(down.metric).toEqual({ value: '3.0', unit: 'h' })
    // The machine's own key goes last: rows carry runner keys, so those lead the hover.
    expect(down.keys.at(-1)).toBe('machine:alienware-wsl')
  })

  it('prints a fail percent from the failed runs and the total named in the same card', () => {
    // 12/13 was shown as 100%, 3/5 as 75%, 3/7 as 50%: the percent came from failRate,
    // which drops runs that never finished testing, while the sentence counts every run.
    const o = ciOverviewFixture()
    o.stats.byJob = [
      jobType({ job: 'lint', runs: 13, codeFailures: 12, failRate: 1 }),
      jobType({ job: 'test', runs: 5, codeFailures: 3, failRate: 0.75 }),
      jobType({ job: 'e2e', runs: 7, codeFailures: 3, failRate: 0.5 }),
    ]
    const byTitle = new Map(rank(o).filter((a) => a.id.startsWith('fails:')).map((a) => [a.title, a]))
    expect(byTitle.get('lint keeps failing')).toMatchObject({
      detail: expect.stringContaining('12 of its last 13 runs failed'),
      metric: { value: '92', unit: '% fail' },
      rate: 12 / 13,
    })
    expect(byTitle.get('test keeps failing')).toMatchObject({
      detail: expect.stringContaining('3 of its last 5 runs failed'),
      metric: { value: '60', unit: '% fail' },
      rate: 3 / 5,
    })
    expect(byTitle.get('e2e keeps failing')).toMatchObject({
      detail: expect.stringContaining('3 of its last 7 runs failed'),
      metric: { value: '43', unit: '% fail' },
      rate: 3 / 7,
    })
  })

  it('flags a job that keeps failing, links its newest failing log, and lights its job and app', () => {
    const o = ciOverviewFixture()
    o.stats.byJob = [jobType({ job: 'test', runs: 4, codeFailures: 3, failRate: 0.75 })]
    o.jobs = o.jobs.map((j) => (j.id === 'j7' ? { ...j, htmlUrl: 'https://github.com/kensaurus/mushi-mushi/actions/runs/7/job/7' } : j))
    const a = rank(o).find((x) => x.id.startsWith('fails:'))!
    expect(a.severity).toBe('critical')
    expect(a.title).toBe('test keeps failing')
    expect(a.detail).toContain('3 of its last 4 runs failed')
    expect(a.metric).toEqual({ value: '75', unit: '% fail' })
    expect(a.href).toBe('https://github.com/kensaurus/mushi-mushi/actions/runs/7/job/7')
    expect(a.keys).toEqual(['job:kensaurus/mushi-mushi|test', 'repo:kensaurus/mushi-mushi'])
  })

  it('says when a failing job last ran, once that is two days ago or more', () => {
    const detail = (hoursAgo: number) => {
      const o = ciOverviewFixture()
      o.stats.byJob = [jobType({ runs: 3, codeFailures: 3, failRate: 1, lastRunAt: new Date(FIXTURE_NOW - hoursAgo * 3_600_000).toISOString() })]
      return rank(o).find((x) => x.id.startsWith('fails:'))!.detail
    }
    expect(detail(73)).toBe('3 of its last 3 runs failed · CI. Last run 3 days ago.')
    expect(detail(5)).toBe('3 of its last 3 runs failed · CI.')
  })

  it('merges one job that keeps failing in several apps into ONE card, a bar per app', () => {
    const o = ciOverviewFixture()
    o.repos = [...o.repos, { ...o.repos[0]!, projectId: 'p-yen', projectName: 'yen-yen', repo: 'kensaurus/yen-yen' }]
    o.stats.byJob = [
      jobType({ repo: 'kensaurus/mushi-mushi', job: 'Check Mushi SDK freshness', runs: 4, codeFailures: 3, failRate: 0.75 }),
      jobType({ repo: 'kensaurus/yen-yen', job: 'Check Mushi SDK freshness', runs: 2, codeFailures: 2, failRate: 1 }),
      jobType({ repo: 'kensaurus/mushi-mushi', job: 'test', runs: 4, codeFailures: 2, failRate: 0.5 }),
    ]
    const alerts = rank(o)
    const merged = alerts.filter((a) => a.title === 'Check Mushi SDK freshness keeps failing')
    expect(merged).toHaveLength(1)
    // 5 of 6 runs failed across the two apps: the big number is that share, not the worst app's rate.
    expect(merged[0]).toMatchObject({ id: 'fails-many:check mushi sdk freshness', app: '2 apps', projectId: null, metric: { value: '83', unit: '% fail' } })
    expect(merged[0]!.detail).toContain('5 of 6 runs failed')
    expect(merged[0]!.bars!.map((b) => [b.label, b.display])).toEqual([
      ['mushi-mushi', '75%'],
      ['yen-yen', '100%'],
    ])
    // A job failing in one app keeps its own card, filed under that app, with the job to debug.
    const own = alerts.find((a) => a.id.startsWith('fails:'))!
    expect(own.title).toBe('test keeps failing')
    expect(own.projectId).toBe(o.repos.find((r) => r.repo === 'kensaurus/mushi-mushi')!.projectId)
    expect(own.debugJobId).toBe('j7')
  })

  it('points each card at the job "Why it failed" opens, and at its app when it is one app', () => {
    const alerts = rank(ciOverviewFixture())
    expect(alerts.find((a) => a.id === 'infra')!.debugJobId).toBe('j6')
    expect(alerts.find((a) => a.id === 'stale:h-aw')).toMatchObject({ projectId: null, debugJobId: null })
  })

  it('does not call a single failure "keeps failing"', () => {
    const o = ciOverviewFixture()
    o.stats.byJob = [jobType({ codeFailures: 1, failRate: 1, runs: 1 })]
    expect(rank(o).some((a) => a.id.startsWith('fails:'))).toBe(false)
  })

  it('grades an app by pass rate: under 70% critical, under 80% serious, 80% and up nothing', () => {
    const o = ciOverviewFixture()
    o.repos = [
      {
        ...o.repos[0]!,
        repo: 'a/low',
        projectName: 'low',
        passRate: 0.6,
        jobs7d: 40,
        queueP95s: 60,
      },
      {
        ...o.repos[0]!,
        repo: 'a/mid',
        projectName: 'mid',
        passRate: 0.75,
        jobs7d: 40,
        queueP95s: 60,
      },
      { ...o.repos[0]!, repo: 'a/ok', projectName: 'ok', passRate: 0.9, jobs7d: 40, queueP95s: 60 },
    ]
    const pass = rank(o).filter((a) => a.id.startsWith('pass:'))
    expect(pass.map((a) => [a.app, a.severity])).toEqual([
      ['low', 'critical'],
      ['mid', 'serious'],
    ])
  })

  it('puts every app that waits long for a machine into ONE "Queue wait" card, a bar per app', () => {
    const o = ciOverviewFixture()
    const r0 = o.repos[0]!
    o.repos = [
      { ...r0, repo: 'a/one', projectName: 'one', passRate: 0.95, queueP95s: 20 * 60 },
      { ...r0, repo: 'a/two', projectName: 'two', passRate: 0.95, queueP95s: 40 * 60 },
      { ...r0, repo: 'a/three', projectName: 'three', passRate: 0.95, queueP95s: 12 * 60 },
      { ...r0, repo: 'a/four', projectName: 'four', passRate: 0.95, queueP95s: 15 * 60 },
      { ...r0, repo: 'a/fine', projectName: 'fine', passRate: 0.95, queueP95s: 60 },
    ]
    const waits = rank(o).filter((a) => a.label === 'Queue wait')
    expect(waits).toHaveLength(1)
    // The minutes are the week's 1-in-20 waits. The title has to say so: "4 apps wait for a
    // machine" read as the live queue (report a44c6697).
    expect(waits[0]!.title).toBe('4 apps: 1 job in 20 waits 40 min')
    expect(waits[0]!.detail).toBe('Over the last 7 days, not right now.')
    expect(waits[0]!.bars!.map((b) => [b.label, b.display, b.severity])).toEqual([
      ['two', '40 min', 'critical'],
      ['one', '20 min', 'serious'],
      ['four', '15 min', 'serious'],
      ['three', '12 min', 'serious'],
    ])
    expect(waits[0]!.metric).toEqual({ value: '40', unit: 'min' })
    expect(waits[0]!.keys).toHaveLength(4)
  })

  it('groups apps failing often per severity, but keeps a job that keeps failing as its own card with its rate', () => {
    const o = ciOverviewFixture()
    const r0 = o.repos[0]!
    o.repos = ['x', 'y', 'z'].map((n) => ({ ...r0, repo: `a/${n}`, projectName: n, passRate: 0.75, jobs7d: 40, queueP95s: 60 }))
    o.stats.byJob = [jobType({ job: 'Build & Test', codeFailures: 8, failRate: 0.53, runs: 15 })]
    const alerts = rank(o)
    const failing = alerts.filter((a) => a.label === 'Failing often')
    expect(failing).toHaveLength(1)
    expect(failing[0]!.bars).toHaveLength(3)
    const keeps = alerts.find((a) => a.id.startsWith('fails:'))!
    expect(keeps.rate).toBeCloseTo(0.53)
    expect(keeps.metric).toEqual({ value: '53', unit: '% fail' })
  })

  it('counts jobs a test machine stopped as "never finished", not as failures', () => {
    const a = rank(ciOverviewFixture()).find((x) => x.id === 'infra')!
    expect(a.title).toMatch(/^6 of the newest [\d,]+ jobs never finished$/)
    expect(a.detail).toContain('Not code failures')
    expect(a.jump).toBe('?view=machines#ci-infra')
  })

  it('says nothing when nothing is wrong', () => {
    const o = ciOverviewFixture({ hosts: [], jobs: [] })
    o.repos = o.repos.map((r) => ({ ...r, passRate: 0.95, queueP95s: 30 }))
    o.stats = { ...o.stats, infraFailures: 0, byJob: [] }
    expect(rank(o)).toEqual([])
  })
})

/** Eight "kensaurus-local" jobs wait; only overseas-ci has the label; two idle machines lack it (live, 2026-11-18). */
function waitingForLocal(): CiOverview {
  const base = ciOverviewFixture()
  const host = (hostId: string, hostname: string) => ({ ...base.hosts[0]!, hostId, hostname, stale: false, runners: [] })
  const tmpl = base.jobs.find((j) => j.id === 'j2')!
  const run = base.jobs.find((j) => j.id === 'j1')!
  const local = ['self-hosted', 'kensaurus-local']
  return {
    ...base,
    hosts: [host('h-os', 'overseas-ci'), host('h-a1', 'alienware-ci'), host('h-a2', 'alienwarex16')],
    runners: [{ ...base.runners[0]!, name: 'aw-glot.it-1', hostId: 'h-os', labels: local }],
    jobs: [
      { ...run, id: 'r1', labels: local, runnerName: 'aw-glot.it-1' },
      ...Array.from({ length: 8 }, (_, i) => ({ ...tmpl, id: `w${i}`, labels: local, createdAt: '2026-10-21T11:45:00Z' })),
    ],
  }
}

describe('the waiting card as label chips (2026-11-18)', () => {
  it('names the needed label, the machine that has it and the idle ones missing it', () => {
    const o = waitingForLocal()
    const status = buildCiStatus(o, FIXTURE_NOW)
    const a = rankCiAlerts(o, status, FIXTURE_NOW).find((x) => x.id === 'waiting')!
    expect(a.title).toBe('8 jobs waiting for a machine')
    expect(a.labels).toEqual({ needs: ['kensaurus-local'], has: ['overseas-ci'], missing: ['alienware-ci', 'alienwarex16'] })
    // The sentence stays, for the screen-reader headline.
    expect(a.detail).toBe(status.waitWhy)
    expect(a.detail).toContain('alienware-ci and alienwarex16 are idle')
    // Pointing at the card lights the machine tiles with (or without) the label.
    expect(a.keys).toContain('label:kensaurus-local')
  })

  it('says no machine has the label when none ran such a job', () => {
    const o = waitingForLocal()
    o.jobs = o.jobs.filter((j) => j.id !== 'r1')
    o.runners = []
    const a = rankCiAlerts(o, buildCiStatus(o, FIXTURE_NOW), FIXTURE_NOW).find((x) => x.id === 'waiting')!
    expect(a.labels).toEqual({ needs: ['kensaurus-local'], has: [], missing: ['alienware-ci', 'alienwarex16', 'overseas-ci'] })
  })

  it('draws no chips for jobs waiting on GitHub cloud', () => {
    const o = waitingForLocal()
    o.jobs = o.jobs.map((j) => (j.id.startsWith('w') ? { ...j, labels: ['ubuntu-latest'] } : j))
    const status = buildCiStatus(o, FIXTURE_NOW)
    expect(waitLabels(status)).toBeNull()
    const a = rankCiAlerts(o, status, FIXTURE_NOW).find((x) => x.id === 'waiting')!
    expect(a.labels).toBeUndefined()
    expect(a.detail).toBe("They wait for GitHub's cloud (“ubuntu-latest”), not for your machines.")
  })
})
