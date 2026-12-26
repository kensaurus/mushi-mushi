import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { UPKEEP_CLI, commandIn, isOlderServer, notOpened, endChoices, itemTitle, jobLine, jobWords, noJobWords, numbersLine, reasonWords, runLine, runState, type UpkeepItem, type UpkeepJob, type UpkeepRun, type UpkeepSettings } from './upkeep'

const item = (over: Partial<UpkeepItem> = {}): UpkeepItem => ({ kind: 'unused', names: ['oldName'], files: ['src/lib/format.ts'], size: 12, ...over })
const job = (over: Partial<UpkeepJob> = {}): UpkeepJob => ({
  id: 'j1', number: 1, item: item(), state: 'accepted', reason: null, detail: null, heldUntil: null, commit: 'c'.repeat(40), branch: null,
  serverCheck: { lines: 24 }, machineProof: { numbers: { lines: 999 }, before: { tests: true, found: { unused: 40 } }, after: { tests: true, found: { unused: 39 } } }, provenBy: null, ...over,
})
const run = (over: Partial<UpkeepRun> = {}): UpkeepRun => ({ id: 'r1', branch: 'mushi/upkeep/r1', head: null, closed: false, closedAs: null, note: null, pullRequest: null, jobs: [job()], ...over })
const settings = (over: Partial<UpkeepSettings> = {}): UpkeepSettings => ({ enabled: true, kinds: ['unused'], runOn: 'own_agent', jobsPerDay: 3, trains: false, ownerMerges: false, ...over })

describe('itemTitle', () => {
  it('names an entry by what it is', () => {
    expect(itemTitle(item())).toBe('oldName in format.ts')
    expect(itemTitle(item({ names: ['a', 'b', 'c', 'd', 'e'] }))).toBe('a, b, c and 2 more in format.ts')
    expect(itemTitle(item({ wholeFile: true, names: [] }))).toBe('format.ts, the whole file')
    expect(itemTitle(item({ kind: 'copied', names: [], files: ['src/a.ts', 'src/b.ts'] }))).toBe('12 equal lines in a.ts and b.ts')
  })
})

describe('what vouches for a job', () => {
  it('is green only when the server read the commit and a machine proved it', () => {
    expect(jobWords('accepted')).toEqual({ tone: 'ok', label: 'Checked twice' })
    expect(jobWords('machine_only')).toEqual({ tone: 'neutral', label: 'Checked on your machine' })
    expect(jobWords('something_new')).toEqual({ tone: 'neutral', label: 'something new' })
  })

  it('takes the lines the server read before those a machine told', () => {
    expect(numbersLine(job())).toBe('24 lines · unused 40 → 39 · tests pass')
    for (const state of ['held', 'refused', 'given_back', 'nothing_to_do'] as const) expect(numbersLine(job({ state })), state).toBe('')
    expect(numbersLine(job({ serverCheck: null }))).toBe('999 lines · unused 40 → 39 · tests pass')
  })

  it('says nothing it does not know', () => {
    expect(numbersLine(job({ serverCheck: null, machineProof: null }))).toBe('')
    expect(numbersLine(job({ serverCheck: null, machineProof: { numbers: 'x', before: { tests: true, found: 3 }, after: [] } }))).toBe('')
  })
})

describe('the words for an entry and a reason', () => {
  it('has plain words for every code and a safe one for a new code', () => {
    for (const why of ['kind_off', 'used_in_file', 'left_alone', 'tried_lately', 'open_elsewhere', 'in_tests', 'for_a_person', 'too_large']) {
      expect(noJobWords({ why }), why).not.toBe('Not a job for upkeep')
    }
    for (const why of ['kind_not_offered', 'made_later']) expect(noJobWords({ why }), why).toBe('Not a job for upkeep')
    expect(noJobWords({ why: null })).toBeNull()
    expect(noJobWords({ why: 'for_a_person', forPerson: { name: 'src/payment.ts', word: 'payment' } })).toBe('For a person: "payment" is in src/payment.ts')
    expect(reasonWords('tests_red_before')).toBe('The tests were red before the change.')
    expect(reasonWords('made_later')).toBeNull()
  })

  it('calls only a broken rule a broken rule', () => {
    expect(jobLine(job({ state: 'refused', reason: 'tests_red_after' }))).toBe('Not taken · The tests were red after the change.')
    expect(jobLine(job({ state: 'refused', reason: 'typecheck_red_after' }))).toBe('Not taken · The type check was red after the change.')
    expect(jobLine(job({ state: 'refused', reason: 'too_many_lines' }))).toBe('Not taken · It broke a rule of upkeep.')
    expect(jobLine(job({ state: 'given_back', reason: 'too_many_lines' }))).toBe('Not done · It broke a rule of upkeep.')
    expect(jobLine(job({ state: 'refused', reason: 'find_red_after' }))).toBe('Not taken · The list could not be made after the change.')
    expect(jobLine(job({ state: 'refused', reason: 'unseen' }))).toBe('Not taken · Its changes could not be read.')
    expect(jobLine(job({ state: 'refused', reason: 'no_change' }))).toBe('Not taken · It changes nothing.')
    expect(jobLine(job({ reason: 'tests_red_after' }))).toBe('Checked twice')
  })

  it('sends to the opened row for a code it does not know, if that row says more', () => {
    expect(jobLine(job({ state: 'refused', reason: 'made_later', detail: 'What the machine wrote.' }))).toBe('Not taken · Open the job to see why.')
    expect(jobLine(job({ state: 'refused', reason: 'made_later' }))).toBe('Not taken')
    expect(jobLine(job({ state: 'given_back', reason: 'made_later' }))).toBe('Not done')
  })

  it('has words for every problem the server can name', () => {
    const source = readFileSync(resolve(__dirname, '../../../../packages/server/supabase/functions/_shared/upkeep.ts'), 'utf8')
    const codes = [.../export type UpkeepProblemCode =([^]*?)\n\n/.exec(source)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!)
    expect(codes).toContain('too_many_lines')
    expect(codes.filter((reason) => jobLine(job({ state: 'refused', reason })) === 'Not taken')).toEqual([])
  })
})

