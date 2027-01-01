/**
 * FILE: packages/cli/src/commands/upkeep.ts
 * PURPOSE: `mushi upkeep next`, then `open|send|prove|close <job>`: one small change that keeps the behaviour,
 *          checked by a program (ADR 0161). The job is a number from the app's open run, or a local file; see
 *          upkeep/job.ts for its fields. With `next` and `give-back` the whole way works without MCP.
 */

import { readFileSync } from 'node:fs'
import type { Command } from 'commander'
import { printResult } from '../cli-shared.js'
import { MushiCliError } from '../errors.js'
import { printErrLine, printLine } from '../print.js'
import { parseJob, type UpkeepJob } from '../upkeep/job.js'
import { closeJob, holdOf, keepHold, openJob, proveJob, sendJob, type UpkeepProof, type UpkeepResult } from '../upkeep/run.js'
import { giveBack, giveCommit, reportProof, serverJob, takeJob, type ServerJob } from '../upkeep/server.js'
import type { UpkeepNumbers } from '../upkeep/shared/upkeep.ts'

function readJob(file: string): UpkeepJob {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    throw new MushiCliError('E_FILE_NOT_FOUND', `The job file ${file} could not be read.`)
  }
  return parseJob(text)
}

/** `12` is a job of the app's open run, anything else a file (`./12` for one of that name). */
async function jobAt(ref: string, projectId: string | undefined): Promise<{ job: UpkeepJob; server: ServerJob | null }> {
  if (!/^\d{1,6}$/.test(ref)) return { job: readJob(ref), server: null }
  const server = await serverJob(Number(ref), projectId)
  return { job: server.job, server }
}

const PROJECT = ['--project-id <id>', 'Project ID, for a job given by its number (defaults to the configured project)'] as const
const over = (s: ServerJob) =>
  s.state === 'awaiting_proof'
    ? new MushiCliError('E_INVALID_INPUT', `Job ${s.number} has its commit and waits for its proof.`, `Run: npx mushi-mushi upkeep prove ${s.number}`)
    : new MushiCliError('E_INVALID_INPUT', `Job ${s.number} is over (${s.state.replace(/_/g, ' ')}).`, 'npx mushi-mushi upkeep next gives the next one.')
/** The commit of a job that waits for its proof; said before anything is installed or run. */
function commitToProve(s: ServerJob, given: string | undefined): string {
  if (s.state === 'held') throw new MushiCliError('E_INVALID_INPUT', `Job ${s.number} has no commit yet.`, `Send the change first: npx mushi-mushi upkeep send ${s.number}. A job that an agent took with MCP also needs finish_upkeep_job.`)
  if (s.state !== 'awaiting_proof' || !s.commit) throw over(s)
  if (given && !s.commit.startsWith(given)) throw new MushiCliError('E_INVALID_INPUT', `Job ${s.number} waits for the proof of ${s.commit.slice(0, 12)}, not of ${given.slice(0, 12)}.`)
  return s.commit
}

const size = (n: UpkeepNumbers) => `${n.lines} lines in ${n.files} file${n.files === 1 ? '' : 's'}${n.movedLines ? `, ${n.movedLines} of them only moved` : ''}${n.testLines ? `, and ${n.testLines} lines in tests` : ''}`

/** Prints a result; anything but `ok` ends with exit code 1. */
function show<T extends object>(r: UpkeepResult<T>, json: boolean | undefined, render: (r: T) => string[]): void {
  printResult(r, {
    json,
    render: () => {
      if (r.outcome === 'ok') {
        for (const l of render(r)) printLine(l)
        return
      }
      printLine(r.outcome === 'refused' ? 'Refused.' : 'The job goes back.')
      for (const l of r.problems) printLine(`  - ${l}`)
      if (r.detail) printLine(r.detail)
    },
  })
  if (r.outcome !== 'ok') process.exitCode = 1
}

