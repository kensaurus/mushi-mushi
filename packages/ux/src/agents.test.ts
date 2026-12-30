// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it } from 'vitest'
import { claudeArgs, needsShell } from './agents.js'

it('starts an agent npm installed on Windows (claude.cmd) through a shell, and a real program without one', () => {
  const npm = mkdtempSync(join(tmpdir(), 'mushi-ux-npm-'))
  const native = mkdtempSync(join(tmpdir(), 'mushi-ux-exe-'))
  try {
    writeFileSync(join(npm, 'claude.cmd'), '')
    writeFileSync(join(native, 'claude.exe'), '')
    expect(needsShell('claude', npm, 'win32')).toBe(true)
    expect(needsShell('claude', [native, npm].join(delimiter), 'win32')).toBe(false)
    expect(needsShell('claude', npm, 'linux')).toBe(false)
    expect(needsShell('claude', '', 'win32')).toBe(false)
  } finally {
    rmSync(npm, { recursive: true, force: true })
    rmSync(native, { recursive: true, force: true })
  }
})

it('gives Claude Code file tools only: no shell, no web', () => {
  const args = claudeArgs(null, false)
  expect(args).toContain('--restricted')
  expect(args[args.indexOf('--tools') + 1]!.split(',').sort()).toEqual(['Edit', 'Glob', 'Grep', 'Read', 'Write'])
  expect(args).not.toContain('--model')
  expect(claudeArgs('claude-opus-5-6', false).slice(-2)).toEqual(['--model', 'claude-opus-5-6'])
})
