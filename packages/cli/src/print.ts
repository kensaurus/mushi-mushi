/**
 * FILE: packages/cli/src/print.ts
 * PURPOSE: The one way the CLI writes text to the terminal. Reports, names and
 *          error messages come from other people through the server, and a
 *          terminal acts on control characters: they can move the cursor,
 *          rewrite a line or turn the reading direction. `safeText` takes them
 *          out; the words, line breaks and tabs stay.
 *
 *          JSON output keeps the data as it is: print
 *          `JSON.stringify(...)` with console.log directly. print.test.ts fails
 *          on any other direct print.
 */
import { inspect } from 'node:util'

/** A whole terminal sequence such as a colour, so `[31m` is not left behind. */
const SEQUENCE = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g
/** Both control ranges except tab and line feed, and the characters that set the reading direction. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/** `text` without the characters a terminal acts on. */
export function safeText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(SEQUENCE, '').replace(CONTROL, '')
}

function safeArgs(args: unknown[]): unknown[] {
  return args.map((a) => (typeof a === 'string' ? safeText(a) : a instanceof Error ? safeText(inspect(a)) : a))
}

/** console.log for people. */
export function printLine(...args: unknown[]): void {
  console.log(...safeArgs(args))
}

/** console.error for people. */
export function printErrLine(...args: unknown[]): void {
  console.error(...safeArgs(args))
}

/** Text on stdout, without a line break of its own. */
export function printText(text: string): void {
  process.stdout.write(safeText(text))
}

/** Text on stderr, without a line break of its own. */
export function printErrText(text: string): void {
  process.stderr.write(safeText(text))
}

/** A file on stdout: byte for byte into a pipe or a file, cleaned on a terminal. */
export function printFile(text: string): void {
  process.stdout.write(process.stdout.isTTY ? safeText(text) : text)
}
