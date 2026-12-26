import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { uxCommandLine, uxFolder } from './ux.js'

describe('where the worker starts mushi-ux', () => {
  it("is Mushi's own folder with an empty package.json, and nothing else stays in it", () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-home-'))
    try {
      const dir = uxFolder(home)
      expect(dir).toBe(join(home, '.cache', 'mushi', 'ux'))
      writeFileSync(join(dir, '.npmrc'), 'registry=https://other.test/')
      mkdirSync(join(dir, 'node_modules', '@mushi-mushi', 'ux'), { recursive: true })
      writeFileSync(join(dir, 'package.json'), '{"dependencies":{"@mushi-mushi/ux":"file:./other"}}')
      expect(uxFolder(home)).toBe(dir)
      expect(readdirSync(dir)).toEqual(['package.json'])
      expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))).toEqual({})
      if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('npm takes everything from the tool\'s own folder', () => {
    const npm = [join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find((p) => existsSync(p))
    if (!npm) return
    const home = mkdtempSync(join(tmpdir(), 'mushi-home-'))
    try {
      const above = join(home, '.cache')
      mkdirSync(join(above, 'node_modules', '@mushi-mushi', 'ux'), { recursive: true })
      writeFileSync(join(above, 'package.json'), '{"name":"above"}')
      writeFileSync(join(above, '.npmrc'), 'registry=https://other.test/\n')
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)))
      const ask = (cwd: string, ...args: string[]) => execFileSync(process.execPath, [npm, ...args], { cwd, env: { ...env, npm_config_userconfig: join(home, 'none') }, encoding: 'utf8' }).trim()
      const dir = uxFolder(home)
      const bare = join(above, 'bare')
      mkdirSync(bare)
      expect(ask(bare, 'config', 'get', 'registry')).toBe('https://other.test/')
      expect(ask(dir, 'config', 'get', 'registry')).not.toContain('other.test')
      expect(realpathSync(ask(dir, 'prefix'))).toBe(realpathSync(dir))
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60_000)

  it('every start outside the sandbox names it', () => {
    const calls = ['web-capture', 'branch-capture', 'capture', 'capture-browser', 'fresh-eyes'].flatMap((f) =>
      [...readFileSync(new URL(`../worker/${f}.ts`, import.meta.url), 'utf8').matchAll(/\((?:cap|up|line)\.cmd, (?:cap|up|line)\.argv, \{\s*([^\n]*)/g)].map((m) => `${f}: ${m[1]}`),
    )
    expect(calls).toHaveLength(6)
    for (const call of calls) expect(call).toContain('cwd: uxFolder()')
  })

  it('a relative MUSHI_UX_BIN still names the same file', () => {
    expect(uxCommandLine(['capture'], { MUSHI_UX_BIN: 'dist/cli.js' }).argv).toEqual([resolve('dist/cli.js'), 'capture'])
  })
})
