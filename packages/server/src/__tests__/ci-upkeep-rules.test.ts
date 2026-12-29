/**
 * FILE: packages/server/src/__tests__/ci-upkeep-rules.test.ts
 * PURPOSE: The CI rules Mushi runs by itself (_shared/ci-upkeep-rules.ts). Names and numbers are made up.
 */

import { describe, expect, it } from 'vitest'
import { findCiWork, poolOf, type CiFindInput, type CiFindJob } from '../../supabase/functions/_shared/ci-upkeep-rules.ts'
import { readWorkflow } from '../../supabase/functions/_shared/ci-cost-rules.ts'

const NOW = Date.UTC(2026, 0, 15)
const DAY = 24 * 60 * 60_000

const YAML = `
name: CI
on: [push, pull_request]
jobs:
  build:
    name: Build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: make build
  scan:
    name: Scan
    runs-on: ubuntu-latest
    permissions: { contents: read }
    steps:
      - uses: actions/checkout@v5
      - run: make scan
  paths:
    name: Changed paths
    runs-on: ubuntu-latest
    outputs: { web: 'x' }
    steps:
      - run: make paths
  visual:
    name: Visual
    needs: [build, paths]
    if: \${{ !cancelled() && needs.build.result == 'success' }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: make visual
  all:
    name: All green
    needs: [build, visual]
    if: always()
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
`
const wf = (text = YAML) => readWorkflow({ repo: 'acme/web', path: '.github/workflows/ci.yml', text })!

/** Nothing waits for Build here, as nothing waits for Scan. */
const FREE = wf(YAML.replace('needs: [build, paths]', 'needs: [paths]').replace('needs: [build, visual]', 'needs: [paths, visual]'))

let id = 0
const job = (o: Partial<CiFindJob>): CiFindJob => ({
  runId: ++id, runAttempt: 1, workflow: 'CI', job: 'Build', event: 'pull_request', fromFork: false, branch: 'feat', sha: `s${id}`,
  conclusion: 'success', infra: false, createdAt: NOW - DAY, queueSeconds: 60, durationSeconds: 600, pool: 'github:ubuntu-latest', ...o,
})
/** n runs, each with a Build job and the given one, spread over the last `days` days. */
const runs = (n: number, o: (i: number) => Partial<CiFindJob>, days = 13): CiFindJob[] =>
  Array.from({ length: n }, (_, i) => {
    const runId = ++id
    const at = { runId, sha: `s${runId}`, createdAt: NOW - ((i + 1) * days * DAY) / (n + 1) }
    return [job(at), job({ ...at, ...o(i) })]
  }).flat()
const input = (jobs: CiFindJob[], o: Partial<CiFindInput> = {}): CiFindInput => ({
  now: NOW, defaultBranch: 'main', jobs, workflows: [wf()], requiredChecks: [], trees: new Map(), ...o,
})
const rules = (i: CiFindInput) => findCiWork(i).finds.map((f) => `${f.rule}:${f.job ?? f.workflow}`)

