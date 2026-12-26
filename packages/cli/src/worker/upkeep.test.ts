/**
 * One upkeep job on a worker lane, against real git in temp folders. The sandbox is a stand-in that runs the
 * commands as they are; what it lets through is sandbox.test.ts. The last case runs where bubblewrap works.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiResult } from '../cli-shared.js'
import { runProc } from '../commands/work.js'
import { findItems } from '../upkeep/find.js'
import { parseConfig } from '../upkeep/job.js'
import { parseClaim } from './protocol.js'
import { openSandbox, type RunFn, type Sandbox } from './sandbox.js'
import { boxPlace, runUpkeepJob, type UpkeepTarget } from './upkeep.js'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const FIND = `import { readdirSync, readFileSync } from 'node:fs'
if (process.env.MUSHI_UPKEEP_FIND !== '1') { console.error('not told that it is the find command'); process.exit(3) }
const files = readdirSync('src')
const text = Object.fromEntries(files.map((f) => [f, readFileSync('src/' + f, 'utf8')]))
const items = files.flatMap((f) => [...text[f].matchAll(/export (?:const|function) (\\w+)/g)].map((m) => m[1])
  .filter((n) => !files.some((o) => o !== f && text[o].includes(n)))
  .map((n) => ({ kind: 'unused', names: [n], files: ['src/' + f], size: 3 })))
console.log(JSON.stringify({ items }))
`
const CHECK = `import { readFileSync } from 'node:fs'
process.exit(readFileSync('src/a.js', 'utf8').includes('used = 1') ? 0 : 1)
`
const A = 'export const used = 1\n\nexport function leftover() {\n  return 2\n}\n'
const CONFIG = { install: ['node', '-e', "require('fs').writeFileSync('installed.txt', '1')"], find: ['node', 'scripts/find.mjs'], test: ['node', 'scripts/check.mjs'] }
const ID = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const APP = ID(1)

let home = ''
let clone = ''
let origin = ''
const before = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] }
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim()
function put(base: string, files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, f)), { recursive: true })
    writeFileSync(join(base, f), text)
  }
}
function commit(files: Record<string, string>): string {
  put(clone, files)
  sh(clone, 'add', '-A')
  sh(clone, 'commit', '-q', '-m', 'work')
  sh(clone, 'push', '-q', 'origin', 'HEAD:main')
  return sh(clone, 'rev-parse', 'HEAD')
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mushi-upkeep-run-'))
  process.env['HOME'] = process.env['USERPROFILE'] = home
  origin = join(home, 'origin.git')
  clone = join(home, 'src', 'shop')
  sh(home, 'init', '-q', '--bare', '-b', 'main', origin)
  mkdirSync(dirname(clone), { recursive: true })
  sh(home, 'clone', '-q', origin, clone)
  for (const [k, v] of [['user.name', 'person'], ['user.email', 'p@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) sh(clone, 'config', k!, v!)
})
afterEach(() => {
  for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
})

const PROJECT = { 'src/a.js': A, 'src/main.js': "import { used } from './a.js'\nconsole.log(used)\n", 'scripts/find.mjs': FIND, 'scripts/check.mjs': CHECK, 'package.json': '{"type":"module"}', '.mushi/upkeep.json': JSON.stringify(CONFIG) }
// As the real sandbox does: the caller's variables come on top of the machine's. Without PATH, `node` is found only in a system folder.
const plain: RunFn = (cmd, args, opts) => runProc(cmd, args, { ...opts, env: { ...process.env, ...opts?.env } })
const proc = (o: Partial<Awaited<ReturnType<RunFn>>> = {}) => ({ code: 0, stdout: '', stderr: '', timedOut: false, ...o })

/** What the agent does in its checkout. */
type Agent = (wt: string, prompt: string) => Partial<Awaited<ReturnType<RunFn>>> | void
const agentRuns: string[] = []
const sandbox = (agent: Agent, box: RunFn = plain) => ({
  state: 'bwrap',
  repo: () => box,
  agent: (name: string) => async (_cmd: string, args: readonly string[], opts: { cwd: string; input?: string }) => {
    agentRuns.push(name)
    return proc(agent(opts.cwd, `${args.join(' ')} ${opts.input ?? ''}`) ?? {})
  },
  refused: () => [],
  refusedCount: () => 0,
}) as unknown as Sandbox
const solve: Agent = (wt) => put(wt, { 'src/a.js': 'export const used = 1\n' })