describe('the run', () => {
  it('counts only what it took in', () => {
    expect(runLine([job(), job({ state: 'machine_only' }), job({ state: 'refused' })])).toBe('2 changes, 48 lines')
    expect(runLine([job({ state: 'refused' })])).toBe('No change taken in yet')
  })

  it('says when the proof does not cover the newest commit', () => {
    const pullRequest = { url: 'u', number: 7, state: 'open', isProvenCommit: false }
    expect(runState(run({ pullRequest }))).toContain('the proof does not cover it')
    expect(runState(run({ pullRequest: { ...pullRequest, isProvenCommit: true } }))).toContain('is open')
    expect(runState(run())).toBeNull()
    expect(runState(run({ closed: true, closedAs: 'release' }))).toContain('merge queue')
  })

  it('promises no pull request once the server said why there is none', () => {
    const stuck = run({ closed: true, closedAs: 'pull_request', note: 'This app has no GitHub connection.' })
    expect(notOpened(stuck)).toBe(true)
    expect(runState(stuck)).toBeNull()
    expect(notOpened(run({ closed: true, closedAs: 'pull_request' }))).toBe(false)
    expect(notOpened({ ...stuck, pullRequest: { url: 'u', number: 7, state: 'open', isProvenCommit: true } })).toBe(false)
  })

  it('offers only the ends the server takes, the usual one first', () => {
    expect(endChoices({ run: run(), settings: settings() })).toEqual(['pull_request', 'release', 'by_hand', 'drop'])
    expect(endChoices({ run: run(), settings: settings({ trains: true }) })[0]).toBe('release')
    expect(endChoices({ run: run(), settings: settings({ enabled: false }) })).toEqual(['by_hand', 'drop'])
    expect(endChoices({ run: run(), settings: settings({ trains: true, ownerMerges: true }) })).toEqual(['pull_request', 'by_hand', 'drop'])
    expect(endChoices({ run: run({ jobs: [job({ state: 'refused' })] }), settings: settings() })).toEqual(['drop'])
    expect(endChoices({ run: run({ closed: true, closedAs: 'release' }), settings: settings() })).not.toContain('release')
    expect(endChoices({ run: run({ pullRequest: { url: 'u', number: 7, state: 'open', isProvenCommit: true } }), settings: settings() })).toEqual([])
    expect(endChoices({ run: null, settings: settings() })).toEqual([])
  })
})

describe('isOlderServer', () => {
  // What usePageData makes of each answer: the message, then the code in brackets.
  it.each([
    ['404: 404 Not Found (HTTP_ERROR)', true],
    ['No such route. (NOT_FOUND)', true],
    ['Project not found (NOT_FOUND)', false],
    ['500: 404 things broke (HTTP_ERROR)', false],
    [null, false],
  ])('%s: %s', (error, older) => expect(isOlderServer(error)).toBe(older))
})

describe('commandIn', () => {
  it('finds the command a text ends with', () => {
    expect(commandIn('There is no list yet. Run this in the project: mushi code-health find --send')).toBe('mushi code-health find --send')
    expect(commandIn('A job is open.')).toBeNull()
  })
})

describe('the CLI that has the commands', () => {
  const root = resolve(__dirname, '../../../..')
  const file = (path: string) => readFileSync(resolve(root, path), 'utf8')
  const minor = (version: string) => version.split('.').slice(0, 2).map(Number)
  const compare = (a: string, b: string) => minor(a)[0]! - minor(b)[0]! || minor(a)[1]! - minor(b)[1]!

  it('has one number, in the docs as on the page', () => {
    for (const page of ['apps/docs/content/admin/upkeep.mdx', 'apps/docs/content/sdks/cli.mdx']) {
      expect([...file(page).matchAll(/needs `mushi` (\d+\.\d+) or later/gi)].map((m) => m[1]), page).toEqual([UPKEEP_CLI])
    }
  })
  it('is the version that brings them', () => {
    // As long as their changeset waits, no published version has them; once it is used up, the package has that version.
    const waits = existsSync(resolve(root, '.changeset/upkeep-does-one-small-job-at-a-time.md'))
    const now = (JSON.parse(file('packages/cli/package.json')) as { version: string }).version
    expect(compare(UPKEEP_CLI, now) > 0, `UPKEEP_CLI is ${UPKEEP_CLI}, the CLI here is ${now}`).toBe(waits)
  })
})