describe('where a run came from', () => {
  const FORK = { fromFork: true, branch: 'main' }
  const redLint = (of: (i: number) => Partial<CiFindJob>) => runs(20, (i) => ({ job: 'Lint', conclusion: i < 14 ? 'failure' : 'success', ...of(i) })).filter((j) => j.job === 'Lint')
  const stopped = (n: number, o: Partial<CiFindJob>) => runs(n, () => ({ job: 'Slow', conclusion: 'cancelled', infra: false, durationSeconds: 1200, ...o })).filter((j) => j.job === 'Slow')

  it('a job seen only in pull requests from forks is no find, whatever its branch is called', () => {
    expect(rules(input(redLint(() => ({}))))).toEqual(['often_red:Lint'])
    expect(rules(input(redLint(() => FORK)))).toEqual([])
    // GitHub did not say: counted as from a fork.
    expect(rules(input(redLint(() => ({ fromFork: null, branch: 'main' }))))).toEqual([])
    expect(rules(input(redLint(() => ({ fromFork: null, event: null }))))).toEqual([])
  })
  it('a push, a schedule or a manual start is always of the repository itself', () => {
    for (const event of ['push', 'schedule', 'workflow_dispatch']) expect(rules(input(redLint(() => ({ fromFork: null, event, branch: 'main', conclusion: 'failure' }))))).toEqual(['often_red:Lint'])
  })
  it('a job whose only stops were in runs from forks is no find', () => {
    const good = runs(5, () => ({ job: 'Slow', durationSeconds: 300 })).filter((j) => j.job === 'Slow')
    expect(rules(input([...good, ...stopped(4, {})]))).toEqual(['time_limit:Slow'])
    expect(rules(input([...good, ...stopped(4, FORK)]))).toEqual([])
  })
  it('with both kinds, only the own runs are counted, linked and drawn', () => {
    const own = redLint(() => ({}))
    const theirs = redLint(() => ({ ...FORK, conclusion: 'failure' }))
    const { finds } = findCiWork(input([...own, ...theirs]))
    expect(finds).toEqual(findCiWork(input(own)).finds)
    const ids = new Set(own.map((j) => j.runId))
    expect(finds).toMatchObject([{ rule: 'often_red', red: 14, finished: 20 }])
    expect(finds[0]!.runs.length).toBeGreaterThan(0)
    expect(finds[0]!.runs.every((r) => ids.has(r.id))).toBe(true)
    expect(finds[0]!.drawn).toHaveLength(20)
  })
})

describe('tiny_job', () => {
  const scans = (o: Partial<CiFindJob> = {}) => runs(40, () => ({ job: 'Scan', durationSeconds: 30, queueSeconds: 360, ...o }))
  it('finds a short job that waits, with machine and waiting hours apart', () => {
    const f = findCiWork(input(scans(), { workflows: [FREE] })).finds.find((x) => x.rule === 'tiny_job')!
    expect(f).toMatchObject({ job: 'Scan', partner: 'Build', runsPerWeek: 20, medianSeconds: 30 })
    expect(f.machineHoursWeek).toBeCloseTo(0.17, 2)
    expect(f.waitingHoursWeek).toBeCloseTo(2, 2)
  })
  it('leaves a job alone that is short only after a merge, because it leaves its work out there', () => {
    const jobs = scans().map((j, i) => (j.job !== 'Scan' ? j : i % 8 === 1 ? { ...j, durationSeconds: 500 } : { ...j, event: 'push', branch: 'main', durationSeconds: 8 }))
    expect(rules(input(jobs, { workflows: [FREE] }))).toEqual([])
  })
  it('needs an hour of waiting a week', () => expect(rules(input(scans({ queueSeconds: 170 }), { workflows: [FREE] }))).toEqual([]))
  it('leaves it alone when a red step would hold back more or less than before', () => {
    const waits = (all: string, visual = '[paths]') => rules(input(scans(), { workflows: [wf(YAML.replace('needs: [build, visual]', `needs: ${all}`).replace('needs: [build, paths]', `needs: ${visual}`))] }))
    expect(waits('[scan, visual]')).toEqual([])
    expect(waits('[build, visual]')).toEqual([])
    expect(waits('[scan, build]')).toEqual(['tiny_job:Scan'])
    expect(rules(input(scans(), { requiredChecks: ['Build'], workflows: [FREE] }))).toEqual([])
  })
  it('leaves a required check alone', () => expect(rules(input(scans(), { workflows: [FREE], requiredChecks: ['Scan'] }))).toEqual([]))
  it('says nothing when the required checks could not be read', () => {
    const r = findCiWork(input(scans(), { requiredChecks: null }))
    expect(r.finds).toEqual([])
    expect(r.unjudged).toContainEqual({ rule: 'tiny_job', workflow: 'CI', job: 'Scan', why: 'required_unknown' })
  })
  it('leaves a job alone whose result another job reads', () => {
    expect(rules(input(runs(40, () => ({ job: 'Changed paths', durationSeconds: 20, queueSeconds: 360 }))))).toEqual([])
  })
  it('leaves the job alone that only sums up the others', () => {
    expect(rules(input(runs(40, () => ({ job: 'All green', durationSeconds: 3, queueSeconds: 360 }))))).toEqual([])
  })
  it('leaves a job alone with a write right the other job does not have', () => {
    const scan = { ...FREE.jobs.find((j) => j.id === 'scan')!, writes: ['security-events'] }
    expect(rules(input(scans(), { workflows: [{ ...FREE, jobs: FREE.jobs.map((j) => (j.id === 'scan' ? scan : j)) }] }))).toEqual([])
  })
  it('needs another job of the same runs on the same machines', () => {
    expect(rules(input(scans({ pool: 'github:windows-latest' }), { workflows: [FREE] }))).toEqual([])
  })
  it('needs 15 green runs a week', () => {
    expect(rules(input(runs(29, () => ({ job: 'Scan', durationSeconds: 30, queueSeconds: 360 })), { workflows: [FREE] }))).toEqual([])
  })
  it('leaves out jobs that never started', () => {
    expect(rules(input(scans({ durationSeconds: null, conclusion: 'cancelled' })))).toEqual([])
  })
})