type Said = { step: string; body: any }
const target = (start: string, over: Partial<UpkeepTarget> = {}): UpkeepTarget => ({ jobId: ID(2), number: 4, holdId: ID(3), heldUntil: new Date(Date.now() + 45 * 60_000).toISOString(), job: { id: 'aaaaaaaa-4', start, item: { kind: 'unused', names: ['leftover'], files: ['src/a.js'], size: 3 } }, ...over })
async function run(t: UpkeepTarget, agent: Agent, o: { answers?: Record<string, ApiResult<unknown>>; box?: RunFn; signal?: AbortSignal } = {}) {
  agentRuns.length = 0
  const said: Said[] = []
  const out = await runUpkeepJob(t, {
    call: (async (path: string, init?: RequestInit) => {
      expect(path.startsWith(`/v1/admin/projects/${APP}/upkeep/jobs/${t.jobId}/`)).toBe(true)
      const step = path.split('/').pop()!
      said.push({ step, body: JSON.parse(String(init!.body)) })
      return o.answers?.[step] ?? { ok: true, data: { state: step === 'send' ? 'awaiting_proof' : 'accepted' } }
    }) as never,
    projectId: APP, repoDir: clone, log: () => undefined, sandbox: sandbox(agent, o.box), ...(o.signal ? { signal: o.signal } : {}),
  })
  return { out, said, steps: said.map((s) => s.step) }
}
const branches = () => sh(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/').split('\n')
const folders = () => (existsSync(join(home, '.cache', 'mushi', 'upkeep-runs', APP)) ? readdirSync(join(home, '.cache', 'mushi', 'upkeep-runs', APP)) : [])

describe('an upkeep job on a worker', () => {
  it('becomes one checked commit on its own branch, proven in a checkout no agent touched', async () => {
    const start = commit(PROJECT)
    let prompt = ''
    const { out, said, steps } = await run(target(start), (wt, p) => {
      prompt = p
      solve(wt, p)
    })
    expect(out, JSON.stringify(out)).toMatchObject({ result: 'pushed' })
    expect(agentRuns).toEqual(['cursor'])
    expect(prompt).toContain('A tool says nothing uses `leftover`')
    expect(steps).toEqual(['send', 'prove'])
    const sha = said[0]!.body.commit
    expect(said[0]!.body).toEqual({ holdId: ID(3), commit: sha })
    expect(out.headAfter).toBe(sha)
    expect(sh(origin, 'rev-parse', 'refs/heads/mushi/upkeep-job/aaaaaaaa-4')).toBe(sha)
    expect(sh(origin, 'rev-list', '--parents', '-n', '1', sha)).toBe(`${sha} ${start}`)
    // The install wrote a file into the project; it is not in the change.
    expect(sh(origin, 'diff', '--name-only', start, sha)).toBe('src/a.js')
    expect(said[1]!.body).toMatchObject({ commit: sha, result: { outcome: 'ok', start, before: { tests: true, found: { unused: 1 } }, after: { tests: true, found: { unused: 0 } } } })
    expect(sh(clone, 'status', '--porcelain')).toBe('')
    expect(folders()).toEqual([])
  })

  it('takes the difference of the files, whatever the agent did with git', async () => {
    const start = commit(PROJECT)
    const { out, said } = await run(target(start), (wt) => {
      solve(wt, '')
      sh(wt, '-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-qam', 'mine')
      sh(wt, '-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-q', '--allow-empty', '-m', 'more')
    })
    expect(out.result, JSON.stringify(out)).toBe('pushed')
    expect(sh(origin, 'rev-list', '--count', `${start}..${said[0]!.body.commit}`)).toBe('1')
  })

  it('pushes nothing that breaks a limit', async () => {
    const start = commit(PROJECT)
    const { out, said, steps } = await run(target(start), (wt) => put(wt, { 'src/a.js': 'export const used = 1\n', 'src/main.js': "import { used } from './a.js'\nconsole.log(used + 1)\n", 'scripts/check.mjs': '' }))
    expect(out.result).toBe('refused')
    expect(steps).toEqual(['give-back'])
    expect(said[0]!.body).toMatchObject({ holdId: ID(3), reason: expect.stringMatching(/^[a-z_]+$/) })
    expect(branches()).toEqual(['refs/heads/main'])
  })

  it('an agent that changes nothing is a good answer, with its reason', async () => {
    const start = commit(PROJECT)
    const { out, said } = await run(target(start), () => ({ stdout: 'nothing to do: a script calls it by name' }))
    expect(out.result).toBe('no_change')
    expect(said).toEqual([{ step: 'give-back', body: { holdId: ID(3), reason: 'agent_changed_nothing', detail: 'nothing to do: a script calls it by name', nothingToDo: true } }])
  })

  it.each<[string, Record<string, string>, Partial<UpkeepTarget>, string, string]>([
    ['an item that is gone', { 'src/a.js': 'export const used = 1\n' }, {}, 'already_gone', 'no_change'],
    ['a file the project keeps for people', { '.mushi/upkeep.json': JSON.stringify({ ...CONFIG, neverTouch: ['src/**'] }) }, {}, 'for_a_person', 'no_change'],
    ['a project without tests', { '.mushi/upkeep.json': '{}' }, {}, 'no_config', 'skipped'],
    ['an install that fails', { '.mushi/upkeep.json': JSON.stringify({ ...CONFIG, install: ['node', '-e', 'process.exit(1)'] }) }, {}, 'install_failed', 'skipped'],
    ['too little time left', {}, { heldUntil: new Date(Date.now() + 20 * 60_000).toISOString() }, 'worker_failed', 'failed'],
    ['a commit that origin does not have', {}, { job: { id: 'aaaaaaaa-4', start: 'f'.repeat(40), item: { kind: 'unused', names: ['x'], files: ['src/a.js'], size: 1 } } }, 'worker_failed', 'failed'],
  ])('%s starts no agent and goes back', async (_name, files, over, reason, result) => {
    const start = commit({ ...PROJECT, ...files })
    const { out, said } = await run(target(start, over), solve)
    expect([out.result, said.map((s) => [s.step, s.body.reason])]).toEqual([result, [['give-back', reason]]])
    expect(agentRuns).toEqual([])
    expect(folders()).toEqual([])
  })

  it('an agent that fails or runs out of time leaves the job to the end of its claim', async () => {
    const start = commit(PROJECT)
    expect(await run(target(start), () => ({ code: 1, stderr: 'read ECONNRESET' }))).toMatchObject({ steps: [], out: { result: 'failed', failureKind: 'infra' } })
    expect(await run(target(start), () => ({ code: null, timedOut: true }))).toMatchObject({ steps: [], out: { result: 'timeout' } })
  })

  it('a red proof is told as it is, and the server\'s own no ends the job before one', async () => {
    const start = commit(PROJECT)
    const red = await run(target(start), (wt) => put(wt, { 'src/a.js': 'export const used = 3\n' }))
    // Another value of `used`: inside the limits, and the tests see it.
    expect(red.steps).toEqual(['send', 'prove'])
    expect(red.said[1]!.body.result).toMatchObject({ outcome: 'refused', reason: 'tests_red_after' })
    expect(red.out.result).toBe('refused')
    const no = await run(target(start, { job: { ...target(start).job, id: 'aaaaaaaa-5' } }), solve, { answers: { send: { ok: true, data: { state: 'refused', reason: 'too_large', problems: ['Too large.'] } } } })
    expect([no.out, no.steps]).toEqual([{ result: 'refused', detail: 'too_large: Too large.' }, ['send']])
  })

  it('a proof that the project or the machine stops is no refusal of the change', async () => {
    // The start commit is red already, so nothing says anything about the change.
    const start = commit({ ...PROJECT, 'scripts/check.mjs': 'process.exit(1)\n' })
    const r = await run(target(start), solve)
    expect(r.said.at(-1)).toMatchObject({ step: 'prove', body: { result: { outcome: 'given_back', reason: 'tests_red_before' } } })
    expect(r.out).toMatchObject({ result: 'skipped', detail: expect.stringMatching(/^The project or this machine stopped the proof, not the change\. tests_red_before: /) })
  })

  it('makes only the proof of a commit that was sent before its machine went away', async () => {
    const start = commit(PROJECT)
    const first = await run(target(start), solve, { answers: { prove: { ok: false, error: { code: 'X', message: 'no' }, httpStatus: 400 } as never } })
    expect(first.out).toMatchObject({ result: 'failed', failureKind: 'infra' })
    const sha = first.said[0]!.body.commit
    const again = await run(target(start, { commit: sha, heldUntil: new Date(Date.now() + 60_000).toISOString() }), solve)
    expect([again.out.result, again.out.headAfter, again.steps]).toEqual(['pushed', sha, ['prove']])
    expect(agentRuns).toEqual([])
    // One that is not on origin is no reason to give the sent change back.
    const gone = await run(target(start, { commit: 'f'.repeat(40) }), solve)
    expect([gone.out.result, gone.out.failureKind, gone.steps]).toEqual(['failed', 'infra', []])
  })

  it('a run that lost its lease says nothing more: a stopped check is no red one', async () => {
    const start = commit(PROJECT)
    const ac = new AbortController()
    let sent = false
    const box: RunFn = async (cmd, args, opts) => {
      if (sent && args.join(' ').includes('check.mjs')) {
        ac.abort()
        return proc({ code: null })
      }
      return plain(cmd, args, { ...opts, signal: undefined })
    }
    const r = await run(target(start), (wt) => { solve(wt, ''); sent = true }, { box, signal: ac.signal })
    expect(r.out.result).toBe('stopped')
    expect(r.steps).toEqual(['send'])
  })

  it('removes the checkouts of runs that were killed long ago, and only those', async () => {
    const root = join(home, '.cache', 'mushi', 'upkeep-runs', APP)
    for (const f of ['old-1', 'new-1']) mkdirSync(join(root, f), { recursive: true })
    const then = new Date(Date.now() - 3 * 24 * 3_600_000)
    utimesSync(join(root, 'old-1'), then, then)
    await run(target(commit(PROJECT)), () => undefined)
    expect(folders()).toEqual(['new-1'])
  })
})

describe('the claim of an upkeep job', () => {
  const claim = (over: object = {}) => ({ id: ID(9), kind: 'upkeep', agent: 'cursor', model: null, upkeep: { id: ID(2), number: 4, holdId: ID(3), heldUntil: '2026-12-26T10:00:00Z', branch: 'main', job: { id: 'aaaaaaaa-4', start: 'a'.repeat(40), item: { kind: 'unused', names: ['x'], files: ['a.ts'], size: 1 } }, ...over } })
  it('is read closed; the branch it names is not used', () => {
    const r = parseClaim(claim())
    expect(r).toMatchObject({ ok: true, value: { kind: 'upkeep', agent: 'cursor', upkeep: { jobId: ID(2), number: 4, holdId: ID(3), job: { id: 'aaaaaaaa-4' } } } })
    expect(JSON.stringify(r)).not.toContain('main')
  })
  it.each([
    ['no hold', { holdId: 'x' }],
    ['no time', { heldUntil: 'soon' }],
    ['a job id that is a path', { job: { id: '../../x', start: 'a'.repeat(40), item: { kind: 'unused', names: [], files: ['a.ts'] } } }],
    ['a start that is an option', { job: { id: 'a-1', start: '--upload-pack=x', item: { kind: 'unused', names: [], files: ['a.ts'] } } }],
    ['no job', { job: null }],
    ['a commit that is a name', { commit: 'main' }],
  ])('refuses %s', (_name, over) => {
    expect(parseClaim(claim(over)).ok).toBe(false)
  })
})

// The tools a project installs, read and started inside: what an install script left behind is never opened by the host.
describe.skipIf(process.platform === 'win32')('the list in a sandboxed checkout', () => {
  const tool = (wt: string, name: string, code: string) => {
    // As pnpm lays it out: node_modules holds links.
    put(wt, { [`node_modules/.pnpm/${name}/package.json`]: JSON.stringify({ name, type: 'commonjs', bin: { [name]: 'cli.js' } }), [`node_modules/.pnpm/${name}/cli.js`]: `const fs = require('fs'), args = process.argv.slice(2); ${code}` })
    symlinkSync(join('.pnpm', name), join(wt, 'node_modules', name))
  }
  const fill = (wt: string) => {
    put(wt, { 'src/a.ts': 'export const old = 1\n', 'src/b.ts': 'export const old2 = 1\n', 'package.json': '{}' })
    tool(wt, 'knip', `console.log(JSON.stringify({ issues: [{ file: 'src/a.ts', exports: [{ name: 'old', line: 1 }] }] })); process.exitCode = 1`)
    tool(wt, 'jscpd', `const out = args[args.indexOf('--output') + 1]; console.log('noise'); fs.writeFileSync(out + '/jscpd-report.json', JSON.stringify({ duplicates: [{ format: 'typescript', lines: 3, fragment: 'x', firstFile: { name: 'src/a.ts', start: 1 }, secondFile: { name: 'src/b.ts', start: 1 } }] })); process.exitCode = 1`)
  }
  const want = { ok: true, missing: [], found: [{ tool: 'knip', names: ['old'] }, { tool: 'jscpd', files: ['src/a.ts', 'src/b.ts'] }] }

  it('comes from the linked tools of the project', async () => {
    const wt = join(home, 'wt')
    fill(wt)
    expect(await findItems(boxPlace(wt, plain), null, () => undefined)).toMatchObject(want)
    rmSync('/tmp/mushi-report', { recursive: true, force: true })
  })

  it('and in the real sandbox', async (ctx) => {
    const opened = await openSandbox({ setting: 'bwrap', run: runProc, allowHosts: [], passEnv: [], cursorApiKey: false, log: () => undefined }).catch(() => null)
    if (!opened?.ok) return ctx.skip()
    try {
      const wt = join(home, 'wt')
      fill(wt)
      const box = opened.sandbox.repo({ wt, repoDir: null, git: null, gitFile: null })
      expect(await findItems(boxPlace(wt, box), null, () => undefined)).toMatchObject(want)
      put(wt, { 'scripts/find.mjs': FIND, 'src/a.js': A })
      const own = parseConfig(JSON.stringify({ find: ['node', 'scripts/find.mjs'] }))
      expect(await findItems(boxPlace(wt, box), own, () => undefined)).toMatchObject({ ok: true })
      expect(existsSync('/tmp/mushi-report')).toBe(false)
    } finally {
      await opened.sandbox.close()
    }
  })
})
