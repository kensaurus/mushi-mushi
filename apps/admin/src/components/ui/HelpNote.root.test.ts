/**
 * A HelpNote is a closed (i): what it holds is hidden until opened. It may hold an explanation,
 * never a component's whole output. On 2026-12-15 a codemod wrapped the entire bug report page
 * (and five empty states) in one, so those screens showed nothing. This scan keeps any
 * component's top-level return from being a HelpNote.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '../..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : files(p)
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [p] : []
  })
}

describe('HelpNote is never a whole return', () => {
  it('no component returns a HelpNote as its top-level element', () => {
    const offenders = files(SRC).filter((f) => /return\s*\(\s*<HelpNote[\s>]/.test(readFileSync(f, 'utf8')))
    expect(offenders.map((f) => relative(SRC, f).replace(/\\/g, '/'))).toEqual([])
  })
})