describe('repeated_on_main', () => {
  const both = (n: number, main: Partial<CiFindJob> = {}, tree = (i: number) => `t${i}`) => {
    const trees = new Map<string, string>()
    const jobs = Array.from({ length: n }, (_, i) => {
      trees.set(`pr${i}`, `t${i}`)
      trees.set(`main${i}`, tree(i))
      const at = NOW - (i + 1) * DAY
      return [
        job({ sha: `pr${i}`, createdAt: at }),
        job({ sha: `main${i}`, event: 'push', branch: 'main', createdAt: at + 3600_000, ...main }),
      ]
    }).flat()
    return input(jobs, { trees })
  }
  it('counts main runs of a tree that was already green in the pull request', () => {
    const f = findCiWork(both(10)).finds.find((x) => x.rule === 'repeated_on_main')!
    expect(f).toMatchObject({ job: 'Build', repeats: 10, mainRuns: 10, redOnMain: 0 })
    expect(f.machineHoursWeek).toBeCloseTo(0.83, 2)
  })
  it('counts nothing without the same tree', () => expect(rules(both(10, {}, (i) => `other${i}`))).toEqual([]))
  it('counts only runs of a pull request that checked out its files', () => {
    const i = both(10)
    expect(rules({ ...i, jobs: i.jobs.map((j) => (j.event === 'push' ? j : { ...j, event: 'pull_request_target' })) })).toEqual([])
  })
  it('says nothing more once the second run leaves its work out', () => expect(rules(both(10, { durationSeconds: 8 }))).toEqual([]))
  it('names five runs with the one that was green before, red ones first', () => {
    const i = both(10)
    const main = i.jobs.filter((j) => j.event === 'push')
    const red = main.at(-1)!
    const f = findCiWork({ ...i, jobs: i.jobs.map((j) => (j === red ? { ...j, conclusion: 'failure' } : j)) }).finds[0]!
    const before = (sha: string) => i.jobs.find((j) => j.sha === sha.replace('main', 'pr'))!.runId
    expect(f.runs).toEqual([red, ...main.slice(0, 4)].map((j) => ({ id: j.runId, attempt: 1, greenBefore: { id: before(j.sha!), attempt: 1 } })))
  })
  it('counts nothing when the pull request run was red', () => {
    const i = both(10)
    expect(rules({ ...i, jobs: i.jobs.map((j) => (j.event === 'push' ? j : { ...j, conclusion: 'failure' })) })).not.toContain('repeated_on_main:Build')
  })
  it('does not count a pull request run that came after the main run', () => {
    const i = both(10)
    expect(rules({ ...i, jobs: i.jobs.map((j) => (j.event === 'push' ? j : { ...j, createdAt: j.createdAt + 2 * 3600_000 })) })).toEqual([])
  })
  it('leaves a job alone with a write right: it puts something out', () => {
    expect(rules({ ...both(10), workflows: [wf(YAML.replace('jobs:', 'permissions: { security-events: write }\njobs:'))] })).toEqual([])
  })
  it('leaves a job alone that opens something with a secret: the files are not all it looks at', () => {
    expect(rules({ ...both(10), workflows: [wf(YAML.replace('make build', 'make build KEY=${{ secrets.DB_URL }}'))] })).toEqual([])
    expect(rules({ ...both(10), workflows: [wf(YAML.replace('make build', 'make build KEY=${{ secrets.GITHUB_TOKEN }}'))] })).toEqual(['repeated_on_main:Build'])
  })
  it('counts the jobs of a matrix as one', () => {
    const i = both(10)
    const jobs = i.jobs.flatMap((j) => ['linux', 'mac'].map((os) => ({ ...j, job: `Build (${os})` })))
    const f = findCiWork({ ...i, jobs, workflows: [wf(YAML.replace('name: Build', 'name: Build (${{ matrix.os }})'))] }).finds
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ job: 'Build (*)', repeats: 20, mainRuns: 20 })
  })
  it('says when the main run also stores something', () => {
    const text = YAML.replace('- run: make build', '- uses: actions/upload-artifact@v5\n      - run: make build')
    const f = findCiWork({ ...both(10), workflows: [wf(text)] }).finds.find((x) => x.rule === 'repeated_on_main')!
    expect(f.stores).toEqual(['actions/upload-artifact'])
  })
  it('leaves a job alone that other jobs on main need', () => {
    const text = YAML.replace("if: always()", 'environment: production')
    expect(rules({ ...both(10), workflows: [wf(text)] })).toEqual([])
  })
})

