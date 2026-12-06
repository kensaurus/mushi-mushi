/**
 * FILE: packages/cli/src/signals-exit.test.ts
 * PURPOSE: A stop signal ends the process even when libuv's threadpool is
 *          stuck. `process.exit` waits for those threads, so an idle
 *          `mushi work --daemon` with a blocked thread (a DNS lookup that
 *          hangs, a read of a pipe nobody writes) outlived systemd's 90 s
 *          stop timeout and was killed (overseas-ci, 2026-12-06).
 */

import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { exitBySignal } from './signals.js'

describe('exitBySignal', () => {
  const fakes = (platform: NodeJS.Platform) => {
    const calls: string[] = []
    return {
      calls,
      io: {
        platform,
        pid: 4242,
        removeAllListeners: (s: NodeJS.Signals) => void calls.push(`off ${s}`),
        kill: (pid: number, s: NodeJS.Signals) => void calls.push(`kill ${pid} ${s}`),
        exit: (code: number) => void calls.push(`exit ${code}`),
      },
    }
  }

  it('raises the signal again with no listener, so the default action ends the process', () => {
    const f = fakes('linux')
    exitBySignal('SIGTERM', 143, f.io)
    expect(f.calls).toEqual(['off SIGTERM', 'kill 4242 SIGTERM', 'exit 143'])
  })

  it('exits with the code when raising the signal fails', () => {
    const f = fakes('linux')
    exitBySignal('SIGINT', 130, { ...f.io, kill: () => { throw new Error('EPERM') } })
    expect(f.calls).toEqual(['off SIGINT', 'exit 130'])
  })

  it('exits with the code on Windows, which has no POSIX signals', () => {
    const f = fakes('win32')
    exitBySignal('SIGTERM', 143, f.io)
    expect(f.calls).toEqual(['exit 143'])
  })
})

// A real child process: Node's built-in type stripping loads signals.ts, and a
// resolve hook maps its `./errors.js` import to errors.ts. Node 20 has no type
// stripping and Windows has no FIFOs or POSIX signals, so those skip.
const canRunChild = process.platform !== 'win32' && Boolean((process.features as { typescript?: unknown }).typescript)

describe('a stopped process with a blocked threadpool', () => {
  let dir: string | null = null
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = null
  })

  it.skipIf(!canRunChild)('ends within 5 s of SIGTERM, as killed by SIGTERM (143 in a shell)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'mushi-signals-'))
    const fifo = join(dir, 'fifo')
    execFileSync('mkfifo', [fifo])
    const hooks = `export async function resolve(s, c, next) {
  try { return await next(s, c) } catch (e) {
    if (s.startsWith('.') && s.endsWith('.js')) return next(s.slice(0, -3) + '.ts', c)
    throw e
  }
}`
    writeFileSync(join(dir, 'hooks.mjs'), hooks)
    writeFileSync(join(dir, 'register.mjs'), `import { register } from 'node:module'\nregister('./hooks.mjs', import.meta.url)\n`)
    writeFileSync(
      join(dir, 'child.mjs'),
      `import { readFile } from 'node:fs'
const { installSignalHandlers } = await import(process.argv[2])
installSignalHandlers()
// Every threadpool thread blocks in open() of a FIFO that has no writer.
for (let i = 0; i < 4; i++) readFile(process.argv[3], () => {})
setInterval(() => {}, 1000)
process.stdout.write('ready\\n')
`,
    )
    const signalsUrl = pathToFileURL(join(import.meta.dirname, 'signals.ts')).href
    const child = spawn(process.execPath, ['--no-warnings', '--import', pathToFileURL(join(dir, 'register.mjs')).href, join(dir, 'child.mjs'), signalsUrl, fifo], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`child never got ready: ${stderr}`)), 10_000)
        child.stdout.on('data', (d: Buffer) => {
          if (d.toString().includes('ready')) {
            clearTimeout(t)
            resolve()
          }
        })
        child.on('exit', () => reject(new Error(`child exited early: ${stderr}`)))
      })
      const started = Date.now()
      child.kill('SIGTERM')
      const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null } | 'still running'>((resolve) => {
        const t = setTimeout(() => resolve('still running'), 5_000)
        child.on('exit', (code, signal) => {
          clearTimeout(t)
          resolve({ code, signal })
        })
      })
      expect(ended).toEqual({ code: null, signal: 'SIGTERM' })
      expect(Date.now() - started).toBeLessThan(5_000)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  }, 20_000)
})
