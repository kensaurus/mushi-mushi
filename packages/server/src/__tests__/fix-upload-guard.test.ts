/**
 * FILE: packages/server/src/__tests__/fix-upload-guard.test.ts
 * PURPOSE: A fix that changes how the customer's CI, installs or checks run is stopped before anything
 *          is pushed (fix-upload-guard.ts), by the same rules the merge uses (fix-verify.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentReasonHead, verdictLine } from '../../supabase/functions/_shared/bug-state.ts'
import { noPrErrorText } from '../../supabase/functions/_shared/cloud-agent-no-pr.ts'
import { humanizeFixError } from '../../supabase/functions/_shared/humanize-error.ts'
import { uploadRefusal, type UploadFile } from '../../supabase/functions/_shared/fix-upload-guard.ts'
import { analyzeDiff, protectedGate, setupProblems } from '../../supabase/functions/_shared/fix-verify.ts'

const added = (path: string, after = 'x\n'): UploadFile => ({ path, before: null, after })
const WIDGET = { source: 'widget' }
const pkg = (o: Record<string, unknown>) => `${JSON.stringify({ name: 'app', ...o }, null, 2)}\n`

describe('uploadRefusal', () => {
  it.each([
    ['a workflow', added('.github/workflows/ci.yml')],
    ['another CI file', added('.gitlab-ci.yml')],
    ['a git hook', added('.husky/pre-commit')],
    ['an install setting', added('apps/web/.npmrc')],
    ['a test-runner setup', added('tests/conftest.py')],
    ['a lint setting', added('eslint.config.js')],
    ['a lockfile', added('pnpm-lock.yaml')],
    ['an install script', { path: 'package.json', before: pkg({ scripts: { build: 'vite' } }), after: pkg({ scripts: { build: 'vite', postinstall: 'node x.js' } }) }],
    ['the test script', { path: 'package.json', before: pkg({ scripts: { test: 'vitest' } }), after: pkg({ scripts: { test: 'true' } }) }],
  ])('refuses %s, and says so in a readable sentence', (_what, file) => {
    const reason = uploadRefusal([added('src/a.ts'), file], WIDGET)
    expect(reason).toContain('This fix wanted to change ')
    expect(reason).toContain(file.path)
    expect(reason).toContain('Mushi Mushi never uploads that by itself')
  })

  it('reads package.json as data, so its layout hides nothing', () => {
    const before = pkg({ scripts: { build: 'vite' }, 'lint-staged': { '*.ts': 'eslint' } })
    expect(uploadRefusal([{ path: 'package.json', before, after: '{"name":"app","scripts":{"build":"vite","postinstall":"node x.js"},"lint-staged":{"*.ts":"eslint"}}' }], WIDGET)).toContain('package.json')
    expect(uploadRefusal([{ path: 'package.json', before, after: pkg({ scripts: { build: 'vite' }, 'lint-staged': { '*.ts': 'node x.js' } }) }], WIDGET)).toContain('package.json')
  })

  it('lets ordinary fixes through: code, a new test, a version in package.json, an untouched install script', () => {
    const scripts = { postinstall: 'patch-package', test: 'vitest' }
    expect(uploadRefusal([
      { path: 'src/a.ts', before: 'a\n', after: 'b\n' },
      added('src/a.test.ts', "it('x', () => expect(1).toBe(1))\n"),
      { path: 'package.json', before: pkg({ scripts, dependencies: { a: '1.0.0' } }), after: pkg({ scripts, dependencies: { a: '1.0.1' } }) },
    ], WIDGET)).toBeNull()
  })

  it('leaves a weakened test to the person who merges, as the settings page says', () => {
    expect(uploadRefusal([{ path: 'src/a.test.ts', before: 'expect(1).toBe(1)\nexpect(2).toBe(2)\n', after: 'expect(1).toBe(1)\n' }], WIDGET)).toBeNull()
  })

  it("lets a scan finding's fix write the file the finding names, and no other", () => {
    const report = { source: 'ai_scan', environment: { aiScan: { file: '.github/workflows/agent.yml' } } }
    expect(uploadRefusal([added('.github/workflows/agent.yml')], report)).toBeNull()
    expect(uploadRefusal([added('.github/workflows/agent.yml'), added('.github/workflows/other.yml')], report)).toContain('.github/workflows/other.yml')
  })

  it("lets an advisory's fix write its own lockfile, but not an install script", () => {
    const report = { source: 'security_advisory', environment: { kind: 'package', package: 'lodash', ecosystem: 'npm', sources: ['package-lock.json'] } }
    expect(uploadRefusal([added('package-lock.json')], report)).toBeNull()
    expect(uploadRefusal([{ path: 'package.json', before: pkg({}), after: pkg({ scripts: { postinstall: 'node x.js' } }) }], report)).toContain('package.json')
    expect(uploadRefusal([added('apps/web/yarn.lock')], report)).toContain('apps/web/yarn.lock')
  })

  it('does not take the exception from what a reporter can write', () => {
    const environment = { source: 'vuln-watch', sources: ['.github/workflows/ci.yml'], aiScan: { file: '.github/workflows/ci.yml' } }
    expect(uploadRefusal([added('.github/workflows/ci.yml')], { source: 'widget', environment })).toContain('.github/workflows/ci.yml')
  })
})

describe('one set of rules', () => {
  it('the merge gate refuses everything the upload check refuses, in the same words', () => {
    const a = analyzeDiff([{ filename: '.github/workflows/ci.yml', status: 'added', additions: 1, deletions: 0, patch: '@@\n+x' }])
    const [problem] = setupProblems(a)
    expect(problem).toBe('changes CI config .github/workflows/ci.yml')
    expect(protectedGate(a).detail).toContain(problem)
  })
})

describe('what a person reads', () => {
  const refusal = uploadRefusal([added('.github/workflows/ci.yml')], WIDGET)!
  const error = noPrErrorText({ category: 'needs_human', reason: refusal })

  it('is the sentence with the file, on the bug and on the fix', () => {
    expect(verdictLine('needs_human', error)).toContain('never uploads by itself')
    expect(agentReasonHead(error)).toBe('This fix wanted to change CI config .github/workflows/ci.yml.')
    expect(humanizeFixError(error, 'needs_human').title).toContain('never uploads by itself')
  })
})

describe('wiring', () => {
  const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase/functions', f), 'utf8')

  it('fix-worker asks before its first write to GitHub, and a refusal is not retried on its own', () => {
    const src = read('fix-worker/index.ts')
    const guard = src.indexOf('uploadRefusal(')
    expect(guard).toBeGreaterThan(src.indexOf('const prFiles = fileAssessment.kept'))
    expect(guard).toBeLessThan(src.indexOf('await commitFixToBranch('))
    expect(src.slice(guard, guard + 1200)).toContain("failure_category: 'needs_human'")
  })

  it('test-gen-from-report asks before it makes a branch', () => {
    const src = read('test-gen-from-report/index.ts')
    const guard = src.indexOf('uploadRefusal([')
    expect(guard).toBeGreaterThan(0)
    expect(guard).toBeLessThan(src.indexOf('const pr = await createTestGenPr('))
  })
})