describe('often_red', () => {
  const visual = (n: number, red: number, o: Partial<CiFindJob> = {}) =>
    runs(n, (i) => ({ job: 'Visual', conclusion: i < red ? 'failure' : 'success', ...o }))
  it('finds a check that is red in half of 20 runs', () => {
    const f = findCiWork(input(visual(20, 10))).finds.find((x) => x.rule === 'often_red')!
    expect(f).toMatchObject({ job: 'Visual', red: 10, finished: 20 })
    expect(f.runs).toHaveLength(5)
  })
  it('needs 20 finished runs', () => expect(rules(input(visual(19, 19)))).toEqual([]))
  it('needs half of them red', () => expect(rules(input(visual(20, 9)))).toEqual([]))
  it('leaves a check alone that a required one waits for', () => {
    expect(rules(input(visual(20, 20), { requiredChecks: ['All green'] }))).toEqual([])
  })
  it('finds it when the required one was green in the same run all the same', () => {
    const jobs = visual(20, 20)
    const green = jobs.filter((j) => j.job === 'Visual').map((j) => job({ runId: j.runId, sha: j.sha, createdAt: j.createdAt, job: 'All green', durationSeconds: 3 }))
    expect(rules(input([...jobs, ...green], { requiredChecks: ['All green'] }))).toContain('often_red:Visual')
  })
  it('does not count a lost machine as red', () => expect(rules(input(visual(20, 20, { infra: true })))).toEqual([]))
  it('counts the last attempt of a run', () => {
    const jobs = visual(20, 20)
    const again = jobs.filter((j) => j.job === 'Visual').map((j) => ({ ...j, runAttempt: 2, conclusion: 'success' }))
    expect(rules(input([...jobs, ...again]))).toEqual([])
  })
  it('counts how often the commit went to main with the check red', () => {
    const jobs = visual(20, 20)
    const reds = jobs.filter((j) => j.job === 'Visual')
    const trees = new Map(reds.map((j) => [j.sha!, `t${j.sha}`]))
    trees.set('m1', `t${reds[0].sha}`)
    const f = findCiWork(input(jobs, { trees, mainShas: ['m1'] })).finds.find((x) => x.rule === 'often_red')!
    expect(f.mergedRed).toBe(1)
  })
})

