// SPDX-License-Identifier: MIT
/**
 * The first page of help: the three commands most people need, then every
 * command under what a person wants to do, one line and one example each.
 * cli-help.test.ts fails when a command is missing here. `dress` also gives
 * every command its example, a next step after a wrong option, and exit codes.
 */

import { Help, type Command, type Option } from 'commander'
import { inTyped } from './plain-errors.js'

interface CommandHelp {
  /** One line, in plain words. */
  line: string
  /** A command that works as it stands, or with the one word in < > filled in. */
  example: string
}

const LOCAL = 'http://localhost:5173'

/** @internal Exported for tests only. */
export const COMMAND_GROUPS: ReadonlyArray<{ title: string; commands: Readonly<Record<string, CommandHelp>> }> = [
  {
    title: 'Repair screens with your coding agent',
    commands: {
      ui: { line: 'The studio, a page in your browser: pick agent and pages, watch each repair', example: 'mushi-ux ui' },
      run: { line: 'The same repair run, from the terminal', example: 'mushi-ux run --dev "npm run dev -- --port {port}"' },
      open: { line: 'Look at a past run again', example: 'mushi-ux open' },
    },
  },
  {
    title: 'Find what is wrong (your code is never changed)',
    commands: {
      audit: { line: 'Measure every page: contrast, sideways scrolling, errors. No AI needed', example: `mushi-ux audit --url ${LOCAL}` },
      discover: { line: 'List the pages, tabs and dialogs that can be reached', example: `mushi-ux discover --url ${LOCAL}` },
      scorecard: { line: 'Score every page 1-10 with AI', example: `mushi-ux scorecard --url ${LOCAL} --score-via claude-code` },
      'fresh-eyes': { line: 'AI tries one goal as a first-time visitor and shows where it gets stuck', example: 'mushi-ux fresh-eyes --url https://example.com --goal "sign up" --dry-run' },
      explore: { line: 'AI uses the app like a careless user and reports errors that repeat', example: `mushi-ux explore --url ${LOCAL}` },
    },
  },
  {
    title: 'Set up',
    commands: {
      login: { line: 'Sign in to your app once, in a window; the other commands reuse it', example: `mushi-ux login --url ${LOCAL}` },
      models: { line: 'The models an agent can use', example: 'mushi-ux models --agent claude-code' },
      skills: { line: 'The skills a repair run can follow', example: 'mushi-ux skills' },
      'install-browser': { line: 'Install the browser now (the first check does it too)', example: 'mushi-ux install-browser' },
    },
  },
  {
    title: 'Send pictures and clips to the Mushi Mushi console',
    commands: {
      upload: { line: 'Score screenshots you already have, such as from a phone (needs MUSHI_API_KEY and MUSHI_PROJECT_ID)', example: 'mushi-ux upload ./captures --platform android' },
      clips: { line: 'Record short clips of your app for a release', example: `mushi-ux clips --url ${LOCAL} --flow "signup:/,/signup" --no-upload` },
      capture: { line: 'Used by `mushi work`, not by hand', example: 'mushi-ux capture --request-stdin --out ./captures' },
    },
  },
]

const START: ReadonlyArray<[command: string, why: string]> = [
  ['mushi-ux ui', 'Let your coding agent repair screens, and watch it'],
  [`mushi-ux audit --url ${LOCAL}`, 'See what is wrong with your running app. Free'],
  [`mushi-ux login --url ${LOCAL}`, 'First, when your app asks for a sign-in'],
]

function helpFor(name: string): CommandHelp | undefined {
  return COMMAND_GROUPS.find((g) => name in g.commands)?.commands[name]
}

/** @internal Exported for tests only. Pure: the help page. */
export function rootHelp(as: string): string {
  const width = Math.max(...START.map(([c]) => inTyped(c, as).length)) + 2
  const lines = [
    'Find and repair what is wrong on the screens of your app.',
    '',
    'Start here:',
    ...START.map(([c, why]) => `  ${inTyped(c, as).padEnd(width)}${why}`),
  ]
  for (const g of COMMAND_GROUPS) {
    lines.push('', `${g.title}:`)
    for (const [name, c] of Object.entries(g.commands)) lines.push(`  ${name.padEnd(16)}${c.line}`, `  ${' '.repeat(16)}${inTyped(c.example, as)}`)
  }
  lines.push('', `All options of a command: ${as} <command> --help`, 'Docs: https://kensaur.us/mushi-mushi/docs/sdks/ux', '')
  return lines.join('\n')
}

/** Pure: Commander's one line about a wrong command or option, plus what to type instead. */
export function usageError(said: string, name: string | null, as: string): string {
  const text = said.trimEnd()
  const address = /unknown command '((?:https?:\/\/|localhost)[^']*)'/.exec(text)?.[1]
  if (address) return `${text}\nTo check that address: ${as} audit --url ${address}\n`
  const help = name ? helpFor(name) : undefined
  if (!help) return `${text}\nSee every command: ${as} --help\n`
  return `${text}\nExample: ${inTyped(help.example, as)}\nAll options: ${as} ${name} --help\n`
}

/**
 * Exit code of a usage mistake. `capture` keeps 1: its 2 means "could not sign in",
 * and the local worker reads it.
 */
export function usageExitCode(name: string | null): number {
  return name === 'capture' ? 1 : 2
}

/** Pure: Commander's text for an option without its `(default: [])`, which says nothing to a person. */
const optionText = (o: Option): string => new Help().optionDescription(o).replace(/ ?\(default: \[\]\)/, '').replace(/default: "([^"]*)"/, 'default: $1')

/** Give the program its help page, and every command its example, next step and exit code. Call it after the last `.command()`. */
export function dress(program: Command, as: string, exit: (code: number) => never = (code) => process.exit(code)): void {
  program.name(as)
  program.helpInformation = () => rootHelp(as)
  const settle = (cmd: Command, name: string | null) => {
    cmd.configureOutput({ outputError: (said, write) => write(usageError(said, name, as)) })
    cmd.configureHelp({ optionDescription: optionText })
    cmd.exitOverride((err) => exit(err.exitCode === 0 ? 0 : usageExitCode(name)))
  }
  settle(program, null)
  for (const cmd of program.commands) {
    settle(cmd, cmd.name())
    cmd.description(inTyped(cmd.description(), as))
    const help = helpFor(cmd.name())
    if (help) cmd.addHelpText('after', `\nExample:\n  ${inTyped(help.example, as)}`)
  }
}
