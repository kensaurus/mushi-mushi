// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { lineCap, run } from './proc.js'

describe('run', () => {
  // CI, 2026-10-07: a git child exited before reading its stdin, the write
  // failed with EPIPE, and with no listener that crashed the whole process.
  it('survives a child that exits without reading its stdin', async () => {
    const res = await run(process.execPath, ['-e', 'process.exit(3)'], { cwd: process.cwd(), stdin: 'x'.repeat(5_000_000), timeoutMs: 20_000 })
    expect(res.exitCode).toBe(3)
  })
})

describe('what an agent leaves behind', () => {
  it('keeps the end of a long output, where the last message and any error are', () => {
    const cap = lineCap(100, 200)
    cap.add('first line\n')
    for (let i = 0; i < 100; i++) cap.add(`screenshot ${i} ${'x'.repeat(30)}\n`)
    cap.add('{"type":"result","result":"done"}\n')
    expect(cap.text()).toMatch(/^first line\n/)
    expect(cap.text()).toMatch(/"result":"done"\}\n$/)
    expect(cap.text().length).toBeLessThan(700)
    // Every line after the cut is whole.
    expect(cap.text().split('\n').slice(4).filter(Boolean).every((l) => /^(screenshot|\{)/.test(l))).toBe(true)
  })

  it('changes nothing in a short output', () => {
    const cap = lineCap(5, 100)
    cap.add('こんに')
    cap.add('ちは\nworld')
    expect(cap.text()).toBe('こんにちは\nworld')
  })

  it('reads characters that arrive in two parts', async () => {
    const script = `const b = Buffer.from('日本'); process.stdout.write(b.subarray(0, 2)); setTimeout(() => process.stdout.write(b.subarray(2)), 50)`
    const lines: string[] = []
    const res = await run(process.execPath, ['-e', script], { cwd: process.cwd(), timeoutMs: 20_000, onLine: (l) => lines.push(l) })
    expect(res.stdout).toBe('日本')
    expect(lines).toEqual(['日本'])
  })

  it('does not wait for a helper that outlives the program and holds its output', async () => {
    const helper = `setTimeout(() => {}, 15000)`
    const script = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], { stdio: 'inherit', detached: true }).unref(); console.log('done')`
    const res = await run(process.execPath, ['-e', script], { cwd: process.cwd(), timeoutMs: 60_000 })
    expect(res).toMatchObject({ exitCode: 0, timedOut: false })
    expect(res.stdout).toContain('done')
  })
})