describe('often_red on a schedule', () => {
  const nights = (n: number, red: number, o: Partial<CiFindJob> = {}) =>
    Array.from({ length: n }, (_, i) => job({ job: 'Visual', event: 'schedule', branch: 'main', conclusion: i < red ? 'failure' : 'success', createdAt: NOW - (i + 1) * DAY, ...o }))
  it('finds a scheduled job that was red five times and never green', () => {
    expect(findCiWork(input(nights(5, 5), { requiredChecks: null })).finds).toMatchObject([{ rule: 'often_red', job: 'Visual', scheduled: true, red: 5, finished: 5 }])
  })
  it('needs five runs, all of them red', () => {
    expect(rules(input(nights(4, 4)))).toEqual([])
    expect(rules(input(nights(10, 9)))).toEqual([])
    expect(rules(input(nights(5, 5, { infra: true })))).toEqual([])
  })
  it('is judged apart from the runs of a pull request', () => {
    expect(rules(input([...nights(5, 5), ...runs(20, () => ({ job: 'Visual' }))]))).toEqual(['often_red:Visual'])
    expect(rules(input([...nights(13, 10), ...runs(8, () => ({ job: 'Visual' }))]))).toEqual([])
  })
})

describe('time_limit', () => {
  const LIMIT = wf(YAML.replace('name: Visual', 'name: Visual\n    timeout-minutes: 20'))
  const stopped = (n: number, secs = 1200, o: (i: number) => Partial<CiFindJob> = () => ({})) => runs(n, (i) => ({ job: 'Visual', conclusion: 'cancelled', durationSeconds: secs, ...o(i) }))
  const find = (jobs: CiFindJob[], o: Partial<CiFindInput> = {}) => findCiWork(input(jobs, o)).finds.find((x) => x.rule === 'time_limit')
  it('finds a job that its time limit stopped three times', () => {
    const f = find(stopped(3), { workflows: [LIMIT] })!
    expect(f).toMatchObject({ job: 'Visual', atLimit: 3, limitMinutes: 20, limitSeen: 'file' })
    expect(f.machineHoursWeek).toBeCloseTo(0.5, 2)
    expect(find(stopped(2), { workflows: [LIMIT] })).toBeUndefined()
  })
  it('names the attempt that was stopped, not the one that was green after it', () => {
    const jobs = stopped(3)
    const again = jobs.filter((j) => j.job === 'Visual').map((j) => ({ ...j, runAttempt: 2, conclusion: 'success', durationSeconds: 300, createdAt: j.createdAt + 3600_000 }))
    const f = find([...jobs, ...again], { workflows: [LIMIT] })!
    expect(f.runs).toEqual(jobs.filter((j) => j.job === 'Visual').map((j) => ({ id: j.runId, attempt: 1 })))
  })
  it('shows how long the green runs take and whether they come closer to the limit', () => {
    const green = (days: number, secs: number) => Array.from({ length: 6 }, (_, i) => job({ job: 'Visual', durationSeconds: secs + i, createdAt: NOW - (days + i) * DAY + DAY / 2 }))
    expect(find([...stopped(3), ...green(1, 1000), ...green(8, 700)], { workflows: [LIMIT] })).toMatchObject({ medianSeconds: 705, p90Seconds: 1004, before: 702, after: 1002 })
    const few = find([...stopped(3), ...green(1, 1000).slice(0, 4)], { workflows: [LIMIT] })!
    expect(few.before).toBeUndefined()
  })
  it('takes the word of GitHub before the file: the file has the limit of today', () => {
    expect(find(stopped(3, 700, (i) => ({ atLimit: true, durationSeconds: 700 + i * 60 })), { workflows: [LIMIT] })).toMatchObject({ atLimit: 3, limitSeen: 'github' })
  })
  it('without either, takes jobs that all ran for the same time, and says that it is a guess', () => {
    expect(find(stopped(3))).toMatchObject({ atLimit: 3, limitMinutes: 20, limitSeen: 'same_length' })
    expect(find(stopped(3, 1200, (i) => ({ durationSeconds: 1200 + i * 60 })))).toBeUndefined()
    // All started at once: something else stopped them.
    expect(find(stopped(3).map((j) => ({ ...j, createdAt: NOW - DAY })))).toBeUndefined()
  })
  it('leaves the list once it was green for long enough since the last stop', () => {
    // `before` green runs and three stops, then `since` green runs.
    const history = (before: number, since: number) => find(
      [...Array.from({ length: before }, () => 'success'), 'cancelled', 'cancelled', 'cancelled', ...Array.from({ length: since }, () => 'success')]
        .map((conclusion, i, all) => job({ job: 'Visual', conclusion, durationSeconds: conclusion === 'success' ? 600 : 1200, createdAt: NOW - (all.length - i) * 3600_000 })),
      { workflows: [LIMIT] },
    )
    // Stopped 3 times in 20 runs: 20 more at that rate would have stopped 3 times again.
    expect(history(17, 20)).toBeUndefined()
    expect(history(17, 19)).toMatchObject({ atLimit: 3 })
    // It hangs now and then: 25 green runs in a row are nothing special at 3 in 100.
    expect(history(97, 25)).toMatchObject({ atLimit: 3 })
    // Never green before: a few green runs show the repair, four are too few.
    expect(history(0, 5)).toBeUndefined()
    expect(history(0, 4)).toMatchObject({ atLimit: 3 })
  })
  it('puts the hours a newer commit or a red job stopped beside it', () => {
    const jobs = [...stopped(3), ...stopped(4, 720, (i) => ({ durationSeconds: 720 + i * 60 }))].map((j) => ({ ...j, branch: `b${j.runId}` }))
    const others = jobs.filter((j) => j.conclusion === 'cancelled' && j.durationSeconds !== 1200)
    const newer = job({ branch: others[0].branch, createdAt: others[0].createdAt + 780_000, conclusion: 'skipped', durationSeconds: null })
    const red = jobs.map((j) => (j.runId === others[1].runId && j.job === 'Build' ? { ...j, conclusion: 'failure' } : j))
    const f = find([...red, newer], { workflows: [LIMIT] })!
    expect(f.stoppedBy!.newer_commit).toBeCloseTo(720 / 3600 / 2, 3)
    expect(f.stoppedBy!.red_job).toBeCloseTo(780 / 3600 / 2, 3)
    expect(f.stoppedBy!.other).toBeCloseTo((840 + 900) / 3600 / 2, 3)
  })
  it('does not call a job red that only sums up the others, or that turned red later', () => {
    const base = [...stopped(3), ...stopped(4, 720, (i) => ({ durationSeconds: 720 + i * 60 }))]
    const by = (change: Partial<CiFindJob>) => find(base.map((j) => (j.job === 'Build' ? { ...j, conclusion: 'failure', ...change } : j)), { workflows: [LIMIT] })!.stoppedBy!.red_job
    expect(by({})).toBeGreaterThan(0)
    expect(by({ durationSeconds: 3000 })).toBe(0)
    expect(by({ job: 'All green' })).toBe(0)
  })
})

