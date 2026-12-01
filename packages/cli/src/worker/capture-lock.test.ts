import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { captureLockPath, takeLock } from './capture.js'

const dirs: string[] = []
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'mushi-lock-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the capture lock', () => {
  it("lives in the worker's own folder, not the shared temp dir", () => {
    expect(captureLockPath('/home/w')).toBe(join('/home/w', '.cache', 'mushi-work', 'screens-capture.lock'))
  })

  it('is made when missing, and a second taker waits while it is fresh', () => {
    const file = join(scratch(), 'nested', 'screens-capture.lock')
    expect(takeLock(file)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ pid: process.pid })
    expect(takeLock(file)).toBe(false)
  })

  it('takes over a lock left by a worker that died over 50 minutes ago', () => {
    const file = join(scratch(), 'screens-capture.lock')
    writeFileSync(file, JSON.stringify({ pid: 1, at: '2026-01-01T00:00:00Z' }))
    const old = new Date(Date.now() - 60 * 60_000)
    utimesSync(file, old, old)
    expect(takeLock(file)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ pid: process.pid })
  })
})
