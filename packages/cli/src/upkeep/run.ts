/**
 * FILE: packages/cli/src/upkeep/run.ts
 * PURPOSE: The three steps of an upkeep job on a machine (ADR 0161).
 *
 *            open   a checkout of the start commit in a folder of its own, if the item is still there.
 *            send   the limits on the change, then one commit on the job's own branch.
 *            prove  the same limits again, then the project's finder, type check and tests before and
 *                   after the change. It may run on another machine, so it trusts nothing `send` said.
 *
 *          `open` and `send` run nothing from the repository; git's hooks are off in all three. The
 *          commands of `prove` run as the person, with no key or token in their environment.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { commitIdentity, git, hostGitRun, installCommand } from '../commands/work.js'
import { MushiCliError } from '../errors.js'
import { emptyDir, repoEnvOff } from '../worker/sandbox.js'
import { findItems, hostPlace, ownFile, passed, tail, type Place } from './find.js'
import { copyInstead, newlyUnused, parseConfig, stillFound, totals, UPKEEP_CONFIG_PATH, type UpkeepConfig, type UpkeepJob } from './job.js'
import { backlogRowAt, checkCommit, configAt, isNewCode, itemThere, personAt, personText, usedByAt } from './repo.js'
import type { UsedBy } from './shared/upkeep-names.ts'
import { plainItem, upkeepTask, type UpkeepItem, type UpkeepKind, type UpkeepNumbers, type UpkeepProblem } from './shared/upkeep.ts'

type JobConfig = UpkeepConfig & { test: string[] }

/** The project's settings for a job. No tests, no job: nothing else shows that a change kept the behaviour. */
function parseJobConfig(text: string): JobConfig {
  const c = parseConfig(text)
  if (!c.test) throw new MushiCliError('E_INVALID_INPUT', `${UPKEEP_CONFIG_PATH} has no "test" command. Without tests nothing shows that a change kept the behaviour.`)
  return { ...c, test: c.test }
}

export interface UpkeepWhere {
  /** A folder in the person's clone. */
  cwd: string
  /** Where the job's checkouts go. */
  root?: string
  log?: (line: string) => void
}

/** What one measuring of a commit gave. */
interface Measured {
  /** Null: the project names no type check. */
  typecheck: boolean | null
  /** Null: the job changes no code, so nothing was run. */
  tests: boolean | null
  found: Record<UpkeepKind, number>
}

/** `given_back`: the job cannot be done or judged here. `refused`: the change does not pass. */
type NoJob = { outcome: 'given_back' | 'refused'; reason: string; problems: string[]; detail?: string }
export type UpkeepResult<T> = ({ outcome: 'ok' } & T) | NoJob

export const branchOf = (job: UpkeepJob) => `refs/heads/mushi/upkeep-job/${job.id}`
/** Keeps the job's commit in the person's clone, and says what this machine sent last. */
const localRefOf = (job: UpkeepJob) => `refs/mushi/upkeep-job/${job.id}`

const say = (problems: readonly UpkeepProblem[]) => problems.map((p) => p.text)

interface Folders {
  repo: string
  /** Says that this machine took the job, and with which hold. */
  hold: string
  checkout: string
  proof: string
}

async function placeOf(job: UpkeepJob, w: UpkeepWhere): Promise<Folders> {
  const repo = await git(w.cwd, ['rev-parse', '--show-toplevel'])
  // One clone, one set of folders: two clones can hold a job of the same name.
  const clone = createHash('sha256').update(await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).digest('hex').slice(0, 12)
  const dir = join(w.root ?? join(homedir(), '.cache', 'mushi', 'upkeep'), clone, job.id)
  return { repo, hold: join(dir, 'hold.json'), checkout: join(dir, 'checkout'), proof: join(dir, 'proof') }
}

/** The hold of a job this machine took. A job that changed hands has another name, so an old hold is never used for it. */
export async function keepHold(job: UpkeepJob, holdId: string, w: UpkeepWhere): Promise<void> {
  const p = await placeOf(job, w)
  mkdirSync(join(p.hold, '..'), { recursive: true })
  writeFileSync(p.hold, JSON.stringify({ holdId }), { mode: 0o600 })
}

/** Null: the job was taken somewhere else, for example by an agent with the MCP tool. */
export async function holdOf(job: UpkeepJob, w: UpkeepWhere): Promise<string | null> {
  try {
    const { holdId } = JSON.parse(readFileSync((await placeOf(job, w)).hold, 'utf8')) as { holdId?: unknown }
    return typeof holdId === 'string' ? holdId : null
  } catch {
    return null
  }
}