describe('the list', () => {
  it('ranks by machine hours and by how much earlier the run ends, not by waiting', () => {
    const f = findCiWork(input([
      ...runs(40, () => ({ job: 'Scan', durationSeconds: 30, queueSeconds: 540 })),
      ...runs(24, () => ({ job: 'Visual', conclusion: 'failure', durationSeconds: 300, queueSeconds: 5 })),
    ], { workflows: [FREE] })).finds
    // Scan waits 3 hours a week, but its runs end no earlier without it.
    expect(f.map((x) => x.rule)).toEqual(['often_red', 'tiny_job'])
    expect(f[1]).toMatchObject({ earlierHoursWeek: 0 })
  })
  it('counts how much earlier the run would end', () => {
    const f = findCiWork(input(runs(40, () => ({ job: 'Scan', durationSeconds: 30, queueSeconds: 1800 })), { workflows: [FREE] })).finds[0]
    // 1830 seconds against the 660 of Build, 20 times a week.
    expect(f.earlierHoursWeek).toBeCloseTo((1170 * 20) / 3600, 2)
  })
  it('names a pool by its kind of machine and labels, not by the runner', () => {
    expect(poolOf('self_hosted', ['self-hosted', 'Big', 'ephemeral'])).toBe('self_hosted:big')
    expect(poolOf('github', ['ubuntu-latest'])).toBe('github:ubuntu-latest')
  })
})