export function registerUpkeepCommands(program: Command): void {
  const upkeep = program.command('upkeep').description('Small changes that keep the behaviour: unused code and copied code')
  const cwd = process.cwd()
  const log = (line: string) => printErrLine(line)

  upkeep
    .command('next')
    .description('Take the next job of the app, or say why there is none now. Asked again, it gives the job you have')
    .option(...PROJECT)
    .option('--json', 'Machine-readable output')
    .action(async (o: { json?: boolean; projectId?: string }) => {
      const taken = await takeJob(o.projectId)
      if ('why' in taken) {
        printResult({ job: null, ...taken }, { json: o.json, render: () => printLine(taken.text) })
        return
      }
      await keepHold(taken.job, taken.holdId, { cwd })
      const { number, heldUntil, again, job } = taken
      printResult({ job: { number, heldUntil, again, ...job } }, {
        json: o.json,
        render: () => {
          printLine(`${again ? 'You have this job already' : 'Yours'}: job ${number}, until ${heldUntil}.`)
          printLine(`  ${job.item.kind.replace(/_/g, ' ')}: ${[...job.item.names, ...job.item.files].join(', ')}`)
          printLine(`Next: npx mushi-mushi upkeep open ${number}`)
        },
      })
    })

  upkeep
    .command('give-back <job>')
    .description('Give back a job you took with `npx mushi-mushi upkeep next`, with the reason')
    .requiredOption('--reason <code>', 'A short code, such as already_gone, for_a_person, still_used or tests_red_before')
    .option('--detail <text>', 'One or two sentences for the person')
    .option('--nothing-to-do', 'The code is right as it is; this is a good answer, not a failure')
    .option(...PROJECT)
    .option('--json', 'Machine-readable output')
    .action(async (ref: string, o: { reason: string; detail?: string; nothingToDo?: boolean; json?: boolean; projectId?: string }) => {
      const { job, server } = await jobAt(ref, o.projectId)
      if (!server) throw new MushiCliError('E_INVALID_INPUT', 'Only a job of the open run can be given back; use its number.')
      const hold = await holdOf(job, { cwd })
      if (!hold) throw new MushiCliError('E_INVALID_INPUT', `Job ${server.number} was not taken in this clone with npx mushi-mushi upkeep next.`, 'An agent that took it with MCP gives it back with finish_upkeep_job. A person can stop it in the console.')
      const said = await giveBack(server, hold, { reason: o.reason, ...(o.detail ? { detail: o.detail } : {}), ...(o.nothingToDo ? { nothingToDo: true } : {}) }, o.projectId)
      printResult(said, { json: o.json, render: () => printLine(said.state === 'nothing_to_do' ? 'Noted: nothing to do. The item rests now.' : 'The job is given back.') })
    })

  upkeep
    .command('open <job>')
    .description('Check out the commit a job starts from and print the task for your agent')
    .option(...PROJECT)
    .option('--json', 'Machine-readable output')
    .action(async (ref: string, o: { json?: boolean; projectId?: string }) => {
      const { job, server } = await jobAt(ref, o.projectId)
      if (server && server.state !== 'held') throw over(server)
      const r = await openJob(job, { cwd, log })
      show(r, o.json, (r) => [`Folder: ${r.folder}`, '', r.task, `When it is done: npx mushi-mushi upkeep send ${ref}`])
      // Nothing is given back unasked: the person or the agent says so, and the item then rests.
      if (server && r.outcome !== 'ok' && !o.json) {
        printLine((await holdOf(job, { cwd })) ? `Then: npx mushi-mushi upkeep give-back ${ref} --reason ${r.reason}` : `Then: the MCP tool finish_upkeep_job with the reason ${r.reason}`)
      }
    })

  upkeep
    .command('send <job>')
    .description('Check the limits on the change and put it on the job\'s branch as one commit')
    .option(...PROJECT)
    .option('--json', 'Machine-readable output')
    .action(async (ref: string, o: { json?: boolean; projectId?: string }) => {
      const { job, server } = await jobAt(ref, o.projectId)
      if (server && server.state !== 'held') throw over(server)
      const sent = await sendJob(job, { cwd, log })
      const hold = server && sent.outcome === 'ok' ? await holdOf(job, { cwd }) : null
      if (server && hold && sent.outcome === 'ok') {
        const said = await giveCommit(server, hold, sent.commit, o.projectId)
        const told: UpkeepResult<{ commit: string; numbers: UpkeepNumbers; state: string; text?: string }> = said.state === 'refused' ? { outcome: 'refused', reason: said.reason ?? 'refused', problems: said.problems ?? [], detail: said.text } : { ...sent, state: said.state, text: said.text }
        show(told, o.json, (r) => [`Inside every limit: ${size(r.numbers)}.`, `Commit ${r.commit} is given to the server.`, ...(r.text ? [r.text] : [])])
        return
      }
      show(sent, o.json, (r) => [
        `Inside every limit: ${size(r.numbers)}.`,
        r.pushed ? `Commit ${r.commit} is on origin.` : `Commit ${r.commit} is in this clone; it has no origin to send it to.`,
        ...(server ? ['Next: give this commit with the MCP tool finish_upkeep_job.'] : []),
        `${server ? 'Then' : 'Next'}, here or on another machine: npx mushi-mushi upkeep prove ${ref} ${r.commit}`,
      ])
    })

  upkeep
    .command('prove <job> [commit]')
    .description('Run the finder, your tests, and your type check if you have one, before and after the change, and report it for a job of the open run. Without a commit: a job file is sent first, a numbered job has its commit already')
    .option('--pass-env <names...>', 'Environment variables your commands need, such as a registry token; no others with a key reach them')
    .option(...PROJECT)
    .option('--json', 'Machine-readable output')
    .action(async (ref: string, given: string | undefined, o: { json?: boolean; passEnv?: string[]; projectId?: string }) => {
      if (given !== undefined && !/^[0-9a-f]{7,64}$/.test(given)) throw new MushiCliError('E_INVALID_INPUT', `"${given}" is not a commit.`)
      const { job, server } = await jobAt(ref, o.projectId)
      const commit = server ? commitToProve(server, given) : given
      const proof = await proveJob(job, { cwd, log, commit, passEnv: o.passEnv })
      const said = server ? await reportProof({ ...server, commit: commit! }, proof, o.projectId) : null
      const told: UpkeepResult<UpkeepProof & { state?: string }> = said ? { ...proof, ...said } : proof
      show(told, o.json, (r) => [
        `Proven: ${size(r.numbers)}.`,
        ...(r.after.tests === null
          ? ['The row is closed, and the commit it names is newer than the row and changes a file that it names.']
          : [
              `On the list: unused ${r.before.found.unused} to ${r.after.found.unused}, copied ${r.before.found.copied} to ${r.after.found.copied}, large files ${r.before.found.large_file} to ${r.after.found.large_file}.`,
              `${r.before.typecheck === null ? 'No type check named; tests' : 'Type check and tests'} green before and after.`,
            ]),
        ...(r.state ? [r.state === 'accepted' ? 'Taken in: the server has read the commit, and this machine has proven it.' : 'Taken in as checked on your machine: the server has not read the commit.'] : []),
      ])
    })

  upkeep
    .command('close <job>')
    .description('Remove the job\'s folders on this machine, with any change that was not sent')
    .option(...PROJECT)
    .action(async (ref: string, o: { projectId?: string }) => {
      await closeJob((await jobAt(ref, o.projectId)).job, { cwd, log })
      printLine('Removed.')
    })
}
