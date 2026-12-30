/**
 * FILE: packages/cli/src/prompts.ts
 * PURPOSE: The prompts the CLI uses, with the text cleaned as in print.ts
 *          (project names and error messages come from the server). What the
 *          person picks or types is returned unchanged.
 */
import { createInterface } from 'node:readline'
import * as p from '@clack/prompts'
import { printLine, safeText } from './print.js'

const clean = (text: string | undefined): string | undefined => (text === undefined ? undefined : safeText(text))

/** The options of a prompt with every shown text cleaned; `value` and functions stay. */
function shown<T extends object>(opts: T): T {
  const out = { ...opts } as Record<string, unknown>
  for (const key of ['message', 'placeholder', 'label', 'hint', 'active', 'inactive']) {
    if (typeof out[key] === 'string') out[key] = safeText(out[key])
  }
  if (Array.isArray(out.options)) out.options = out.options.map((o: object) => shown(o))
  return out as T
}

export const isCancel = p.isCancel
export const intro = (title?: string): void => p.intro(clean(title))
export const outro = (message?: string): void => p.outro(clean(message))
export const cancel = (message?: string): void => p.cancel(clean(message))
export const note = (message?: string, title?: string): void => p.note(clean(message), clean(title))
export const select: typeof p.select = (opts) => p.select(shown(opts))
export const text: typeof p.text = (opts) => p.text(shown(opts))
export const confirm: typeof p.confirm = (opts) => p.confirm(shown(opts))
export const password: typeof p.password = (opts) => p.password(shown(opts))

export const log = {
  message: (m: string): void => p.log.message(safeText(m)),
  info: (m: string): void => p.log.info(safeText(m)),
  success: (m: string): void => p.log.success(safeText(m)),
  step: (m: string): void => p.log.step(safeText(m)),
  warn: (m: string): void => p.log.warn(safeText(m)),
  error: (m: string): void => p.log.error(safeText(m)),
}

/** Plain questions, one line each, for the flows that do not use the boxes above. */
export function lineReader(): { ask: (question: string) => Promise<string>; close: () => void } {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  return {
    ask: (question) => new Promise((resolve) => rl.question(safeText(question), (answer) => resolve(answer.trim()))),
    close: () => rl.close(),
  }
}

/**
 * A spinner in a terminal. Without one (a file, a pipe, an agent's shell) the
 * frames would be written one after the other, so each step is one plain line
 * there: how it ended.
 */
export function spinner(): { start: (m?: string) => void; stop: (m?: string) => void; message: (m?: string) => void } {
  if (!process.stdout.isTTY) {
    let step = ''
    const remember = (m?: string): void => { if (m) step = m }
    return { start: remember, message: remember, stop: (m) => { remember(m); if (step) printLine(step) } }
  }
  const s = p.spinner()
  return { start: (m) => s.start(clean(m)), stop: (m) => s.stop(clean(m)), message: (m) => s.message(clean(m)) }
}
