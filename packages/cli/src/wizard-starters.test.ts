// Each starter from `--template` against the wizard that its README tells the
// reader to run next: what the wizard writes must be what the starter reads.
// The expected names and file come from the starter itself, so a change on
// either side that breaks the pair fails here.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectFramework, envFileFor, envVarsToWrite, readPackageJson } from './detect.js'
import { envVarNames } from './hosting-env-hint.js'
import { isEnvFileCoveredByGitignore, planSnippetInjection } from './init.js'
import { scaffoldTemplate, type TemplateId } from './template.js'

const STARTERS: Record<TemplateId, { entry: string; framework: string }> = {
  vue: { entry: 'src/main.ts', framework: 'vue' },
  svelte: { entry: 'src/main.ts', framework: 'svelte' },
  node: { entry: 'src/server.mjs', framework: 'node' },
}

/** The env file the starter's README and scripts use: `cp .env.example <file>`. */
function envFileOf(dir: string): string {
  const readme = readFileSync(join(dir, 'README.md'), 'utf8')
  return /cp \.env\.example (\.env(?:\.local)?)\s/.exec(readme)![1]!
}

describe('the wizard fits every starter', () => {
  let cwd: string
  beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), 'mushi-starter-')) })
  afterEach(() => { rmSync(cwd, { recursive: true, force: true }) })

  for (const [id, want] of Object.entries(STARTERS) as Array<[TemplateId, (typeof STARTERS)[TemplateId]]>) {
    it(`${id}: detected, and the settings it reads are the ones written`, async () => {
      scaffoldTemplate(id, 'app', cwd)
      const dir = join(cwd, 'app')
      const pkg = readPackageJson(dir)
      const framework = detectFramework(dir, pkg)
      expect(framework.id).toBe(want.framework)

      const source = readFileSync(join(dir, want.entry), 'utf8')
      const read = [...source.matchAll(/(?:process\.env|import\.meta\.env)\.(\w*MUSHI_\w+)/g)].map((m) => m[1]!)
      const example = envVarNames(readFileSync(join(dir, '.env.example'), 'utf8'))
      const written = envVarNames(envVarsToWrite('mushi_key', 'id', framework))
      expect([...new Set(read)].sort()).toEqual([...written].sort())
      expect([...example].sort()).toEqual([...written].sort())

      expect(envFileOf(dir)).toBe(envFileFor(dir, framework, pkg))
      expect(isEnvFileCoveredByGitignore(readFileSync(join(dir, '.gitignore'), 'utf8'), envFileFor(dir, framework, pkg))).toBe(true)
      expect(Object.keys(pkg!.dependencies!)).toContain(framework.packageName)
      expect(source).toContain(`'${framework.importPath}'`)
      // The starter already starts the SDK: no second init, no "paste this".
      expect(await planSnippetInjection(dir, framework)).toEqual({ kind: 'present', file: want.entry })
    })
  }
})
