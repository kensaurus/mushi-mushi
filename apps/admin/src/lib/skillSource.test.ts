/**
 * The console and the server suggest the same skills repo, and no console
 * file outside skillSource.ts spells it out.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SKILL_SOURCE } from './skillSource'

const SRC = join(__dirname, '..')
const SERVER_CATALOG = join(
  __dirname,
  '../../../../packages/server/supabase/functions/_shared/skill-catalog.ts',
)

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe('default skill source', () => {
  it('matches the server constant', () => {
    const server = readFileSync(SERVER_CATALOG, 'utf8')
    expect(server).toContain(`export const DEFAULT_SKILL_SOURCE = '${DEFAULT_SKILL_SOURCE}'`)
  })

  it('is spelled out in code only by skillSource.ts', () => {
    // Comment lines may name the pack; strings and JSX text read the constant.
    const offenders = sourceFiles(SRC)
      .filter((file) => !file.endsWith(`${sep}skillSource.ts`))
      .filter((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .some((line) => !/^\s*(\*|\/\/|\/\*)/.test(line) && line.includes(DEFAULT_SKILL_SOURCE)),
      )
      .map((file) => relative(SRC, file).split(sep).join('/'))
    expect(offenders).toEqual([])
  })
})