async function has(repo: string, commit: string): Promise<boolean> {
  return (await hostGitRun('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: repo })).code === 0
}

const hasOrigin = async (repo: string) => (await hostGitRun('git', ['remote', 'get-url', 'origin'], { cwd: repo })).code === 0

/** The commit is in this clone, fetched if it was not. */
export async function bring(repo: string, commit: string, ref: string | null): Promise<void> {
  if (await has(repo, commit)) return
  if (await hasOrigin(repo)) {
    await hostGitRun('git', ['fetch', '--quiet', '--no-tags', 'origin', ref ?? commit], { cwd: repo })
    if (await has(repo, commit)) return
  }
  throw new MushiCliError('E_INVALID_INPUT', `The commit ${commit.slice(0, 12)} is not in this clone and origin does not give it.`, 'Run git fetch in the clone, then try again.')
}

/** The project's own settings at the commit the job starts from. */
export const jobConfigAt = (repo: string, start: string): Promise<JobConfig> => configAt(repo, start, UPKEEP_CONFIG_PATH, parseJobConfig)

/** Why an agent does not get this job after all; null when it does. */
export async function notForAnAgent(repo: string, job: UpkeepJob, config: JobConfig): Promise<NoJob | null> {
  const back = (reason: string, problem: string): NoJob => ({ outcome: 'given_back', reason, problems: [problem] })
  if (!plainItem(job.item)) return back('not_plain', 'This item has a name or a path that is not plain. It is listed for a person only.')
  if (!(await itemThere(repo, job.start, job.item))) return back('already_gone', 'The item is not in the code any more. Nothing to do.')
  const listed = ownFile(job.item.files, config.neverTouch)
  if (listed) return back('for_a_person', `${listed} is on the "neverTouch" list in ${UPKEEP_CONFIG_PATH}. A person changes such files.`)
  const person = await personAt(repo, job.start, job.item, config.neverTouchWords)
  return person && back('for_a_person', personText(person))
}

/** The text for the agent. Lines move: a row without an id is named by where it stands now. */
export async function taskOf(repo: string, job: UpkeepJob): Promise<string> {
  const line = job.item.kind === 'backlog' ? (await backlogRowAt(repo, job.start, job.item))?.line : job.item.line
  return upkeepTask({ ...job.item, line })
}

/** The checkout to work in and the text for the agent, or why there is no job. */
export async function openJob(job: UpkeepJob, w: UpkeepWhere): Promise<UpkeepResult<{ folder: string; task: string }>> {
  const p = await placeOf(job, w)
  await bring(p.repo, job.start, null)
  const no = await notForAnAgent(p.repo, job, await jobConfigAt(p.repo, job.start))
  if (no) return no
  if (existsSync(p.checkout)) {
    // The same job again: the agent's work so far stays.
    if ((await git(p.checkout, ['rev-parse', 'HEAD'])) !== job.start) {
      throw new MushiCliError('E_INVALID_INPUT', `${p.checkout} holds another commit than the one this job starts from.`, `Remove it with: npx mushi-mushi upkeep close <job>`)
    }
  } else {
    mkdirSync(join(p.checkout, '..'), { recursive: true })
    await git(p.repo, ['worktree', 'prune'])
    await git(p.repo, ['worktree', 'add', '--quiet', '--detach', p.checkout, job.start])
  }
  return { outcome: 'ok', folder: p.checkout, task: await taskOf(p.repo, job) }
}

const SUBJECT: Record<UpkeepKind, (item: UpkeepItem) => string> = {
  unused: (i) => (i.wholeFile ? `refactor: remove unused file ${i.files[0]}` : `refactor: remove unused ${i.names.join(', ')}`),
  copied: () => 'refactor: give copied code one place',
  large_file: (i) => `refactor: take one piece out of ${i.files[0]}`,
  backlog: (i) => `docs: close ${i.names[0] ?? 'a finished row'} in ${i.files[0]}`,
}

export function commitMessage(job: UpkeepJob): string {
  const subject = SUBJECT[job.item.kind](job.item)
  return `${subject.length > 72 ? `${subject.slice(0, 71)}…` : subject}\n\nUpkeep job ${job.id}. The behaviour stays the same.\n`
}

/** Checks the change and makes it one commit on the job's branch. The checkout stays as it is, so a refused change can be corrected. */
export async function sendJob(job: UpkeepJob, w: UpkeepWhere): Promise<UpkeepResult<{ commit: string; pushed: boolean; numbers: UpkeepNumbers }>> {
  const p = await placeOf(job, w)
  if (!existsSync(p.checkout)) throw new MushiCliError('E_FILE_NOT_FOUND', 'This job is not open on this machine.', 'Run: npx mushi-mushi upkeep open <job>')
  const head = await git(p.checkout, ['rev-parse', 'HEAD'])
  if (head !== job.start) {
    return { outcome: 'refused', reason: 'committed_already', problems: [`Something was committed in ${p.checkout}. Upkeep makes the one commit itself.`], detail: `To keep the change and undo the commit, run in that folder: git reset --soft ${job.start}` }
  }
  const config = await jobConfigAt(p.repo, job.start)
  await git(p.checkout, ['add', '--all'])
  const tree = await git(p.checkout, ['write-tree'])
  const who = await commitIdentity(p.repo)
  // Made without moving HEAD: the limits compare two commits, and a refused one leaves no trace.
  const commit = await git(p.checkout, ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`, 'commit-tree', tree, '-p', job.start, '-m', commitMessage(job)])
  const { problems, numbers } = await checkCommit(p.checkout, job, commit, config)
  if (problems.length > 0) return { outcome: 'refused', reason: problems[0]!.code, problems: say(problems) }

  const pushed = await hasOrigin(p.repo)
  if (pushed) {
    const last = await hostGitRun('git', ['rev-parse', '--verify', '--quiet', localRefOf(job)], { cwd: p.repo })
    // Only over what this machine sent before; empty means the branch must not exist yet.
    await git(p.repo, ['push', '--quiet', `--force-with-lease=${branchOf(job)}:${last.code === 0 ? last.stdout.trim() : ''}`, 'origin', `${commit}:${branchOf(job)}`])
  }
  await git(p.repo, ['update-ref', localRefOf(job), commit])
  return { outcome: 'ok', commit, pushed, numbers }
}

type Red<W> = { ok: false; what: W; detail: string }

async function look(place: Place, config: UpkeepConfig, log: (line: string) => void): Promise<{ ok: true; found: UpkeepItem[]; missing: string[] } | Red<'find'>> {
  const r = await findItems(place, config, log)
  return r.ok ? r : { ...r, what: 'find' }
}

/** Type check, then tests; the first red one ends it. */
async function check(place: Place, config: JobConfig, log: (line: string) => void): Promise<{ ok: true } | Red<'typecheck' | 'tests'>> {
  if (config.typecheck) {
    log(`  type check: ${config.typecheck.join(' ')}`)
    const t = await place.run(config.typecheck)
    if (!passed(t)) return { ok: false, what: 'typecheck', detail: tail(t) }
  }
  log(`  tests: ${config.test.join(' ')}`)
  const t = await place.run(config.test)
  if (!passed(t)) return { ok: false, what: 'tests', detail: tail(t) }
  return { ok: true }
}

/** The words that install the project's dependencies; undefined when it has no lock file. */
export const installWords = (config: UpkeepConfig, folder: string): string[] | undefined => config.install ?? installCommand((f) => existsSync(join(folder, f)))?.flat()

const BEFORE = { find: 'The list could not be made before the change.', typecheck: 'The type check is already red before the change.', tests: 'The tests are already red before the change.' } as const
const AFTER = { find: 'The list could not be made after the change.', typecheck: 'The type check is red after the change.', tests: 'The tests are red after the change.' } as const
const KIND_WORDS: Record<UpkeepKind, string> = { unused: 'unused code', copied: 'copied code', large_file: 'large files', backlog: 'backlog rows' }

export interface UpkeepProof {
  start: string
  commit: string
  numbers: UpkeepNumbers
  before: Measured
  after: Measured
  /** Places that use the changed code and deal with money, sign-in or the like, for the pull request. */
  usedBy: UsedBy[]
}

/** Whether the job's commit keeps its limits and the project stays green. Without a commit it sends the open job first. */
export async function proveJob(job: UpkeepJob, w: UpkeepWhere & { commit?: string; passEnv?: readonly string[] }): Promise<UpkeepResult<UpkeepProof>> {
  const log = w.log ?? (() => undefined)
  let commit = w.commit
  if (!commit) {
    const sent = await sendJob(job, w)
    if (sent.outcome !== 'ok') return sent
    commit = sent.commit
  }
  const p = await placeOf(job, w)
  await bring(p.repo, job.start, null)
  await bring(p.repo, commit, branchOf(job))
  commit = await git(p.repo, ['rev-parse', '--verify', `${commit}^{commit}`])
  try {
    return await proveCommit(job, commit, {
      repo: p.repo,
      log,
      open: async () => {
        await removeCheckout(p.repo, p.proof)
        mkdirSync(join(p.proof, '..'), { recursive: true })
        await git(p.repo, ['worktree', 'add', '--quiet', '--detach', p.proof, job.start])
        return {
          place: hostPlace(p.proof, { ...repoEnvOff(process.env, emptyDir(), w.passEnv ?? []), CI: 'true' }),
          to: async (c) => void (await git(p.proof, ['checkout', '--quiet', '--force', '--detach', c])),
        }
      },
    })
  } finally {
    await removeCheckout(p.repo, p.proof)
  }
}

interface ProofIn {
  /** Holds both commits; it is only read, and never by the project's commands. */
  repo: string
  log: (line: string) => void
  /** A new checkout of the start commit, and the way to change it to another one. */
  open: () => Promise<{ place: Place; to: (commit: string) => Promise<void> }>
}

/** The limits on the commit, then the finder, the type check and the tests before and after it. */
export async function proveCommit(job: UpkeepJob, commit: string, w: ProofIn): Promise<UpkeepResult<UpkeepProof>> {
  const { repo, log } = w
  const config = await jobConfigAt(repo, job.start)
  const { problems, numbers } = await checkCommit(repo, job, commit, config)
  if (problems.length > 0) return { outcome: 'refused', reason: problems[0]!.code, problems: say(problems) }

  if (job.item.kind === 'backlog') {
    // One row of a text changed, and git has shown the commit behind it: there is nothing to install or run.
    const rows = (n: number): Measured => ({ typecheck: null, tests: null, found: { ...totals([]), backlog: n } })
    return { outcome: 'ok', start: job.start, commit, numbers, before: rows(1), after: rows(0), usedBy: [] }
  }

  const { place, to } = await w.open()
  const install = installWords(config, place.folder)
  if (install) {
    log(`install: ${install.join(' ')}`)
    // Once for both commits: a job cannot change dependencies or lock files.
    const r = await place.run(install)
    if (!passed(r)) return { outcome: 'given_back', reason: 'install_failed', problems: ['The install failed, so nothing was measured.'], detail: tail(r) }
  }
  log('before the change')
  const givenBack = (r: Red<keyof typeof BEFORE>) => ({ outcome: 'given_back' as const, reason: `${r.what}_red_before`, problems: [BEFORE[r.what]], detail: r.detail })
  const refused = (r: Red<keyof typeof AFTER>) => ({ outcome: 'refused' as const, reason: `${r.what}_red_after`, problems: [AFTER[r.what]], detail: r.detail })
  // The list is judged as soon as it is there, before the slow type check and tests.
  const before = await look(place, config, log)
  if (!before.ok) return givenBack(before)
  if (!stillFound(job.item, before.found)) return { outcome: 'given_back', reason: 'not_on_list', problems: ['The item is not on the list before the change.'], ...(before.missing.length ? { detail: before.missing.join(' ') } : {}) }
  const greenBefore = await check(place, config, log)
  if (!greenBefore.ok) return givenBack(greenBefore)

  log('after the change')
  await to(commit)
  const after = await look(place, config, log)
  if (!after.ok) return refused(after)
  if (itemStays(job.item, before.found, after.found) || copyInstead(job.item, before.found, after.found)) return { outcome: 'refused', reason: 'still_on_list', problems: ['The item is still on the list after the change.'] }
  const [had, now] = [totals(before.found), totals(after.found)]
  const grew = (Object.keys(KIND_WORDS) as UpkeepKind[]).find((k) => now[k] > had[k])
  if (grew) return { outcome: 'refused', reason: 'list_grew', problems: [`The list of ${KIND_WORDS[grew]} grew from ${had[grew]} to ${now[grew]}.`] }
  // Older code may show up once its last user is gone; code this job wrote may not.
  for (const u of newlyUnused(before.found, after.found)) {
    if (await isNewCode(repo, job.start, u, job.item)) return { outcome: 'refused', reason: 'new_on_list', problems: [`The change adds ${u.name ? `${u.name} in ${u.file}` : u.file}, which nothing uses.`] }
  }
  const greenAfter = await check(place, config, log)
  if (!greenAfter.ok) return refused(greenAfter)
  const green = { typecheck: config.typecheck ? true : null, tests: true }
  const usedBy = await usedByAt(repo, job.start, job.item, config.neverTouchWords)
  return { outcome: 'ok', start: job.start, commit, numbers, before: { ...green, found: had }, after: { ...green, found: now }, usedBy }
}

/** A large file stays on the list until it is small; it counts as done when it got smaller. */
function itemStays(item: UpkeepItem, before: readonly UpkeepItem[], after: readonly UpkeepItem[]): boolean {
  const now = stillFound(item, after)
  if (!now) return false
  return item.kind !== 'large_file' || now.size >= (stillFound(item, before)?.size ?? 0)
}

async function removeCheckout(repo: string, folder: string): Promise<void> {
  if (existsSync(folder)) await git(repo, ['worktree', 'remove', '--force', folder])
}

/** Removes the job's folders on this machine, with whatever is in them. Its branch stays. */
export async function closeJob(job: UpkeepJob, w: UpkeepWhere): Promise<void> {
  const p = await placeOf(job, w)
  await removeCheckout(p.repo, p.checkout)
  await removeCheckout(p.repo, p.proof)
  rmSync(p.hold, { force: true })
}