describe('the runs a find is drawn from', () => {
  const drawn = (i: CiFindInput, rule: string) => findCiWork(i).finds.find((f) => f.rule === rule)!.drawn!
  const count = (d: Array<{ is: string }>) => Object.fromEntries([...new Set(d.map((r) => r.is))].sort().map((k) => [k, d.filter((r) => r.is === k).length]))
  const at = (i: number) => ({ createdAt: NOW - (i + 1) * 3600_000 })

  it('often red: each run as it ended, the newest last, at most 60', () => {
    // The newest is red, and so is every second one before it.
    const of = (n: number) => input(Array.from({ length: n }, (_, i) => job({ ...at(i), job: 'Scan', conclusion: i % 2 ? 'success' : 'failure' })))
    expect(drawn(of(20), 'often_red').slice(-3)).toEqual([{ is: 'red' }, { is: 'green' }, { is: 'red' }])
    expect(count(drawn(of(20), 'often_red'))).toEqual({ green: 10, red: 10 })
    expect(drawn(of(200), 'often_red')).toHaveLength(60)
  })
  it('time limit: how long each run took; green ones are left out evenly, stopped ones stay', () => {
    const jobs = Array.from({ length: 200 }, (_, i) => job({ ...at(i), job: 'Scan', ...(i % 50 === 9 ? { conclusion: 'cancelled', atLimit: true, durationSeconds: 1800 } : { durationSeconds: 1000 + i }) }))
    const d = drawn(input(jobs), 'time_limit')
    expect(count(d)).toEqual({ green: 56, limit: 4 })
    expect(d.filter((r) => r.is === 'limit').map((r) => r.seconds)).toEqual([1800, 1800, 1800, 1800])
    // From the oldest run to one of the newest: not only the last days.
    expect(d[0]).toEqual({ is: 'green', seconds: 1199 })
    expect(d.at(-1)!.seconds).toBeLessThan(1010)
  })
  it('twice: whether the files were green before, and red ones among those', () => {
    const trees = new Map<string, string>()
    const jobs = Array.from({ length: 10 }, (_, i) => {
      trees.set(`pr${i}`, `t${i}`)
      trees.set(`m${i}`, i < 7 ? `t${i}` : `new${i}`)
      return [job({ sha: `pr${i}`, createdAt: NOW - (i + 1) * DAY }), job({ sha: `m${i}`, event: 'push', branch: 'main', createdAt: NOW - (i + 1) * DAY + 3600_000, conclusion: i === 0 || i === 8 ? 'failure' : 'success' })]
    }).flat()
    const d = drawn(input(jobs, { trees }), 'repeated_on_main')
    expect(count(d)).toEqual({ again: 6, first: 3, red: 1 })
    expect(d.at(-1)).toEqual({ is: 'red' })
  })
  it('very short: the average wait beside the work', () => {
    const f = findCiWork(input(runs(40, (i) => ({ job: 'Scan', durationSeconds: 30, queueSeconds: i % 2 ? 600 : 120 })), { workflows: [FREE] })).finds.find((x) => x.rule === 'tiny_job')!
    expect(f).toMatchObject({ waitSeconds: 360, medianSeconds: 30 })
  })
})
